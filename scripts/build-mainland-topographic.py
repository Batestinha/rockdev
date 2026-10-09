#!/usr/bin/env python3
"""Reviewed mainland-only DISPLAY terrain and contours. Never analytical data.

Run in the pinned geospatial build image through topomare-guarded-build. The
request accounts for existing/rollback basemap artifacts explicitly; no bulk
directory traversal or deletion is permitted. Outputs stay unreferenced until
their receipt, storage and browser checks have passed.
"""
from __future__ import annotations
import argparse
import hashlib
import io
import json
import math
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import subprocess
import tempfile
import time

GIB = 1024 ** 3
HARD_BUDGET = 100 * 1000 ** 3
SOURCE_SHA256 = "c33bf1071e88aa91094ad0aa796503e88179adfd13fb951bed63be9c16cb848b"
SOURCE_BYTES = 3722518665
EXTENT = (-9.6, 36.9, -6.1, 42.2)
ZOOM = 14
ALGORITHM = "DGT_MDT10_MAINLAND_DISPLAY_V1"
QUALITY_POLICY = {"minimumHeightMetres": -200, "maximumHeightMetres": 2500, "haloPixels": 5,
                  "maximumMaskedPixels": 100000, "maximumMaskedPartsPerMillion": 100}
OWNED_NAMES = ("source.cog.tif", "display.tif", "source-quality.json", "terrain.sqlite", "terrain.sqlite-journal", "contours.gpkg",
               "contours.gpkg-wal", "contours.gpkg-shm", "contours.geojsonseq", "contours.mbtiles",
               "terrain.pmtiles", "contours.pmtiles", "receipt.json", "request.binding.json",
               "gdal_translate.log", "gdal_contour.log", "tippecanoe.log", "pmtiles.log")
PHASE_NAMES = ("source.cog.tif", "display.tif", "source-quality.json", "terrain.pmtiles", "contours.gpkg", "contours.geojsonseq", "contours.mbtiles", "contours.pmtiles")
OWNED_NAMES += tuple(name + suffix for name in PHASE_NAMES for suffix in (".partial", ".complete.json"))
OWNED_NAMES += tuple(name + suffix for name in ("contours.gpkg.partial", "contours.mbtiles", "contours.mbtiles.partial")
                     for suffix in ("-journal", "-wal", "-shm"))

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)

def digest_file(path: Path, maximum: int):
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode) or not 0 < before.st_size <= maximum:
            raise ValueError("unbounded or nonregular input")
        digest = hashlib.sha256()
        while data := os.read(descriptor, 8 * 1024 ** 2):
            digest.update(data)
        after = os.fstat(descriptor)
        if (before.st_ino, before.st_dev, before.st_size, before.st_mtime_ns) != (after.st_ino, after.st_dev, after.st_size, after.st_mtime_ns):
            raise ValueError("input changed while hashing")
        return {"sha256": digest.hexdigest(), "byteSize": before.st_size}
    finally:
        os.close(descriptor)

