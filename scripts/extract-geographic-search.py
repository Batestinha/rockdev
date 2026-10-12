#!/usr/bin/env python3
"""Stream a pinned Portugal OSM PBF into bounded geographic/context features.

Development preparation uses pyosmium 4.1.1. Node locations use a disk index; no
national feature collection is held in memory. The source and output are hashed.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import os
import signal
import fcntl
from pathlib import Path
import sys

MAX_SOURCE_BYTES = 1024 * 1024 * 1024
MAX_FEATURE_BYTES = 2 * 1024 * 1024
MAX_OUTPUT_BYTES = 12 * 1024 * 1024 * 1024

def sha256(path: Path, limit: int) -> tuple[str, int]:
    digest = hashlib.sha256(); size = 0
    with path.open("rb") as stream:
        while block := stream.read(1024 * 1024):
            size += len(block)
            if size > limit:
                raise ValueError("Input exceeds its size bound")
            digest.update(block)
    return digest.hexdigest(), size

def relevant(tags: dict[str, str]) -> bool:
    return (tags.get('landuse') in {'residential', 'commercial', 'industrial', 'retail'}
            or any(key in tags for key in ("name", "name:pt", "alt_name", "place", "building", "building:part", "amenity", "tourism", "historic"))
            or tags.get("highway") in {"motorway", "trunk", "primary", "secondary", "tertiary", "residential", "living_street", "service", "unclassified", "pedestrian"}
            or tags.get("man_made") in {"pier", "breakwater", "embankment"}
            or tags.get("barrier") in {"wall", "retaining_wall"}
            or tags.get('natural') == 'water' or tags.get('landuse') == 'reservoir' or tags.get('waterway') == 'riverbank'
            or tags.get("natural") in {"beach", "bare_rock", "rock", "peak", "cave_entrance", "spring", "waterfall"})

def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--source-url", required=True)
    parser.add_argument("--source-sha256", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--receipt", required=True, type=Path)
    parser.add_argument("--node-index", required=True, type=Path)
    parser.add_argument("--heavy-lock", type=Path,
                        help="SIGUSR1 yields the heavy-work lock; SIGUSR2 reacquires it and resumes")
    args = parser.parse_args()
    lock_fd = None
    if args.heavy_lock:
        lock_fd = os.open(args.heavy_lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
        fcntl.flock(lock_fd, fcntl.LOCK_EX)
        paused, resume_requested = False, False
        def resume(_number, _frame):
            nonlocal resume_requested
            resume_requested = True
        def pause(_number, _frame):
            nonlocal paused, resume_requested
            if paused:
                return
            paused, resume_requested = True, False
            fcntl.flock(lock_fd, fcntl.LOCK_UN)
            print(json.dumps({"pid": os.getpid(), "heavyLock": "YIELDED"}), file=sys.stderr, flush=True)
            while not resume_requested:
                signal.pause()
            fcntl.flock(lock_fd, fcntl.LOCK_EX)
            paused = False
            print(json.dumps({"pid": os.getpid(), "heavyLock": "ACQUIRED"}), file=sys.stderr, flush=True)
        signal.signal(signal.SIGUSR1, pause)
        signal.signal(signal.SIGUSR2, resume)
        print(json.dumps({"pid": os.getpid(), "heavyLock": "ACQUIRED"}), file=sys.stderr, flush=True)
    source_hash, source_size = sha256(args.source, MAX_SOURCE_BYTES)
    if source_hash != args.source_sha256:
        raise ValueError("OSM source does not match its immutable receipt")
    if args.output.exists() or args.receipt.exists() or args.node_index.exists():
        raise ValueError("Refusing to replace an existing preparation artifact")
    import osmium
    reader = osmium.io.Reader(str(args.source)); header = reader.header()
    snapshot_at = header.get("osmosis_replication_timestamp"); reader.close()
    if not snapshot_at:
        raise ValueError("OSM source has no replication timestamp")
    factory = osmium.geom.GeoJSONFactory(); digest = hashlib.sha256()
    counts = {"points": 0, "lines": 0, "areas": 0, "invalidGeometry": 0, "oversizedGeometry": 0, "waterAreas": 0, "invalidWaterGeometry": 0}
    total = 0
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("xb") as output:
        class Handler(osmium.SimpleHandler):
            def emit(self, obj, kind: str, geometry_fn) -> None:
                nonlocal total
                tags = {tag.k: tag.v for tag in obj.tags}
                if not relevant(tags):
                    return
                water = kind == "areas" and (tags.get("natural") == "water" or tags.get("landuse") == "reservoir" or tags.get("waterway") == "riverbank")
                try:
                    geometry = geometry_fn(obj)
                except (RuntimeError, ValueError):
                    counts["invalidGeometry"] += 1
                    if water: counts["invalidWaterGeometry"] += 1
                    return
                if len(geometry) > MAX_FEATURE_BYTES:
                    counts["oversizedGeometry"] += 1
                    if water: counts["invalidWaterGeometry"] += 1
                    return
                object_type = "node" if kind == "points" else "way" if kind == "lines" or obj.from_way() else "relation"
                object_id = obj.orig_id() if kind == "areas" else obj.id
                feature = {"type": "Feature", "id": f"osm:{object_type}:{object_id}:{'area' if kind == 'areas' else 'line' if kind == 'lines' else 'point'}",
                           "properties": {**tags, "@type": object_type, "@id": str(object_id)},
                           "geometry": json.loads(geometry)}
                payload = (json.dumps(feature, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode()
                if len(payload) > MAX_FEATURE_BYTES:
                    counts["oversizedGeometry"] += 1
                    if water: counts["invalidWaterGeometry"] += 1
                    return
                total += len(payload)
                if total > MAX_OUTPUT_BYTES:
                    raise ValueError("Geographic features exceed 12 GiB output bound")
                output.write(payload); digest.update(payload); counts[kind] += 1
                if water: counts["waterAreas"] += 1
                if sum(counts.values()) % 100000 == 0:
                    print(json.dumps({"features": sum(counts.values()), "bytes": total}), file=sys.stderr, flush=True)
            def node(self, node):
                self.emit(node, "points", factory.create_point)
            def way(self, way):
                # Unnamed building and settled-landuse outlines contribute area
                # exclusions; their line copies have no verified footprint.
                if ("building" in way.tags or "building:part" in way.tags
                        or way.tags.get("landuse") in {"residential", "commercial", "industrial", "retail"}) and not any(
                        key in way.tags for key in ("name", "name:pt", "alt_name", "place", "amenity", "tourism", "historic", "highway")):
                    return
                # Keep closed roads too. The importer uses original OSM identity and
                # prefers area geometry when the same object also has an area.
                self.emit(way, "lines", factory.create_linestring)
            def area(self, area):
                self.emit(area, "areas", factory.create_multipolygon)
        # The native filter runs after node-location storage, before Python callbacks.
        # Thus ordinary untagged shape nodes never cross the Python boundary while
        # every referenced coordinate still reaches the way/area assembler.
        key_filter = osmium.filter.KeyFilter("name", "name:pt", "alt_name", "place", "landuse", "building", "building:part",
                                            "amenity", "tourism", "historic", "highway", "man_made", "barrier", "natural", "leisure", "water", "waterway")
        Handler().apply_file(str(args.source), locations=True, idx=f"sparse_file_array,{args.node_index}", filters=[key_filter])
    receipt = {"schemaVersion": 6, "contract": "topomare.rockdev.osm-geographic-extraction.v6",
               "sourceUrl": args.source_url, "sourceSha256": source_hash, "sourceByteSize": source_size,
               "snapshotAt": snapshot_at, "license": "ODbL-1.0", "attribution": "© OpenStreetMap contributors",
               "featureSha256": digest.hexdigest(), "featureByteSize": total, "counts": counts,
               "implementationSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
    args.receipt.write_text(json.dumps(receipt, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(receipt, ensure_ascii=False))
    if lock_fd is not None:
        fcntl.flock(lock_fd, fcntl.LOCK_UN)
        os.close(lock_fd)

if __name__ == "__main__":
    main()
