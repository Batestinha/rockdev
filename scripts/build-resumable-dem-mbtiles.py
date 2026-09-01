#!/usr/bin/env python3
"""Build a complete RGB-encoded DEM MBTiles archive with bounded, resumable commits."""

from __future__ import annotations

import argparse
import fcntl
import itertools
import math
import os
from multiprocessing import Pool
from pathlib import Path
import sqlite3
import stat
import sys
from typing import Iterable, Iterator

import mercantile
import numpy as np
import rasterio
from rasterio import transform
from rasterio._io import virtual_file_to_buffer
from rasterio.enums import Resampling
from rasterio.warp import reproject, transform_bounds
from rio_rgbify.encoders import data_to_rgb


_SOURCE: rasterio.io.DatasetReader | None = None
_BASE_VALUE = 0.0
_INTERVAL = 1.0


def fail(message: str) -> "None":
    raise RuntimeError(f"resumable DEM tiler failed: {message}")


def normalized_absolute_path(value: str) -> str:
    path = Path(value)
    if not path.is_absolute() or str(path.resolve(strict=False)) != value or value == "/":
        fail("paths must be absolute, normalized, and scoped")
    return value


def worker_initialize(source: str, base_value: float, interval: float) -> None:
    global _SOURCE, _BASE_VALUE, _INTERVAL
    _SOURCE = rasterio.open(source)
    _BASE_VALUE = base_value
    _INTERVAL = interval


def encode_tile(tile: tuple[int, int, int]) -> tuple[int, int, int, bytes]:
    if _SOURCE is None:
        fail("worker source was not initialized")
    x, y, zoom = tile
    bounds = [
        coordinate
        for point in (
            mercantile.xy(*mercantile.ul(x, y + 1, zoom)),
            mercantile.xy(*mercantile.ul(x + 1, y, zoom)),
        )
        for coordinate in point
    ]
    destination_transform = transform.from_bounds(*bounds, 256, 256)
    output = np.empty((256, 256), dtype=_SOURCE.meta["dtype"])
    reproject(
        rasterio.band(_SOURCE, 1),
        output,
        dst_transform=destination_transform,
        dst_crs="EPSG:3857",
        resampling=Resampling.bilinear,
    )
    rgb = data_to_rgb(output, _BASE_VALUE, _INTERVAL)
    profile = {
        "driver": "PNG",
        "dtype": "uint8",
        "height": 256,
        "width": 256,
        "count": 3,
        "crs": "EPSG:3857",
        "transform": destination_transform,
    }
    with rasterio.open("/vsimem/rockdev-dem-tile", "w", **profile) as destination:
        destination.write(rgb)
    contents = bytes(virtual_file_to_buffer("/vsimem/rockdev-dem-tile"))
    tile_row = (2**zoom) - y - 1
    return zoom, x, tile_row, contents


def tile_range(minimum: mercantile.Tile, maximum: mercantile.Tile) -> Iterable[tuple[int, int]]:
    return itertools.product(
        range(minimum.x, maximum.x + 1),
        range(minimum.y, maximum.y + 1),
    )


def expected_tiles(
    bounds: tuple[float, float, float, float],
    source_crs: rasterio.crs.CRS,
    minimum_zoom: int,
    maximum_zoom: int,
) -> Iterator[tuple[int, int, int]]:
    west, south, east, north = transform_bounds(
        source_crs, "EPSG:4326", *bounds, densify_pts=21,
    )
    epsilon = 1.0e-10
    west += epsilon
    south += epsilon
    east -= epsilon
    north -= epsilon
    for zoom in range(minimum_zoom, maximum_zoom + 1):
        minimum = mercantile.tile(west, north, zoom)
        maximum = mercantile.tile(east, south, zoom)
        for x, y in tile_range(minimum, maximum):
            yield x, y, zoom


def metadata_for(
    geographic_bounds: tuple[float, float, float, float],
    minimum_zoom: int,
    maximum_zoom: int,
) -> dict[str, str]:
    return {
        "format": "png",
        "name": "",
        "description": "",
        "version": "1",
        "bounds": ",".join(str(value) for value in geographic_bounds),
        "minzoom": str(minimum_zoom),
        "maxzoom": str(maximum_zoom),
        "type": "baselayer",
    }


