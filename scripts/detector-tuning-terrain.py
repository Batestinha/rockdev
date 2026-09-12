#!/usr/bin/env python3
"""Bounded source indexing and training-window execution of the current generator."""
from __future__ import annotations

import argparse
import importlib.util
import json
import math
import os
from pathlib import Path
import sys
from typing import Any

SPEC = importlib.util.spec_from_file_location("rockdev_tuning_cliff_generator", Path(__file__).with_name("generate-cliff-toe-candidates.py"))
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("current cliff generator is unavailable")
GENERATOR = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = GENERATOR
SPEC.loader.exec_module(GENERATOR)
MAXIMUM_COVERAGE_POINTS = 100_000
MAXIMUM_COVERAGE_BYTES = 8 * 1_048_576


def geometry_document(geometry: Any) -> dict:
    return json.loads(geometry.ExportToJson(options=["COORDINATE_PRECISION=15"]))


def collect_polygons(geometries: list) -> Any:
    from osgeo import ogr
    result = ogr.Geometry(ogr.wkbMultiPolygon)
    for geometry in geometries:
        if geometry is None:
            raise ValueError("polygon operation failed")
        if geometry.GetGeometryName() == "POLYGON":
            result.AddGeometry(geometry)
        elif geometry.GetGeometryName() in {"MULTIPOLYGON", "GEOMETRYCOLLECTION"}:
            nested = collect_polygons([geometry.GetGeometryRef(index) for index in range(geometry.GetGeometryCount())])
            for index in range(nested.GetGeometryCount()):
                result.AddGeometry(nested.GetGeometryRef(index))
    return result


def union_polygons(geometries: list) -> Any:
    result = collect_polygons(geometries).UnionCascaded()
    if result is None or result.IsEmpty() or not result.IsValid():
        raise ValueError("polygon union failed")
    return result


def polygon_geometry(value: Any) -> Any:
    from osgeo import ogr
    ogr.UseExceptions()
    if not isinstance(value, dict):
        raise ValueError("source boundary is not GeoJSON")
    if value.get("type") == "FeatureCollection":
        geometries = [feature.get("geometry") for feature in value.get("features", [])]
    elif value.get("type") == "Feature":
        geometries = [value.get("geometry")]
    else:
        geometries = [value]
    if not geometries or len(geometries) > 10_000 or any(not isinstance(item, dict) or item.get("type") not in {"Polygon", "MultiPolygon"} for item in geometries):
        raise ValueError("source boundary requires polygon geometry")
    shapes = [ogr.CreateGeometryFromJson(json.dumps(geometry, allow_nan=False)) for geometry in geometries]
    if any(geometry is None or not geometry.IsValid() or geometry.IsEmpty() or geometry.Is3D() or geometry.IsMeasured() for geometry in shapes):
        raise ValueError("source boundary is invalid")
    return union_polygons(shapes)


def bounded_coverage(geometry: Any) -> dict:
    geometry = collect_polygons([geometry])
    if geometry.IsEmpty() or not geometry.IsValid():
        raise ValueError("source coverage has no valid polygon area")
    count = sum(geometry.GetGeometryRef(polygon).GetGeometryRef(ring).GetPointCount()
                for polygon in range(geometry.GetGeometryCount())
                for ring in range(geometry.GetGeometryRef(polygon).GetGeometryCount()))
    if count > MAXIMUM_COVERAGE_POINTS:
        raise ValueError("source coverage exceeds its vertex bound")
    document = geometry_document(geometry)
    if len(json.dumps(document, separators=(",", ":"), allow_nan=False).encode("utf8")) > MAXIMUM_COVERAGE_BYTES:
        raise ValueError("source coverage exceeds its byte bound")
    return document


def index_source(analysis_path: str, aoi_path: str) -> dict:
    import numpy as np
    import rasterio
    from rasterio.features import shapes
    from rasterio.warp import transform_geom
    from rasterio.windows import Window, from_bounds, transform as window_transform
    from osgeo import ogr

    GENERATOR.require_regular_file(analysis_path, GENERATOR.MAXIMUM_COG_BYTES)
    geographic = polygon_geometry(GENERATOR.load_json(aoi_path, GENERATOR.MAXIMUM_AOI_BYTES))
    projected = polygon_geometry(transform_geom("EPSG:4326", "EPSG:3763", geometry_document(geographic), precision=-1))
    with rasterio.open(analysis_path) as dataset:
        if dataset.driver != "GTiff" or dataset.count != 1 or dataset.crs is None or dataset.crs.to_epsg() != 3763 or dataset.nodata is None:
            raise ValueError("coverage requires the reviewed one-band EPSG:3763 raster")
        if dataset.transform.b != 0 or dataset.transform.d != 0 or dataset.transform.a <= 0 or dataset.transform.e >= 0:
            raise ValueError("coverage requires an unrotated north-up raster")
        min_x, max_x, min_y, max_y = projected.GetEnvelope()
        window = from_bounds(min_x, min_y, max_x, max_y, dataset.transform).intersection(Window(0, 0, dataset.width, dataset.height))
        west, north = max(0, math.floor(window.col_off)), max(0, math.floor(window.row_off))
        east, south = min(dataset.width, math.ceil(window.col_off + window.width)), min(dataset.height, math.ceil(window.row_off + window.height))
        if (east - west) * (south - north) > GENERATOR.MAXIMUM_ANALYSIS_CELLS:
            raise ValueError("source coverage exceeds the bounded analysis grid")
        pieces = []
        for row in range(north, south, 512):
            for column in range(west, east, 512):
                tile = Window(column, row, min(512, east - column), min(512, south - row))
                values = dataset.read(1, window=tile, masked=True)
                valid = (~np.ma.getmaskarray(values)) & np.isfinite(values.data)
                for document, value in shapes(valid.astype("uint8"), mask=valid, transform=window_transform(tile, dataset.transform)):
                    if value == 1:
                        pieces.append(ogr.CreateGeometryFromJson(json.dumps(document)))
                    if len(pieces) >= 256:
                        merged = union_polygons(pieces)
                        bounded_coverage(merged)
                        pieces = [merged]
        if not pieces:
            raise ValueError("source has no valid covered cells")
        return bounded_coverage(union_polygons(pieces).Intersection(projected))


