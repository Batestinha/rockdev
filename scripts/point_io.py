"""Resumable LAZ decoding and bounded SSD preparation cache.

Cache entries are only implementation data: scientific evidence continues to
bind original source hashes. No raster data or algorithm changes belong here.
"""
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import time
import re
import numpy as np
from verified_raw import open_raw

POINT = np.dtype([("x", "<f8"), ("y", "<f8"), ("z", "<f8"), ("classification", "u1"), ("return_number", "u1"), ("returns", "u1")])
CACHED_POINT = np.dtype(POINT.descr + [("original_x", "<f8"), ("original_y", "<f8")])
CACHE_BYTES = 8 * 1024 ** 3
SOURCE_BATCH = 1_000_000
WORK_BYTES = 40_000_000 * POINT.itemsize + 16 * 1024 ** 2
DECODER = "pdal-las14-format8-native-rounded-and-crop-xy-v3"


class PreparationYield(Exception):
    pass


def atomic(path, value):
    temporary = path.with_suffix(path.suffix + ".partial")
    with temporary.open("w") as stream:
        json.dump(value, stream, separators=(",", ":"), allow_nan=False)
        stream.flush()
        os.fsync(stream.fileno())
    temporary.replace(path)


_pressure = {"next": 0, "held": False, "recovery": 0, "valid": False}


def should_yield(deadline):
    if time.monotonic() >= deadline:
        return True
    control = os.environ.get("ROCKDEV_PIPELINE_CONTROL")
    if control:
        try:
            fd = os.open(control, os.O_RDONLY | os.O_NOFOLLOW)
            try:
                data = os.read(fd, 4097)
            finally:
                os.close(fd)
            if len(data) > 4096:
                return True
            info = json.loads(data)
            now = time.time() * 1000
            return not now <= info["expiresAtMs"] <= now + 30000 or info["bulkAllowed"] is not True
        except (OSError, ValueError, KeyError):
            return True
    now = time.monotonic()
    if now >= _pressure["next"]:
        _pressure["next"] = now + 5
        try:
            value = float(re.search(r"^full avg10=(\d+(?:\.\d+)?) ", Path('/proc/pressure/io').read_text(), re.M)[1])
            if not 0 <= value <= 100:
                raise ValueError('Invalid host pressure')
            if value >= 10:
                _pressure["held"] = True
            _pressure["recovery"] = _pressure["recovery"] + 1 if value <= 2 else 0
            if _pressure["recovery"] >= 4:
                _pressure["held"] = False
            _pressure["valid"] = True
        except (OSError, ValueError, TypeError):
            _pressure.update(held=True, valid=False, recovery=0)
    return not _pressure["valid"] or _pressure["held"]


def progress(directory, stage, completed=0, total=1):
    atomic(Path(directory) / 'runtime-progress.json', {"stage": stage, "completedSteps": completed, "totalSteps": max(1, total)})


