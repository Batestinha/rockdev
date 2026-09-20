#!/usr/bin/env python3
"""Prepare one current discovery cell without degrading native DTM resolution.

Scheduling cores are bounded metric rectangles. Mosaic reads/writes are limited to 512 pixels
per side; the full native grid is never held in RAM. No legacy profile or CNN
input is accepted or produced.
"""
import argparse
from contextlib import ExitStack
import hashlib
import json
import math
import os
from pathlib import Path
import re
import stat

import numpy as np
import rasterio
from discovery_crs import matches_horizontal_crs
from rasterio.enums import Resampling
from rasterio.vrt import WarpedVRT
from rasterio.windows import Window, bounds as window_bounds
from rasterio.warp import transform_geom
from rasterio.features import rasterize

MAXIMUM_SOURCE_BYTES = 2 * 1024**3
CRS = {"EPSG:3763", "EPSG:5014", "EPSG:5015", "EPSG:5016"}


def checked_json(path, maximum):
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(descriptor, "rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= maximum:
            raise ValueError("input exceeds its regular-file byte bound")
        return json.load(source)


def digest_file(path, expected, size):
    if not re.fullmatch(r"[a-f0-9]{64}", expected) or not 0 < size <= MAXIMUM_SOURCE_BYTES:
        raise ValueError("invalid immutable source binding")
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        before = os.fstat(stream.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_size != size:
            raise ValueError("source size differs from immutable manifest")
        digest = hashlib.sha256()
        while chunk := stream.read(1024 * 1024):
            digest.update(chunk)
        after = os.fstat(stream.fileno())
        if (before.st_ino, before.st_size, before.st_mtime_ns) != (after.st_ino, after.st_size, after.st_mtime_ns) or digest.hexdigest() != expected:
            raise ValueError("source digest differs from immutable manifest")


def intersects(a, b):
    return a[0] < b[2] and a[2] > b[0] and a[1] < b[3] and a[3] > b[1]


def atomic_json(path, value):
    payload = json.dumps(value, separators=(",", ":"), allow_nan=False).encode()
    if len(payload) > 64 * 1024**2:
        raise ValueError("prepared metadata exceeds its bound")
    partial = path.with_name(path.name + ".partial")
    partial.write_bytes(payload)
    os.replace(partial, path)


def prepare(work, source_root, output_root, dgt_root=Path("/var/lib/rockdev-dgt-acquisition/objects")):
    if "profile" in work:
        raise ValueError("retired detector profiles are not a current discovery preparation request")
    cell, source = work["cell"], work["source"]
    crs = source["nativeCrs"]
    if crs not in CRS or cell.get("crs", crs) != crs:
        raise ValueError("DTM must retain its declared native metric CRS")
    resolution = source["resolutionMetres"]
    if not isinstance(resolution, (int, float)) or not math.isfinite(resolution) or not .1 <= resolution <= 2:
        raise ValueError("invalid native metric resolution")
    halo = cell["haloMetres"]
    if not isinstance(halo, int) or not 256 <= halo <= 2048:
        raise ValueError("invalid metric halo")
    w, s, e, n = cell["bounds"]
    if not all(math.isfinite(v) for v in (w, s, e, n)) or not (256 <= e-w <= 2000 and 256 <= n-s <= 2000) or any(abs(v/resolution-round(v/resolution)) > .00001 for v in (w, s, e, n)):
        raise ValueError("invalid native-aligned metric scheduling core")
    width_metres, height_metres = e-w+2*halo, n-s+2*halo
    width, height = round(width_metres/resolution), round(height_metres/resolution)
    if max(abs(width*resolution-width_metres), abs(height*resolution-height_metres)) > .00001 or max(width, height) > 65_536:
        raise ValueError("native grid exceeds its admitted dimension or alignment")
    bounds = (w-halo, s-halo, e+halo, n+halo)
    affine = rasterio.transform.from_origin(bounds[0], bounds[3], resolution, resolution)
    settlement = (work.get('scanPolicyMask') or {}).get('geometry', work.get('settlementMask'))
    settlement_native = transform_geom('EPSG:4326', crs, settlement, precision=-1) if settlement else None
    assets = source["assets"]
    if not 1 <= len(assets) <= 10_000:
        raise ValueError("source asset count exceeds its bound")
    selected = sorted([a for a in assets if intersects(a["metricBounds"], bounds)], key=lambda a: a["fileName"])
    if not 1 <= len(selected) <= 256 or len(set(a["fileName"] for a in selected)) != len(selected):
        raise ValueError("cell needs between 1 and 256 distinct bounded source assets")
    manifest_digest = hashlib.sha256(json.dumps(source, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()).hexdigest()
    declared_digest = work.get("sourceManifestSha256", manifest_digest)
    if not re.fullmatch(r"[a-f0-9]{64}", declared_digest):
        raise ValueError("invalid source manifest digest")
    output_root.mkdir(parents=True, exist_ok=True)
    partial = output_root / "analysis.partial.tif"
    used = []
    covered = 0
    core_covered = 0
    source_core_valid = 0
    policy_core_excluded = 0
    core_start = round(halo/resolution)
    core_width, core_height = round((e-w)/resolution), round((n-s)/resolution)
    with rasterio.Env(GDAL_CACHEMAX=64*1024*1024, GDAL_NUM_THREADS="1", VSI_CACHE=False), ExitStack() as stack:
        opened = []
        for asset in selected:
            if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.tif", asset["fileName"]):
                raise ValueError("unsafe source filename")
            path = source_root / asset["fileName"]
            if asset.get("acquisitionObjectKey"):
                key = asset["acquisitionObjectKey"]
                if key != "sha256/" + asset["sha256"][:2] + "/" + asset["sha256"]:
                    raise ValueError("acquired object differs from its checksum")
                path = dgt_root / key
            digest_file(path, asset["sha256"], asset["byteSize"])
            dataset = stack.enter_context(rasterio.open(path))
            if (dataset.count != 1 or not matches_horizontal_crs(dataset.crs, crs) or dataset.nodata is None or
                max(abs(r-resolution) for r in dataset.res) > .00001 or
                max(abs(a-b) for a, b in zip(dataset.bounds, asset["metricBounds"])) > .01 or
                dataset.transform.b != 0 or dataset.transform.d != 0):
                raise ValueError("source raster differs from its reviewed native metadata")
            # Nearest resampling only resolves grid phase; never average away 2 m objects.
            vrt = stack.enter_context(WarpedVRT(dataset, src_crs=crs, crs=crs, transform=affine, width=width, height=height,
                nodata=-9999, dtype="float32", resampling=Resampling.nearest, warp_mem_limit=32))
            opened.append((asset, vrt))
            used.append(asset["sha256"])
        with rasterio.open(partial, "w", driver="GTiff", width=width, height=height, count=1,
            dtype="float32", crs=crs, transform=affine, nodata=-9999, tiled=True, compress="DEFLATE",
            blockxsize=256, blockysize=256, BIGTIFF="IF_SAFER") as output:
            for row in range(0, height, 512):
                for col in range(0, width, 512):
                    window = Window(col, row, min(512, width-col), min(512, height-row))
                    tile_bounds = window_bounds(window, affine)
                    tile = np.full((int(window.height), int(window.width)), -9999, dtype=np.float32)
                    for asset, vrt in opened:
                        if not intersects(asset["metricBounds"], tile_bounds):
                            continue
                        data = vrt.read(1, window=window, masked=True)
                        valid = ~np.ma.getmaskarray(data) & np.isfinite(data.data) & (tile == -9999)
                        tile[valid] = data.data[valid]
                    r0, r1 = max(0, core_start-row), min(tile.shape[0], core_start+core_height-row)
                    c0, c1 = max(0, core_start-col), min(tile.shape[1], core_start+core_width-col)
                    if r1 > r0 and c1 > c0: source_core_valid += int(np.count_nonzero(tile[r0:r1,c0:c1] != -9999))
                    if settlement_native:
                        hidden = rasterize([(settlement_native, 1)], out_shape=tile.shape,
                            transform=rasterio.windows.transform(window, affine), fill=0, dtype='uint8')
                        tile[hidden != 0] = -9999
                        if r1 > r0 and c1 > c0: policy_core_excluded += int(np.count_nonzero(hidden[r0:r1,c0:c1]))
                    covered += int(np.count_nonzero(tile != -9999))
                    r0, r1 = max(0, core_start-row), min(tile.shape[0], core_start+core_height-row)
                    c0, c1 = max(0, core_start-col), min(tile.shape[1], core_start+core_width-col)
                    if r1 > r0 and c1 > c0:
                        core_covered += int(np.count_nonzero(tile[r0:r1, c0:c1] != -9999))
                    output.write(tile, 1, window=window)
            if work.get('scanPolicyMask'):
                output.update_tags(policy_mask_sha256=work['scanPolicyMask']['sha256'],source_valid_core_pixels=source_core_valid,
                    policy_excluded_core_pixels=policy_core_excluded,eligible_valid_core_pixels=core_covered)
            output.update_tags(vertical_datum=source["verticalDatum"], source_manifest_sha256=declared_digest,
                discovery_contract="topomare.rockdev.discovery-prepared.v1")
    if not core_covered:
        partial.unlink(missing_ok=True)
        # A valid source can contain an empty owned cell. Preserve evidence of
        # that outcome without running detectors or treating it as a failure.
        result = {"schemaVersion": 1, "contract": "topomare.rockdev.discovery-empty-cell.v1",
            "modality": "LIDAR", "sourceId": source["sourceId"], "sourceSha256": declared_digest,
            "crs": crs, "coreBounds": [w, s, e, n], "resolutionMetres": resolution,
            "sourceSha256s": used, "validCorePixels": 0}
        if work.get('scanPolicyMask'):
            result['policyCoverage']={'maskSha256':work['scanPolicyMask']['sha256'],'sourceValidCorePixels':source_core_valid,
                'policyExcludedCorePixels':policy_core_excluded,'eligibleValidCorePixels':core_covered}
        atomic_json(output_root / "preparation.json", result)
        return result
    os.replace(partial, output_root / "analysis.tif")
    if source.get("access"):
        access_asset = source["access"]
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,199}\.geojson", access_asset["fileName"]):
            raise ValueError("unsafe access filename")
        access_path = source_root / access_asset["fileName"]
        digest_file(access_path, access_asset["sha256"], access_asset["byteSize"])
        access = checked_json(access_path, 64*1024**2)
        if access.get("type") != "FeatureCollection" or len(access.get("features", [])) > 100_000:
            raise ValueError("access input exceeds its feature bound")
        for feature in access["features"]:
            feature["geometry"] = transform_geom("EPSG:4326", crs, feature["geometry"], precision=-1)
        atomic_json(output_root / "access.geojson", access)
    result = {"schemaVersion": 1, "contract": "topomare.rockdev.discovery-prepared.v1", "sourceId": source["sourceId"],
        "sourceSha256": declared_digest, "crs": crs, "verticalDatum": source["verticalDatum"], "coreBounds": [w, s, e, n],
        "metricBounds": list(bounds), "resolutionMetres": resolution, "sourceSha256s": used, "coveredCells": covered,
        "analysisPath": str((output_root / "analysis.tif").resolve())}
    atomic_json(output_root / "preparation.json", result)
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--source-root", type=Path, required=True)
    parser.add_argument("--output-root", type=Path, required=True)
    parser.add_argument("--acquisition-root", type=Path, default=Path("/var/lib/rockdev-dgt-acquisition/objects"))
    args = parser.parse_args()
    print(json.dumps(prepare(checked_json(args.work, 8*1024**2), args.source_root, args.output_root, args.acquisition_root), separators=(",", ":")))
