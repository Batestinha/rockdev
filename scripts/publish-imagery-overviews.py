#!/usr/bin/env python3
"""Bounded background downsampling of immutable display PMTiles; no TIFF reads."""
import argparse
import gzip
import hashlib
import io
import json
import math
import os
from pathlib import Path
import resource
import sqlite3
import tempfile
import time
from types import SimpleNamespace

from PIL import Image
from pmtiles.reader import Reader
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer
import pmtiles.tile as pmtiles_tile
import pmtiles.writer as pmtiles_writer

# The production-pinned PMTiles 3.7 uses gzip's pre-Python-3.14 wall-clock
# default. Bind only these modules' compression adapters, not global gzip.
deterministic_gzip = SimpleNamespace(compress=lambda data: gzip.compress(data, mtime=0), decompress=gzip.decompress)
pmtiles_tile.gzip = deterministic_gzip
pmtiles_writer.gzip = deterministic_gzip

DERIVATION = "PUBLISHED_RGB_OVERVIEW_V1"
MAX_BYTES = 512 * 1024**2
MAX_TILES = 5000


def checksum(path):
    result = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024**2), b""):
            result.update(chunk)
    return result.hexdigest()


def artifact_path(root, artifact):
    key = f"discovery/artifacts/sha256/{artifact['sha256'][:2]}/{artifact['sha256']}"
    path = root / key
    if artifact["key"] != key or path.resolve() != path or not path.is_file():
        raise ValueError("Overview input escaped retained display storage")
    if artifact["mediaType"] != "application/vnd.pmtiles" or not 0 < path.stat().st_size <= MAX_BYTES:
        raise ValueError("Overview input must be a bounded display archive")
    if path.stat().st_size != artifact["byteSize"] or checksum(path) != artifact["sha256"]:
        raise ValueError("Overview input changed")
    return path


def admit(root, directory, started):
    disk = os.statvfs(root)
    if disk.f_bavail * disk.f_frsize < max(30 * 1024**3, disk.f_blocks * disk.f_frsize * .2) + MAX_BYTES:
        raise ValueError("Overview reached the retained-data free-space reserve")
    if sum(p.stat().st_size for p in directory.iterdir() if p.is_file()) > MAX_BYTES:
        raise ValueError("Overview scratch exceeded 512 MiB")
    if time.monotonic() - started > 840:
        raise ValueError("Overview exceeded its background time budget")


def png(image):
    output = io.BytesIO()
    image.save(output, format="PNG", compress_level=6)
    return output.getvalue()


def rgba(data):
    if not 0 < len(data) <= 2 * 1024**2:
        raise ValueError("Overview input tile exceeded its bound")
    with Image.open(io.BytesIO(data)) as image:
        if image.format != "PNG" or image.size != (256, 256):
            raise ValueError("Overview input requires 256-pixel PNGs")
        return image.convert("RGBA")


def reduce_children(children):
    image = Image.new("RGBA", (256, 256))
    for x, y, data in children:
        # Premultiplied alpha prevents black/coloured nodata fringes. Never
        # promote a translucent coastline to opaque coverage.
        child = rgba(data).convert("RGBa").resize((128, 128), Image.Resampling.BOX).convert("RGBA")
        image.paste(child, (x * 128, y * 128))
    return png(image)