class Cache:
    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        if self.root.is_symlink():
            raise ValueError("unsafe point cache")
        self.lock = (self.root / "lock").open("a+b")
        fcntl.flock(self.lock.fileno(), fcntl.LOCK_EX)
        self.db = sqlite3.connect(self.root / "index.sqlite3")
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("CREATE TABLE IF NOT EXISTS entries(key TEXT PRIMARY KEY,path TEXT NOT NULL,bytes INTEGER NOT NULL,kind TEXT NOT NULL,used REAL NOT NULL)")
        self.db.commit()

    def close(self):
        self.db.close()
        self.lock.close()

    def reserve(self, key, size, path, kind, protected=()):
        # Reconcile exact ledger entries only; never walk a storage root.
        for old, target in self.db.execute("SELECT key,path FROM entries WHERE kind='work'").fetchall():
            if not Path(target).exists():
                self.db.execute("DELETE FROM entries WHERE key=?", (old,))
        existing = self.db.execute("SELECT bytes FROM entries WHERE key=?", (key,)).fetchone()
        incoming = max(0, size - (existing[0] if existing else 0))
        used = self.db.execute("SELECT coalesce(sum(bytes),0) FROM entries").fetchone()[0]
        # The host's hot tier stops all writers below 25% free. Account for
        # unfinished partition writes as well as this incoming cache entry;
        # reserved work may not have reached disk yet.
        work_reserve = self.db.execute("SELECT coalesce(sum(bytes),0) FROM entries WHERE kind='work'").fetchone()[0]
        if kind == 'work':
            work_reserve += incoming
        def available(disk):
            reserve = disk.f_blocks * disk.f_frsize * .25
            return disk.f_bavail * disk.f_frsize - incoming - work_reserve >= reserve
        for old, target, count in self.db.execute("SELECT key,path,bytes FROM entries WHERE kind='source' ORDER BY used,key").fetchall():
            disk = os.statvfs(self.root)
            if used + incoming <= CACHE_BYTES and available(disk):
                break
            if old == key or old in protected:
                continue
            directory = Path(target)
            if directory.parent != self.root or directory.name != old or directory.is_symlink():
                raise ValueError("point cache eviction escaped its ledger")
            if directory.exists():
                shutil.rmtree(directory)
            self.db.execute("DELETE FROM entries WHERE key=?", (old,))
            used -= count
        disk = os.statvfs(self.root)
        if used + incoming > CACHE_BYTES or not available(disk):
            self.db.commit()
            raise PreparationYield("POINT_CACHE_CAPACITY")
        self.db.execute("INSERT INTO entries VALUES(?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET bytes=excluded.bytes,used=excluded.used",
                        (key, str(path), size, kind, time.time()))
        self.db.commit()


def metadata(pdal, descriptor, record):
    if record and record.get("native"):
        return record["native"]["pointCount"]
    result = subprocess.run([pdal, "info", "--driver", "readers.las", "--metadata", f"/proc/self/fd/{descriptor}"],
                            pass_fds=(descriptor,), capture_output=True, timeout=120, check=True)
    if len(result.stdout) > 2 * 1024 ** 2:
        raise ValueError("native source metadata exceeds its bound")
    count = json.loads(result.stdout)["metadata"]["count"]
    if not isinstance(count, int) or not 0 < count <= 50_000_000:
        raise ValueError("native source point count exceeds its bound")
    return count


def millimetres(values):
    """The nearest double to each value printed with three decimals, as parsing
    PDAL's text output gave. Most values need only the vectorised rounding; the
    few within a hair of a half millimetre take the exact decimal rounding of
    their binary value (the printf rule), so ties never differ."""
    scaled = values * 1000
    rounded = np.rint(scaled)
    ties = np.flatnonzero(np.abs(np.abs(scaled - rounded) - .5) < 1e-6)
    for index in ties:
        rounded[index] = float(format(float(values[index]), ".3f")) * 1000
    return np.rint(rounded) / 1000


