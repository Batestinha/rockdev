#!/usr/bin/env python3
"""Compare retained map footprints with matching LNEG OGC lithology coverage.

Run in the pinned geospatial image, which supplies Shapely. Any API failure
aborts the audit; an empty result is accepted only after every page is read.
"""
import argparse
import datetime
import hashlib
import json
import math
import os
from pathlib import Path
import time
import urllib.parse
import urllib.request

from shapely.geometry import box, shape
from shapely import make_valid


COLLECTIONS = {50000: "cgp50k-prt-lneg-en-50k-lithology",
               200000: "cgp200k-prt-lneg-en-200k-lithology",
               1000000: "cgp1m-prt-lneg-en-1m-lithology"}


def allowed(url, collection):
    parsed = urllib.parse.urlsplit(url)
    return (parsed.scheme == "https" and parsed.hostname == "ogcapi.lneg.pt" and
            not parsed.username and not parsed.password and
            parsed.path == f"/collections/{collection}/items")


def windows(geometry, width):
    west, south, east, north = geometry.bounds
    for bottom in range(math.floor(south / width), math.ceil(north / width)):
        for left in range(math.floor(west / width), math.ceil(east / width)):
            bounds = [left * width, bottom * width, (left + 1) * width, (bottom + 1) * width]
            if geometry.intersects(box(*bounds)):
                yield bounds


def feature_intersection_for(bounds, collection, footprint):
    base = f"https://ogcapi.lneg.pt/collections/{collection}/items"
    url = base + "?" + urllib.parse.urlencode({"f": "json", "bbox": ",".join(map(str, bounds)), "limit": "250"})
    seen, pages = set(), []
    for index in range(16):
        if not allowed(url, collection) or url in seen:
            raise ValueError("LNEG OGC pagination escaped its allowlist")
        seen.add(url)
        request = urllib.request.Request(url, headers={"Accept": "application/geo+json, application/json",
                                                        "User-Agent": "RockDev-LNEG-coverage-audit/1"})
        opener = urllib.request.build_opener(urllib.request.HTTPHandler(), urllib.request.HTTPSHandler())
        for attempt in range(3):
            try:
                with opener.open(request, timeout=30) as response:
                    if not allowed(response.url, collection) or response.url != url:
                        raise ValueError("LNEG OGC API redirected its coverage page")
                    if int(response.headers.get("Content-Length", "0")) > 8 * 1024 ** 2:
                        raise ValueError("LNEG OGC page exceeds 8 MiB")
                    data = response.read(8 * 1024 ** 2 + 1)
                    if len(data) > 8 * 1024 ** 2:
                        raise ValueError("LNEG OGC page exceeds 8 MiB")
                break
            except (OSError, TimeoutError):
                if attempt == 2:
                    raise
                time.sleep(attempt + 1)
        page = json.loads(data)
        if page.get("type") != "FeatureCollection" or not isinstance(page.get("features"), list) or len(page["features"]) > 250:
            raise ValueError("LNEG OGC feature page changed")
        pages.append({"url": url, "sha256": hashlib.sha256(data).hexdigest(),
                      "byteSize": len(data), "observedAt": page.get("timeStamp") or datetime.datetime.now(datetime.timezone.utc).isoformat()})
        for feature in page["features"]:
            geometry = make_valid(shape(feature["geometry"]))
            if not geometry.is_empty and footprint.intersects(geometry) and footprint.intersection(geometry).area > 0:
                return str(feature["id"]), pages
        next_link = next((link["href"] for link in page.get("links", []) if link.get("rel") == "next"), None)
        if not next_link:
            return None, pages
        url = urllib.parse.urljoin(url, next_link)
    raise ValueError("LNEG OGC pagination exceeded 16 pages")


