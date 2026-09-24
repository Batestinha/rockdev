#!/usr/bin/env python3
"""Extend a fully verified 50k intake with separately verified affine-review sheets."""

import argparse
import hashlib
import json
from pathlib import Path


def source(path):
    raw = path.read_bytes()
    return json.loads(raw), hashlib.sha256(raw).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path, required=True)
    parser.add_argument("--supplement", type=Path, action="append", required=True)
    parser.add_argument("--historical-release", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    baseline, baseline_sha = source(args.baseline)
    historical, _ = source(args.historical_release)
    if baseline.get("contract") != "topomare.rockdev.lneg-map-intake.v1" or \
            historical.get("contract") != "topomare.rockdev.local-cartas.v1" or \
            baseline["sourceReleaseSha256"] != historical["manifestSha256"]:
        raise ValueError("Baseline does not bind to the retained historical release")
    sheets = {"cgp50k-" + item["code"].lower().replace("_", "-"): item
              for item in historical["sheets"] if item.get("footprint")}
    deferred = {item["code"]: item for item in baseline["deferred"]}
    maps = {item["id"]: item for item in baseline["maps"]}
    if len(maps) != len(baseline["maps"]) or len(deferred) != len(baseline["deferred"]):
        raise ValueError("Baseline has duplicate map or deferred identities")
    supplements = []
    for path in args.supplement:
        packet, sha = source(path)
        if packet.get("contract") != baseline["contract"] or \
                packet.get("sourceReleaseSha256") != baseline["sourceReleaseSha256"] or packet["deferred"]:
            raise ValueError(f"Supplement is not a fully reviewed subset: {path}")
        supplements.append(sha)
        for item in packet["maps"]:
            key = item["id"]
            sheet = sheets.get(key)
            if not sheet or item["scale"] != 50000 or item["footprint"] != sheet["footprint"] or \
                    sheet["code"] not in deferred or key in maps:
                raise ValueError(f"Supplement was not a deferred historical sheet: {key}")
            maps[key] = item
            del deferred[sheet["code"]]
    result = {"schemaVersion": 1, "contract": baseline["contract"],
              "sourceReleaseSha256": baseline["sourceReleaseSha256"],
              "incrementalIntakeEvidence": {"baselineSha256": baseline_sha, "supplementSha256": supplements},
              "maps": sorted(maps.values(), key=lambda item: item["id"]),
              "deferred": sorted(deferred.values(), key=lambda item: item["code"])}
    with args.output.open("x", encoding="utf-8") as target:
        json.dump(result, target, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        target.write("\n")
    print(json.dumps({"ready": len(result["maps"]), "deferred": len(result["deferred"]),
                      "supplements": len(supplements)}))


if __name__ == "__main__":
    main()