def validate_schema(connection: sqlite3.Connection, expected_metadata: dict[str, str]) -> None:
    integrity = connection.execute("PRAGMA quick_check").fetchall()
    if integrity != [("ok",)]:
        fail("existing MBTiles archive failed SQLite quick_check")
    tables = {
        row[0]
        for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
        )
    }
    if tables != {"metadata", "tiles"}:
        fail("existing MBTiles archive has an unexpected table inventory")
    tile_columns = [
        (row[1], str(row[2]).upper())
        for row in connection.execute("PRAGMA table_info(tiles)")
    ]
    metadata_columns = [
        (row[1], str(row[2]).upper())
        for row in connection.execute("PRAGMA table_info(metadata)")
    ]
    if tile_columns != [
        ("zoom_level", "INTEGER"),
        ("tile_column", "INTEGER"),
        ("tile_row", "INTEGER"),
        ("tile_data", "BLOB"),
    ] or metadata_columns != [("name", "TEXT"), ("value", "TEXT")]:
        fail("existing MBTiles archive has an unexpected schema")
    metadata_rows = connection.execute("SELECT name, value FROM metadata").fetchall()
    if len(metadata_rows) != len(expected_metadata) or dict(metadata_rows) != expected_metadata:
        fail("existing MBTiles metadata differs from the requested build")
    duplicate_count = connection.execute(
        "SELECT count(*) FROM ("
        "SELECT 1 FROM tiles GROUP BY zoom_level, tile_column, tile_row HAVING count(*) <> 1)"
    ).fetchone()[0]
    malformed_count = connection.execute(
        "SELECT count(*) FROM tiles WHERE tile_data IS NULL OR length(tile_data) < 1 "
        "OR length(tile_data) > 1048576"
    ).fetchone()[0]
    if duplicate_count != 0 or malformed_count != 0:
        fail("existing MBTiles contains duplicate or malformed tile rows")


def open_database(output: str, expected_metadata: dict[str, str]) -> sqlite3.Connection:
    output_path = Path(output)
    existed = output_path.exists()
    if existed:
        mode = output_path.lstat().st_mode
        if not stat.S_ISREG(mode) or stat.S_ISLNK(mode):
            fail("existing MBTiles output is not one regular non-symlink file")
    connection = sqlite3.connect(output, timeout=30)
    connection.execute("PRAGMA busy_timeout = 30000")
    connection.execute("PRAGMA journal_mode = DELETE")
    connection.execute("PRAGMA synchronous = FULL")
    connection.execute("PRAGMA temp_store = MEMORY")
    if not existed:
        connection.execute(
            "CREATE TABLE tiles (zoom_level integer, tile_column integer, "
            "tile_row integer, tile_data blob)"
        )
        connection.execute("CREATE TABLE metadata (name text, value text)")
        connection.executemany(
            "INSERT INTO metadata (name, value) VALUES (?, ?)",
            expected_metadata.items(),
        )
        connection.commit()
    validate_schema(connection, expected_metadata)
    connection.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS rockdev_tiles_unique "
        "ON tiles (zoom_level, tile_column, tile_row)"
    )
    connection.commit()
    return connection


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--source", required=True, type=normalized_absolute_path)
    parser.add_argument("--output", required=True, type=normalized_absolute_path)
    parser.add_argument("--minimum-zoom", required=True, type=int)
    parser.add_argument("--maximum-zoom", required=True, type=int)
    parser.add_argument("--base-value", required=True, type=float)
    parser.add_argument("--interval", required=True, type=float)
    parser.add_argument("--format", required=True, choices=["png"])
    parser.add_argument("--workers", required=True, type=int)
    parser.add_argument("--commit-tiles", required=True, type=int)
    parser.add_argument("--apply", action="store_true")
    arguments = parser.parse_args()
    if not arguments.apply:
        fail("--apply is required")
    if not 0 <= arguments.minimum_zoom <= arguments.maximum_zoom <= 22:
        fail("zoom range is invalid")
    if not 1 <= arguments.workers <= 4:
        fail("workers must be between one and four")
    if not 1 <= arguments.commit_tiles <= 4_096:
        fail("commit batch must be between one and 4096 tiles")
    if not math.isfinite(arguments.base_value) or not math.isfinite(arguments.interval) or \
            arguments.interval <= 0:
        fail("encoding base and interval must be finite with a positive interval")
    if arguments.source == arguments.output:
        fail("source and output must differ")
    return arguments


