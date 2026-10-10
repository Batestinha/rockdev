#!/usr/bin/env python3
"""Read-only source/archive verification and bounded, exact-tile browser samples.

Run inside the pinned geospatial development image. The original build is
read-only; --output must be a new private task directory. Samples are copied
without resampling, and every XYZ/payload digest is bound to the source receipt.
They are diagnostic subsets, never publishable national map artifacts.
"""
import argparse
import contextlib
import gzip
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import stat
import tempfile

MAXIMUM_BUNDLE = 192 * 1024 ** 2
VIEWS = [
    ("estrela", -7.6137, 40.3215), ("geres", -8.139, 41.722),
    ("lisbon", -9.1427, 38.7369), ("sesimbra", -9.0957, 38.4424),
    ("roca-coast", -9.4989, 38.7804), ("alentejo", -7.909, 38.570),
    ("sagres-coast", -8.948, 37.009),
]


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


def sha(value):
    return hashlib.sha256(value).hexdigest()


def regular(path, maximum):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= maximum:
        raise ValueError(f"Not one bounded regular file: {path}")
    return info


def file_digest(path, expected):
    before = regular(path, expected)
    assert before.st_size == expected
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        while chunk := stream.read(8 * 1024 ** 2):
            digest.update(chunk)
    after = path.stat()
    assert (before.st_ino, before.st_size, before.st_mtime_ns) == (after.st_ino, after.st_size, after.st_mtime_ns)
    return digest.hexdigest()


def decode_terrain(payload):
    import numpy as np
    from PIL import Image
    with Image.open(io.BytesIO(payload)) as image:
        assert image.size == (256, 256) and image.mode == "RGBA"
        pixels = np.asarray(image).astype("float32")
    heights = pixels[:, :, 0] * 256 + pixels[:, :, 1] + pixels[:, :, 2] / 256 - 32768
    valid = pixels[:, :, 3] == 255
    assert np.isin(pixels[:, :, 3], [0, 255]).all()
    assert (heights[~valid] == 0).all(), "Nodata must not produce below-sea-level cliffs"
    if valid.any():
        assert heights[valid].min() >= -200 and heights[valid].max() <= 2500
    return heights, valid


def contour_features(payload, zoom, tile_compression):
    from osgeo import gdal, ogr
    from pmtiles.tile import Compression
    if tile_compression == Compression.GZIP:
        payload = gzip.decompress(payload)
    assert len(payload) <= 4 * 1024 ** 2
    name = "/vsimem/rockdev-owned-contour-check.pbf"
    gdal.FileFromMemBuffer(name, payload)
    try:
        # Inspect the encoded geometry, including its intentional tile buffer.
        # GDAL's default CLIP=YES can turn a line touching a tile corner into
        # a point. That is a reader-side intersection, not an encoded point.
        data = gdal.OpenEx(name, gdal.OF_VECTOR, open_options=["CLIP=NO"])
        assert data is not None and data.GetLayerCount() == 1
        layer = data.GetLayer(0)
        assert layer.GetName() == "contours"
        count, intervals = 0, set()
        for feature in layer:
            count += 1
            assert count <= 20000
            height, interval = feature.GetField("elevation"), feature.GetField("interval")
            assert isinstance(height, (int, float)) and -200 <= height <= 2500
            assert interval in (10, 50, 100)
            assert height % (100 if zoom < 11 else 50 if zoom < 13 else 10) == 0
            assert interval >= (100 if zoom < 11 else 50 if zoom < 13 else 10)
            geometry = feature.GetGeometryRef()
            assert geometry is not None and not geometry.IsEmpty()
            assert geometry.GetGeometryName() in ("LINESTRING", "MULTILINESTRING"), geometry.GetGeometryName()
            intervals.add(interval)
        data = None
        return count, sorted(intervals)
    finally:
        gdal.Unlink(name)