def validate_request(value):
    keys = {"schemaVersion", "contract", "source", "outputRoot", "builderImageDigest", "builderScriptSha256", "retainedArtifacts", "expectedPeakGrowthBytes", "leaseDirectory"}
    if not isinstance(value, dict) or set(value) != keys or value["schemaVersion"] != 1 or value["contract"] != "topomare.rockdev.mainland-topographic-build.v1":
        raise ValueError("invalid topographic build contract")
    source = value["source"]
    if not isinstance(source, dict) or set(source) != {"path", "sha256", "byteSize"} or source["sha256"] != SOURCE_SHA256 or source["byteSize"] != SOURCE_BYTES:
        raise ValueError("source differs from reviewed MDT10m2024")
    for name in (source["path"], value["outputRoot"], value["leaseDirectory"]):
        if not isinstance(name, str) or not Path(name).is_absolute() or str(Path(name).resolve()) != name or name == "/":
            raise ValueError("paths must be absolute, normalized and non-symlink")
    if Path(source["path"]).is_relative_to(value["outputRoot"]):
        raise ValueError("source must be separate from task-owned staging")
    digest = value["builderImageDigest"]
    if not isinstance(digest, str) or not digest.startswith("sha256:") or len(digest) != 71 or any(c not in "0123456789abcdef" for c in digest[7:]):
        raise ValueError("pin the builder image digest")
    implementation = value["builderScriptSha256"]
    if not isinstance(implementation, str) or len(implementation) != 64 or any(c not in "0123456789abcdef" for c in implementation):
        raise ValueError("pin the display builder implementation")
    if type(value["expectedPeakGrowthBytes"]) is not int or not 1 * GIB <= value["expectedPeakGrowthBytes"] <= 32 * GIB:
        raise ValueError("peak growth must be bounded at 32 GiB")
    artifacts = value["retainedArtifacts"]
    if not isinstance(artifacts, list) or not 1 <= len(artifacts) <= 256:
        raise ValueError("explicit source/current/rollback inventory required")
    names = set()
    for item in artifacts:
        if not isinstance(item, dict) or set(item) != {"identity", "byteSize", "owner", "reason"} or not all(isinstance(item[k], str) and 0 < len(item[k]) <= 1024 for k in ("identity", "owner", "reason")):
            raise ValueError("invalid retained artifact identity")
        if item["identity"] in names or type(item["byteSize"]) is not int or item["byteSize"] < 1:
            raise ValueError("duplicate or invalid retained artifact")
        names.add(item["identity"])
    if not any(item["identity"] == source["path"] and item["byteSize"] == SOURCE_BYTES for item in artifacts):
        raise ValueError("source TIFF must count against retained basemap storage")
    return value

def capacity_check(total, free, retained, owned, remaining, leases):
    if any(type(n) is not int or n < 0 for n in (total, free, retained, owned, remaining, leases)):
        raise ValueError("invalid storage accounting")
    if retained + owned + remaining > HARD_BUDGET:
        raise RuntimeError("100 GB retained basemap ceiling exceeded")
    floor = max(30 * GIB, math.ceil(total * .2))
    if free - remaining - leases < floor:
        raise RuntimeError("storage reserve or active leases prevent this build")
    return {"retainedBytes": retained + owned, "projectedPeakBytes": retained + owned + remaining,
            "reserveBytes": floor, "otherLeaseBytes": leases, "freeBytes": free}

def lease_bytes(directory: Path):
    result = 0
    for index, path in enumerate(directory.iterdir()):
        if index >= 512:
            raise RuntimeError("storage lease directory exceeds inspection bound")
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_size > 65536 or path.suffix != ".json":
            raise RuntimeError("unrecognized storage lease; operator review required")
        value = json.loads(path.read_text())
        growth = value.get("expectedGrowthGiB")
        if not isinstance(growth, (int, float)) or not math.isfinite(growth) or not 0 <= growth <= 1024:
            raise RuntimeError("unrecognized active lease accounting")
        result += math.ceil(growth * GIB)
    return result

def storage_check(request, remaining=None):
    root = Path(request["outputRoot"])
    owned = 0
    for name in OWNED_NAMES:
        path = root / name
        if not path.exists():
            continue
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode):
            raise RuntimeError("task resource is not a regular file")
        owned += info.st_size
    disk = shutil.disk_usage(root)
    # Counting our outer guarded-build lease again is deliberately conservative.
    return capacity_check(disk.total, disk.free, sum(a["byteSize"] for a in request["retainedArtifacts"]), owned,
                          request["expectedPeakGrowthBytes"] if remaining is None else remaining,
                          lease_bytes(Path(request["leaseDirectory"])))

def contour_minimum_zoom(height):
    if not isinstance(height, (int, float)) or not math.isfinite(height):
        raise ValueError("invalid contour elevation")
    rounded = round(height)
    if not math.isfinite(height) or abs(height - rounded) > .001 or rounded % 10:
        raise ValueError("contour is not on the reviewed 10 m interval")
    return 8 if rounded % 100 == 0 else 11 if rounded % 50 == 0 else 13

