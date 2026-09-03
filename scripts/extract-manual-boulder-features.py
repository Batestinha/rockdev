#!/usr/bin/env python3
"""Extract immutable 16x16 LiDAR channels for one v2 manual Boulder.

The authenticated terrain worker invokes this command only with digest-verified
EPSG:3763 source artifacts.  Points need not satisfy a proposal heuristic.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import stat
from typing import Any


MAXIMUM_COG_BYTES = 64 * 1_073_741_824
MAXIMUM_AOI_BYTES = 32 * 1_048_576
MAXIMUM_OUTPUT_BYTES = 256 * 1_024
PATCH_SIZE = 16
ANALYSIS_RESOLUTION_METRES = 2.0


def absolute_path(value: str) -> str:
    if not os.path.isabs(value) or os.path.normpath(value) != value or value == "/":
        raise ValueError("manual feature paths must be absolute, normalized, and scoped")
    return value


def require_regular_file(path: str, maximum_bytes: int) -> None:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        metadata = os.fstat(descriptor)
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_size < 2 or metadata.st_size > maximum_bytes:
            raise ValueError(f"{path} is not one bounded regular file")
    finally:
        os.close(descriptor)


def load_json(path: str, maximum_bytes: int) -> Any:
    require_regular_file(path, maximum_bytes)
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        with os.fdopen(descriptor, "r", encoding="utf-8", closefd=False) as stream:
            return json.load(stream)
    finally:
        os.close(descriptor)


def canonical_sha256(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=True, separators=(",", ":"),
                                     sort_keys=True).encode("utf-8")).hexdigest()


def clipped(value: float, minimum: float = 0.0, maximum: float = 1.0) -> float:
    return max(minimum, min(maximum, value))


def point_in_ring(x: float, y: float, ring: list[list[float]]) -> bool:
    inside = False
    for left, right in zip(ring, ring[1:]):
        x1, y1 = float(left[0]), float(left[1])
        x2, y2 = float(right[0]), float(right[1])
        cross = (y1 > y) != (y2 > y)
        if cross and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


def point_in_geometry(x: float, y: float, geometry: dict[str, Any]) -> bool:
    coordinates = geometry.get("coordinates")
    polygons = [coordinates] if geometry.get("type") == "Polygon" else coordinates
    if geometry.get("type") not in {"Polygon", "MultiPolygon"} or not isinstance(polygons, list):
        raise ValueError("manual feature AOI contains non-polygon geometry")
    for polygon in polygons:
        if not isinstance(polygon, list) or not polygon or not point_in_ring(x, y, polygon[0]):
            continue
        if not any(point_in_ring(x, y, hole) for hole in polygon[1:]):
            return True
    return False


def aoi_geometries(document: Any) -> list[dict[str, Any]]:
    if isinstance(document, dict) and document.get("type") == "FeatureCollection":
        features = document.get("features")
        if not isinstance(features, list) or len(features) > 10_000:
            raise ValueError("manual feature AOI collection is malformed")
        geometries = [feature.get("geometry") for feature in features if isinstance(feature, dict)]
    elif isinstance(document, dict) and document.get("type") == "Feature":
        geometries = [document.get("geometry")]
    else:
        geometries = [document]
    if not geometries or any(not isinstance(item, dict) for item in geometries):
        raise ValueError("manual feature AOI has no polygon geometry")
    return geometries


def normalized_channels(elevation: Any, valid: Any) -> dict[str, list[float]] | None:
    import numpy as np

    if elevation.shape != (18, 18) or valid.shape != (18, 18) or not bool(np.all(valid)):
        return None
    gradient_y, gradient_x = np.gradient(elevation, ANALYSIS_RESOLUTION_METRES)
    slope = np.degrees(np.arctan(np.hypot(gradient_x, gradient_y)))
    padded = np.pad(elevation, 1, mode="edge")
    curvature = ((padded[:-2, 1:-1] + padded[2:, 1:-1] + padded[1:-1, :-2] +
                  padded[1:-1, 2:] - 4 * elevation) /
                 (ANALYSIS_RESOLUTION_METRES * ANALYSIS_RESOLUTION_METRES))
    roughness: list[float] = []
    relief: list[float] = []
    for row in range(1, 17):
        for column in range(1, 17):
            local = elevation[row - 1:row + 2, column - 1:column + 2]
            roughness.append(round(clipped(float(np.std(local)) / 1.5), 8))
            relief.append(round(clipped(float(np.max(local) - np.min(local)) / 2.0), 8))
    result = {
        "slope": [round(clipped(float(value) / 60.0), 8)
                  for value in slope[1:17, 1:17].reshape(-1)],
        "roughness": roughness,
        "localRelief": relief,
        "curvature": [round(clipped(float(value) / 2.0, -1.0, 1.0), 8)
                      for value in curvature[1:17, 1:17].reshape(-1)],
    }
    if any(len(values) != PATCH_SIZE * PATCH_SIZE for values in result.values()):
        raise AssertionError("manual terrain channel shape changed")
    return result


def extract(analysis_path: str, aoi_path: str, longitude: float, latitude: float) -> dict[str, Any]:
    import numpy as np
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.warp import transform, transform_geom
    from rasterio.windows import Window, from_bounds

    require_regular_file(analysis_path, MAXIMUM_COG_BYTES)
    geometries = aoi_geometries(load_json(aoi_path, MAXIMUM_AOI_BYTES))
    with rasterio.open(analysis_path) as dataset:
        if (dataset.driver != "GTiff" or dataset.count != 1 or dataset.crs is None or
                dataset.crs.to_epsg() != 3763 or dataset.nodata is None):
            raise ValueError("manual feature source is not the reviewed one-band EPSG:3763 DTM")
        x_values, y_values = transform("EPSG:4326", dataset.crs, [longitude], [latitude])
        x, y = float(x_values[0]), float(y_values[0])
        projected = [transform_geom("EPSG:4326", dataset.crs, geometry, precision=-1)
                     for geometry in geometries]
        if not any(point_in_geometry(x, y, geometry) for geometry in projected):
            return {"eligibility": "OUTSIDE_COVERAGE", "exclusionEvidence": {
                "reason": "land-aoi-does-not-cover-point",
                "coordinateReferenceSystem": "EPSG:3763",
            }}
        half_size = 9 * ANALYSIS_RESOLUTION_METRES
        raw = from_bounds(x - half_size, y - half_size, x + half_size, y + half_size,
                          dataset.transform)
        if (raw.col_off < 0 or raw.row_off < 0 or raw.col_off + raw.width > dataset.width or
                raw.row_off + raw.height > dataset.height):
            return {"eligibility": "OUTSIDE_COVERAGE", "exclusionEvidence": {
                "reason": "terrain-patch-crosses-archive-boundary",
                "coordinateReferenceSystem": "EPSG:3763",
            }}
        masked = dataset.read(1, window=raw, out_shape=(18, 18),
                              resampling=Resampling.bilinear, masked=True)
        elevations = np.asarray(masked.filled(np.nan), dtype=np.float32)
        valid = np.isfinite(elevations) & ~np.ma.getmaskarray(masked)
        channels = normalized_channels(elevations, valid)
        if channels is None:
            return {"eligibility": "OUTSIDE_COVERAGE", "exclusionEvidence": {
                "reason": "terrain-patch-contains-nodata",
                "coordinateReferenceSystem": "EPSG:3763",
            }}
        return {
            "eligibility": "INCLUDED",
            "channels": channels,
            "featureSha256": canonical_sha256(channels),
            "spatialBlock": f"{math.floor(x / 2000)}:{math.floor(y / 2000)}",
        }


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--analysis", required=True, type=absolute_path)
    parser.add_argument("--aoi", required=True, type=absolute_path)
    parser.add_argument("--longitude", required=True, type=float)
    parser.add_argument("--latitude", required=True, type=float)
    parser.add_argument("--output", required=True, type=absolute_path)
    arguments = parser.parse_args()
    if not (-180 <= arguments.longitude <= 180 and -90 <= arguments.latitude <= 90):
        raise ValueError("manual feature point is outside WGS84 bounds")
    return arguments


def main() -> None:
    arguments = parse_arguments()
    if os.path.exists(arguments.output):
        raise ValueError("manual feature output already exists")
    value = {
        "schemaVersion": 1,
        "contract": "topomare.rockdev.manual-boulder-extractor-output.v1",
        **extract(arguments.analysis, arguments.aoi, arguments.longitude, arguments.latitude),
    }
    encoded = (json.dumps(value, ensure_ascii=True, separators=(",", ":")) + "\n").encode("utf-8")
    if len(encoded) > MAXIMUM_OUTPUT_BYTES:
        raise ValueError("manual feature output exceeds its byte bound")
    descriptor = os.open(arguments.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        remaining = memoryview(encoded)
        while remaining:
            written = os.write(descriptor, remaining)
            if written < 1:
                raise OSError("manual feature output write made no progress")
            remaining = remaining[written:]
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    print(json.dumps({"eligibility": value["eligibility"],
                      "outputSha256": hashlib.sha256(encoded).hexdigest()}, separators=(",", ":")))


if __name__ == "__main__":
    main()
