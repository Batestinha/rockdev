#!/usr/bin/env python3
"""Build the reviewed LNEG 38-B raster as a transparent PNG PMTiles overlay."""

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
from typing import Any


MAXIMUM_JSON_BYTES = 16 * 1024 * 1024
MAXIMUM_RASTER_BYTES = 4 * 1024 * 1024 * 1024
MAXIMUM_OUTPUT_BYTES = 8 * 1024 * 1024 * 1024
WEB_MERCATOR_PIXEL_ZOOM_ZERO = 156543.03392804097
PMTILES_HEADER_BYTES = 127
SHA256 = re.compile(r"^[0-9a-f]{64}$")


class GeologyBuildError(ValueError):
    pass


def canonical_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, allow_nan=False, sort_keys=True,
                      separators=(",", ":"))


def read_stable(path: Path, maximum: int) -> bytes:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    chunks: list[bytes] = []
    total = 0
    try:
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode) or before.st_size < 1 or before.st_size > maximum:
            raise GeologyBuildError(f"{path.name} is not one bounded regular file")
        while chunk := os.read(descriptor, min(1024 * 1024, maximum - total + 1)):
            total += len(chunk)
            if total > maximum:
                raise GeologyBuildError(f"{path.name} exceeded its byte bound")
            chunks.append(chunk)
        after = os.fstat(descriptor)
        if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns,
                before.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_size,
                                         after.st_mtime_ns, after.st_ctime_ns):
            raise GeologyBuildError(f"{path.name} changed while it was read")
        return b"".join(chunks)
    finally:
        os.close(descriptor)


def hash_file(path: Path, maximum: int) -> tuple[str, int]:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    digest = hashlib.sha256()
    try:
        before = os.fstat(descriptor)
        if not stat.S_ISREG(before.st_mode) or before.st_size < 1 or before.st_size > maximum:
            raise GeologyBuildError(f"{path.name} is not one bounded regular file")
        while chunk := os.read(descriptor, 8 * 1024 * 1024):
            digest.update(chunk)
        after = os.fstat(descriptor)
        if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns,
                before.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_size,
                                         after.st_mtime_ns, after.st_ctime_ns):
            raise GeologyBuildError(f"{path.name} changed while it was read")
        return digest.hexdigest(), before.st_size
    finally:
        os.close(descriptor)


def normalized_absolute(value: Any, label: str) -> Path:
    if not isinstance(value, str):
        raise GeologyBuildError(f"{label} must be an absolute normalized path")
    path = Path(value)
    if not path.is_absolute() or path.resolve(strict=False) != path or path == Path("/"):
        raise GeologyBuildError(f"{label} must be an absolute normalized path")
    return path


def select_maximum_zoom(native_pixel_metres: float) -> int:
    if not math.isfinite(native_pixel_metres) or native_pixel_metres <= 0:
        raise GeologyBuildError("LNEG native pixel size must be finite and positive")
    for zoom in range(14, 18):
        if WEB_MERCATOR_PIXEL_ZOOM_ZERO / (1 << zoom) <= native_pixel_metres:
            return zoom
    raise GeologyBuildError("LNEG native pixels require a zoom finer than the reviewed 14–17 range")


def parse_world_file(payload: bytes) -> dict[str, float]:
    try:
        values = [float(line.strip()) for line in payload.decode("ascii").splitlines() if line.strip()]
    except (UnicodeDecodeError, ValueError) as error:
        raise GeologyBuildError("LNEG JGW must contain six finite ASCII numbers") from error
    if len(values) != 6 or not all(math.isfinite(value) for value in values):
        raise GeologyBuildError("LNEG JGW must contain six finite ASCII numbers")
    pixel_x = math.hypot(values[0], values[1])
    pixel_y = math.hypot(values[2], values[3])
    if pixel_x <= 0 or pixel_y <= 0 or max(pixel_x, pixel_y) / min(pixel_x, pixel_y) > 1.05:
        raise GeologyBuildError("LNEG JGW pixels must be positive and approximately square")
    return {
        "a": values[0], "d": values[1], "b": values[2], "e": values[3],
        "c": values[4], "f": values[5], "nativePixelMetres": max(pixel_x, pixel_y),
    }