def terrain_grid(bounds, zoom):
    """An integer XYZ-aligned VRT, including complete boundary tiles.

    Reading a fractional/out-of-bounds window on GDAL's default VRT silently
    clips that window before resizing. That stretches coastal/boundary tiles.
    Here every requested window is exactly 256 in-bounds pixels.
    """
    west, south, east, north = bounds
    scale = 2 ** zoom
    row = lambda lat: max(0, min(scale, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * scale))
    x0, x1 = math.floor((west + 180) / 360 * scale), math.ceil((east + 180) / 360 * scale) - 1
    y0, y1 = math.floor(row(north)), math.ceil(row(south)) - 1
    span = 2 * math.pi * 6378137
    resolution = span / scale / 256
    return {"x0": x0, "x1": x1, "y0": y0, "y1": y1,
            "width": (x1 - x0 + 1) * 256, "height": (y1 - y0 + 1) * 256,
            "transform": (resolution, 0, -span / 2 + x0 * 256 * resolution,
                          0, -resolution, span / 2 - y0 * 256 * resolution)}

def phase_ready(root, name):
    """Reuse only atomically published, digest-bound phases, never partial files."""
    if name not in PHASE_NAMES:
        raise ValueError("unknown build phase")
    target, receipt = root / name, root / (name + ".complete.json")
    if not receipt.exists():
        if target.exists() or (root / (name + ".partial")).exists():
            raise RuntimeError(f"Incomplete task-owned phase requires explicit recovery: {name}")
        return False
    if receipt.is_symlink() or receipt.stat().st_size > 4096:
        raise ValueError("invalid phase receipt")
    if json.loads(receipt.read_text()) != digest_file(target, HARD_BUDGET):
        raise ValueError("completed phase digest changed")
    return True

def finish_phase(root, name):
    partial, target = root / (name + ".partial"), root / name
    if name not in PHASE_NAMES or target.exists() or target.is_symlink():
        raise ValueError("phase output already exists")
    binding = digest_file(partial, HARD_BUDGET)
    # A crash between these operations fails closed instead of trusting a
    # possibly incomplete output on the next run. Recovery names are explicit.
    partial.rename(target)
    with (root / (name + ".complete.json")).open("x") as stream:
        stream.write(canonical(binding)); stream.flush(); os.fsync(stream.fileno())

def encode_terrain(values):
    import numpy as np
    from PIL import Image
    valid = np.isfinite(values)
    if valid.any() and (values[valid].min() < -200 or values[valid].max() > 2500):
        raise ValueError("unexpected mainland terrain height")
    packed = np.rint((np.where(valid, values, 0) + 32768) * 256).astype("uint32")
    # Ocean/nodata has sea-level RGB, never a -9999 m abyss. Alpha retains its
    # display-only validity for parent generation and coastline checks.
    rgba = np.stack([(packed >> 16) & 255, (packed >> 8) & 255, packed & 255, valid * 255], axis=-1).astype("uint8")
    out = io.BytesIO()
    Image.fromarray(rgba).save(out, format="PNG", compress_level=6)
    return out.getvalue()

def sanitize_display_window(values, nodata=-9999):
    """Mask gross source outliers and a 50 m native interpolation halo.

    Never clamp or invent elevations. Original nodata is not an outlier seed,
    so coastlines are not eroded. Callers read a halo outside their write window
    to make the result independent of processing-block boundaries.
    """
    import numpy as np
    valid = values != nodata
    outliers = valid & (~np.isfinite(values) | (values < QUALITY_POLICY["minimumHeightMetres"]) |
                        (values > QUALITY_POLICY["maximumHeightMetres"]))
    radius = QUALITY_POLICY["haloPixels"]
    expanded = outliers.copy()
    if outliers.any():
        padded = np.pad(outliers, radius, constant_values=False)
        for row in range(radius * 2 + 1):
            for column in range(radius * 2 + 1):
                expanded |= padded[row:row + values.shape[0], column:column + values.shape[1]]
    masked = expanded & valid
    result = values.copy()
    result[masked] = nodata
    return result, outliers, masked