def tile_range(header, zoom):
    west, south, east, north = [header[k] / 1e7 for k in ("min_lon_e7", "min_lat_e7", "max_lon_e7", "max_lat_e7")]
    if not (-180 <= west < east <= 180 and -85.051129 <= south < north <= 85.051129):
        raise ValueError("Invalid overview bounds")
    scale = 2**zoom
    column = lambda lon: max(0, min(scale - 1, math.floor((lon + 180) / 360 * scale)))
    row = lambda lat: max(0, min(scale - 1, math.floor((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * scale)))
    x0, x1, y0, y1 = column(west), column(east), row(north), row(south)
    if (x1 - x0 + 1) * (y1 - y0 + 1) > 256:
        raise ValueError("Published cell exceeds the overview read budget")
    return x0, x1, y0, y1


def retain(root, path):
    if not 0 < path.stat().st_size <= MAX_BYTES:
        raise ValueError("Overview output exceeded its bound")
    digest = checksum(path)
    key = f"discovery/artifacts/sha256/{digest[:2]}/{digest}"
    target = root / key
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.parent.resolve() != target.parent:
        raise ValueError("Overview storage is a symlink")
    try:
        os.link(path, target)
    except FileExistsError:
        if target.is_symlink() or checksum(target) != digest:
            raise ValueError("Overview artifact collision")
    os.chmod(target, 0o640)
    return {"key": key, "sha256": digest, "byteSize": target.stat().st_size, "mediaType": "application/vnd.pmtiles"}


def publish(payload, root, directory, image_digest):
    started = time.monotonic()
    previous_tempdir = tempfile.tempdir
    if payload["derivation"] != DERIVATION or not 1 <= payload["minimumSourceZoom"] <= payload["maximumSourceZoom"] <= 19:
        raise ValueError("Invalid display overview work")
    source_path = artifact_path(root, payload["input"])
    # Retry files live solely in this issued work/image directory. Retained
    # artifacts are immutable; scratch deletion remains receipt-authorized.
    expected = ("overview-tiles.sqlite", "overview-tiles.sqlite-journal", "overview.pmtiles.partial", "overview.pmtiles")
    for name in expected:
        path = directory / name
        if path.is_symlink():
            raise ValueError("Overview scratch is a symlink")
        if path.exists():
            path.unlink()
    admit(root, directory, started)
    database = sqlite3.connect(directory / "overview-tiles.sqlite")
    database.execute("CREATE TABLE tiles(z INTEGER,x INTEGER,y INTEGER,id INTEGER PRIMARY KEY,data BLOB,UNIQUE(z,x,y))")
    try:
        with source_path.open("rb") as stream:
            def get_bytes(offset, size):
                if not 0 <= offset < payload["input"]["byteSize"] or not 0 < size <= 8 * 1024**2 or offset + size > payload["input"]["byteSize"]:
                    raise ValueError("Overview archive range exceeded its bound")
                stream.seek(offset)
                data = stream.read(size)
                if len(data) != size:
                    raise ValueError("Incomplete overview input")
                return data
            reader = Reader(get_bytes)
            header = reader.header()
            if header["tile_type"] != TileType.PNG or header["tile_compression"] != Compression.NONE or header["min_zoom"] != payload["minimumSourceZoom"] or header["max_zoom"] != payload["maximumSourceZoom"]:
                raise ValueError("Overview input header differs from publication")
            if not 0 < header["addressed_tiles_count"] <= MAX_TILES or header["metadata_length"] > 65536:
                raise ValueError("Overview input archive exceeded its bound")
            z = payload["minimumSourceZoom"]
            x0, x1, y0, y1 = tile_range(header, z)
            for y in range(y0, y1 + 1):
                for x in range(x0, x1 + 1):
                    data = reader.get(z, x, y)
                    if data is not None:
                        rgba(data)
                        database.execute("INSERT INTO tiles VALUES(?,?,?,?,?)", (z, x, y, zxy_to_tileid(z, x, y), data))
            if database.execute("SELECT count(*) FROM tiles").fetchone()[0] == 0:
                raise ValueError("Published image contains no tiles at its minimum zoom")
        for z in range(payload["minimumSourceZoom"] - 1, -1, -1):
            admit(root, directory, started)
            parents = database.execute("SELECT DISTINCT x/2,y/2 FROM tiles WHERE z=?", (z + 1,)).fetchall()
            for x, y in parents:
                children = database.execute("SELECT x%2,y%2,data FROM tiles WHERE z=? AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?", (z + 1, x * 2, x * 2 + 1, y * 2, y * 2 + 1))
                data = reduce_children(children)
                database.execute("INSERT INTO tiles VALUES(?,?,?,?,?)", (z, x, y, zxy_to_tileid(z, x, y), data))
            database.commit()
        count = database.execute("SELECT count(*) FROM tiles WHERE z<?", (payload["minimumSourceZoom"],)).fetchone()[0]
        if not 0 < count <= MAX_TILES:
            raise ValueError("Overview tile count exceeded its bound")
        target = directory / "overview.pmtiles"
        temporary = directory / "overview.pmtiles.partial"
        # PMTiles also stages an unlinked tile stream. Keep it in this job's
        # accounted filesystem, not the worker's generic /tmp.
        tempfile.tempdir = str(directory)
        with temporary.open("xb") as output:
            writer = Writer(output)
            for identifier, data in database.execute("SELECT id,data FROM tiles WHERE z<? ORDER BY id", (payload["minimumSourceZoom"],)):
                writer.write_tile(identifier, data)
            output_header = {k: header[k] for k in ("min_lon_e7", "min_lat_e7", "max_lon_e7", "max_lat_e7", "center_lon_e7", "center_lat_e7")}
            output_header.update(tile_type=TileType.PNG, tile_compression=Compression.NONE, center_zoom=min(12, payload["minimumSourceZoom"] - 1))
            writer.finalize(output_header, {"name": "IMAGERY", "derivation": DERIVATION, "input": payload, "encoding": "DISPLAY_RGBA"})
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, target)
        admit(root, directory, started)
        return {"schemaVersion": 1, "contract": "topomare.rockdev.imagery-overview.v1", "status": "COMPLETED", "input": payload,
                "display": retain(root, target), "minimumZoom": 0, "maximumZoom": payload["minimumSourceZoom"] - 1, "tileCount": count,
                "imageDigest": image_digest, "resources": {"cpuThreads": 1, "peakRssMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024,
                "wallSeconds": time.monotonic() - started}}
    finally:
        database.close()
        tempfile.tempdir = previous_tempdir


def main():
    parser = argparse.ArgumentParser()
    for name in ("input", "output", "root", "image-digest"):
        parser.add_argument("--" + name, required=True)
    args = parser.parse_args()
    input_path, output_path, root = Path(args.input), Path(args.output), Path(args.root).resolve()
    directory = output_path.parent
    if directory.resolve() != directory or directory != input_path.parent or not directory.is_relative_to(root / "discovery/jobs"):
        raise ValueError("Overview must run in its issued scratch directory")
    if input_path.stat().st_size > 65536:
        raise ValueError("Overview work exceeded its bound")
    receipt = publish(json.loads(input_path.read_text()), root, directory, args.image_digest)
    temporary = output_path.with_suffix(".partial")
    if temporary.is_symlink() or output_path.is_symlink():
        raise ValueError("Overview receipt is a symlink")
    if temporary.exists():
        temporary.unlink()
    with temporary.open("x") as out:
        json.dump(receipt, out)
        out.flush()
        os.fsync(out.fileno())
    os.replace(temporary, output_path)


if __name__ == "__main__":
    main()
