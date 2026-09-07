#!/usr/bin/env python3
"""Build deterministic z15–16 visualization Terrarium with global Gaussian halos."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import sqlite3
import stat
import subprocess
import tempfile
import uuid
from pathlib import Path
from typing import Any, Iterable


SIGMA = 2.0
RADIUS = 6
TILE_SIZE = 256
MAXIMUM_SOURCE_BYTES = 64 * 1024 * 1024 * 1024
MAXIMUM_REQUEST_BYTES = 1024 * 1024
MAXIMUM_TILES = 50_000
WEB_MERCATOR_HALF_WORLD = 20037508.342789244


def canonical_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True,
                      separators=(",", ":"))


def finalize_receipt(basis: dict[str, Any]) -> dict[str, Any]:
    if "receiptSha256" in basis:
        raise ValueError("visualization terrain receipt basis is already finalized")
    return {
        **basis,
        "receiptSha256": hashlib.sha256(canonical_json(basis).encode()).hexdigest(),
    }


def sha256_file(path: Path, maximum: int) -> tuple[str, int]:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    digest = hashlib.sha256()
    try:
        metadata = os.fstat(descriptor)
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_size < 1 or metadata.st_size > maximum:
            raise ValueError(f"{path.name} is not one bounded regular file")
        while chunk := os.read(descriptor, 8 * 1024 * 1024):
            digest.update(chunk)
        after = os.fstat(descriptor)
        if (metadata.st_dev, metadata.st_ino, metadata.st_size, metadata.st_mtime_ns,
                metadata.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_size,
                                           after.st_mtime_ns, after.st_ctime_ns):
            raise ValueError(f"{path.name} changed while it was read")
        return digest.hexdigest(), metadata.st_size
    finally:
        os.close(descriptor)


def read_stable_bytes(path: Path, maximum: int) -> bytes:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    chunks: list[bytes] = []
    total = 0
    try:
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode) or before.st_size < 1 or before.st_size > maximum:
            raise ValueError(f"{path.name} is not one bounded regular file")
        while chunk := os.read(descriptor, min(1024 * 1024, maximum - total + 1)):
            total += len(chunk)
            if total > maximum:
                raise ValueError(f"{path.name} exceeds its byte bound")
            chunks.append(chunk)
        after = os.fstat(descriptor)
        if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns,
                before.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_size,
                                         after.st_mtime_ns, after.st_ctime_ns):
            raise ValueError(f"{path.name} changed while it was read")
        return b"".join(chunks)
    finally:
        os.close(descriptor)


def gaussian_kernel_values(sigma: float = SIGMA, radius: int = RADIUS) -> tuple[tuple[float, ...], ...]:
    one_dimensional = [math.exp(-(coordinate ** 2) / (2 * sigma * sigma))
                       for coordinate in range(-radius, radius + 1)]
    total = sum(one_dimensional)
    normalized = [value / total for value in one_dimensional]
    return tuple(tuple(row * column for column in normalized) for row in normalized)


def gaussian_kernel(sigma: float = SIGMA, radius: int = RADIUS) -> "np.ndarray":
    import numpy as np

    return np.asarray(gaussian_kernel_values(sigma, radius), dtype=np.float64)


def archive_halo_indices(start: int, length: int, bound: int,
                         radius: int = RADIUS) -> tuple[int, ...]:
    if start < 0 or length < 1 or start + length > bound:
        raise ValueError("terrain tile core lies outside the aligned archive")
    return tuple(min(bound - 1, max(0, value))
                 for value in range(start - radius, start + length + radius))


def average_finite(values: Iterable[float]) -> float:
    finite = [value for value in values if math.isfinite(value)]
    return sum(finite) / len(finite) if finite else math.nan


def terrarium_integer(elevation: float) -> int:
    return min(16_777_215, max(0, round((elevation + 32768.0) * 256.0)))


def elevation_from_terrarium_integer(value: int) -> float:
    if not isinstance(value, int) or value < 0 or value > 16_777_215:
        raise ValueError("Terrarium integer is outside its 24-bit range")
    return value / 256.0 - 32768.0


def smooth_halo(values: "np.ndarray", valid: "np.ndarray") -> "np.ndarray":
    """Smooth an already haloed tile and return its 256×256 core."""
    import numpy as np
    from numpy.lib.stride_tricks import sliding_window_view

    expected = TILE_SIZE + RADIUS * 2
    if values.shape != (expected, expected) or valid.shape != values.shape:
        raise ValueError("visualization tile must contain the exact radius-six halo")
    windows = sliding_window_view(values, (RADIUS * 2 + 1, RADIUS * 2 + 1))
    masks = sliding_window_view(valid, (RADIUS * 2 + 1, RADIUS * 2 + 1))
    kernel = gaussian_kernel()
    numerator = np.sum(np.where(masks, windows, 0.0) * kernel, axis=(-2, -1))
    denominator = np.sum(masks * kernel, axis=(-2, -1))
    result = np.divide(numerator, denominator, out=np.full_like(numerator, np.nan),
                       where=denominator > 0)
    core_valid = valid[RADIUS:-RADIUS, RADIUS:-RADIUS]
    result[~core_valid] = np.nan
    return result


def average_elevations(values: "np.ndarray") -> "np.ndarray":
    import numpy as np

    if values.shape != (TILE_SIZE * 2, TILE_SIZE * 2):
        raise ValueError("z15 derivation requires an exact 2×2 z16 elevation mosaic")
    blocks = values.reshape(TILE_SIZE, 2, TILE_SIZE, 2).transpose(0, 2, 1, 3)
    valid = np.isfinite(blocks)
    counts = valid.sum(axis=(2, 3))
    totals = np.where(valid, blocks, 0.0).sum(axis=(2, 3))
    return np.divide(totals, counts, out=np.full((TILE_SIZE, TILE_SIZE), np.nan),
                     where=counts > 0)


def encode_terrarium(values: "np.ndarray") -> bytes:
    import numpy as np
    from PIL import Image

    valid = np.isfinite(values)
    encoded = np.clip(np.rint((np.where(valid, values, -32768.0) + 32768.0) * 256.0),
                      0, 16_777_215).astype(np.uint32)
    rgba = np.empty((*values.shape, 4), dtype=np.uint8)
    rgba[..., 0] = (encoded >> 16) & 255
    rgba[..., 1] = (encoded >> 8) & 255
    rgba[..., 2] = encoded & 255
    rgba[..., 3] = np.where(valid, 255, 0)
    import io
    output = io.BytesIO()
    Image.fromarray(rgba, "RGBA").save(output, format="PNG", compress_level=9,
                                        optimize=False)
    return output.getvalue()


def decode_terrarium(payload: bytes) -> "np.ndarray":
    import numpy as np
    from PIL import Image
    import io

    rgba = np.asarray(Image.open(io.BytesIO(payload)).convert("RGBA"), dtype=np.uint32)
    elevations = (rgba[..., 0] * 65536 + rgba[..., 1] * 256 + rgba[..., 2]) / 256.0 - 32768.0
    elevations = elevations.astype(np.float64)
    elevations[rgba[..., 3] == 0] = np.nan
    return elevations


def longitude_to_tile_x(longitude: float, zoom: int) -> int:
    count = 1 << zoom
    return min(count - 1, max(0, math.floor((longitude + 180.0) / 360.0 * count)))


def latitude_to_tile_y(latitude: float, zoom: int) -> int:
    count = 1 << zoom
    latitude = min(85.05112878, max(-85.05112878, latitude))
    radians = math.radians(latitude)
    return min(count - 1, max(0, math.floor((1 - math.asinh(math.tan(radians)) / math.pi) / 2 * count)))


def tile_bounds(x: int, y: int, zoom: int) -> tuple[float, float, float, float]:
    span = WEB_MERCATOR_HALF_WORLD * 2 / (1 << zoom)
    west = -WEB_MERCATOR_HALF_WORLD + x * span
    east = west + span
    north = WEB_MERCATOR_HALF_WORLD - y * span
    south = north - span
    return west, south, east, north


def tile_archive_bounds(minimum_x: int, minimum_y: int, maximum_x: int,
                        maximum_y: int, zoom: int) -> tuple[float, float, float, float]:
    if minimum_x > maximum_x or minimum_y > maximum_y:
        raise ValueError("terrain archive tile range is inverted")
    archive_west, archive_south, _, _ = tile_bounds(minimum_x, maximum_y, zoom)
    _, _, archive_east, archive_north = tile_bounds(maximum_x, minimum_y, zoom)
    return archive_west, archive_south, archive_east, archive_north


def geometry_bounds(document: Any) -> tuple[float, float, float, float]:
    if document.get("type") == "Feature":
        document = document["geometry"]
    elif document.get("type") == "FeatureCollection":
        coordinates = [geometry_bounds(feature) for feature in document.get("features", [])]
        if not coordinates:
            raise ValueError("terrain coverage feature collection is empty")
        return (min(item[0] for item in coordinates), min(item[1] for item in coordinates),
                max(item[2] for item in coordinates), max(item[3] for item in coordinates))
    geometry_type = document.get("type")
    if geometry_type not in ("Polygon", "MultiPolygon"):
        raise ValueError("terrain coverage must be Polygon or MultiPolygon")
    numbers: list[tuple[float, float]] = []

    def visit(value: Any) -> None:
        if (isinstance(value, list) and len(value) >= 2 and
                all(isinstance(item, (int, float)) for item in value[:2])):
            numbers.append((float(value[0]), float(value[1])))
        elif isinstance(value, list):
            for item in value:
                visit(item)

    visit(document["coordinates"])
    if not numbers:
        raise ValueError("terrain coverage has no coordinates")
    return min(x for x, _ in numbers), min(y for _, y in numbers), \
        max(x for x, _ in numbers), max(y for _, y in numbers)


def initialize_mbtiles(path: Path, bounds: tuple[float, float, float, float]) -> sqlite3.Connection:
    connection = sqlite3.connect(path)
    connection.executescript("""
      PRAGMA journal_mode=OFF;
      PRAGMA synchronous=FULL;
      PRAGMA locking_mode=EXCLUSIVE;
      PRAGMA page_size=4096;
      CREATE TABLE metadata (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE tiles (
        zoom_level INTEGER NOT NULL, tile_column INTEGER NOT NULL,
        tile_row INTEGER NOT NULL, tile_data BLOB NOT NULL,
        PRIMARY KEY (zoom_level,tile_column,tile_row)
      ) WITHOUT ROWID;
    """)
    metadata = {
        "name": "Arrabida visualization terrain",
        "format": "png", "type": "overlay", "version": "1",
        "minzoom": "15", "maxzoom": "16",
        "bounds": ",".join(format(value, ".8f") for value in bounds),
        "description": "DGT LiDAR Gaussian sigma=2 radius=6; Terrarium 1/256 m",
    }
    connection.executemany("INSERT INTO metadata(name,value) VALUES (?,?)", sorted(metadata.items()))
    return connection


def tms_y(y: int, zoom: int) -> int:
    return (1 << zoom) - 1 - y


def validate_request(document: Any) -> dict[str, Any]:
    required = {"schemaVersion", "contract", "source", "coverage", "coverageSha256",
                "coverageByteSize", "output", "receipt", "temporaryDirectory",
                "builderImageDigest", "gdalwarp", "pmtiles"}
    if not isinstance(document, dict) or set(document) != required:
        raise ValueError("visualization terrain request has missing or extra fields")
    if document["schemaVersion"] != 1 or document["contract"] != \
            "topomare.rockdev.visualization-terrain-build.v1":
        raise ValueError("visualization terrain request contract is invalid")
    source = document["source"]
    if (not isinstance(source, dict) or set(source) != {"releaseId", "path", "sha256", "byteSize"}
            or not isinstance(source["releaseId"], str) or not source["releaseId"]
            or not isinstance(source["byteSize"], int) or source["byteSize"] < 1
            or not isinstance(source["sha256"], str)
            or re.fullmatch(r"[0-9a-f]{64}", source["sha256"]) is None):
        raise ValueError("visualization terrain source binding is invalid")
    path_values = (
        source["path"],
        document["coverage"],
        document["output"],
        document["receipt"],
        document["temporaryDirectory"],
        document["gdalwarp"],
        document["pmtiles"],
    )
    for path_value in path_values:
        path = Path(path_value)
        if not path.is_absolute() or path.resolve() != path or path == Path("/"):
            raise ValueError("visualization terrain paths must be absolute and normalized")
    if not isinstance(document["builderImageDigest"], str) or \
            re.fullmatch(r"sha256:[0-9a-f]{64}", document["builderImageDigest"]) is None:
        raise ValueError("visualization terrain builder image must be digest-pinned")
    if (not isinstance(document["coverageSha256"], str) or
            re.fullmatch(r"[0-9a-f]{64}", document["coverageSha256"]) is None or
            not isinstance(document["coverageByteSize"], int) or
            not 1 <= document["coverageByteSize"] <= MAXIMUM_REQUEST_BYTES):
        raise ValueError("visualization terrain coverage binding is invalid")
    for key in ("gdalwarp", "pmtiles"):
        metadata = Path(document[key]).stat(follow_symlinks=False)
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_mode & 0o111 == 0:
            raise ValueError(f"visualization terrain {key} must be an executable regular file")
    for key in ("output", "receipt"):
        if not Path(document[key]).parent.is_dir():
            raise ValueError(f"visualization terrain {key} parent must already exist")
    if len({document["source"]["path"], document["coverage"], document["output"],
            document["receipt"]}) != 4:
        raise ValueError("visualization terrain input and output paths must be distinct")
    return document


def atomic_json(path: Path, value: Any) -> None:
    encoded = (canonical_json(value) + "\n").encode()
    temporary = path.parent / f".{path.name}.{uuid.uuid4()}.partial"
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        offset = 0
        while offset < len(encoded):
            offset += os.write(descriptor, encoded[offset:])
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    try:
        os.link(temporary, path)
    finally:
        os.unlink(temporary)
    directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def build(request: dict[str, Any]) -> dict[str, Any]:
    import numpy as np
    import rasterio
    from rasterio.windows import Window

    source_path = Path(request["source"]["path"])
    source_sha, source_size = sha256_file(source_path, MAXIMUM_SOURCE_BYTES)
    if source_sha != request["source"]["sha256"] or source_size != request["source"]["byteSize"]:
        raise ValueError("visualization terrain source differs from its immutable binding")
    coverage_path = Path(request["coverage"])
    coverage_bytes = read_stable_bytes(coverage_path, MAXIMUM_REQUEST_BYTES)
    coverage_sha = hashlib.sha256(coverage_bytes).hexdigest()
    if (coverage_sha != request["coverageSha256"] or
            len(coverage_bytes) != request["coverageByteSize"]):
        raise ValueError("visualization terrain coverage differs from its immutable binding")
    coverage = json.loads(coverage_bytes)
    west, south, east, north = geometry_bounds(coverage)
    minimum_x, maximum_x = longitude_to_tile_x(west, 16), longitude_to_tile_x(east, 16)
    minimum_y, maximum_y = latitude_to_tile_y(north, 16), latitude_to_tile_y(south, 16)
    width_tiles, height_tiles = maximum_x - minimum_x + 1, maximum_y - minimum_y + 1
    if width_tiles * height_tiles * 2 > MAXIMUM_TILES:
        raise ValueError("visualization terrain build exceeds its tile bound")
    archive_west, archive_south, archive_east, archive_north = tile_archive_bounds(
        minimum_x, minimum_y, maximum_x, maximum_y, 16)
    temporary_root = Path(request["temporaryDirectory"])
    if not temporary_root.is_dir():
        raise ValueError("visualization terrain temporary directory must already exist")
    output = Path(request["output"])
    receipt_path = Path(request["receipt"])
    if output.exists() or receipt_path.exists():
        raise FileExistsError("visualization terrain immutable output already exists")
    with tempfile.TemporaryDirectory(prefix="terrain-render-", dir=temporary_root) as temp_text:
        temp = Path(temp_text)
        warped = temp / "z16-aligned.tif"
        mbtiles = temp / "terrain.mbtiles"
        subprocess.run([
            request["gdalwarp"], "-q", "-t_srs", "EPSG:3857", "-te",
            format(archive_west, ".12f"), format(archive_south, ".12f"),
            format(archive_east, ".12f"), format(archive_north, ".12f"),
            "-ts", str(width_tiles * TILE_SIZE), str(height_tiles * TILE_SIZE),
            "-r", "bilinear", "-dstnodata", "nan", "-ot", "Float32",
            "-co", "TILED=YES", "-co", "COMPRESS=DEFLATE", "-co", "PREDICTOR=3",
            str(source_path), str(warped),
        ], check=True, stdin=subprocess.DEVNULL)
        connection = initialize_mbtiles(mbtiles, (west, south, east, north))
        try:
            with rasterio.open(warped) as dataset:
                if dataset.count != 1 or dataset.crs.to_epsg() != 3857:
                    raise ValueError("aligned visualization raster is invalid")
                z16_payloads: dict[tuple[int, int], bytes] = {}
                for tile_y in range(minimum_y, maximum_y + 1):
                    for tile_x in range(minimum_x, maximum_x + 1):
                        column = (tile_x - minimum_x) * TILE_SIZE
                        row = (tile_y - minimum_y) * TILE_SIZE
                        row_indices = np.asarray(
                            archive_halo_indices(row, TILE_SIZE, dataset.height), dtype=np.int64)
                        column_indices = np.asarray(
                            archive_halo_indices(column, TILE_SIZE, dataset.width), dtype=np.int64)
                        raw = dataset.read(1, window=Window(int(column_indices[0]), int(row_indices[0]),
                                                           int(column_indices[-1] - column_indices[0] + 1),
                                                           int(row_indices[-1] - row_indices[0] + 1)),
                                           masked=True)
                        row_local = row_indices - row_indices[0]
                        column_local = column_indices - column_indices[0]
                        values = np.asarray(raw.filled(np.nan), dtype=np.float64)[np.ix_(row_local, column_local)]
                        valid = np.isfinite(values) & ~np.ma.getmaskarray(raw)[np.ix_(row_local, column_local)]
                        payload = encode_terrarium(smooth_halo(values, valid))
                        z16_payloads[(tile_x, tile_y)] = payload
                        connection.execute("INSERT INTO tiles VALUES (?,?,?,?)",
                                           (16, tile_x, tms_y(tile_y, 16), payload))
                for parent_y in range(minimum_y // 2, maximum_y // 2 + 1):
                    for parent_x in range(minimum_x // 2, maximum_x // 2 + 1):
                        mosaic = np.full((TILE_SIZE * 2, TILE_SIZE * 2), np.nan)
                        for dy in range(2):
                            for dx in range(2):
                                child = z16_payloads.get((parent_x * 2 + dx, parent_y * 2 + dy))
                                if child is not None:
                                    mosaic[dy*TILE_SIZE:(dy+1)*TILE_SIZE,
                                           dx*TILE_SIZE:(dx+1)*TILE_SIZE] = decode_terrarium(child)
                        connection.execute("INSERT INTO tiles VALUES (?,?,?,?)",
                                           (15, parent_x, tms_y(parent_y, 15),
                                            encode_terrarium(average_elevations(mosaic))))
            connection.commit()
            connection.execute("VACUUM")
        finally:
            connection.close()
        temporary_output = output.parent / f".{output.name}.{uuid.uuid4()}.partial"
        try:
            subprocess.run([request["pmtiles"], "convert", str(mbtiles), str(temporary_output)],
                           check=True, stdin=subprocess.DEVNULL)
            subprocess.run([request["pmtiles"], "verify", str(temporary_output)],
                           check=True, stdin=subprocess.DEVNULL)
            descriptor = os.open(temporary_output, os.O_RDONLY | os.O_NOFOLLOW)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
            os.link(temporary_output, output)
        finally:
            if temporary_output.exists():
                temporary_output.unlink()
    output_sha, output_size = sha256_file(output, MAXIMUM_SOURCE_BYTES)
    script_sha = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    basis = {
        "schemaVersion": 1,
        "contract": "topomare.rockdev.visualization-terrain-receipt.v1",
        "sourceReleaseId": request["source"]["releaseId"],
        "sourceSha256": source_sha,
        "coverageSha256": coverage_sha,
        "coverageByteSize": len(coverage_bytes),
        "builderImageDigest": request["builderImageDigest"],
        "implementationSha256": script_sha,
        "algorithm": "GAUSSIAN_SIGMA2_RADIUS6_TERRARIUM_V1",
        "sigmaPixels": 2,
        "radiusPixels": RADIUS,
        "archiveBoundaryRule": "CLAMP",
        "internalMissingRule": "PRESERVE",
        "validZeroElevation": True,
        "zooms": [15, 16],
        "z16TileCount": width_tiles * height_tiles,
        "z15Derivation": "AVERAGE_ELEVATION_2X2",
        "encodingPrecisionMetres": 1 / 256,
        "sourceVersion": "dgt-lidar-render-2m-gaussian4m-v1",
        "nativeResolutionMetres": 2,
        "displayExaggeration": 0.75,
        "output": {"fileName": output.name, "sha256": output_sha, "byteSize": output_size},
    }
    receipt = finalize_receipt(basis)
    atomic_json(receipt_path, receipt)
    return receipt


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True, type=Path)
    return parser.parse_args()


def main() -> None:
    arguments = parse_arguments()
    path = arguments.request
    if not path.is_absolute() or path.resolve() != path:
        raise ValueError("visualization terrain request path must be absolute and normalized")
    digest, size = sha256_file(path, MAXIMUM_REQUEST_BYTES)
    request_bytes = read_stable_bytes(path, MAXIMUM_REQUEST_BYTES)
    if hashlib.sha256(request_bytes).hexdigest() != digest or len(request_bytes) != size:
        raise ValueError("visualization terrain request changed between validation reads")
    request = validate_request(json.loads(request_bytes))
    receipt = build(request)
    print(canonical_json({"requestSha256": digest, "requestByteSize": size,
                          "receiptSha256": receipt["receiptSha256"]}))


if __name__ == "__main__":
    main()