def validate_source_quality(value):
    keys = {"policy", "sourcePixels", "validSourcePixels", "outlierPixels", "maskedPixels"}
    if not isinstance(value, dict) or set(value) != keys or value["policy"] != QUALITY_POLICY:
        raise ValueError("source quality policy changed")
    for name in keys - {"policy"}:
        if type(value[name]) is not int or value[name] < 0:
            raise ValueError("invalid source quality accounting")
    if not 0 < value["validSourcePixels"] <= value["sourcePixels"] or not 0 <= value["outlierPixels"] <= value["maskedPixels"] <= value["validSourcePixels"]:
        raise ValueError("invalid source quality counts")
    if value["maskedPixels"] > QUALITY_POLICY["maximumMaskedPixels"] or value["maskedPixels"] * 1000000 > value["validSourcePixels"] * QUALITY_POLICY["maximumMaskedPartsPerMillion"]:
        raise ValueError("source quality mask exceeds display-only admission limit")
    return value

def prepare_display_source(request, cog, root):
    import numpy as np
    import rasterio
    from rasterio.windows import Window
    target = root / "display.tif"
    if phase_ready(root, target.name):
        if not phase_ready(root, "source-quality.json"):
            raise RuntimeError("display source lacks its completed quality receipt")
        return target, validate_source_quality(json.loads((root / "source-quality.json").read_text()))
    if (root / "source-quality.json").exists():
        raise RuntimeError("source quality receipt exists without completed display source")
    quality = {"policy": QUALITY_POLICY, "sourcePixels": 0, "validSourcePixels": 0, "outlierPixels": 0, "maskedPixels": 0}
    with rasterio.Env(GDAL_CACHEMAX=128 * 1024 ** 2), rasterio.open(cog) as source:
        quality["sourcePixels"] = source.width * source.height
        profile = {**source.profile, "driver": "GTiff", "compress": "DEFLATE", "predictor": 3,
                   "tiled": True, "blockxsize": 512, "blockysize": 512, "BIGTIFF": "IF_SAFER", "NUM_THREADS": "1"}
        with rasterio.open(str(target) + ".partial", "w", **profile) as destination:
            for number, (_, window) in enumerate(source.block_windows(1)):
                radius = QUALITY_POLICY["haloPixels"]
                left, top = max(0, int(window.col_off) - radius), max(0, int(window.row_off) - radius)
                right, bottom = min(source.width, int(window.col_off + window.width) + radius), min(source.height, int(window.row_off + window.height) + radius)
                values = source.read(1, window=Window(left, top, right - left, bottom - top))
                clean, outliers, masked = sanitize_display_window(values)
                row, column = int(window.row_off) - top, int(window.col_off) - left
                core = np.s_[row:row + int(window.height), column:column + int(window.width)]
                quality["validSourcePixels"] += int(np.count_nonzero(values[core] != source.nodata))
                quality["outlierPixels"] += int(np.count_nonzero(outliers[core]))
                quality["maskedPixels"] += int(np.count_nonzero(masked[core]))
                if quality["maskedPixels"] > QUALITY_POLICY["maximumMaskedPixels"]:
                    raise ValueError("source quality mask exceeds display-only admission limit")
                destination.write(clean[core], 1, window=window)
                if number % 128 == 0:
                    storage_check(request)
                    print(canonical({"phase": "source-quality", "blocks": number, "outlierPixels": quality["outlierPixels"], "maskedPixels": quality["maskedPixels"]}), flush=True)
    validate_source_quality(quality)
    finish_phase(root, target.name)
    with (root / "source-quality.json.partial").open("x") as stream:
        stream.write(canonical(quality)); stream.flush(); os.fsync(stream.fileno())
    finish_phase(root, "source-quality.json")
    return target, quality

def parent_terrain(children):
    import numpy as np
    from PIL import Image
    canvas = np.full((512, 512), np.nan, dtype="float32")
    for (column, row), payload in children.items():
        rgba = np.asarray(Image.open(io.BytesIO(payload)).convert("RGBA"), dtype="float32")
        heights = rgba[..., 0] * 256 + rgba[..., 1] + rgba[..., 2] / 256 - 32768
        heights[rgba[..., 3] == 0] = np.nan
        canvas[row * 256:(row + 1) * 256, column * 256:(column + 1) * 256] = heights
    blocks = canvas.reshape(256, 2, 256, 2).transpose(0, 2, 1, 3)
    valid = np.isfinite(blocks)
    count = valid.sum(axis=(2, 3))
    values = np.divide(np.where(valid, blocks, 0).sum(axis=(2, 3)), count,
                       out=np.full((256, 256), np.nan, dtype="float32"), where=count > 0)
    return encode_terrain(values)