def fsync_file_and_parent(path: str) -> None:
    file_descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        os.fsync(file_descriptor)
    finally:
        os.close(file_descriptor)
    parent_descriptor = os.open(str(Path(path).parent), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(parent_descriptor)
    finally:
        os.close(parent_descriptor)


def main() -> None:
    arguments = parse_arguments()
    os.umask(0o077)
    source_descriptor = os.open(arguments.source, os.O_RDONLY | os.O_NOFOLLOW)
    lock_descriptor = os.open(
        f"{arguments.output}.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600,
    )
    try:
        fcntl.flock(lock_descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        fail("another encoder holds the MBTiles output lock")
    try:
        source_before = os.fstat(source_descriptor)
        if not stat.S_ISREG(source_before.st_mode) or source_before.st_size < 1:
            fail("source is not one non-empty regular file")
        with rasterio.open(arguments.source) as source:
            source_bounds = tuple(source.bounds)
            source_crs = source.crs
            geographic_bounds = transform_bounds(
                source_crs, "EPSG:4326", *source_bounds, densify_pts=21,
            )
        requested_tiles = list(expected_tiles(
            source_bounds,
            source_crs,
            arguments.minimum_zoom,
            arguments.maximum_zoom,
        ))
        requested_keys = {
            (zoom, x, (2**zoom) - y - 1)
            for x, y, zoom in requested_tiles
        }
        if len(requested_keys) != len(requested_tiles) or not requested_tiles:
            fail("requested tile range is empty or duplicated")
        connection = open_database(
            arguments.output,
            metadata_for(geographic_bounds, arguments.minimum_zoom, arguments.maximum_zoom),
        )
        try:
            existing_keys = {
                (row[0], row[1], row[2])
                for row in connection.execute(
                    "SELECT zoom_level, tile_column, tile_row FROM tiles"
                )
            }
            unexpected = existing_keys - requested_keys
            if unexpected:
                fail("existing MBTiles contains tiles outside the requested range")
            missing_tiles = [
                tile for tile in requested_tiles
                if (tile[2], tile[0], (2**tile[2]) - tile[1] - 1) not in existing_keys
            ]
            completed = len(existing_keys)
            total = len(requested_tiles)
            sys.stdout.write(
                f"resumable DEM tiler: {completed}/{total} committed; "
                f"{len(missing_tiles)} missing\n"
            )
            sys.stdout.flush()
            if missing_tiles:
                pool = Pool(
                    processes=arguments.workers,
                    initializer=worker_initialize,
                    initargs=(arguments.source, arguments.base_value, arguments.interval),
                )
                pending: list[tuple[int, int, int, bytes]] = []
                try:
                    for encoded in pool.imap_unordered(encode_tile, missing_tiles, chunksize=4):
                        if not 0 < len(encoded[3]) <= 1_048_576:
                            fail("encoder produced an empty or oversized tile")
                        pending.append(encoded)
                        if len(pending) < arguments.commit_tiles:
                            continue
                        connection.executemany(
                            "INSERT INTO tiles "
                            "(zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)",
                            pending,
                        )
                        connection.commit()
                        completed += len(pending)
                        pending.clear()
                        sys.stdout.write(f"resumable DEM tiler: {completed}/{total} committed\n")
                        sys.stdout.flush()
                    if pending:
                        connection.executemany(
                            "INSERT INTO tiles "
                            "(zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)",
                            pending,
                        )
                        connection.commit()
                        completed += len(pending)
                        sys.stdout.write(f"resumable DEM tiler: {completed}/{total} committed\n")
                        sys.stdout.flush()
                except BaseException:
                    pool.terminate()
                    pool.join()
                    raise
                else:
                    pool.close()
                    pool.join()
            final_count = connection.execute("SELECT count(*) FROM tiles").fetchone()[0]
            final_distinct = connection.execute(
                "SELECT count(*) FROM (SELECT 1 FROM tiles "
                "GROUP BY zoom_level, tile_column, tile_row)"
            ).fetchone()[0]
            if final_count != total or final_distinct != total:
                fail("completed MBTiles does not contain the exact requested tile inventory")
            if missing_tiles:
                validate_schema(
                    connection,
                    metadata_for(
                        geographic_bounds, arguments.minimum_zoom, arguments.maximum_zoom,
                    ),
                )
        finally:
            connection.close()
        source_after = os.fstat(source_descriptor)
        if (
            source_before.st_dev,
            source_before.st_ino,
            source_before.st_size,
            source_before.st_mtime_ns,
            source_before.st_ctime_ns,
        ) != (
            source_after.st_dev,
            source_after.st_ino,
            source_after.st_size,
            source_after.st_mtime_ns,
            source_after.st_ctime_ns,
        ):
            fail("source changed while DEM tiles were encoded")
        fsync_file_and_parent(arguments.output)
        sys.stdout.write(f"built {len(requested_tiles)} resumable DEM tiles\n")
    finally:
        os.close(source_descriptor)
        os.close(lock_descriptor)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # noqa: BLE001 - CLI boundary reports one sanitized failure.
        sys.stderr.write(f"{error}\n")
        raise SystemExit(1) from None