def decode(pdal, descriptor, start, count, target, deadline, crop=None):
    """Decode one batch of verified native points into a cache chunk.

    PDAL's Python bindings stream numpy arrays straight from the LAS reader
    (2026-11-09). The former text pipeline formatted and re-parsed every point
    in Python, ~85% of a cell's CPU. Coordinates keep the published 3-decimal
    rounding (nearest double to the millimetre value, as parsing that text gave)
    and the original doubles for crop predicates; checks are vectorised. The
    chunk bytes are identical to the text decoder's (verified on DGT LAZ 1.4
    format 8). With ``crop`` (west, south, east, north), PDAL drops points outside
    those bounds widened by 1 m before they become arrays: ~78% of a cell's four
    tiles lies outside the cell and its halo. Callers still apply the exact crop.
    """
    import pdal as pdal_bindings
    pipeline = pdal_bindings.Pipeline(json.dumps([
        {"type": "readers.las", "filename": f"/proc/self/fd/{descriptor}", "start": start, "count": count, "threads": 1},
        *([{"type": "filters.crop", "bounds": f"([{crop[0]-1},{crop[2]+1}],[{crop[1]-1},{crop[3]+1}])"}] if crop else []),
        {"type": "filters.expression", "expression": "Withheld == 0 && Classification != 7 && Classification != 18"}]))
    digest = hashlib.sha256()
    points = 0
    temporary = target.with_suffix(".partial")
    try:
        with temporary.open("wb") as output:
            for array in pipeline.iterator(chunk_size=250_000):
                if should_yield(deadline):
                    raise PreparationYield()
                names = array.dtype.names or ()
                if any(name not in names for name in ("X", "Y", "Z", "Classification", "ReturnNumber", "NumberOfReturns")):
                    raise ValueError("PDAL omitted required point dimensions")
                if not len(array):
                    continue
                original_x, original_y = array["X"].astype("<f8"), array["Y"].astype("<f8")
                z = array["Z"].astype("<f8")
                if not (np.isfinite(original_x).all() and np.isfinite(original_y).all() and np.isfinite(z).all()):
                    raise ValueError("non-finite native point coordinates")
                dims = [array[name].astype(np.int64) for name in ("Classification", "ReturnNumber", "NumberOfReturns")]
                if any(((d < 0) | (d > bound)).any() for d, bound in zip(dims, (255, 15, 15))):
                    raise ValueError("invalid LAS classification or return dimension")
                chunk = np.empty(len(array), dtype=CACHED_POINT)
                chunk["x"], chunk["y"], chunk["z"] = (millimetres(v) for v in (original_x, original_y, z))
                chunk["classification"], chunk["return_number"], chunk["returns"] = dims
                chunk["original_x"], chunk["original_y"] = original_x, original_y
                points += len(chunk)
                if points > count:
                    raise ValueError("native decoder exceeded its input count")
                data = chunk.tobytes()
                output.write(data)
                digest.update(data)
            output.flush()
            os.fsync(output.fileno())
        temporary.replace(target)
        return {"points": points, "sha256": digest.hexdigest(), "inputCount": count}
    finally:
        temporary.unlink(missing_ok=True)


