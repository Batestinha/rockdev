#!/usr/bin/env python3
"""Prepare bounded road packets from a verified OSM extraction, without changing its features."""
import argparse
import hashlib
import json
import pathlib
import re


def prepare(features_path, receipt_path, snapshot_id, output_root):
    if not 1 <= len(snapshot_id) <= 255 or receipt_path.stat().st_size > 16384:
        raise ValueError("invalid snapshot or oversized extraction receipt")
    receipt = json.loads(receipt_path.read_bytes())
    if receipt.get("contract") != "topomare.rockdev.osm-geographic-extraction.v5" or receipt.get("license") != "ODbL-1.0":
        raise ValueError("the retained geographic extraction receipt is required")
    if not re.fullmatch(r"[a-f0-9]{64}", receipt.get("featureSha256", "")) or features_path.stat().st_size != receipt["featureByteSize"]:
        raise ValueError("feature stream differs from its extraction receipt")
    classes = {"motorway", "trunk", "primary", "secondary", "tertiary", "residential", "living_street", "service", "unclassified"}
    classes |= {name + "_link" for name in ("motorway", "trunk", "primary", "secondary", "tertiary")}
    regions = {"mainland-south": [-10, 28.5, -5.2, 39.5], "mainland-north": [-10, 39.5, -5.2, 43], "islands": [-32.5, 28.5, -10, 43]}
    output_root.mkdir(parents=True, exist_ok=True)
    packets = {}
    for name, bounds in regions.items():
        partial = output_root / (name + ".partial.ndjson")
        if (output_root / (name + ".ndjson")).exists() or (output_root / (name + ".json")).exists():
            raise ValueError("refusing to overwrite a prepared packet")
        packets[name] = {"file": partial.open("xb"), "path": partial, "hash": hashlib.sha256(), "bytes": 0, "count": 0, "bounds": bounds}
    digest = hashlib.sha256()
    try:
        with features_path.open("rb") as stream:
            while line := stream.readline(2 * 1024**2):
                if len(line) >= 2 * 1024**2:
                    raise ValueError("oversized source feature")
                digest.update(line)
                if b'"highway"' not in line or b'"LineString"' not in line:
                    continue
                feature = json.loads(line)
                geometry, tags = feature["geometry"], feature["properties"]
                if geometry["type"] != "LineString" or tags.get("highway") not in classes:
                    continue
                if any(tags.get(key) not in (None, "no", "0", "false") for key in ("bridge", "tunnel")):
                    continue
                try:
                    if float(tags.get("layer", "0")) != 0:
                        continue
                except ValueError:
                    continue
                points = geometry["coordinates"]
                if len(points) < 2:
                    continue
                bounds = [min(p[0] for p in points), min(p[1] for p in points), max(p[0] for p in points), max(p[1] for p in points)]
                if bounds[0] < -32.5 or bounds[1] < 28.5 or bounds[2] > -5.2 or bounds[3] > 43:
                    continue
                for packet in packets.values():
                    r = packet["bounds"]
                    if not (bounds[0] < r[2] and bounds[2] > r[0] and bounds[1] < r[3] and bounds[3] > r[1]):
                        continue
                    packet["bytes"] += len(line)
                    packet["count"] += 1
                    if packet["bytes"] > 256 * 1024**2 or packet["count"] > 500000:
                        raise ValueError("split geographic coverage further before importing this source")
                    packet["file"].write(line)
                    packet["hash"].update(line)
        if digest.hexdigest() != receipt["featureSha256"]:
            raise ValueError("feature stream checksum differs from its extraction receipt")
    finally:
        for packet in packets.values():
            packet["file"].close()
    manifests = []
    for name, packet in packets.items():
        manifest = {"schemaVersion": 1, "contract": "topomare.rockdev.road-corridors.v1", "policy": "osm-vehicle-road-corridor-v1",
            "sourceSnapshotId": snapshot_id,
            "source": {key: receipt[key] for key in ("sourceUrl", "sourceSha256", "featureSha256", "featureByteSize", "snapshotAt", "license", "attribution")},
            "coverage": dict(zip(("west", "south", "east", "north"), packet["bounds"])),
            "features": {"sha256": packet["hash"].hexdigest(), "byteSize": packet["bytes"], "count": packet["count"]}}
        packet["path"].rename(output_root / (name + ".ndjson"))
        with (output_root / (name + ".json")).open("x") as file:
            json.dump(manifest, file, indent=2)
            file.write("\n")
        manifests.append(manifest)
    return manifests


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--features", type=pathlib.Path, required=True)
    parser.add_argument("--extraction-receipt", type=pathlib.Path, required=True)
    parser.add_argument("--snapshot-id", required=True)
    parser.add_argument("--output", type=pathlib.Path, required=True)
    args = parser.parse_args()
    for manifest in prepare(args.features, args.extraction_receipt, args.snapshot_id, args.output):
        print(json.dumps({"coverage": manifest["coverage"], "features": manifest["features"]}))