def evaluate_windows(arguments: argparse.Namespace) -> dict:
    from rasterio.warp import transform, transform_geom
    windows = GENERATOR.load_json(arguments.windows, 16 * 1_048_576)
    if not isinstance(windows, list) or not 1 <= len(windows) <= 10_000:
        raise ValueError("training context windows are required")
    configuration = GENERATOR.validate_configuration(GENERATOR.load_json(arguments.configuration, GENERATOR.MAXIMUM_CONFIGURATION_BYTES))
    native = argparse.Namespace(analysis=arguments.analysis, access=arguments.access, configuration=arguments.configuration, output=arguments.output)
    access = GENERATOR.parse_access_ways(GENERATOR.load_json(arguments.access, GENERATOR.MAXIMUM_ACCESS_BYTES))
    unique = {GENERATOR.canonical_sha256(window): window for window in windows}
    proposals = []
    for digest, window in sorted(unique.items()):
        shape = polygon_geometry(window)
        west, east, south, north = shape.GetEnvelope()
        if east - west > 600.000001 or north - south > 600.000001:
            raise ValueError("tuning context exceeds its 600 metre bound")
        generated = GENERATOR.build_runtime_candidates(native, configuration, tuning_window=geometry_document(shape), tuning_access_segments=access)
        for proposal in generated["proposals"]:
            proposals.append({**proposal, "context": digest})
        if len(proposals) > 200_000:
            raise ValueError("tuning windows exceed their raw candidate capacity")
    separation = configuration["minimumCandidateSeparationMetres"]
    buckets: dict[tuple[int, int], list] = {}
    selected = []
    for proposal in sorted(proposals, key=lambda item: (-item["weight"], -item["point"][1], item["point"][0],
                                                       -item["seed"][1], item["seed"][0], item["context"])):
        point = proposal["point"]
        bucket = (math.floor(point[0] / separation), math.floor(point[1] / separation))
        nearby = (other for dx in (-1, 0, 1) for dy in (-1, 0, 1) for other in buckets.get((bucket[0] + dx, bucket[1] + dy), []))
        if any(math.dist(point, other) < separation for other in nearby):
            continue
        selected.append(point)
        buckets.setdefault(bucket, []).append(point)
        if len(selected) == configuration["maximumCandidates"]:
            break
    # Match the current native publication's eight-decimal WGS84 precision.
    longitudes, latitudes = transform("EPSG:3763", "EPSG:4326", [point[0] for point in selected], [point[1] for point in selected]) if selected else ([], [])
    x, y = transform("EPSG:4326", "EPSG:3763", [round(value, 8) for value in longitudes], [round(value, 8) for value in latitudes]) if selected else ([], [])
    return {"predictions": [{"id": GENERATOR.canonical_sha256([x[index], y[index]]), "point": [x[index], y[index]]} for index in range(len(selected))],
            "fullWindowCandidateCount": len(selected)}


def write_json(path: str, document: Any, maximum_bytes: int) -> None:
    data = json.dumps(document, separators=(",", ":"), allow_nan=False).encode("utf8")
    if len(data) > maximum_bytes:
        raise ValueError("tuning terrain output exceeds its byte bound")
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "wb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["index", "evaluate"])
    for field in ["analysis", "output"]:
        parser.add_argument(f"--{field}", required=True, type=GENERATOR.absolute_path)
    for field in ["aoi", "access", "configuration", "windows"]:
        parser.add_argument(f"--{field}", type=GENERATOR.absolute_path)
    arguments = parser.parse_args()
    if arguments.mode == "index":
        if arguments.aoi is None:
            parser.error("index requires --aoi")
        result = index_source(arguments.analysis, arguments.aoi)
    else:
        if any(getattr(arguments, field) is None for field in ["access", "configuration", "windows"]):
            parser.error("evaluate requires --access, --configuration and --windows")
        result = evaluate_windows(arguments)
    write_json(arguments.output, result, MAXIMUM_COVERAGE_BYTES)


if __name__ == "__main__":
    main()