def contour_tile_command(root):
    # Pinned Tippecanoe 2.79 does NOT read TMPDIR. Its explicit -t option
    # keeps sorting scratch on the admitted disk instead of the 64 MiB /tmp.
    return ("tippecanoe", "--minimum-zoom=8", "--maximum-zoom=14", "--layer=contours",
            "--temporary-directory", str(root), "--no-progress-indicator",
            "--output", str(root / "contours.mbtiles.partial"), str(root / "contours.geojsonseq"))

def run(request, *args):
    storage_check(request)
    if args[0] not in ("gdal_translate", "gdal_contour", "tippecanoe", "pmtiles"):
        raise ValueError("unknown display build tool")
    log_path = Path(request["outputRoot"]) / (args[0] + ".log")
    log = log_path.open("xb")
    process = subprocess.Popen(args, start_new_session=True, stdout=log, stderr=subprocess.STDOUT,
        env={**os.environ, "TMPDIR": request["outputRoot"], "GDAL_CACHEMAX": "128", "GDAL_NUM_THREADS": "1", "OMP_NUM_THREADS": "1", "OPENBLAS_NUM_THREADS": "1", "TIPPECANOE_MAX_THREADS": "2"})
    try:
        while process.poll() is None:
            storage_check(request)
            if log_path.stat().st_size > 64 * 1024 ** 2:
                raise RuntimeError("build tool log exceeds its bound")
            time.sleep(1)
        print(canonical({"phase": args[0], "exitCode": process.returncode, "log": str(log_path)}), flush=True)
        if process.returncode:
            raise subprocess.CalledProcessError(process.returncode, args)
        storage_check(request)
    finally:
        if process.poll() is None:
            # Only this command's new process group belongs to the build.
            import signal
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL); process.wait()
        log.flush(); os.fsync(log.fileno()); log.close()