def audit(map_record):
    footprint = make_valid(shape(map_record["footprint"]))
    if footprint.is_empty or footprint.area <= 0:
        raise ValueError("Retained map has no valid footprint")
    collection = COLLECTIONS[map_record["scale"]]
    matched_id, pages = None, []
    width = 0.25 if map_record["scale"] == 50000 else 1 if map_record["scale"] == 200000 else 2
    for bounds in windows(footprint, width):
        matched_id, window_pages = feature_intersection_for(bounds, collection, footprint)
        pages.extend(window_pages)
        if matched_id:
            break
    identifiers = [matched_id] if matched_id else []
    return {"id": map_record["id"], "scale": map_record["scale"], "matched": bool(identifiers),
            "featureCount": len(identifiers), "featureIdsSha256": hashlib.sha256("\n".join(identifiers).encode()).hexdigest(),
            "sampleFeatureIds": identifiers[:10], "pages": pages}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--intake", type=Path, action="append", required=True)
    parser.add_argument("--historical-release", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    maps = []
    input_digests = []
    for path in args.intake:
        source = path.read_bytes()
        input_digests.append(hashlib.sha256(source).hexdigest())
        packet = json.loads(source)
        if packet.get("contract") != "topomare.rockdev.lneg-map-intake.v1":
            raise ValueError("Expected location-map intake")
        maps.extend(packet["maps"])
    if len({m["id"] for m in maps}) != len(maps):
        raise ValueError("Map intake IDs are duplicated")
    historical_bytes = args.historical_release.read_bytes() if args.historical_release else b""
    input_digests.append(hashlib.sha256(historical_bytes).hexdigest())
    progress_path = args.output.with_suffix(args.output.suffix + ".progress")
    if progress_path.exists():
        progress = json.loads(progress_path.read_bytes())
        if progress.get("inputDigests") != input_digests:
            raise ValueError("Coverage audit inputs changed since its checkpoint")
        result, deferred = progress["maps"], progress["deferred"]
    else:
        result, deferred = [], []
    def checkpoint():
        temporary = progress_path.with_suffix(progress_path.suffix + ".partial")
        temporary.write_text(json.dumps({"inputDigests": input_digests, "maps": result, "deferred": deferred},
                                        ensure_ascii=False, sort_keys=True) + "\n")
        os.replace(temporary, progress_path)
    if [item["id"] for item in result] != [item["id"] for item in maps[:len(result)]]:
        raise ValueError("Coverage audit checkpoint map order changed")
    for record in maps[len(result):]:
        value = audit(record)
        result.append(value)
        checkpoint()
        print("matched" if value["matched"] else "unmatched", value["id"], value["featureCount"], flush=True)
    if args.historical_release:
        historical = json.loads(historical_bytes)
        ready_ids = {m["id"] for m in maps if m["scale"] == 50000}
        pending = []
        for sheet in historical["sheets"]:
            identity = "cgp50k-" + sheet["code"].lower().replace("_", "-")
            if not sheet.get("tiles") or identity in ready_ids or not sheet.get("footprint"):
                continue
            pending.append(sheet)
        if [item["id"] for item in deferred] != ["deferred-" + sheet["code"] for sheet in pending[:len(deferred)]]:
            raise ValueError("Coverage audit checkpoint deferred order changed")
        for sheet in pending[len(deferred):]:
            value = audit({"id": "deferred-" + sheet["code"], "scale": 50000,
                           "footprint": sheet["footprint"]})
            deferred.append(value)
            checkpoint()
            print("required-deferred" if value["matched"] else "unmatched-deferred", sheet["code"], flush=True)
    output = {"contract": "topomare.rockdev.lneg-coverage-audit.v1", "schemaVersion": 1,
              "observedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
              "maps": result, "deferred": deferred}
    args.output.write_text(json.dumps(output, ensure_ascii=False, sort_keys=True) + "\n")
    print(json.dumps({"maps": len(result), "matched": sum(item["matched"] for item in result),
                      "requiredDeferred": sum(item["matched"] for item in deferred)}))
