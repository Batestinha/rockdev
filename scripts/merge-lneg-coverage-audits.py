#!/usr/bin/env python3
"""Combine completed LNEG coverage audits against an exact map intake inventory."""

import argparse
import datetime
import hashlib
import json
from pathlib import Path


def read_json(path: Path):
    raw = path.read_bytes()
    if not raw or len(raw) > 16 * 1024 * 1024:
        raise ValueError(f"Invalid audit or intake size: {path}")
    return json.loads(raw), hashlib.sha256(raw).hexdigest()


def timestamp(value):
    result = datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
    if result.tzinfo is None:
        raise ValueError("Audit time lacks a timezone")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--intake", type=Path, action="append", required=True)
    parser.add_argument("--audit", type=Path, action="append", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    expected = {}
    expected_deferred = set()
    intakes = []
    for path in args.intake:
        packet, sha = read_json(path)
        if packet.get("contract") != "topomare.rockdev.lneg-map-intake.v1":
            raise ValueError(f"Not a LNEG map intake: {path}")
        intakes.append({"sha256": sha, "mapCount": len(packet["maps"])})
        for item in packet["maps"]:
            if item["id"] in expected:
                raise ValueError(f"Duplicate intake map: {item['id']}")
            expected[item["id"]] = item["scale"]
        for item in packet["deferred"]:
            key = "deferred-" + item["code"]
            if key in expected_deferred:
                raise ValueError(f"Duplicate deferred map: {key}")
            expected_deferred.add(key)
    maps, deferred, components, observed = [], [], [], []
    seen, seen_deferred = set(), set()
    for path in args.audit:
        audit, sha = read_json(path)
        if audit.get("contract") != "topomare.rockdev.lneg-coverage-audit.v1" or audit.get("schemaVersion") != 1:
            raise ValueError(f"Not a completed LNEG coverage audit: {path}")
        moment = timestamp(audit["observedAt"])
        observed.append(moment)
        components.append({"sha256": sha, "observedAt": audit["observedAt"], "mapCount": len(audit["maps"])})
        for item in audit["maps"]:
            key = item["id"]
            if key in seen or expected.get(key) != item["scale"]:
                raise ValueError(f"Unexpected or duplicate audited map: {key}")
            if item["matched"] != (item["featureCount"] > 0) or not item["pages"]:
                raise ValueError(f"Incomplete map audit: {key}")
            seen.add(key)
            maps.append(item)
        for item in audit["deferred"]:
            key = item["id"]
            if key in seen_deferred or key not in expected_deferred or not item["pages"]:
                raise ValueError(f"Unexpected or incomplete deferred audit: {key}")
            seen_deferred.add(key)
            deferred.append(item)
    if seen != set(expected) or seen_deferred != expected_deferred:
        raise ValueError("Audits do not cover the exact intake and deferred map inventories")
    merged = {"contract": "topomare.rockdev.lneg-coverage-audit.v1", "schemaVersion": 1,
              "observedAt": max(observed).isoformat(), "componentAudits": components, "intakes": intakes,
              "maps": maps, "deferred": deferred}
    with args.output.open("x", encoding="utf-8") as target:
        json.dump(merged, target, ensure_ascii=False, sort_keys=True)
        target.write("\n")
    print(json.dumps({"maps": len(maps), "matched": sum(item["matched"] for item in maps),
                      "requiredDeferred": sum(item["matched"] for item in deferred)}))


if __name__ == "__main__":
    main()