def build(request):
    import mercantile
    import numpy as np
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.vrt import WarpedVRT
    from rasterio.windows import Window
    from affine import Affine
    from pmtiles.writer import Writer
    from pmtiles.tile import Compression, TileType, zxy_to_tileid
    from osgeo import ogr
    root = Path(request["outputRoot"])
    if root.is_symlink() or not root.is_dir() or root.stat().st_mode & 0o077:
        raise ValueError("use an existing owner-private task output directory")
    # The writer stages an unlinked tile stream. Keep it on the admitted
    # staging filesystem; expected peak includes both SQLite and that stream.
    tempfile.tempdir = str(root)
    binding = root / "request.binding.json"
    if binding.exists() and binding.read_text() != canonical(request):
        raise ValueError("resumable staging binds different work")
    if not binding.exists():
        with binding.open("x") as stream:
            stream.write(canonical(request)); stream.flush(); os.fsync(stream.fileno())
    if (root / "receipt.json").exists():
        raise ValueError("completed immutable build already exists")
    storage_check(request)
    if digest_file(Path(__file__).resolve(), 262144)["sha256"] != request["builderScriptSha256"]:
        raise ValueError("display builder implementation differs from reviewed request")
    source = request["source"]
    if digest_file(Path(source["path"]), SOURCE_BYTES) != {"sha256": SOURCE_SHA256, "byteSize": SOURCE_BYTES}:
        raise ValueError("source digest differs from reviewed TIFF")
    with rasterio.open(source["path"]) as dataset:
        if dataset.crs.to_epsg() != 3763 or dataset.count != 1 or dataset.res != (10.0, 10.0) or dataset.dtypes != ("float32",) or dataset.nodata != -9999:
            raise ValueError("source CRS, sampling or nodata differs from source review")
    cog = root / "source.cog.tif"
    if not phase_ready(root, cog.name):
        run(request, "gdal_translate", "-of", "COG", "-co", "COMPRESS=DEFLATE", "-co", "PREDICTOR=FLOATING_POINT", "-co", "BLOCKSIZE=512", "-co", "NUM_THREADS=1", source["path"], str(cog) + ".partial")
        finish_phase(root, cog.name)
    display_source, source_quality = prepare_display_source(request, cog, root)
    database = sqlite3.connect(root / "terrain.sqlite")
    try:
        database.execute("PRAGMA journal_mode=DELETE")
        database.execute("CREATE TABLE IF NOT EXISTS tiles(id INTEGER PRIMARY KEY,z INTEGER,x INTEGER,y INTEGER,data BLOB NOT NULL)")
        database.execute("CREATE UNIQUE INDEX IF NOT EXISTS tiles_xyz ON tiles(z,x,y)")
        if not phase_ready(root, "terrain.pmtiles"):
            existing = {row[0] for row in database.execute("SELECT id FROM tiles")}
            grid = terrain_grid(EXTENT, ZOOM)
            with rasterio.Env(GDAL_CACHEMAX=128 * 1024 ** 2), rasterio.open(display_source) as native:
                with WarpedVRT(native, crs="EPSG:3857", resampling=Resampling.bilinear, nodata=-9999, warp_mem_limit=64,
                               transform=Affine(*grid["transform"]), width=grid["width"], height=grid["height"]) as vrt:
                    for number, tile in enumerate(mercantile.tiles(*EXTENT, ZOOM)):
                        identifier = zxy_to_tileid(tile.z, tile.x, tile.y)
                        if identifier in existing:
                            continue
                        window = Window((tile.x - grid["x0"]) * 256, (tile.y - grid["y0"]) * 256, 256, 256)
                        values = vrt.read(1, window=window, masked=True).filled(np.nan)
                        if values.shape != (256, 256):
                            raise RuntimeError("boundary tile is not aligned to the global terrain grid")
                        if np.isfinite(values).any():
                            database.execute("INSERT INTO tiles VALUES(?,?,?,?,?)", (identifier, tile.z, tile.x, tile.y, encode_terrain(values)))
                        if number % 128 == 0:
                            database.commit()
                            storage_check(request)
                            print(canonical({"phase": "terrain", "zoom": ZOOM, "visited": number}), flush=True)
            database.commit()
            for zoom in range(ZOOM - 1, -1, -1):
                parents = database.execute("SELECT DISTINCT x/2,y/2 FROM tiles WHERE z=?", (zoom + 1,)).fetchall()
                for number, (x, y) in enumerate(parents):
                    identifier = zxy_to_tileid(zoom, x, y)
                    if identifier in existing:
                        continue
                    children = {(cx % 2, cy % 2): payload for cx, cy, payload in database.execute(
                        "SELECT x,y,data FROM tiles WHERE z=? AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?",
                        (zoom + 1, x * 2, x * 2 + 1, y * 2, y * 2 + 1))}
                    database.execute("INSERT INTO tiles VALUES(?,?,?,?,?)", (identifier, zoom, x, y, parent_terrain(children)))
                    if number % 128 == 0:
                        database.commit()
                        storage_check(request)
                database.commit()
            target = root / "terrain.pmtiles"
            if not phase_ready(root, target.name):
              with (root / (target.name + ".partial")).open("xb") as output:
                writer = Writer(output)
                for identifier, payload in database.execute("SELECT id,data FROM tiles ORDER BY id"):
                    writer.write_tile(identifier, payload)
                writer.finalize({"tile_type": TileType.PNG, "tile_compression": Compression.NONE,
                    "min_lon_e7": round(EXTENT[0] * 1e7), "min_lat_e7": round(EXTENT[1] * 1e7), "max_lon_e7": round(EXTENT[2] * 1e7), "max_lat_e7": round(EXTENT[3] * 1e7),
                    "center_zoom": 7, "center_lon_e7": -78500000, "center_lat_e7": 395500000},
                    {"name": "DGT mainland 10 m display terrain", "encoding": "terrarium", "format": "png", "terrain_purpose": "VISUALIZATION", "algorithm": ALGORITHM,
                     "source_sha256": SOURCE_SHA256, "native_resolution_metres": 10, "attribution": "Direção-Geral do Território · MDT10m2024 · CC BY 4.0"})
                output.flush(); os.fsync(output.fileno())
              finish_phase(root, target.name)
        tile_count = database.execute("SELECT count(*) FROM tiles").fetchone()[0]
    finally:
        database.close()
    storage_check(request)
    vector = root / "contours.gpkg"
    if not phase_ready(root, vector.name):
        run(request, "gdal_contour", "-f", "GPKG", "-a", "elevation", "-i", "10", "-snodata", "-9999", str(display_source), str(vector) + ".partial")
        finish_phase(root, vector.name)
    data = ogr.Open(str(vector), 0)
    if data is None:
        raise RuntimeError("cannot read derived contours")
    from osgeo import osr
    destination = osr.SpatialReference(); destination.ImportFromEPSG(4326); destination.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    layer = data.GetLayer(0); origin = layer.GetSpatialRef(); origin.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    transform = osr.CoordinateTransformation(origin, destination)
    count = 0
    ready = phase_ready(root, "contours.geojsonseq")
    count = layer.GetFeatureCount()
    if not ready:
      count = 0
      with (root / "contours.geojsonseq.partial").open("x") as output:
        for feature in layer:
            height = feature.GetField("elevation")
            minimum = contour_minimum_zoom(height)
            geometry = feature.GetGeometryRef().Simplify(3)
            geometry.Transform(transform)
            value = {"type": "Feature", "properties": {"elevation": height, "interval": 100 if minimum == 8 else 50 if minimum == 11 else 10},
                     "geometry": json.loads(geometry.ExportToJson()), "tippecanoe": {"minzoom": minimum, "maxzoom": ZOOM}}
            output.write(canonical(value) + "\n"); count += 1
            if count % 10000 == 0:
                output.flush(); storage_check(request)
      finish_phase(root, "contours.geojsonseq")
    data = None
    # No density/fraction-dropping options: overfull tiles fail. Ordinary
    # geometric simplification still removes subpixel line fragments.
    if not phase_ready(root, "contours.mbtiles"):
        run(request, *contour_tile_command(root))
        finish_phase(root, "contours.mbtiles")
    if not phase_ready(root, "contours.pmtiles"):
        run(request, "pmtiles", "convert", str(root / "contours.mbtiles"), str(root / "contours.pmtiles.partial"))
        finish_phase(root, "contours.pmtiles")
    outputs = [{"fileName": name, **digest_file(root / name, HARD_BUDGET)} for name in ("terrain.pmtiles", "contours.pmtiles")]
    receipt = {"schemaVersion": 1, "contract": "topomare.rockdev.mainland-topographic-receipt.v1", "algorithm": ALGORITHM,
               "builderImageDigest": request["builderImageDigest"], "builderScriptSha256": request["builderScriptSha256"],
               "source": source, "sourceQuality": source_quality, "coverage": EXTENT, "terrainZooms": [0, ZOOM],
               "contourIntervals": [{"minimumZoom": 8, "metres": 100}, {"minimumZoom": 11, "metres": 50}, {"minimumZoom": 13, "metres": 10}],
               "terrainPurpose": "VISUALIZATION", "terrainTileCount": tile_count, "contourFeatureCount": count, "outputs": outputs,
               "storage": storage_check(request, 0), "taskOwnedResources": [str(root / name) for name in OWNED_NAMES]}
    receipt["receiptSha256"] = hashlib.sha256(canonical(receipt).encode()).hexdigest()
    with (root / "receipt.json").open("x") as stream:
        stream.write(canonical(receipt) + "\n"); stream.flush(); os.fsync(stream.fileno())
    print(canonical({"phase": "complete", "receipt": str(root / "receipt.json"), "outputs": outputs}), flush=True)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(); parser.add_argument("--request", required=True, type=Path)
    args = parser.parse_args()
    if args.request.is_symlink() or not args.request.is_file() or args.request.stat().st_size > 262144:
        parser.error("bounded regular request file required")
    build(validate_request(json.loads(args.request.read_text())))