def partition_sources(preparation, source_root, acquisition_root, directory, pdal, deadline, retained=(), cache_root=None):
    w, s, e, n = preparation["cell"]["bounds"]
    h = preparation["cell"]["haloMetres"]
    selected = [a for a in preparation["source"]["assets"] if a["metricBounds"][0] < e+h and a["metricBounds"][2] > w-h and a["metricBounds"][1] < n+h and a["metricBounds"][3] > s-h]
    if not selected:
        raise ValueError("POINT_CLOUD_SOURCE_REQUIRED: no raw LAZ covers this cell")
    binding = hashlib.sha256(json.dumps({"assets": selected, "bounds": [w,s,e,n], "halo": h, "decoder": DECODER}, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    manifest = directory / "preparation-v2.json"
    state = json.loads(manifest.read_bytes()) if manifest.exists() else {"binding": binding, "counts": {}, "completed": [], "total": 0}
    if state["binding"] != binding:
        raise ValueError("preparation checkpoint belongs to different input")
    # Roll back only uncommitted appends after interruption. Known spatial keys
    # bound this recovery independently of files elsewhere on either disk.
    for x in range(math.floor((w-h)/64), math.floor((e+h)/64)+1):
        for y in range(math.floor((s-h)/64), math.floor((n+h)/64)+1):
            path = directory / f"partition-{x}-{y}.bin"
            count = state["counts"].get(f"{x},{y}", 0)
            if path.exists():
                with path.open("r+b") as output:
                    if output.seek(0, 2) < count * POINT.itemsize:
                        raise ValueError("committed point preparation was truncated")
                    output.truncate(count * POINT.itemsize)
            elif count:
                raise ValueError("committed point preparation is missing")
    cache = Cache(cache_root or directory / "decoded-sources")
    try:
        cache.reserve("work-" + hashlib.sha256(str(directory).encode()).hexdigest(), WORK_BYTES, directory, "work")
        progress(directory,'DECODING_POINTS',0,len(selected))
        for asset in selected:
            if should_yield(deadline):
                raise PreparationYield()
            key = asset.get("acquisitionObjectKey")
            if key and key != f"sha256/{asset['sha256'][:2]}/{asset['sha256']}":
                raise ValueError("raw source key differs from its checksum")
            root, relative = (acquisition_root, key) if key else (source_root, asset["fileName"])
            # Chunks hold only this cell's halo: the key binds the crop as well as the decoder.
            crop = [w-h, s-h, e+h, n+h]
            cache_key = hashlib.sha256((asset["sha256"] + DECODER + json.dumps(crop)).encode()).hexdigest()
            folder = cache.root / cache_key
            index_path = folder / "index.json"
            with open_raw(root, relative, asset, retained, [Path(acquisition_root) / "verification"]) as (descriptor, record):
                index = json.loads(index_path.read_bytes()) if index_path.exists() else {"source": asset["sha256"], "decoder": DECODER, "count": metadata(pdal, descriptor, record), "chunks": {}}
                if index["source"] != asset["sha256"] or index["decoder"] != DECODER:
                    raise ValueError("decoded cache identity mismatch")
                # Reserve the cropped share of the tile, with margin for uneven point density.
                tile = asset["metricBounds"]
                overlap = max(0, min(tile[2], crop[2]+1) - max(tile[0], crop[0]-1)) * max(0, min(tile[3], crop[3]+1) - max(tile[1], crop[1]-1))
                share = min(1.0, 1.5 * overlap / max(1.0, (tile[2]-tile[0]) * (tile[3]-tile[1])) + .02)
                cache.reserve(cache_key, int(index["count"] * share) * CACHED_POINT.itemsize + 65536, folder, "source")
                folder.mkdir(exist_ok=True, mode=0o700)
                for start in range(0, index["count"], SOURCE_BATCH):
                    progress(directory,'DECODING_POINTS',start // SOURCE_BATCH,math.ceil(index["count"] / SOURCE_BATCH))
                    chunk_key = f"{asset['sha256']}:{start}"
                    if chunk_key in state["completed"]:
                        continue
                    if should_yield(deadline):
                        raise PreparationYield()
                    target = folder / f"{start}.bin"
                    chunk = index["chunks"].get(str(start))
                    points = np.fromfile(target, dtype=CACHED_POINT) if chunk and target.exists() else None
                    if points is None or len(points) != chunk["points"] or hashlib.sha256(points.tobytes()).hexdigest() != chunk["sha256"]:
                        # Derived cache corruption must not condemn verified raw
                        # evidence or restart every previously committed batch.
                        index["chunks"][str(start)] = decode(pdal, descriptor, start, min(SOURCE_BATCH, index["count"] - start), target, deadline, crop)
                        atomic(index_path, index)
                        points = np.fromfile(target, dtype=CACHED_POINT)
                    points = points[(points["original_x"] >= w-h) & (points["original_x"] <= e+h) & (points["original_y"] >= s-h) & (points["original_y"] <= n+h)]
                    # Keep PDAL's own rounding exactly. Original XY is retained
                    # separately for crop predicates before that rounding.
                    points = points[list(POINT.names)].astype(POINT)
                    state["total"] += len(points)
                    if state["total"] > 40_000_000:
                        raise ValueError("POINT_DENSITY_BOUND: subdivide this cell before retrying")
                    keys, inverse = np.unique(np.column_stack([np.floor(points["x"]/64), np.floor(points["y"]/64)]).astype(np.int64), axis=0, return_inverse=True)
                    for i, (x, y) in enumerate(keys):
                        selected_points = points[inverse == i]
                        k = f"{x},{y}"
                        state["counts"][k] = state["counts"].get(k, 0) + len(selected_points)
                        if state["counts"][k] > 400_000:
                            raise ValueError("POINT_DENSITY_BOUND: partition exceeds its inspected memory budget")
                        with (directory / f"partition-{x}-{y}.bin").open("ab") as output:
                            selected_points.tofile(output)
                            output.flush()
                            os.fsync(output.fileno())
                    state["completed"].append(chunk_key)
                    atomic(manifest, state)
        return {tuple(int(v) for v in k.split(",")): value for k, value in state["counts"].items()}, selected
    finally:
        cache.close()