def validate_geojson(document: Any) -> None:
    if not isinstance(document, dict) or document.get("type") not in (
            "Feature", "FeatureCollection", "Polygon", "MultiPolygon"):
        raise GeologyBuildError("LNEG land AOI must be bounded GeoJSON polygon data")
    encoded = canonical_json(document)
    if not ("Polygon" in encoded and "coordinates" in encoded):
        raise GeologyBuildError("LNEG land AOI has no polygon geometry")


def validate_review(document: Any) -> dict[str, Any]:
    if not isinstance(document, dict) or document.get("schemaVersion") != 1 or \
            document.get("contract") != "topomare.rockdev.lneg-38b-source-review.v1":
        raise GeologyBuildError("LNEG source review contract is invalid")
    if (document.get("sourceId") != "arrabida-lneg-cgp50k-38b" or
            document.get("sourceVersion") != "lneg-cgp50k-38b-v1" or
            document.get("sheet") != "38-B" or document.get("scaleDenominator") != 50_000 or
            document.get("spatialReference") != "EPSG:3763" or
            document.get("useRestrictions") != ["NON_COMMERCIAL"]):
        raise GeologyBuildError("LNEG source review identity or rights are invalid")
    review_digest = document.get("reviewSha256")
    if not isinstance(review_digest, str) or SHA256.fullmatch(review_digest) is None:
        raise GeologyBuildError("LNEG source review digest is invalid")
    basis = {key: value for key, value in document.items() if key != "reviewSha256"}
    if hashlib.sha256(canonical_json(basis).encode()).hexdigest() != review_digest:
        raise GeologyBuildError("LNEG source review digest does not bind its content")
    if not isinstance(document.get("rasterMember"), dict) or \
            not isinstance(document.get("worldFileMember"), dict):
        raise GeologyBuildError("LNEG source review member bindings are absent")
    return document


def validate_request(document: Any) -> dict[str, Any]:
    expected = {
        "schemaVersion", "contract", "sourceReviewPath", "rasterPath", "worldFilePath",
        "landAoiPath", "landAoiSha256", "landAoiByteSize", "outputPath", "receiptPath",
        "temporaryDirectory", "minimumZoom", "builderImageDigest", "tools",
    }
    if not isinstance(document, dict) or set(document) != expected:
        raise GeologyBuildError("LNEG geology request has missing or extra fields")
    if document["schemaVersion"] != 1 or document["contract"] != \
            "topomare.rockdev.lneg-geology-raster-build-request.v1":
        raise GeologyBuildError("LNEG geology request contract is invalid")
    for key in ("sourceReviewPath", "rasterPath", "worldFilePath", "landAoiPath",
                "outputPath", "receiptPath", "temporaryDirectory"):
        normalized_absolute(document[key], key)
    if len({document[key] for key in ("sourceReviewPath", "rasterPath", "worldFilePath",
                                      "landAoiPath", "outputPath", "receiptPath")}) != 6:
        raise GeologyBuildError("LNEG geology input and output paths must be distinct")
    if not isinstance(document["minimumZoom"], int) or not 0 <= document["minimumZoom"] <= 17:
        raise GeologyBuildError("LNEG geology minimum zoom is invalid")
    if not isinstance(document["builderImageDigest"], str) or \
            re.fullmatch(r"sha256:[0-9a-f]{64}", document["builderImageDigest"]) is None:
        raise GeologyBuildError("LNEG geology builder image must be digest-pinned")
    if (not isinstance(document["landAoiSha256"], str) or
            SHA256.fullmatch(document["landAoiSha256"]) is None or
            not isinstance(document["landAoiByteSize"], int) or
            not 1 <= document["landAoiByteSize"] <= MAXIMUM_JSON_BYTES):
        raise GeologyBuildError("LNEG land AOI binding is invalid")
    if not isinstance(document["tools"], dict) or set(document["tools"]) != {
            "gdalinfo", "gdalwarp", "gdalTranslate", "gdalAddo", "pmtiles"}:
        raise GeologyBuildError("LNEG geology tool set is invalid")
    for key, value in document["tools"].items():
        path = normalized_absolute(value, key)
        metadata = path.stat(follow_symlinks=False)
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_mode & 0o111 == 0:
            raise GeologyBuildError(f"LNEG geology {key} must be an executable regular file")
    return document