def verify(root, output, implementation):
    import mercantile
    import numpy as np
    import rasterio
    from affine import Affine
    from rasterio.enums import Resampling
    from rasterio.vrt import WarpedVRT
    from rasterio.windows import Window
    from pmtiles.reader import Reader
    from pmtiles.tile import TileType, zxy_to_tileid
    from pmtiles.writer import Writer

    for path in (root, output, implementation):
        assert path.is_absolute() and path.resolve() == path and str(path) != "/"
    assert root.is_dir() and not output.exists()
    regular(root / "receipt.json", 262144)
    receipt = json.loads((root / "receipt.json").read_text())
    basis = {key: value for key, value in receipt.items() if key != "receiptSha256"}
    assert sha(canonical(basis).encode()) == receipt["receiptSha256"]
    binding = json.loads((root / "request.binding.json").read_text())
    assert binding["builderScriptSha256"] == receipt["builderScriptSha256"]
    regular(implementation, 262144)
    assert sha(implementation.read_bytes()) == receipt["builderScriptSha256"]
    spec = importlib.util.spec_from_file_location("verified_display_builder", implementation)
    builder = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(builder)
    builder.validate_source_quality(receipt["sourceQuality"])
    output.mkdir(mode=0o700)
    tempfile.tempdir = str(output)
    results, copied, samples, total_bytes = [], {}, {}, 0
    with contextlib.ExitStack() as stack:
        readers = {}
        for artifact in receipt["outputs"]:
            name = artifact["fileName"]
            assert name in ("terrain.pmtiles", "contours.pmtiles") and name not in readers
            assert file_digest(root / name, artifact["byteSize"]) == artifact["sha256"]
            handle = stack.enter_context((root / name).open("rb"))
            def read(offset, length, stream=handle, size=artifact["byteSize"]):
                assert 0 <= offset < size and 0 < length <= 8 * 1024 ** 2 and offset + length <= size
                stream.seek(offset)
                data = stream.read(length)
                assert len(data) == length
                return data
            readers[name] = Reader(read)
            header = readers[name].header()
            assert header["max_zoom"] == 14
            assert header["min_zoom"] == (0 if name == "terrain.pmtiles" else 8)
            assert header["tile_type"] == (TileType.PNG if name == "terrain.pmtiles" else TileType.MVT)
            copied[name], samples[name] = {}, []
        assert len(readers) == 2
        terrain = readers["terrain.pmtiles"]
        assert terrain.header()["addressed_tiles_count"] == receipt["terrainTileCount"]
        assert terrain.metadata()["terrain_purpose"] == "VISUALIZATION"
        contours = readers["contours.pmtiles"]
        source = root / "display.tif"
        source_binding = json.loads((root / "display.tif.complete.json").read_text())
        assert file_digest(source, source_binding["byteSize"]) == source_binding["sha256"]
        grid = builder.terrain_grid(builder.EXTENT, 14)
        partial_tiles = 0
        with rasterio.Env(GDAL_CACHEMAX=128 * 1024 ** 2), rasterio.open(source) as native:
            with WarpedVRT(native, crs="EPSG:3857", resampling=Resampling.bilinear, nodata=-9999, warp_mem_limit=64,
                           transform=Affine(*grid["transform"]), width=grid["width"], height=grid["height"]) as vrt:
                for name, longitude, latitude in VIEWS:
                    tile = mercantile.tile(longitude, latitude, 14)
                    # Reproject the entire adjacent 2x2 region at once, then
                    # compare every archived pixel, including both tile seams.
                    expected = vrt.read(1, window=Window((tile.x-grid["x0"])*256, (tile.y-grid["y0"])*256, 512, 512), masked=True).filled(np.nan)
                    valid_pixels, maximum_error = 0, 0.0
                    for dy in range(2):
                        for dx in range(2):
                            wanted = expected[dy*256:(dy+1)*256, dx*256:(dx+1)*256]
                            payload = terrain.get(14, tile.x+dx, tile.y+dy)
                            if payload is None:
                                assert not np.isfinite(wanted).any()
                                continue
                            actual, valid = decode_terrain(payload)
                            np.testing.assert_array_equal(valid, np.isfinite(wanted))
                            if valid.any():
                                error = float(np.max(np.abs(actual[valid]-wanted[valid])))
                                assert error <= 1 / 256 + 1e-4, f"Unaligned/stretched terrain in {name}: {error}"
                                maximum_error = max(maximum_error, error)
                            valid_pixels += int(valid.sum())
                            partial_tiles += int(valid.any() and not valid.all())
                    assert valid_pixels > 0
                    results.append({"check": "adjacent-terrain-source-seams", "view": name, "xyz": [14,tile.x,tile.y],
                                    "validPixels": valid_pixels, "maximumHeightErrorMetres": maximum_error})
        assert partial_tiles > 0, "The sample must actually exercise coastline/nodata"
        for name, longitude, latitude in VIEWS:
            # Include the intervening tile levels too: MapLibre's 256-pixel
            # DEM coverage can request zoom+1 while vector tiles use zoom.
            for zoom in range(8, 15):
                tile = mercantile.tile(longitude, latitude, zoom)
                for artifact, reader in readers.items():
                    for dy in range(-2, 3):
                        for dx in range(-2, 3):
                            x, y = tile.x + dx, tile.y + dy
                            identifier = zxy_to_tileid(zoom, x, y)
                            if identifier in copied[artifact]:
                                continue
                            payload = reader.get(zoom, x, y)
                            if payload is None:
                                continue
                            if artifact == "terrain.pmtiles":
                                decode_terrain(payload)
                            else:
                                count, intervals = contour_features(payload, zoom, reader.header()["tile_compression"])
                                if dx == dy == 0:
                                    results.append({"check": "contour-intervals", "view": name, "zoom": zoom,
                                                    "features": count, "intervals": intervals})
                            copied[artifact][identifier] = payload
                            samples[artifact].append({"xyz": [zoom, x, y], "sha256": sha(payload), "byteSize": len(payload)})
                            total_bytes += len(payload)
                            assert total_bytes <= MAXIMUM_BUNDLE
        assert all(any(r["check"] == "contour-intervals" and r["zoom"] == zoom and r["features"] > 0 for r in results) for zoom in (8,11,13,14))
        for name, longitude, latitude in [("madeira", -16.95,32.75), ("azores", -25.5,37.8)]:
            tile = mercantile.tile(longitude, latitude, 14)
            assert all(reader.get(14, tile.x, tile.y) is None for reader in readers.values())
            results.append({"check": "no-added-island-terrain", "view": name})
        artifacts = []
        for name, reader in readers.items():
            with (output / name).open("xb") as stream:
                writer = Writer(stream)
                for identifier, payload in sorted(copied[name].items()):
                    writer.write_tile(identifier, payload)
                header = reader.header()
                metadata = {**reader.metadata(), "rockdev_diagnostic_subset": True, "source_receipt_sha256": receipt["receiptSha256"]}
                writer.finalize({key: header[key] for key in ["tile_type","tile_compression","min_lon_e7","min_lat_e7","max_lon_e7","max_lat_e7","center_zoom","center_lon_e7","center_lat_e7"]}, metadata)
                stream.flush(); os.fsync(stream.fileno())
            size = (output / name).stat().st_size
            artifacts.append({"fileName": name, "byteSize": size, "sha256": file_digest(output / name, size), "tiles": samples[name]})
    report = {"contract": "rockdev.mainland-display-verification.v1", "passed": True, "diagnosticSubsetsOnly": True,
              "sourceReceiptSha256": receipt["receiptSha256"], "sourceOutputs": receipt["outputs"],
              "partialCoastalTiles": partial_tiles, "checks": results, "views": VIEWS, "artifacts": artifacts,
              "owner": "Rockdev unified map implementation 20261009", "removeSubsetsAfter": "browser verification and retained report"}
    with (output / "verification.json").open("x") as stream:
        stream.write(canonical(report)+"\n"); stream.flush(); os.fsync(stream.fileno())
    print(canonical({"passed": True, "report": str(output / "verification.json"), "checks": len(results),
                     "sampleBytes": total_bytes, "sourceArchivesModified": False}), flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--builder", required=True, type=Path)
    args = parser.parse_args()
    verify(args.root, args.output, args.builder)
