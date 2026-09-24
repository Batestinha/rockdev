#!/usr/bin/env python3
"""Rebind a completed 50k coverage audit after official affine review of deferred maps."""

import argparse
import hashlib
import json
from pathlib import Path


def source(path):
    raw = path.read_bytes()
    return json.loads(raw), hashlib.sha256(raw).hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--old-intake", type=Path, required=True)
    parser.add_argument("--new-intake", type=Path, required=True)
    parser.add_argument("--audit", type=Path, required=True)
    parser.add_argument("--historical-release", type=Path, required=True)
    parser.add_argument("--store", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    old, old_sha = source(args.old_intake)
    new, new_sha = source(args.new_intake)
    audit, audit_sha = source(args.audit)
    historical, historical_sha = source(args.historical_release)
    if old.get("contract") != new.get("contract") or old.get("contract") != "topomare.rockdev.lneg-map-intake.v1" or \
            audit.get("contract") != "topomare.rockdev.lneg-coverage-audit.v1" or \
            historical.get("contract") != "topomare.rockdev.local-cartas.v1":
        raise ValueError("Input contracts differ from reviewed LNEG source packets")
    old_maps = {item["id"]: item for item in old["maps"]}
    audited = {item["id"]: item for item in audit["maps"]}
    old_deferred = {"deferred-" + item["code"]: item for item in old["deferred"]}
    audited_deferred = {item["id"]: item for item in audit["deferred"]}
    if len(old_maps) != len(old["maps"]) or set(old_maps) != set(audited) or \
            len(old_deferred) != len(old["deferred"]) or set(old_deferred) != set(audited_deferred):
        raise ValueError("Completed audit does not match its original map inventory")
    sheets = {"cgp50k-" + item["code"].lower().replace("_", "-"): item
              for item in historical["sheets"] if item.get("footprint")}
    rebound, promoted = [], []
    for item in new["maps"]:
        key = item["id"]
        if item["scale"] != 50000 or key not in sheets or item["footprint"] != sheets[key]["footprint"]:
            raise ValueError(f"Reviewed footprint differs from historical audited footprint: {key}")
        if key in old_maps:
            if item["footprint"] != old_maps[key]["footprint"]:
                raise ValueError(f"Retained map footprint changed: {key}")
            rebound.append(audited[key])
            continue
        code = sheets[key]["code"]
        former = "deferred-" + code
        if former not in old_deferred or former not in audited_deferred:
            raise ValueError(f"Reviewed map had no completed deferred audit: {key}")
        if item["georeference"]["checkedControlPoints"] != 4:
            raise ValueError(f"Reviewed map lacks four official affine corner checks: {key}")
        receipt = item["georeference"]["report"]
        sha = receipt["sha256"]
        if receipt["key"] != f"discovery/artifacts/sha256/{sha[:2]}/{sha}":
            raise ValueError(f"Reviewed report artifact key differs: {key}")
        report, report_sha = source(args.store / receipt["key"])
        if report_sha != sha or report.get("contract") != "topomare.rockdev.lneg-official-affine-review.v1" or \
                report.get("code") != code or report.get("checkedControlPoints") != 4 or \
                not report.get("printedFrameControls") or report.get("maximumPrintedOffsetMetres", 999) > 25:
            raise ValueError(f"Reviewed official affine report is invalid: {key}")
        rebound.append({**audited_deferred[former], "id": key})
        promoted.append({"id": key, "formerAuditId": former})
    if len({item["id"] for item in rebound}) != len(new["maps"]):
        raise ValueError("Reviewed map inventory contains duplicate IDs")
    remain = {"deferred-" + item["code"] for item in new["deferred"]}
    if remain != set(old_deferred) - {item["formerAuditId"] for item in promoted}:
        raise ValueError("Reviewed deferred inventory differs from completed audit")
    result = {"contract": audit["contract"], "schemaVersion": 1, "observedAt": audit["observedAt"],
              "maps": rebound, "deferred": [item for item in audit["deferred"] if item["id"] in remain],
              "reconciledFrom": {"auditSha256": audit_sha, "oldIntakeSha256": old_sha,
                                 "newIntakeSha256": new_sha, "historicalReleaseSha256": historical_sha,
                                 "officialAffineReviewedMaps": promoted}}
    with args.output.open("x", encoding="utf-8") as target:
        json.dump(result, target, ensure_ascii=False, sort_keys=True)
        target.write("\n")
    print(json.dumps({"maps": len(rebound), "matched": sum(item["matched"] for item in rebound),
                      "reviewed": promoted, "deferred": len(result["deferred"])}))


if __name__ == "__main__":
    main()
