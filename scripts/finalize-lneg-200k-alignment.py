#!/usr/bin/env python3
"""Bind official 1:200k MapServer alignment samples to the retained map packet."""

import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path


def digest(data):
    return hashlib.sha256(data).hexdigest()


def retained(root, data, media_type):
    sha = digest(data)
    key = f"discovery/artifacts/sha256/{sha[:2]}/{sha}"
    path = root / key
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        if path.is_symlink() or path.read_bytes() != data:
            raise ValueError("Retained LNEG alignment artifact changed")
    else:
        temporary = path.with_name(path.name + ".partial")
        with temporary.open("xb") as output:
            output.write(data)
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temporary, 0o444)
        os.replace(temporary, path)
    return {"key": key, "sha256": sha, "byteSize": len(data), "mediaType": media_type}


def verify(root, artifact):
    sha = artifact["sha256"]
    if artifact["key"] != f"discovery/artifacts/sha256/{sha[:2]}/{sha}":
        raise ValueError("LNEG alignment source artifact key changed")
    path = root / artifact["key"]
    if path.is_symlink() or not path.is_file():
        raise ValueError("LNEG alignment source artifact is missing")
    data = path.read_bytes()
    if len(data) != artifact["byteSize"] or digest(data) != sha:
        raise ValueError("LNEG alignment source artifact hash differs")
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--intake", type=Path, required=True)
    parser.add_argument("--alignment", type=Path, required=True)
    parser.add_argument("--samples", type=Path, required=True)
    parser.add_argument("--store", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    intake_bytes = args.intake.read_bytes()
    packet = json.loads(intake_bytes)
    evidence_bytes = args.alignment.read_bytes()
    evidence = json.loads(evidence_bytes)
    if packet.get("contract") != "topomare.rockdev.lneg-map-intake.v1" or \
            evidence.get("contract") != "topomare.rockdev.lneg-200k-wms-alignment.v1":
        raise ValueError("LNEG 1:200k intake or alignment evidence contract changed")
    observed = datetime.datetime.fromisoformat(evidence["observedAt"].replace("Z", "+00:00"))
    if observed.tzinfo is None:
        raise ValueError("LNEG alignment evidence time lacks timezone")
    records = {item["id"]: item for item in evidence["records"]}
    if len(records) != len(evidence["records"]) or set(records) != {item["id"] for item in packet["maps"]}:
        raise ValueError("LNEG alignment and 1:200k sheet inventories differ")
    output_maps = []
    for original in packet["maps"]:
        map_record = dict(original)
        item = records[map_record["id"]]
        if map_record["scale"] != 200000 or item["localRasterSha256"] != map_record["tiles"]["artifact"]["sha256"] or \
                item["bestShiftPixels"] != [0, 0] or item["bestCorrelation"] < .9 or \
                item["sharedPixels"] < 3000 or not item["officialUrl"].startswith(
                    "https://sig.lneg.pt/server/rest/services/CGP200k/MapServer/export?"):
            raise ValueError(f"LNEG sheet failed independent alignment review: {map_record['id']}")
        source = args.samples / (item["officialSha256"] + ".png")
        if source.is_symlink() or not source.is_file():
            raise ValueError(f"Official WMS sample is absent: {map_record['id']}")
        source_bytes = source.read_bytes()
        if digest(source_bytes) != item["officialSha256"] or not source_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError(f"Official WMS sample differs: {map_record['id']}")
        wms_artifact = retained(args.store, source_bytes, "image/png")
        old_report = map_record["georeference"]["report"]
        verify(args.store, old_report)
        report = {"contract": "topomare.rockdev.lneg-200k-georeference-review.v1",
                  "mapId": map_record["id"], "officialAffineReport": old_report,
                  "officialMapServerSample": wms_artifact,
                  "alignmentEvidenceSha256": digest(evidence_bytes), "sample": item,
                  "interpretation": "No offset detected at one official MapServer sample tile at zoom 13; "
                                    "this does not establish zero positional error everywhere."}
        report_artifact = retained(args.store, (json.dumps(report, ensure_ascii=False, sort_keys=True) + "\n").encode(),
                                   "application/json")
        map_record["georeference"] = {**map_record["georeference"], "report": report_artifact}
        map_record["originals"] = [*map_record["originals"],
            {"kind": "RASTER", "artifact": wms_artifact, "url": item["officialUrl"],
             "acquiredAt": evidence["observedAt"]},
            {"kind": "METADATA", "artifact": old_report, "url": map_record["sourcePage"],
             "acquiredAt": evidence["observedAt"]}]
        output_maps.append(map_record)
    packet = {**packet, "maps": output_maps, "alignmentEvidenceSha256": digest(evidence_bytes),
              "sourceIntakeSha256": digest(intake_bytes)}
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(packet, output, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        output.write("\n")
    print(json.dumps({"maps": len(output_maps), "alignmentEvidenceSha256": digest(evidence_bytes)}))


if __name__ == "__main__":
    main()
