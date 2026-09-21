#!/usr/bin/env python3
"""Retain and normalize complete official boundary snapshots, with resumable pages."""
import argparse
import concurrent.futures
import datetime
import hashlib
import json
import os
import time
from pathlib import Path
import urllib.parse
import urllib.request
import uuid
import xml.etree.ElementTree as ET

MAX_PAGE = 64 * 1024**2
SOURCES = {
    "SNAC": {"url": "https://sigservices.icnf.pt/server/rest/services/Areas_classificadas/MapServer/2", "kind": "ARCGIS"},
    "REFLOA-RF": {"url": "https://sigservices.icnf.pt/server/rest/services/BDG/refloa_p/FeatureServer/0", "kind": "ARCGIS"},
    "REFLOA-AICNF": {"url": "https://sigservices.icnf.pt/server/rest/services/BDG/refloa_p/FeatureServer/1", "kind": "ARCGIS"},
    # DGT warns that the national REN WFS can fail because of its volume and
    # directs consumers to these regional services.  Treat the five services
    # as one qualified snapshot; every retained page still records its exact
    # regional URL.
    "REN": {"url": "https://dados.gov.pt/datasets/srup-reserva-ecologica-nacional/", "kind": "WFS_GROUP", "identifier": "ID", "members": [
        {"key": "norte", "url": "https://servicos.dgterritorio.pt/SDISNITWFSSRUP_REN_NORTE/WFService.aspx", "typeName": "gmgml:REN_Norte"},
        {"key": "centro", "url": "https://servicos.dgterritorio.pt/SDISNITWFSSRUP_REN_CENTRO/WFService.aspx", "typeName": "gmgml:REN_Centro"},
        {"key": "lvt", "url": "https://servicos.dgterritorio.pt/SDISNITWFSSRUP_REN_LVT/WFService.aspx", "typeName": "gmgml:REN_LVT"},
        {"key": "alentejo", "url": "https://servicos.dgterritorio.pt/SDISNITWFSSRUP_REN_ALENTEJO/WFService.aspx", "typeName": "gmgml:REN_Alentejo"},
        {"key": "algarve", "url": "https://servicos.dgterritorio.pt/SDISNITWFSSRUP_REN_ALGARVE/WFService.aspx", "typeName": "gmgml:REN_Algarve"},
    ]},
}


def atomic_json(path, value):
    data = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()
    partial = path.with_suffix(path.suffix + ".partial")
    partial.write_bytes(data)
    os.replace(partial, path)


def fetch(url, destination, maximum=MAX_PAGE):
    """A failed/oversized response is never renamed to a retained page."""
    receipt = destination.with_suffix(destination.suffix + ".receipt.json")
    if destination.exists() and receipt.exists():
        evidence = json.loads(receipt.read_bytes())
        if evidence["url"] != url or hashlib.sha256(destination.read_bytes()).hexdigest() != evidence["sha256"]:
            raise ValueError("retained page differs from its immutable receipt")
        return evidence
    partial = destination.with_suffix(destination.suffix + ".partial")
    request = urllib.request.Request(url, headers={"User-Agent": "RockDev-boundary-acquisition/1", "Accept": "application/json,application/xml"})
    with urllib.request.urlopen(request, timeout=45) as response, partial.open("wb") as output:
        if int(response.headers.get("Content-Length", "0")) > maximum:
            raise ValueError("official response exceeds bounded page size")
        size, digest = 0, hashlib.sha256()
        started=time.monotonic()
        while chunk := response.read(1024**2):
            if time.monotonic()-started>180:raise TimeoutError("official source exceeded total read budget")
            size += len(chunk)
            if size > maximum:
                raise ValueError("official response exceeds bounded page size")
            digest.update(chunk)
            output.write(chunk)
        if not size:
            raise ValueError("empty official response")
    evidence = {"url": url, "sha256": digest.hexdigest(), "byteSize": size,
                "acquiredAt": datetime.datetime.now(datetime.timezone.utc).isoformat()}
    os.replace(partial, destination)
    atomic_json(receipt, evidence)
    return evidence


def request_url(base, **query):
    return base + ("&" if "?" in base else "?") + urllib.parse.urlencode(query)


