#!/usr/bin/env python3
"""Derive a physical-land Arrábida AOI from reviewed vector and DGT DTM inputs."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import tempfile
from typing import Iterator

import numpy
from osgeo import gdal, ogr, osr


gdal.UseExceptions()
ogr.UseExceptions()


def existing_file(value: str) -> Path:
    path = Path(value)
    if not path.is_absolute() or path.resolve() != path or path.is_symlink() or not path.is_file():
        raise argparse.ArgumentTypeError("input must be an absolute, normalized, non-symlink file")
    return path


def new_file(value: str) -> Path:
    path = Path(value)
    if not path.is_absolute() or path.resolve() != path or path.exists():
        raise argparse.ArgumentTypeError("output must be a new absolute, normalized path")
    parent = path.parent
    if parent.is_symlink() or not parent.is_dir():
        raise argparse.ArgumentTypeError("output parent must be a non-symlink directory")
    return path


def geographic_point(value: str) -> tuple[float, float]:
    try:
        longitude, latitude = (float(part) for part in value.split(",", 1))
    except (ValueError, TypeError) as error:
        raise argparse.ArgumentTypeError("control point must be longitude,latitude") from error
    if not (-180 <= longitude <= 180 and -90 <= latitude <= 90):
        raise argparse.ArgumentTypeError("control point is outside WGS84 bounds")
    return longitude, latitude


def read_one_geometry(path: Path) -> tuple[ogr.Geometry, osr.SpatialReference]:
    dataset = ogr.Open(str(path), 0)
    if dataset is None or dataset.GetLayerCount() != 1:
        raise ValueError("provisional AOI must contain exactly one layer")
    layer = dataset.GetLayer(0)
    if layer.GetFeatureCount() != 1:
        raise ValueError("provisional AOI must contain exactly one feature")
    feature = layer.GetNextFeature()
    geometry = feature.GetGeometryRef() if feature is not None else None
    spatial_reference = layer.GetSpatialRef()
    if geometry is None or spatial_reference is None or geometry.IsEmpty() or not geometry.IsValid():
        raise ValueError("provisional AOI must contain one valid, projected area")
    copied = ogr.CreateGeometryFromWkb(bytes(geometry.ExportToWkb()))
    copied_spatial_reference = spatial_reference.Clone()
    dataset = None
    return copied, copied_spatial_reference


def polygon_parts(geometry: ogr.Geometry) -> Iterator[ogr.Geometry]:
    geometry_type = ogr.GT_Flatten(geometry.GetGeometryType())
    if geometry_type == ogr.wkbPolygon:
        yield geometry
        return
    if geometry_type in (ogr.wkbMultiPolygon, ogr.wkbGeometryCollection):
        for index in range(geometry.GetGeometryCount()):
            yield from polygon_parts(geometry.GetGeometryRef(index))


def ring_area(ring: ogr.Geometry) -> float:
    polygon = ogr.Geometry(ogr.wkbPolygon)
    polygon.AddGeometry(ring)
    return abs(polygon.GetArea())


def clean_polygons(
    geometry: ogr.Geometry,
    minimum_component_area: float,
    minimum_hole_area: float,
) -> ogr.Geometry:
    cleaned = ogr.Geometry(ogr.wkbMultiPolygon)
    valid = geometry.MakeValid()
    for polygon in polygon_parts(valid):
        if polygon.GetArea() < minimum_component_area or polygon.GetGeometryCount() < 1:
            continue
        rebuilt = ogr.Geometry(ogr.wkbPolygon)
        rebuilt.AddGeometry(polygon.GetGeometryRef(0))
        for index in range(1, polygon.GetGeometryCount()):
            ring = polygon.GetGeometryRef(index)
            if ring_area(ring) >= minimum_hole_area:
                rebuilt.AddGeometry(ring)
        if rebuilt.IsValid() and rebuilt.GetArea() >= minimum_component_area:
            cleaned.AddGeometry(rebuilt)
    if cleaned.GetGeometryCount() < 1:
        raise ValueError("physical-land classification produced no bounded polygons")
    return cleaned.UnaryUnion().MakeValid()


def create_positive_terrain_mask(source: gdal.Dataset, output: Path, threshold: float) -> None:
    driver = gdal.GetDriverByName("GTiff")
    mask = driver.Create(
        str(output), source.RasterXSize, source.RasterYSize, 1, gdal.GDT_Byte,
        options=["TILED=YES", "COMPRESS=DEFLATE", "BIGTIFF=IF_SAFER"],
    )
    if mask is None:
        raise RuntimeError("could not create the physical-land mask raster")
    mask.SetGeoTransform(source.GetGeoTransform())
    mask.SetProjection(source.GetProjection())
    source_band = source.GetRasterBand(1)
    mask_band = mask.GetRasterBand(1)
    mask_band.SetNoDataValue(0)
    block_rows = 256
    for y_offset in range(0, source.RasterYSize, block_rows):
        row_count = min(block_rows, source.RasterYSize - y_offset)
        values = source_band.ReadAsArray(0, y_offset, source.RasterXSize, row_count)
        if values is None:
            raise RuntimeError("could not read the prepared terrain raster")
        classified = numpy.logical_and(numpy.isfinite(values), values > threshold).astype(numpy.uint8)
        mask_band.WriteArray(classified, 0, y_offset)
    mask_band.FlushCache()
    mask.FlushCache()
    mask = None


def polygonize_mask(path: Path) -> ogr.Geometry:
    raster = gdal.Open(str(path), gdal.GA_ReadOnly)
    if raster is None:
        raise ValueError("could not reopen the physical-land mask")
    band = raster.GetRasterBand(1)
    memory_driver = ogr.GetDriverByName("MEM")
    vectors = memory_driver.CreateDataSource("physical-land")
    spatial_reference = osr.SpatialReference()
    spatial_reference.ImportFromWkt(raster.GetProjection())
    layer = vectors.CreateLayer("physical_land", spatial_reference, ogr.wkbPolygon)
    layer.CreateField(ogr.FieldDefn("value", ogr.OFTInteger))
    gdal.Polygonize(band, band, layer, 0, ["8CONNECTED=8"])
    polygons = ogr.Geometry(ogr.wkbMultiPolygon)
    layer.ResetReading()
    for feature in layer:
        if feature.GetFieldAsInteger("value") != 1:
            continue
        geometry = feature.GetGeometryRef()
        if geometry is not None:
            for polygon in polygon_parts(geometry):
                polygons.AddGeometry(polygon)
    raster = None
    vectors = None
    if polygons.GetGeometryCount() < 1:
        raise ValueError("prepared DTM has no positive terrain inside the reviewed AOI")
    return polygons


def transformed_point(
    coordinates: tuple[float, float],
    target: osr.SpatialReference,
) -> ogr.Geometry:
    source = osr.SpatialReference()
    source.ImportFromEPSG(4326)
    source.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    target = target.Clone()
    target.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    point = ogr.Geometry(ogr.wkbPoint)
    point.AddPoint_2D(*coordinates)
    point.Transform(osr.CoordinateTransformation(source, target))
    return point


def write_geojson_atomic(
    output: Path,
    geometry: ogr.Geometry,
    source_spatial_reference: osr.SpatialReference,
    threshold: float,
    minimum_component_area: float,
    minimum_hole_area: float,
) -> None:
    destination_spatial_reference = osr.SpatialReference()
    destination_spatial_reference.ImportFromEPSG(4326)
    destination_spatial_reference.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    source_spatial_reference = source_spatial_reference.Clone()
    source_spatial_reference.SetAxisMappingStrategy(osr.OAMS_TRADITIONAL_GIS_ORDER)
    transformed = geometry.Clone()
    transformed.Transform(osr.CoordinateTransformation(
        source_spatial_reference, destination_spatial_reference,
    ))
    transformed = ogr.ForceToMultiPolygon(transformed)

    descriptor, temporary_name = tempfile.mkstemp(
        prefix=f".{output.name}.", suffix=".tmp", dir=output.parent,
    )
    os.close(descriptor)
    os.unlink(temporary_name)
    temporary = Path(temporary_name)
    try:
        driver = ogr.GetDriverByName("GeoJSON")
        dataset = driver.CreateDataSource(str(temporary))
        layer = dataset.CreateLayer(
            "arrabida_terrestrial_land", destination_spatial_reference, ogr.wkbMultiPolygon,
            options=["RFC7946=YES", "COORDINATE_PRECISION=12"],
        )
        fields = [
            ("contract", ogr.OFTString),
            ("method", ogr.OFTString),
            ("threshold_m", ogr.OFTReal),
            ("min_land_m2", ogr.OFTReal),
            ("min_hole_m2", ogr.OFTReal),
        ]
        for name, field_type in fields:
            layer.CreateField(ogr.FieldDefn(name, field_type))
        feature = ogr.Feature(layer.GetLayerDefn())
        feature.SetField("contract", "topomare.rockdev.arrabida-terrestrial-aoi.v1")
        feature.SetField("method", "ICNF_PNA_CAOP2025_DGT_DTM_POSITIVE_5M")
        feature.SetField("threshold_m", threshold)
        feature.SetField("min_land_m2", minimum_component_area)
        feature.SetField("min_hole_m2", minimum_hole_area)
        feature.SetGeometry(transformed)
        layer.CreateFeature(feature)
        feature = None
        dataset = None
        os.link(temporary, output)
        os.chmod(output, 0o600)
        with output.open("rb", buffering=0) as handle:
            os.fsync(handle.fileno())
    finally:
        temporary.unlink(missing_ok=True)


def sha256_file(path: Path) -> tuple[int, str]:
    digest = hashlib.sha256()
    size = 0
    with path.open("rb", buffering=0) as handle:
        while chunk := handle.read(1024 * 1024):
            size += len(chunk)
            digest.update(chunk)
    return size, digest.hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--prepared-terrain", required=True, type=existing_file)
    parser.add_argument("--provisional-land", required=True, type=existing_file)
    parser.add_argument("--output", required=True, type=new_file)
    parser.add_argument("--minimum-elevation", required=True, type=float)
    parser.add_argument("--minimum-component-square-metres", required=True, type=float)
    parser.add_argument("--minimum-hole-square-metres", required=True, type=float)
    parser.add_argument("--land-control", required=True, action="append", type=geographic_point)
    parser.add_argument("--water-control", required=True, action="append", type=geographic_point)
    parser.add_argument("--apply", action="store_true")
    arguments = parser.parse_args()
    if not arguments.apply:
        raise ValueError("refusing to derive an AOI without --apply")
    numeric = [
        arguments.minimum_elevation,
        arguments.minimum_component_square_metres,
        arguments.minimum_hole_square_metres,
    ]
    if not all(math.isfinite(value) and value > 0 for value in numeric):
        raise ValueError("classification thresholds must be finite and positive")

    terrain = gdal.Open(str(arguments.prepared_terrain), gdal.GA_ReadOnly)
    if terrain is None or terrain.RasterCount != 1:
        raise ValueError("prepared terrain must be one single-band raster")
    geotransform = terrain.GetGeoTransform()
    if abs(abs(geotransform[1]) - 5) > 1e-9 or abs(abs(geotransform[5]) - 5) > 1e-9:
        raise ValueError("prepared terrain must use the reviewed 5 metre grid")
    terrain_spatial_reference = osr.SpatialReference()
    terrain_spatial_reference.ImportFromWkt(terrain.GetProjection())
    expected_spatial_reference = osr.SpatialReference()
    expected_spatial_reference.ImportFromEPSG(3763)
    if not terrain_spatial_reference.IsSame(expected_spatial_reference):
        raise ValueError("prepared terrain must use EPSG:3763")

    provisional, provisional_spatial_reference = read_one_geometry(arguments.provisional_land)
    if not provisional_spatial_reference.IsSame(terrain_spatial_reference):
        provisional.Transform(osr.CoordinateTransformation(
            provisional_spatial_reference, terrain_spatial_reference,
        ))
    descriptor, mask_name = tempfile.mkstemp(prefix="rockdev-land-mask-", suffix=".tif")
    os.close(descriptor)
    os.unlink(mask_name)
    mask_path = Path(mask_name)
    try:
        create_positive_terrain_mask(terrain, mask_path, arguments.minimum_elevation)
        terrain = None
        classified = polygonize_mask(mask_path)
        classified = clean_polygons(
            classified,
            arguments.minimum_component_square_metres,
            arguments.minimum_hole_square_metres,
        )
        final = classified.Intersection(provisional).MakeValid()
        final = clean_polygons(
            final,
            arguments.minimum_component_square_metres,
            arguments.minimum_hole_square_metres,
        )
        area_square_kilometres = final.GetArea() / 1_000_000
        if not 80 <= area_square_kilometres <= 124:
            raise ValueError("derived Arrábida land area is outside the reviewed 80–124 km² range")
        for coordinates in arguments.land_control:
            if not final.Contains(transformed_point(coordinates, terrain_spatial_reference)):
                raise ValueError(f"land control is outside the derived AOI: {coordinates}")
        for coordinates in arguments.water_control:
            if final.Intersects(transformed_point(coordinates, terrain_spatial_reference)):
                raise ValueError(f"water control remains inside the derived AOI: {coordinates}")
        write_geojson_atomic(
            arguments.output,
            final,
            terrain_spatial_reference,
            arguments.minimum_elevation,
            arguments.minimum_component_square_metres,
            arguments.minimum_hole_square_metres,
        )
    finally:
        mask_path.unlink(missing_ok=True)
    byte_size, sha256 = sha256_file(arguments.output)
    print(json.dumps({
        "output": str(arguments.output),
        "byteSize": byte_size,
        "sha256": sha256,
        "areaSquareKilometres": round(area_square_kilometres, 6),
    }, separators=(",", ":")))


if __name__ == "__main__":
    main()
