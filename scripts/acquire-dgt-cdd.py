#!/usr/bin/env python3
"""Development-only, fail-closed acquisition wrapper for the reviewed DGT CDD downloader."""

from __future__ import annotations

import argparse
import errno
import hashlib
import importlib.util
import json
import math
import os
import re
import stat
import subprocess
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable
from urllib.parse import urlsplit


DOWNLOADER_COMMIT = "b6c0b349312b66baae66d6772c8e7be5303c2504"
DOWNLOADER_ARCHIVE_SHA256 = "7c56c68809e749e2a70c38a11727a5c81a0271a4b58cdb894518c71cba483bd2"
STAC_SEARCH_URL = "https://cdd.dgterritorio.gov.pt/dgt-be/v1/search"
MAXIMUM_QUERY_AREA_SQUARE_KILOMETRES = 180.0
MAXIMUM_RESPONSE_ITEMS = 1_000
MAXIMUM_FILE_BYTES = 64 * 1_073_741_824
REQUEST_DELAY_SECONDS = 5.0
DOWNLOAD_WRITE_RATE_BYTES_PER_SECOND = 16 * 1_048_576
DOWNLOAD_SYNC_INTERVAL_BYTES = 16 * 1_048_576
MINIMUM_OUTPUT_FREE_BYTES = 128 * 1_073_741_824
ITEM_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$")
CONTENT_RANGE = re.compile(r"^bytes ([0-9]+)-([0-9]+)/([0-9]+)$")
LIDAR_STORAGE_HOST = re.compile(r"^stor-[0-9]{3}\.a\.acnca\.pt$")
ORTHOPHOTO_STORAGE_HOST = "stratus.d.incd.pt"
ORTHOPHOTO_STORAGE_PORT = 8080
ORTHOPHOTO_STORAGE_PATH = "/orto"
MAXIMUM_DOWNLOAD_REDIRECTS = 3


class AcquisitionError(RuntimeError):
    pass


@dataclass(frozen=True)
class CollectionSpec:
    collection: str
    asset_key: str
    media_type: str


COLLECTIONS = (
    CollectionSpec("MDT-50cm", "data", "image/tiff; application=geotiff"),
    CollectionSpec(
        "ORTOS-2025",
        "visual",
        "image/tiff; application=geotiff; profile=cloud-optimized",
    ),
)


class Pacer:
    def __init__(self, delay_seconds: float) -> None:
        self.delay_seconds = delay_seconds
        self.last_request_at: float | None = None

    def wait(self) -> None:
        now = time.monotonic()
        if self.last_request_at is not None:
            time.sleep(max(0.0, self.delay_seconds - (now - self.last_request_at)))
        self.last_request_at = time.monotonic()


def validate_output_storage(path: Path) -> int:
    try:
        metadata = os.statvfs(path)
    except OSError as error:
        raise AcquisitionError("acquisition output storage is unavailable") from error
    if metadata.f_flag & os.ST_RDONLY:
        raise AcquisitionError("acquisition output storage is read-only")
    available_bytes = metadata.f_bavail * metadata.f_frsize
    if available_bytes < MINIMUM_OUTPUT_FREE_BYTES:
        raise AcquisitionError("acquisition output storage has less than 128 GiB free")
    return available_bytes


def pace_download_writes(started_at: float, byte_count: int) -> None:
    target_elapsed = byte_count / DOWNLOAD_WRITE_RATE_BYTES_PER_SECOND
    elapsed = time.monotonic() - started_at
    if target_elapsed > elapsed:
        time.sleep(target_elapsed - elapsed)


def durable_sync(stream: Any, output_root: Path) -> None:
    stream.flush()
    os.fdatasync(stream.fileno())
    validate_output_storage(output_root)


def raise_for_storage_error(error: OSError, item_id: str) -> None:
    if error.errno in {errno.EIO, errno.EROFS, errno.ENOSPC, errno.EDQUOT}:
        raise AcquisitionError(f"CDD item {item_id} stopped after a fatal output-storage error") from error
    raise error


def absolute_path(value: str) -> Path:
    path = Path(value)
    if not path.is_absolute() or Path(os.path.normpath(path)) != path:
        raise argparse.ArgumentTypeError("paths must be absolute and normalized")
    return path