def polygon_members(geometry):
    if not isinstance(geometry, dict):
        raise ValueError("official feature has no geometry")
    kind = geometry.get("type")
    if kind == "Polygon":
        return [geometry["coordinates"]]
    if kind == "MultiPolygon":
        return geometry["coordinates"]
    if kind == "GeometryCollection":
        return [polygon for child in geometry.get("geometries", []) for polygon in polygon_members(child)
                if polygon]
    if kind in ("Point", "MultiPoint", "LineString", "MultiLineString"):
        return []
    raise ValueError("unsupported official geometry type")


def normalize_feature(feature, object_field=None):
    from shapely import make_valid
    from shapely.geometry import shape, mapping
    polygons = polygon_members(feature.get("geometry"))
    if not polygons:
        raise ValueError("official boundary feature has no polygon members")
    geometry = make_valid(shape({"type": "MultiPolygon", "coordinates": polygons}))
    normalized = polygon_members(mapping(geometry))
    if not normalized:
        raise ValueError("boundary repair removed every polygon")
    geometry = shape({"type": "MultiPolygon", "coordinates": normalized})
    if geometry.is_empty or not geometry.is_valid:
        raise ValueError("invalid normalized boundary")
    west, south, east, north = geometry.bounds
    if not (-32 < west < east < -5 and 29 < south < north < 43):
        raise ValueError("official geometry is outside Portugal or has unexpected CRS/axis order")
    properties = feature.get("properties") or {}
    identifier = properties.get(object_field) if object_field else None
    if identifier is None:
        identifier = feature.get("id") or properties.get("OBJECTID") or properties.get("objectid") or properties.get("ESRI_OID") or properties.get("gml_id")
    if identifier is None:
        raise ValueError("official feature has no stable identifier")
    return {"id": str(identifier), "properties": properties,
            "geometry": {"type": "MultiPolygon", "coordinates": normalized}}


