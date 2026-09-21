#!/usr/bin/env python3
"""Retain a complete, resumable local snapshot of official LNEG CGP50k units.

The public ArcGIS service is used only by this bounded operator job. Output
packets satisfy RockDev's existing geology import contract and contain enough
receipts to reproduce the exact source inventory; application requests never
depend on LNEG being online.
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid


BASE = "https://inspire.lneg.pt/arcgis/rest/services/CartografiaGeologica/CGP50k/MapServer/2"
METADATA = "https://sig.lneg.pt/metadados/catalog/search/resource/details.page?uuid=23ffa8e0-5e40-4479-bb19-671ac85dca7e"
MAX_RESPONSE = 32 * 1024**2
MAX_PACKET = 30 * 1024**2
PAGE_SIZE = 100
MAX_IDS = 50_000
MAX_VERTICES = 250_000
MAX_SOURCE_VERTICES = 2_000_000


def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def digest(value):
    return hashlib.sha256(value).hexdigest()


def atomic(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        if path.read_bytes() != value:
            raise ValueError(f"immutable retained file changed: {path.name}")
        return
    temporary = path.with_name(path.name + ".partial")
    temporary.write_bytes(value)
    os.replace(temporary, path)


def fetch(url, maximum=MAX_RESPONSE, attempts=4):
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != "https" or parsed.hostname not in ("inspire.lneg.pt", "sig.lneg.pt") or parsed.username or parsed.password:
        raise ValueError("LNEG acquisition escaped its reviewed official HTTPS origins")
    last = None
    for attempt in range(attempts):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "RockDev-LNEG-CGP50k-snapshot/1"})
            with urllib.request.urlopen(request, timeout=60) as response:
                declared = int(response.headers.get("Content-Length", "0") or 0)
                if declared > maximum:
                    raise ValueError("LNEG response exceeds its declared byte bound")
                chunks, size = [], 0
                while True:
                    chunk = response.read(min(1024**2, maximum + 1 - size))
                    if not chunk:
                        break
                    size += len(chunk)
                    if size > maximum:
                        raise ValueError("LNEG response exceeded its streaming byte bound")
                    chunks.append(chunk)
                return b"".join(chunks)
        except (TimeoutError, urllib.error.URLError) as error:
            last = error
            if attempt + 1 < attempts:
                time.sleep(2**attempt)
    raise RuntimeError("LNEG request failed after bounded retries") from last


def query_url(parameters):
    return BASE + "/query?" + urllib.parse.urlencode(parameters)


def receipt(url, value):
    return {"url": url, "sha256": digest(value), "byteSize": len(value)}


def source_value(properties, suffix, default=""):
    for key, value in properties.items():
        if key.rsplit(".", 1)[-1] == suffix and value is not None:
            return str(value)
    return default


def validate_geometry(geometry):
    if not isinstance(geometry, dict) or geometry.get("type") not in ("Polygon", "MultiPolygon"):
        raise ValueError("CGP50k unit is not polygonal")
    polygons = [geometry.get("coordinates")] if geometry["type"] == "Polygon" else geometry.get("coordinates")
    if not isinstance(polygons, list) or not polygons:
        raise ValueError("CGP50k unit has empty polygon coordinates")
    vertices = 0
    for rings in polygons:
        if not isinstance(rings, list) or not rings:
            raise ValueError("CGP50k unit has empty polygon")
        for ring in rings:
            if not isinstance(ring, list) or len(ring) < 4 or ring[0] != ring[-1]:
                raise ValueError("CGP50k unit contains an open ring")
            for position in ring:
                vertices += 1
                if vertices > MAX_SOURCE_VERTICES or not isinstance(position, list) or len(position) != 2:
                    raise ValueError("CGP50k unit exceeds its geometry bound")
                x, y = position
                if not isinstance(x, (int, float)) or not isinstance(y, (int, float)) or not -180 <= x <= 180 or not -90 <= y <= 90:
                    raise ValueError("CGP50k unit contains an invalid coordinate")


def validate_page(document, expected):
    if document.get("type") != "FeatureCollection" or document.get("exceededTransferLimit") or not isinstance(document.get("features"), list):
        raise ValueError("CGP50k page is incomplete")
    by_id = {}
    for feature in document["features"]:
        properties = feature.get("properties")
        if not isinstance(properties, dict):
            raise ValueError("CGP50k feature properties are missing")
        value = feature.get("id", source_value(properties, "OBJECTID", None))
        try:
            object_id = int(value)
        except (TypeError, ValueError) as error:
            raise ValueError("CGP50k feature identity is invalid") from error
        if object_id in by_id or object_id not in expected:
            raise ValueError("CGP50k page contains a duplicate or unexpected identity")
        validate_geometry(feature.get("geometry"))
        by_id[object_id] = feature
    if set(by_id) != set(expected):
        raise ValueError("CGP50k page omitted requested identities")
    return by_id


def geometry_within_import_bounds(geometry):
    polygons = [geometry["coordinates"]] if geometry["type"] == "Polygon" else geometry["coordinates"]
    rings = [ring for polygon in polygons for ring in polygon]
    return len(polygons) <= 1000 and all(len(polygon) <= 1000 for polygon in polygons) and \
        all(len(ring) <= MAX_VERTICES for ring in rings) and sum(len(ring) for ring in rings) <= MAX_VERTICES


def bounded_geometries(geometry):
    """Bisect exceptional multipart/holey units without dropping source area."""
    from shapely import make_valid
    from shapely.geometry import box, mapping, shape
    raw = shape(geometry)
    if raw.is_valid and geometry_within_import_bounds(geometry):
        return [geometry], False
    source = make_valid(raw)
    queue, answer = [source], []
    while queue:
        item = queue.pop()
        if item.is_empty:
            continue
        if item.geom_type != "Polygon":
            if hasattr(item, "geoms"):
                queue.extend(item.geoms)
            continue
        value = mapping(item)
        if geometry_within_import_bounds(value):
            answer.append(value)
            continue
        left, bottom, right, top = item.bounds
        if len(answer) + len(queue) > 4096 or left == right or bottom == top:
            raise ValueError("CGP50k source unit cannot be normalized within the import geometry bound")
        pad = max(right - left, top - bottom, 1)
        if right - left >= top - bottom:
            middle = (left + right) / 2
            cuts = (box(left - pad, bottom - pad, middle, top + pad), box(middle, bottom - pad, right + pad, top + pad))
        else:
            middle = (bottom + top) / 2
            cuts = (box(left - pad, bottom - pad, right + pad, middle), box(left - pad, middle, right + pad, top + pad))
        pieces = [make_valid(item.intersection(cut)) for cut in cuts]
        if any(piece.is_empty for piece in pieces):
            raise ValueError("CGP50k geometry subdivision made no progress")
        queue.extend(pieces)
    return answer, True


def packet_units(object_id, feature):
    properties = feature["properties"]
    geometries, normalized = bounded_geometries(feature["geometry"])
    units = []
    for part, geometry in enumerate(geometries, 1):
        original = dict(properties)
        if normalized:
            original["rockdevGeometryNormalized"] = True
        if len(geometries) > 1:
            original.update({"rockdevSourceObjectId": object_id, "rockdevSourcePart": part, "rockdevSourcePartCount": len(geometries)})
        units.append({"unitId": f"CGP50k:{object_id}" + (f":part:{part:03d}" if len(geometries) > 1 else ""),
            "geometry": geometry, "properties": {"original": original, "normalized": {
            "unitName": source_value(properties, "featureName"),
            "representativeLithology": source_value(properties, "representativeLithology_label"),
            "representativeAge": source_value(properties, "representativeAge_label"),
            "mappingFrame": source_value(properties, "mappingFrame_label"),
            "localId": source_value(properties, "id_localId"),
        }}})
    return units


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index", type=Path, required=True)
    parser.add_argument("--receipt", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--page-size", type=int, default=PAGE_SIZE)
    args = parser.parse_args()
    if not 1 <= args.page_size <= 200:
        raise ValueError("page size must be 1–200")

    from shapely.geometry import shape
    from shapely.ops import unary_union

    index_receipt = json.loads(args.receipt.read_bytes())
    index_bytes = args.index.read_bytes()
    if digest(index_bytes) != index_receipt.get("sha256") or len(index_bytes) != index_receipt.get("byteSize"):
        raise ValueError("official sheet index differs from its retained receipt")
    index = json.loads(index_bytes)
    if index.get("exceededTransferLimit") or not index.get("features"):
        raise ValueError("official sheet index is incomplete")
    coverage = unary_union([shape(feature["geometry"]) for feature in index["features"]])
    if coverage.is_empty or not coverage.is_valid:
        raise ValueError("official sheet index coverage is invalid")
    west, south, east, north = coverage.bounds
    bounds = [west, south, east, north]
    args.output.mkdir(parents=True, exist_ok=True)
    pages = args.output / "pages"
    retained = args.output / "source"
    state_path = retained / "acquisition.json"
    state = {"acquiredAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
        "bounds": bounds, "officialIndexSha256": index_receipt["sha256"], "sourceUrl": BASE}
    if state_path.exists():
        state = json.loads(state_path.read_bytes())
        if state.get("bounds") != bounds or state.get("officialIndexSha256") != index_receipt["sha256"] or state.get("sourceUrl") != BASE:
            raise ValueError("retained CGP50k acquisition state belongs to different inputs")
    else:
        atomic(state_path, canonical(state))
    acquired = state["acquiredAt"].replace("+00:00", "Z")

    metadata_path = retained / "metadata.html"
    metadata_bytes = metadata_path.read_bytes() if metadata_path.exists() else fetch(METADATA, 2 * 1024**2)
    if b"creativecommons.org/licenses/by/4.0" not in metadata_bytes:
        raise ValueError("current official metadata no longer confirms CC BY 4.0")
    atomic(metadata_path, metadata_bytes)
    metadata_receipt = receipt(METADATA, metadata_bytes)

    inventory_url = query_url({"f": "json", "where": "1=1", "returnIdsOnly": "true",
        "geometry": ",".join(str(value) for value in bounds), "geometryType": "esriGeometryEnvelope",
        "inSR": "4326", "spatialRel": "esriSpatialRelIntersects"})
    inventory_path = retained / "inventory.json"
    inventory_bytes = inventory_path.read_bytes() if inventory_path.exists() else fetch(inventory_url, 4 * 1024**2)
    atomic(inventory_path, inventory_bytes)
    inventory = json.loads(inventory_bytes)
    ids = inventory.get("objectIds")
    if not isinstance(ids, list) or not ids or len(ids) > MAX_IDS or not all(isinstance(value, int) and value > 0 for value in ids):
        raise ValueError("CGP50k inventory is invalid or exceeds its feature bound")
    ids = sorted(set(ids))
    if len(ids) != len(inventory["objectIds"]):
        raise ValueError("CGP50k inventory repeats feature identities")
    inventory_receipt = receipt(inventory_url, inventory_bytes)

    page_records, all_units, unit_pages, unusable = [], [], [], []
    for offset in range(0, len(ids), args.page_size):
        expected = ids[offset:offset + args.page_size]
        url = query_url({"f": "geojson", "objectIds": ",".join(str(value) for value in expected),
            "outFields": "*", "outSR": "4326", "returnGeometry": "true", "geometryPrecision": "7"})
        path = pages / f"page-{offset:05d}-{offset + len(expected) - 1:05d}.geojson"
        value = path.read_bytes() if path.exists() else fetch(url)
        document = json.loads(value)
        features = validate_page(document, expected)
        atomic(path, value)
        page_receipt = receipt(url, value)
        page_records.append({"path": path.name, "receipt": page_receipt, "ids": expected})
        for object_id in expected:
            units = packet_units(object_id, features[object_id])
            if units:
                all_units.extend(units)
                unit_pages.extend([len(page_records) - 1] * len(units))
            else:
                unusable.append({"objectId": object_id, "reason": "NO_POLYGONAL_AREA_AFTER_MAKE_VALID", "page": path.name})
                if len(unusable) > 100:
                    raise ValueError("CGP50k source contains too many unusable polygon features")
        print(json.dumps({"page": len(page_records), "features": len(all_units), "total": len(ids)}), flush=True)

    partitions, current, current_pages, current_bytes = [], [], set(), 0
    for unit, page_number in zip(all_units, unit_pages):
        unit_bytes = len(canonical(unit))
        # Leave room for metadata and receipts below the importer's 32 MiB cap.
        if current and (len(current) + 1 > 9000 or current_bytes + unit_bytes > 27 * 1024**2):
            partitions.append((current, sorted(current_pages)))
            current, current_pages, current_bytes = [], set(), 0
        current.append(unit)
        current_bytes += unit_bytes
        current_pages.add(page_number)
    if current:
        partitions.append((current, sorted(current_pages)))
    if len(partitions) > 100:
        raise ValueError("CGP50k snapshot exceeds the installation packet count")

    packet_manifest = []
    for number, (units, page_numbers) in enumerate(partitions, 1):
        receipts = [metadata_receipt, inventory_receipt] + [page_records[value]["receipt"] for value in page_numbers]
        source_binding = {"layer": BASE, "derivation": "lneg-cgp50k-local-snapshot-v1",
            "indexSha256": index_receipt["sha256"],
            "inventorySha256": inventory_receipt["sha256"], "pageReceipts": receipts,
            "unusableFeatures": unusable,
            "firstUnitId": units[0]["unitId"], "lastUnitId": units[-1]["unitId"]}
        source_sha = digest(canonical(source_binding))
        source_id = f"lneg-cgp50k-mainland-p{number:03d}"
        version = f"inventory-{inventory_receipt['sha256'][:16]}-p{number:03d}"
        packet = {"snapshotId": f"{source_id}-{source_sha[:20]}", "sourceId": source_id,
            "sourceVersion": version, "sourceSha256": source_sha, "metadata": {
                "productId": "lneg-cgp50k", "sourceUrl": BASE, "metadataUrl": METADATA,
                "scaleDenominator": 50_000, "mappingFrame": "surface geology",
                "license": "CC-BY-4.0", "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
                "attribution": "Laboratório Nacional de Energia e Geologia, I.P. (LNEG)",
                "acquiredAt": acquired, "bounds": bounds, "pageReceipts": receipts,
                "unitCount": len(units), "inventoryFeatureCount": len(ids),
                "unusableFeatureCount": len(unusable), "unusableFeatures": unusable,
                "inventorySha256": inventory_receipt["sha256"], "officialIndexSha256": index_receipt["sha256"],
                "activationScope": "PRODUCT_COMPLETE", "activationSetId": inventory_receipt["sha256"],
                "activationSetSize": len(partitions),
                "rankingAllowed": True, "exclusionAllowed": True,
                "qualification": "OFFICIAL_CGP50K_VECTOR_COMPLETE_INVENTORY",
                "normalization": "make-valid-and-bisect-only-when-required-v1",
                "maximumUncertaintyMetres": 25,
                "limitations": ["Mapped units do not establish individual object material.",
                    "Representative lithology is not an exhaustive material characterization."]},
            "units": units}
        value = canonical(packet)
        if len(value) > MAX_PACKET:
            raise ValueError("CGP50k packet exceeds the bounded import size")
        name = f"lneg-cgp50k-mainland-{number:03d}.json"
        atomic(args.output / name, value)
        packet_manifest.append({"file": name, "sha256": digest(value), "byteSize": len(value),
            "snapshotId": packet["snapshotId"], "sourceId": source_id, "units": len(units)})

    manifest = {"schemaVersion": 1, "contract": "topomare.rockdev.lneg-cgp50k-snapshot.v1",
        "acquiredAt": acquired, "sourceUrl": BASE, "metadataUrl": METADATA,
        "bounds": bounds, "officialIndexSha256": index_receipt["sha256"],
        "inventory": inventory_receipt, "featureCount": len(ids), "unitCount": len(all_units),
        "unusableFeatures": unusable, "packets": packet_manifest}
    manifest_value = canonical(manifest)
    manifest_name = digest(manifest_value) + ".manifest.json"
    atomic(args.output / manifest_name, manifest_value)
    print(json.dumps({"manifest": manifest_name, "features": len(ids), "packets": len(partitions),
        "bytes": sum(item["byteSize"] for item in packet_manifest)}), flush=True)


if __name__ == "__main__":
    main()