def command_plan(request: dict[str, Any], maximum_zoom: int, resolution: float,
                 warped: Path, mbtiles: Path) -> list[list[str]]:
    minimum_zoom = request["minimumZoom"]
    if minimum_zoom > maximum_zoom:
        raise GeologyBuildError("LNEG geology minimum zoom exceeds selected native zoom")
    tools = request["tools"]
    commands = [[
        tools["gdalwarp"], "-q", "-overwrite", "-s_srs", "EPSG:3763", "-t_srs", "EPSG:3857",
        "-cutline", request["landAoiPath"], "-crop_to_cutline", "-dstalpha", "-tap",
        "-tr", format(resolution, ".12f"), format(resolution, ".12f"), "-r", "cubic",
        "-co", "TILED=YES", "-co", "COMPRESS=DEFLATE", "-co", "PHOTOMETRIC=RGB",
        request["rasterPath"], str(warped),
    ], [
        tools["gdalTranslate"], "-q", "-of", "MBTILES", "-co", "TILE_FORMAT=PNG",
        "-co", "BLOCKSIZE=256", "-co", "ZOOM_LEVEL_STRATEGY=UPPER",
        str(warped), str(mbtiles),
    ]]
    factors = [str(1 << level) for level in range(1, maximum_zoom - minimum_zoom + 1)]
    if factors:
        commands.append([tools["gdalAddo"], "-q", "-r", "average", str(mbtiles), *factors])
    return commands


def run_quiet(command: list[str]) -> None:
    subprocess.run(command, check=True, stdin=subprocess.DEVNULL)


def inspect_pmtiles(path: Path, expected_minimum: int, expected_maximum: int) -> dict[str, int]:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        before = os.fstat(descriptor)
        if (not stat.S_ISREG(before.st_mode) or before.st_size < PMTILES_HEADER_BYTES or
                before.st_size > MAXIMUM_OUTPUT_BYTES):
            raise GeologyBuildError("LNEG geology PMTiles output is outside its byte bound")
        payload = bytearray()
        while len(payload) < PMTILES_HEADER_BYTES:
            chunk = os.read(descriptor, PMTILES_HEADER_BYTES - len(payload))
            if not chunk:
                break
            payload.extend(chunk)
        after = os.fstat(descriptor)
        if (before.st_dev, before.st_ino, before.st_size, before.st_mtime_ns,
                before.st_ctime_ns) != (after.st_dev, after.st_ino, after.st_size,
                                         after.st_mtime_ns, after.st_ctime_ns):
            raise GeologyBuildError("LNEG geology PMTiles changed while its header was read")
    finally:
        os.close(descriptor)
    if len(payload) < PMTILES_HEADER_BYTES or payload[:7] != b"PMTiles" or payload[7] != 3:
        raise GeologyBuildError("LNEG geology output does not have a PMTiles v3 header")
    integer = lambda offset: int.from_bytes(payload[offset:offset + 8], "little")
    header = {
        "rootOffset": integer(8), "rootLength": integer(16),
        "tileDataOffset": integer(56), "tileDataLength": integer(64),
        "minimumZoom": payload[100], "maximumZoom": payload[101],
    }
    if (header["rootLength"] < 1 or header["rootOffset"] + header["rootLength"] > before.st_size or
            header["tileDataOffset"] + header["tileDataLength"] > before.st_size or
            header["minimumZoom"] != expected_minimum or header["maximumZoom"] != expected_maximum):
        raise GeologyBuildError("LNEG geology PMTiles header differs from the requested zoom range")
    return header