def acquire(dataset, root, max_pages=None):
    source = SOURCES[dataset]
    directory = root / dataset
    directory.mkdir(parents=True, exist_ok=True)
    progress_path = directory / "progress.json"
    progress = {"dataset": dataset, "status": "IMPORTING", "sourceUrl": source["url"], "required": True,
                "features": 0, "pages": [], "diagnostics": []}
    atomic_json(progress_path, progress)
    seen, receipts = set(), []
    object_field = None
    try:
        if source["kind"] == "ARCGIS":
            url = request_url(source["url"] + "/query", f="json", where="1=1", returnIdsOnly="true")
            fetch(url, directory / "identifiers.json", 16 * 1024**2)
            identity = json.loads((directory / "identifiers.json").read_bytes())
            identifiers = identity.get("objectIds")
            if not isinstance(identifiers, list) or len(set(identifiers)) != len(identifiers):
                raise ValueError("official object ID inventory is missing, repeated or truncated")
            identifiers = sorted(identifiers)
            expected = len(identifiers)
            object_field = identity.get("objectIdFieldName", "OBJECTID")
            if dataset == "SNAC":
                # This view regenerates ESRI_OID during each query. Its native
                # `id` property is stable and can be selected explicitly.
                url = request_url(source["url"] + "/query", f="json", where="1=1", outFields="id", returnGeometry="false")
                fetch(url, directory / "stable-identifiers.json", 4 * 1024**2)
                inventory = json.loads((directory / "stable-identifiers.json").read_bytes())
                identifiers = sorted(f["attributes"]["id"] for f in inventory.get("features", []))
                if inventory.get("exceededTransferLimit") or len(identifiers) != expected or len(set(identifiers)) != expected:
                    raise ValueError("stable SNAC identifiers do not reproduce its advertised inventory")
                if any(not isinstance(i, int) or i < 0 for i in identifiers):
                    raise ValueError("SNAC stable identifiers must be nonnegative integers")
                object_field = "id"
                pages = [("stable-"+str(i), request_url(source["url"]+"/query", f="geojson",
                    where="id IN ("+",".join(map(str, identifiers[i:i+20]))+")", outFields="*",
                    returnGeometry="true", returnM="false", returnZ="false", outSR=4326),
                    set(map(str, identifiers[i:i+20]))) for i in range(0, expected, 20)]
            else:
                pages = [("50-offset-"+str(i), request_url(source["url"]+"/query", f="geojson",
                    where="1=1", orderByFields=object_field+" ASC", resultOffset=i, resultRecordCount=50,
                    outFields="*", returnGeometry="true", returnM="false", returnZ="false", outSR=4326),
                    set(map(str, identifiers[i:i+50]))) for i in range(0, expected, 50)]
        else:
            members = source.get("members") or [{"key": "national", "url": source["url"], "typeName": source["typeName"]}]
            expected, pages, object_field = 0, [], source["identifier"]
            for member in members:
                key = member["key"]
                url = request_url(member["url"], service="WFS", version="2.0.0", request="GetFeature",
                                  typeNames=member["typeName"], resultType="hits")
                hits_path = directory / ("hits-" + key + ".xml")
                fetch(url, hits_path, 1024**2)
                hits = ET.fromstring(hits_path.read_bytes())
                count = hits.attrib.get("numberMatched", hits.attrib.get("numberOfFeatures"))
                if count is None or not count.isdigit():
                    raise ValueError("WFS did not report a complete feature count")
                member_count = int(count)
                if member_count < 0 or expected + member_count > 100000:
                    raise ValueError("official feature inventory exceeds the admitted bound")
                pages.extend([(key + "-" + str(i), request_url(member["url"], service="WFS", version="2.0.0", request="GetFeature",
                    typeNames=member["typeName"], outputFormat="application/vnd.geo+json", srsName="EPSG:4326",
                    count=1, startIndex=i, sortBy=object_field), None) for i in range(member_count)])
                expected += member_count
        if expected <= 0 or expected > 100000:
            raise ValueError("official feature inventory exceeds the admitted bound")
        progress["expectedFeatures"] = expected
        for index, (key, url, expected_ids) in enumerate(pages):
            if max_pages is not None and index >= max_pages:
                progress["status"] = "IMPORTING"
                progress["reason"] = "Bounded acquisition pass; resume this directory"
                atomic_json(progress_path, progress)
                return progress
            path = directory / ("page-" + key + ".json")
            receipt = fetch(url, path)
            page = json.loads(path.read_bytes())
            if page.get("error"):
                raise ValueError("official page failed or exceeded its transfer limit")
            raw_features = page.get("features")
            if not isinstance(raw_features, list) or not raw_features:
                raise ValueError("interrupted or empty page before complete pagination")
            normalized = [normalize_feature(f, object_field) for f in raw_features]
            if source["kind"] == "WFS_GROUP":
                region = key.split("-", 1)[0]
                for feature in normalized:
                    feature["id"] = region + ":" + feature["id"]
            page_ids = {f["id"] for f in normalized}
            if len(page_ids) != len(normalized) or seen.intersection(page_ids):
                raise ValueError("pagination repeated feature identifiers")
            if expected_ids is not None and page_ids != expected_ids:
                raise ValueError("page does not cover its requested object IDs")
            seen.update(page_ids)
            normalized_path = directory / ("normalized-" + key + ".json")
            atomic_json(normalized_path, normalized)
            receipts.append({**receipt, "pageKey": key, "file": normalized_path.name,
                             "normalizedSha256": hashlib.sha256(normalized_path.read_bytes()).hexdigest(),
                             "identifiers": sorted(page_ids), "featureCount": len(normalized)})
            progress.update(features=len(seen), pages=receipts)
            atomic_json(progress_path, progress)
        if len(seen) != expected:
            raise ValueError("complete pagination did not reproduce the official feature count")
        manifest = {"schemaVersion": 1, "dataset": dataset, "name": dataset, "sourceUrl": source["url"],
            "required": True, "expectedFeatures": expected, "pages": receipts,
            "acquiredAt": max(r["acquiredAt"] for r in receipts)}
        canonical = json.dumps(manifest, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
        digest = hashlib.sha256(canonical).hexdigest()
        manifest.update(id=str(uuid.uuid5(uuid.NAMESPACE_URL, source["url"] + ":" + digest)), sha256=digest)
        atomic_json(directory / "manifest.json", manifest)
        progress.update(status="COMPLETE", sha256=digest, id=manifest["id"])
        atomic_json(progress_path, progress)
        return progress
    except Exception as error:
        progress.update(status="FAILED", reason=str(error))
        atomic_json(progress_path, progress)
        raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--dataset", choices=list(SOURCES), required=True)
    parser.add_argument("--max-pages", type=int)
    arguments = parser.parse_args()
    result = acquire(arguments.dataset, arguments.root, arguments.max_pages)
    print(json.dumps({k: result[k] for k in ("dataset", "status", "features", "expectedFeatures") if k in result}))