def sha256_file(path: Path, maximum_bytes: int = MAXIMUM_FILE_BYTES) -> tuple[int, str]:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        metadata = os.fstat(descriptor)
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_size < 1 or metadata.st_size > maximum_bytes:
            raise AcquisitionError(f"{path.name} is not a bounded regular file")
        digest = hashlib.sha256()
        with os.fdopen(os.dup(descriptor), "rb") as stream:
            while chunk := stream.read(4 * 1_048_576):
                digest.update(chunk)
        return metadata.st_size, digest.hexdigest()
    finally:
        os.close(descriptor)


def read_credentials(path: Path) -> dict[str, str]:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        metadata = os.fstat(descriptor)
        if (
            not stat.S_ISREG(metadata.st_mode)
            or stat.S_IMODE(metadata.st_mode) != 0o600
            or metadata.st_uid != os.getuid()
            or metadata.st_size < 2
            or metadata.st_size > 16_384
        ):
            raise AcquisitionError("credential file must be owner-only mode-0600 regular JSON")
        with os.fdopen(os.dup(descriptor), "r", encoding="utf-8") as stream:
            value = json.load(stream)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise AcquisitionError("credential file is not valid UTF-8 JSON") from error
    finally:
        os.close(descriptor)
    if (
        type(value) is not dict
        or set(value) != {"username", "password"}
        or not isinstance(value["username"], str)
        or not value["username"].strip()
        or not isinstance(value["password"], str)
        or not value["password"]
    ):
        raise AcquisitionError("credential document must contain only non-empty username/password strings")
    return {"username": value["username"].strip(), "password": value["password"]}