def inspect_source(request: dict[str, Any], root: Path, affine: dict[str, float]) -> dict[str, int]:
    report_path = root / "gdalinfo.json"
    descriptor = os.open(report_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        subprocess.run(
            [request["tools"]["gdalinfo"], "-json", "-noct", request["rasterPath"]],
            check=True, stdin=subprocess.DEVNULL, stdout=descriptor,
        )
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    report = json.loads(read_stable(report_path, MAXIMUM_JSON_BYTES))
    size = report.get("size")
    bands = report.get("bands")
    driver = report.get("driverShortName")
    transform = report.get("geoTransform")
    if (not isinstance(size, list) or len(size) != 2 or
            not all(isinstance(value, int) and value > 0 for value in size) or
            not isinstance(bands, list) or len(bands) not in (3, 4) or driver != "JPEG" or
            not isinstance(transform, list) or len(transform) != 6):
        raise GeologyBuildError("LNEG reviewed JPG is not one georeferenced RGB raster")
    expected = [
        affine["c"] - affine["a"] / 2 - affine["b"] / 2,
        affine["a"], affine["b"],
        affine["f"] - affine["d"] / 2 - affine["e"] / 2,
        affine["d"], affine["e"],
    ]
    if any(not isinstance(actual, (int, float)) or not math.isclose(float(actual), wanted,
            rel_tol=0, abs_tol=1e-7) for actual, wanted in zip(transform, expected)):
        raise GeologyBuildError("LNEG JPG geotransform differs from its reviewed JGW")
    return {"width": size[0], "height": size[1], "bandCount": len(bands)}


def write_atomic_json(path: Path, value: Any) -> None:
    payload = (canonical_json(value) + "\n").encode()
    temporary = path.parent / f".{path.name}.{uuid.uuid4()}.partial"
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        offset = 0
        while offset < len(payload):
            offset += os.write(descriptor, payload[offset:])
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    try:
        os.link(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def build(request: dict[str, Any]) -> dict[str, Any]:
    review_bytes = read_stable(Path(request["sourceReviewPath"]), MAXIMUM_JSON_BYTES)
    review = validate_review(json.loads(review_bytes))
    raster = Path(request["rasterPath"])
    world = Path(request["worldFilePath"])
    if raster.stem.casefold() != world.stem.casefold():
        raise GeologyBuildError("LNEG raster and world-file basenames differ")
    raster_sha, raster_size = hash_file(raster, MAXIMUM_RASTER_BYTES)
    world_bytes = read_stable(world, 4096)
    world_sha = hashlib.sha256(world_bytes).hexdigest()
    for actual_path, actual_sha, actual_size, binding in (
            (raster, raster_sha, raster_size, review["rasterMember"]),
            (world, world_sha, len(world_bytes), review["worldFileMember"])):
        if (Path(binding.get("path", "")).name != actual_path.name or
                binding.get("sha256") != actual_sha or binding.get("byteSize") != actual_size):
            raise GeologyBuildError("LNEG extracted source differs from its reviewed member binding")
    affine = parse_world_file(world_bytes)
    maximum_zoom = select_maximum_zoom(affine["nativePixelMetres"])
    resolution = WEB_MERCATOR_PIXEL_ZOOM_ZERO / (1 << maximum_zoom)
    land_bytes = read_stable(Path(request["landAoiPath"]), MAXIMUM_JSON_BYTES)
    validate_geojson(json.loads(land_bytes))
    land_sha = hashlib.sha256(land_bytes).hexdigest()
    if (land_sha != request["landAoiSha256"] or
            len(land_bytes) != request["landAoiByteSize"]):
        raise GeologyBuildError("LNEG land AOI differs from its immutable binding")
    output = Path(request["outputPath"])
    receipt_path = Path(request["receiptPath"])
    if output.name != "arrabida-lneg-cgp50k-38b-v1.pmtiles":
        raise GeologyBuildError("LNEG geology output filename is fixed by its reviewed identity")
    if output.exists() or receipt_path.exists():
        raise FileExistsError("LNEG immutable output or receipt already exists")
    if not output.parent.is_dir() or not receipt_path.parent.is_dir():
        raise GeologyBuildError("LNEG output parents must already exist")
    temporary_root = Path(request["temporaryDirectory"])
    if not temporary_root.is_dir():
        raise GeologyBuildError("LNEG temporary directory must already exist")
    with tempfile.TemporaryDirectory(prefix="lneg-geology-", dir=temporary_root) as root_text:
        root = Path(root_text)
        warped = root / "lneg-38b-rgba.tif"
        mbtiles = root / "lneg-38b.mbtiles"
        source_raster = inspect_source(request, root, affine)
        for command in command_plan(request, maximum_zoom, resolution, warped, mbtiles):
            run_quiet(command)
        with sqlite3.connect(f"file:{mbtiles}?mode=ro", uri=True) as database:
            format_value = database.execute(
                "SELECT value FROM metadata WHERE name = 'format'",
            ).fetchone()
            if not format_value or format_value[0] != "png":
                raise GeologyBuildError("LNEG MBTiles intermediate is not transparent PNG")
        partial = output.parent / f".{output.name}.{uuid.uuid4()}.partial"
        try:
            run_quiet([request["tools"]["pmtiles"], "convert", str(mbtiles), str(partial)])
            run_quiet([request["tools"]["pmtiles"], "verify", str(partial)])
            header = inspect_pmtiles(partial, request["minimumZoom"], maximum_zoom)
            descriptor = os.open(partial, os.O_RDONLY | os.O_NOFOLLOW)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
            os.link(partial, output)
        finally:
            partial.unlink(missing_ok=True)
    output_sha, output_size = hash_file(output, MAXIMUM_OUTPUT_BYTES)
    basis = {
        "schemaVersion": 1,
        "contract": "topomare.rockdev.lneg-geology-raster-receipt.v1",
        "sourceId": review["sourceId"], "sourceVersion": review["sourceVersion"],
        "sourceReviewSha256": review["reviewSha256"],
        "imageSha256": raster_sha, "worldFileSha256": world_sha,
        "clippedCoverageSha256": land_sha,
        "clippedCoverageByteSize": len(land_bytes),
        "sourceCrs": "EPSG:3763", "targetCrs": "EPSG:3857",
        "sheet": "38-B", "scaleDenominator": 50_000,
        "publicationYear": review["publicationYear"],
        "officialMetadataUrl": review["metadataUrl"],
        "useRestrictions": ["NON_COMMERCIAL"],
        "nativePixelMetres": affine["nativePixelMetres"],
        "sourceRaster": source_raster,
        "minimumZoom": request["minimumZoom"], "maximumZoom": maximum_zoom,
        "tileSize": 256, "format": "PNG", "transparent": True,
        "builderImageDigest": request["builderImageDigest"],
        "pmtilesHeader": header,
        "output": {"fileName": output.name, "sha256": output_sha, "byteSize": output_size},
    }
    receipt = {**basis, "receiptSha256": hashlib.sha256(canonical_json(basis).encode()).hexdigest()}
    write_atomic_json(receipt_path, receipt)
    return receipt


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--request", required=True, type=Path)
    arguments = parser.parse_args()
    path = arguments.request
    if not path.is_absolute() or path.resolve() != path:
        raise GeologyBuildError("LNEG geology request path must be absolute and normalized")
    request = validate_request(json.loads(read_stable(path, MAXIMUM_JSON_BYTES)))
    print(canonical_json({"receiptSha256": build(request)["receiptSha256"]}))


if __name__ == "__main__":
    main()