def load_downloader(module_path: Path, archive_path: Path) -> Any:
    _, archive_digest = sha256_file(archive_path, 50 * 1_048_576)
    if archive_digest != DOWNLOADER_ARCHIVE_SHA256:
        raise AcquisitionError("reviewed downloader archive digest differs")
    descriptor = os.open(module_path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        if not stat.S_ISREG(os.fstat(descriptor).st_mode):
            raise AcquisitionError("reviewed downloader module is not a regular file")
    finally:
        os.close(descriptor)
    specification = importlib.util.spec_from_file_location("reviewed_dgt_cdd_downloader", module_path)
    if specification is None or specification.loader is None:
        raise AcquisitionError("reviewed downloader module could not be loaded")
    module = importlib.util.module_from_spec(specification)
    specification.loader.exec_module(module)
    return module


def geometry_positions(value: Any) -> Iterable[tuple[float, float]]:
    if (
        isinstance(value, list)
        and len(value) >= 2
        and isinstance(value[0], (int, float))
        and isinstance(value[1], (int, float))
    ):
        yield float(value[0]), float(value[1])
        return
    if isinstance(value, list):
        for child in value:
            yield from geometry_positions(child)


def read_aoi(path: Path) -> tuple[list[float], str]:
    size, digest = sha256_file(path, 32 * 1_048_576)
    if size < 2:
        raise AcquisitionError("acquisition AOI is empty")
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        with os.fdopen(os.dup(descriptor), "r", encoding="utf-8") as stream:
            document = json.load(stream)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise AcquisitionError("acquisition AOI is not valid GeoJSON") from error
    finally:
        os.close(descriptor)
    if document.get("type") != "FeatureCollection" or len(document.get("features", [])) != 1:
        raise AcquisitionError("acquisition AOI must contain exactly one feature")
    geometry = document["features"][0].get("geometry", {})
    if geometry.get("type") not in {"Polygon", "MultiPolygon"}:
        raise AcquisitionError("acquisition AOI must be polygonal")
    positions = list(geometry_positions(geometry.get("coordinates")))
    if len(positions) < 4:
        raise AcquisitionError("acquisition AOI has insufficient coordinates")
    if any(not (-180 <= longitude <= 180 and -90 <= latitude <= 90) for longitude, latitude in positions):
        raise AcquisitionError("acquisition AOI must be WGS84 longitude/latitude")
    return [
        min(position[0] for position in positions),
        min(position[1] for position in positions),
        max(position[0] for position in positions),
        max(position[1] for position in positions),
    ], digest


def split_bbox(bbox: list[float]) -> list[list[float]]:
    west, south, east, north = bbox
    centre_latitude = (south + north) / 2
    width_km = (east - west) * 111 * math.cos(math.radians(centre_latitude))
    height_km = (north - south) * 111
    side = math.sqrt(MAXIMUM_QUERY_AREA_SQUARE_KILOMETRES)
    splits_x = max(1, math.ceil(width_km / side))
    splits_y = max(1, math.ceil(height_km / side))
    longitude_step = (east - west) / splits_x
    latitude_step = (north - south) / splits_y
    chunks: list[list[float]] = []
    for x_index in range(splits_x):
        for y_index in range(splits_y):
            chunk = [
                west + x_index * longitude_step,
                south + y_index * latitude_step,
                east if x_index == splits_x - 1 else west + (x_index + 1) * longitude_step,
                north if y_index == splits_y - 1 else south + (y_index + 1) * latitude_step,
            ]
            chunk_width = (chunk[2] - chunk[0]) * 111 * math.cos(math.radians((chunk[1] + chunk[3]) / 2))
            chunk_height = (chunk[3] - chunk[1]) * 111
            if chunk_width * chunk_height > MAXIMUM_QUERY_AREA_SQUARE_KILOMETRES + 0.001:
                raise AcquisitionError("query chunk exceeds the 180 square-kilometre bound")
            chunks.append(chunk)
    return chunks


def request_json(session: Any, pacer: Pacer, payload: dict[str, Any], label: str) -> dict[str, Any]:
    pacer.wait()
    try:
        response = session.post(STAC_SEARCH_URL, json=payload, timeout=60)
    except Exception as error:
        raise AcquisitionError(f"CDD catalog transport failed for {label}") from error
    try:
        if response.status_code != 200:
            raise AcquisitionError(f"CDD catalog returned HTTP {response.status_code} for {label}")
        document = response.json()
    except ValueError as error:
        raise AcquisitionError(f"CDD catalog returned invalid JSON for {label}") from error
    finally:
        response.close()
    if not isinstance(document, dict) or not isinstance(document.get("features"), list):
        raise AcquisitionError(f"CDD catalog response shape is invalid for {label}")
    if len(document["features"]) >= MAXIMUM_RESPONSE_ITEMS:
        raise AcquisitionError(f"CDD catalog response reached its item bound for {label}")
    return document


def validate_initial_asset_url(value: str) -> str:
    parsed = urlsplit(value)
    if (
        parsed.scheme != "https"
        or parsed.hostname != "cdd.dgterritorio.gov.pt"
        or parsed.port not in {None, 443}
        or parsed.username is not None
        or parsed.password is not None
        or parsed.fragment
        or not parsed.path.startswith("/dgt-be/")
    ):
        raise AcquisitionError("CDD item contains an unapproved asset URL")
    return STAC_SEARCH_URL


def stable_item_properties(properties: Any) -> dict[str, Any]:
    if not isinstance(properties, dict):
        raise AcquisitionError("CDD item properties are invalid")
    return {
        key: properties.get(key)
        for key in ("version", "file:size", "datetime", "proj:epsg", "proj:shape", "size", "bands")
        if key in properties
    }


def validate_download_chain(response: Any, collection: str) -> None:
    chain = [*response.history, response]
    if not chain or len(chain) > MAXIMUM_DOWNLOAD_REDIRECTS + 1:
        raise AcquisitionError("CDD download returned no response")
    for index, item in enumerate(chain):
        parsed = urlsplit(item.url)
        initial = index == 0
        cdd_endpoint = (
            parsed.hostname == "cdd.dgterritorio.gov.pt"
            and parsed.port in {None, 443}
            and parsed.path.startswith("/dgt-be/")
        )
        lidar_endpoint = (
            not initial
            and collection == "MDT-50cm"
            and parsed.hostname is not None
            and LIDAR_STORAGE_HOST.fullmatch(parsed.hostname) is not None
            and parsed.port in {None, 443, 9000}
        )
        orthophoto_endpoint = (
            not initial
            and collection == "ORTOS-2025"
            and parsed.hostname == ORTHOPHOTO_STORAGE_HOST
            and parsed.port == ORTHOPHOTO_STORAGE_PORT
            and (
                parsed.path == ORTHOPHOTO_STORAGE_PATH
                or parsed.path.startswith(f"{ORTHOPHOTO_STORAGE_PATH}/")
            )
        )
        if (
            parsed.scheme != "https"
            or (not cdd_endpoint if initial else not (cdd_endpoint or lidar_endpoint or orthophoto_endpoint))
            or parsed.username is not None
            or parsed.password is not None
            or parsed.fragment
        ):
            raise AcquisitionError("CDD download redirected outside the approved storage boundary")


def enumerate_items(session: Any, pacer: Pacer, chunks: list[list[float]]) -> list[dict[str, Any]]:
    items: dict[tuple[str, str], dict[str, Any]] = {}
    for specification in COLLECTIONS:
        for chunk_index, chunk in enumerate(chunks, start=1):
            document = request_json(
                session,
                pacer,
                {"bbox": chunk, "limit": MAXIMUM_RESPONSE_ITEMS, "collections": [specification.collection]},
                f"{specification.collection} chunk {chunk_index}",
            )
            for feature in document["features"]:
                if feature.get("collection") != specification.collection:
                    raise AcquisitionError("CDD catalog returned a non-allowlisted collection")
                item_id = feature.get("id")
                if not isinstance(item_id, str) or ITEM_ID.fullmatch(item_id) is None:
                    raise AcquisitionError("CDD catalog returned an unsafe item identifier")
                assets = feature.get("assets")
                if not isinstance(assets, dict) or set(assets) != {specification.asset_key}:
                    raise AcquisitionError(f"CDD item {item_id} has an ambiguous asset set")
                asset = assets[specification.asset_key]
                if not isinstance(asset, dict) or asset.get("type") != specification.media_type:
                    raise AcquisitionError(f"CDD item {item_id} has an unexpected media type")
                href = asset.get("href")
                if not isinstance(href, str):
                    raise AcquisitionError(f"CDD item {item_id} has no asset URL")
                sanitized_url = validate_initial_asset_url(href)
                key = (specification.collection, item_id)
                candidate = {
                    "collection": specification.collection,
                    "itemId": item_id,
                    "mediaType": specification.media_type,
                    "href": href,
                    "sanitizedSourceUrl": sanitized_url,
                    "properties": feature.get("properties", {}),
                }
                existing = items.get(key)
                if existing is not None and stable_item_properties(existing["properties"]) != stable_item_properties(candidate["properties"]):
                    raise AcquisitionError(f"CDD item {item_id} metadata differs between chunks")
                items[key] = candidate
    for specification in COLLECTIONS:
        if not any(item["collection"] == specification.collection for item in items.values()):
            raise AcquisitionError(f"CDD collection {specification.collection} has no AOI items")
    return [items[key] for key in sorted(items)]


def refresh_item(session: Any, pacer: Pacer, item: dict[str, Any]) -> dict[str, Any]:
    specification = next(
        (candidate for candidate in COLLECTIONS if candidate.collection == item["collection"]),
        None,
    )
    if specification is None:
        raise AcquisitionError("CDD item belongs to a non-allowlisted collection")
    document = request_json(
        session,
        pacer,
        {
            "ids": [item["itemId"]],
            "limit": 2,
            "collections": [specification.collection],
        },
        f"{specification.collection} item refresh",
    )
    features = document["features"]
    if len(features) != 1:
        raise AcquisitionError(f"CDD item {item['itemId']} could not be uniquely refreshed")
    feature = features[0]
    assets = feature.get("assets")
    if (
        feature.get("collection") != specification.collection
        or feature.get("id") != item["itemId"]
        or not isinstance(assets, dict)
        or set(assets) != {specification.asset_key}
    ):
        raise AcquisitionError(f"CDD item {item['itemId']} refresh identity differs")
    asset = assets[specification.asset_key]
    href = asset.get("href") if isinstance(asset, dict) else None
    if (
        not isinstance(asset, dict)
        or asset.get("type") != specification.media_type
        or not isinstance(href, str)
        or stable_item_properties(feature.get("properties", {})) !=
          stable_item_properties(item.get("properties", {}))
    ):
        raise AcquisitionError(f"CDD item {item['itemId']} refresh metadata differs")
    validate_initial_asset_url(href)
    return {**item, "href": href, "properties": feature.get("properties", {})}


def declared_size(item: dict[str, Any]) -> int | None:
    value = item.get("properties", {}).get("file:size")
    if value is None:
        return None
    if not isinstance(value, int) or value < 1 or value > MAXIMUM_FILE_BYTES:
        raise AcquisitionError(f"CDD item {item['itemId']} has an invalid declared byte size")
    return value


def inspect_geotiff(gdalinfo: Path, path: Path, item: dict[str, Any]) -> dict[str, Any]:
    try:
        result = subprocess.run(
            [str(gdalinfo), "-json", "-noct", str(path)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
            timeout=120,
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise AcquisitionError(f"CDD item {item['itemId']} could not be inspected") from error
    if result.returncode != 0 or not result.stdout or len(result.stdout) > 2 * 1_048_576:
        raise AcquisitionError(f"CDD item {item['itemId']} is not a bounded readable GeoTIFF")
    try:
        document = json.loads(result.stdout)
    except (UnicodeError, json.JSONDecodeError) as error:
        raise AcquisitionError(f"CDD item {item['itemId']} produced invalid metadata") from error
    dimensions = document.get("size")
    bands = document.get("bands")
    wkt = document.get("coordinateSystem", {}).get("wkt")
    if (
        document.get("driverShortName") != "GTiff"
        or not isinstance(dimensions, list)
        or len(dimensions) != 2
        or any(not isinstance(value, int) or value < 1 or value > 100_000 for value in dimensions)
        or not isinstance(bands, list)
        or not 1 <= len(bands) <= 8
        or not isinstance(wkt, str)
        or 'ID["EPSG",3763]' not in wkt
    ):
        raise AcquisitionError(f"CDD item {item['itemId']} has unexpected raster metadata")
    declared_epsg = item.get("properties", {}).get("proj:epsg")
    declared_shape = item.get("properties", {}).get("proj:shape")
    if declared_epsg is not None and declared_epsg != 3763:
        raise AcquisitionError(f"CDD item {item['itemId']} declares an unexpected CRS")
    if declared_shape is not None and declared_shape != [dimensions[1], dimensions[0]]:
        raise AcquisitionError(f"CDD item {item['itemId']} dimensions differ from its declaration")
    band_records = []
    for index, band in enumerate(bands, start=1):
        if (
            not isinstance(band, dict)
            or band.get("band") != index
            or not isinstance(band.get("type"), str)
            or not band["type"]
        ):
            raise AcquisitionError(f"CDD item {item['itemId']} has invalid band metadata")
        band_records.append({
            "index": index,
            "dataType": band["type"],
            "colorInterpretation": band.get("colorInterpretation", "Undefined"),
            **({"noDataValue": band["noDataValue"]} if "noDataValue" in band else {}),
        })
    return {
        "dimensions": {"width": dimensions[0], "height": dimensions[1]},
        "crs": "EPSG:3763",
        "bands": band_records,
    }


def response_total(response: Any, offset: int, item_id: str) -> int:
    if response.status_code == 206:
        match = CONTENT_RANGE.fullmatch(response.headers.get("Content-Range", ""))
        if match is None or int(match.group(1)) != offset or int(match.group(2)) < offset:
            raise AcquisitionError(f"CDD item {item_id} returned an invalid resume range")
        total = int(match.group(3))
    elif response.status_code == 200 and offset == 0:
        length = response.headers.get("Content-Length")
        if length is None or not length.isdigit():
            raise AcquisitionError(f"CDD item {item_id} omitted its byte length")
        total = int(length)
    else:
        raise AcquisitionError(f"CDD item {item_id} returned HTTP {response.status_code}")
    if total < 1 or total > MAXIMUM_FILE_BYTES:
        raise AcquisitionError(f"CDD item {item_id} exceeds the file-size boundary")
    return total


def authenticate(downloader: Any, credentials: dict[str, str]) -> Any:
    if not downloader.authenticate(credentials["username"], credentials["password"]):
        raise AcquisitionError("DGT CDD authentication failed")
    session = downloader.auth_state.get("session")
    if session is None:
        raise AcquisitionError("DGT CDD authentication returned no session")
    return session


def download_item(
    downloader: Any,
    credentials: dict[str, str],
    session: Any,
    pacer: Pacer,
    item: dict[str, Any],
    output_root: Path,
    gdalinfo: Path,
) -> tuple[Any, dict[str, Any]]:
    validate_output_storage(output_root)
    collection_root = output_root / item["collection"]
    collection_root.mkdir(mode=0o700, exist_ok=True)
    final_path = collection_root / f"{item['itemId']}.tif"
    staging_path = collection_root / f"{item['itemId']}.tif.part"
    expected = declared_size(item)
    if final_path.exists():
        if final_path.is_symlink():
            raise AcquisitionError(f"existing item {item['itemId']} is a symlink")
        byte_size, digest = sha256_file(final_path)
        if expected is not None and byte_size != expected:
            raise AcquisitionError(f"existing item {item['itemId']} differs from its declared length")
        return session, {
            "collection": item["collection"], "itemId": item["itemId"],
            "fileName": final_path.name, "byteSize": byte_size, "sha256": digest,
            "mediaType": item["mediaType"], "sourceUrl": item["sanitizedSourceUrl"],
            **inspect_geotiff(gdalinfo, final_path, item),
        }
    if final_path.is_symlink() or staging_path.is_symlink():
        raise AcquisitionError(f"item {item['itemId']} uses an unsafe output path")
    attempts = 0
    response_etag: str | None = None
    total: int | None = None
    while attempts < 5:
        attempts += 1
        offset = staging_path.stat().st_size if staging_path.exists() else 0
        if offset > MAXIMUM_FILE_BYTES:
            raise AcquisitionError(f"staging item {item['itemId']} exceeds the file-size boundary")
        if expected is not None and offset == expected:
            total = expected
            break
        headers = {"Range": f"bytes={offset}-"} if offset else {}
        pacer.wait()
        response = None
        try:
            response = session.get(item["href"], headers=headers, stream=True, timeout=(30, 180))
            validate_download_chain(response, item["collection"])
            if response.status_code in {401, 403}:
                response.close()
                session = authenticate(downloader, credentials)
                item = refresh_item(session, pacer, item)
                continue
            total = response_total(response, offset, item["itemId"])
            if expected is not None and total != expected:
                raise AcquisitionError(f"CDD item {item['itemId']} differs from its declared length")
            staging_exists = staging_path.exists()
            flags = os.O_WRONLY | os.O_NOFOLLOW
            if offset:
                flags |= os.O_APPEND
            elif staging_exists:
                flags |= os.O_TRUNC
            else:
                flags |= os.O_CREAT | os.O_EXCL
            descriptor = os.open(staging_path, flags, 0o600)
            try:
                with os.fdopen(descriptor, "ab" if offset else "wb") as stream:
                    descriptor = -1
                    write_started_at = time.monotonic()
                    written_bytes = 0
                    unsynced_bytes = 0
                    for chunk in response.iter_content(chunk_size=4 * 1_048_576):
                        if chunk:
                            stream.write(chunk)
                            written_bytes += len(chunk)
                            unsynced_bytes += len(chunk)
                            pace_download_writes(write_started_at, written_bytes)
                            if unsynced_bytes >= DOWNLOAD_SYNC_INTERVAL_BYTES:
                                durable_sync(stream, output_root)
                                unsynced_bytes = 0
                    stream.flush()
                    os.fsync(stream.fileno())
                    validate_output_storage(output_root)
            finally:
                if descriptor >= 0:
                    os.close(descriptor)
                response_etag = response.headers.get("ETag")
            if staging_path.stat().st_size != total:
                continue
            break
        except AcquisitionError:
            raise
        except OSError as error:
            raise_for_storage_error(error, item["itemId"])
        except Exception:
            if attempts >= 5:
                raise AcquisitionError(f"CDD download transport failed for item {item['itemId']}")
            continue
        finally:
            if response is not None:
                response.close()
    if total is None or not staging_path.exists() or staging_path.stat().st_size != total:
        raise AcquisitionError(f"CDD item {item['itemId']} did not complete after bounded retries")
    os.replace(staging_path, final_path)
    collection_descriptor = os.open(collection_root, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(collection_descriptor)
    finally:
        os.close(collection_descriptor)
    byte_size, digest = sha256_file(final_path)
    record = {
        "collection": item["collection"], "itemId": item["itemId"],
        "fileName": final_path.name, "byteSize": byte_size, "sha256": digest,
        "mediaType": item["mediaType"], "sourceUrl": item["sanitizedSourceUrl"],
        **inspect_geotiff(gdalinfo, final_path, item),
        **({"etag": response_etag} if response_etag else {}),
    }
    return session, record


def write_receipt(path: Path, value: dict[str, Any]) -> None:
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        encoded = (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode()
        with os.fdopen(descriptor, "wb") as stream:
            descriptor = -1
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
    finally:
        if descriptor >= 0:
            os.close(descriptor)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--downloader", required=True, type=absolute_path)
    parser.add_argument("--downloader-archive", required=True, type=absolute_path)
    parser.add_argument("--credential", required=True, type=absolute_path)
    parser.add_argument("--aoi", required=True, type=absolute_path)
    parser.add_argument("--output", required=True, type=absolute_path)
    parser.add_argument("--receipt", required=True, type=absolute_path)
    parser.add_argument("--gdalinfo", required=True, type=absolute_path)
    parser.add_argument("--apply", action="store_true")
    arguments = parser.parse_args()
    if not arguments.apply:
        raise AcquisitionError("acquisition requires explicit --apply")
    if not arguments.output.is_dir() or arguments.output.is_symlink():
        raise AcquisitionError("output must be one existing regular directory")
    validate_output_storage(arguments.output)
    if arguments.receipt.exists() or arguments.receipt.is_symlink():
        raise AcquisitionError("acquisition receipt already exists")
    if arguments.receipt.parent != arguments.output.parent or not arguments.receipt.parent.is_dir():
        raise AcquisitionError("receipt must be a sibling of the scoped acquisition output")
    gdalinfo_metadata = arguments.gdalinfo.stat()
    if not stat.S_ISREG(gdalinfo_metadata.st_mode) or not os.access(arguments.gdalinfo, os.X_OK):
        raise AcquisitionError("gdalinfo must be one executable regular file")
    os.umask(0o077)
    credentials = read_credentials(arguments.credential)
    downloader = load_downloader(arguments.downloader, arguments.downloader_archive)
    bbox, aoi_digest = read_aoi(arguments.aoi)
    chunks = split_bbox(bbox)
    session = authenticate(downloader, credentials)
    pacer = Pacer(REQUEST_DELAY_SECONDS)
    items = enumerate_items(session, pacer, chunks)
    counts = {
        specification.collection: sum(item["collection"] == specification.collection for item in items)
        for specification in COLLECTIONS
    }
    print(f"ALLOWLISTED CDD inventory: {counts}, query chunks: {len(chunks)}", flush=True)
    files: list[dict[str, Any]] = []
    for index, item in enumerate(items, start=1):
        session, record = download_item(
            downloader, credentials, session, pacer, item, arguments.output, arguments.gdalinfo,
        )
        files.append(record)
        print(
            f"VERIFIED {index}/{len(items)} {record['collection']} {record['itemId']} "
            f"{record['byteSize']} bytes",
            flush=True,
        )
    write_receipt(arguments.receipt, {
        "schemaVersion": 1,
        "contract": "topomare.rockdev.dgt-cdd-acquisition.v1",
        "provider": "Direção-Geral do Território",
        "acquiredAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "tool": {
            "repository": "https://github.com/qgispt/dgtcd_downer",
            "commit": DOWNLOADER_COMMIT,
            "archiveSha256": DOWNLOADER_ARCHIVE_SHA256,
        },
        "request": {
            "aoiFileName": arguments.aoi.name,
            "aoiSha256": aoi_digest,
            "bboxWgs84": bbox,
            "queryChunkCount": len(chunks),
            "maximumChunkSquareKilometres": MAXIMUM_QUERY_AREA_SQUARE_KILOMETRES,
            "requestDelaySeconds": REQUEST_DELAY_SECONDS,
            "collections": [specification.collection for specification in COLLECTIONS],
        },
        "counts": counts,
        "files": files,
    })
    print(f"ACQUIRED {len(files)} immutable DGT source files", flush=True)


if __name__ == "__main__":
    try:
        main()
    except AcquisitionError as error:
        print(f"ACQUISITION REFUSED: {error}", file=sys.stderr)
        raise SystemExit(1)
