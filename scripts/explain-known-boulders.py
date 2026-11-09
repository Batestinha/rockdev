#!/usr/bin/env python3
"""Explain, boulder by boulder, why the point-cloud scanner does or does not find
known climbing boulders in one scan cell.

Offline diagnostic only: it never writes evidence. It reads the verified native
LAZ assets of a scan payload around each known boulder, then runs the scanner's
own coverage and detection code on the owner window that holds the boulder, and
traces the detector gates for proposals near it. A variant run relabels low
non-ground returns (vegetation/building classes within 10 m of local ground) as
unclassified to measure how much of the loss comes from class filtering alone.

Input JSON: {"payload": <SCAN job payload>, "boulders": [{"id", "name", "x", "y",
"uncertaintyMetres"}]} with x/y in the payload's native CRS.
"""
import argparse
from collections import Counter
import importlib.util
import json
import math
import os
from pathlib import Path
import subprocess
import sys
import time

import numpy as np
from scipy.spatial import cKDTree
from shapely.geometry import Point
from shapely import intersects_xy

# The scanner modules normally sit beside this script; in a worker image point at them explicitly.
HERE = Path(os.environ.get("ROCKDEV_SCANNER_SCRIPTS") or Path(__file__).resolve().parent)
sys.path.insert(0, str(HERE))
spec = importlib.util.spec_from_file_location("discover_point_cloud", HERE / "discover-point-cloud.py")
scanner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(scanner)
import point_detection as detection  # noqa: E402
from discovery_crs import PointTransformer as Transformer  # noqa: E402

MATCH_METRES = 5.0
TRACE_METRES = 15.0
LOW_NON_GROUND_METRES = 10.0
NON_GROUND = (3, 4, 5, 6)


def decode(pdal, path, bounds):
    """Native points of one asset inside bounds, filtered exactly like the scanner."""
    w, s, e, n = bounds
    pipeline = [{"type": "readers.las", "filename": str(path), "threads": 1},
                {"type": "filters.crop", "bounds": f"([{w},{e}],[{s},{n}])"},
                {"type": "filters.expression", "expression": "Withheld == 0 && Classification != 7 && Classification != 18"},
                {"type": "writers.text", "filename": "STDOUT", "order": "X:3,Y:3,Z:3,Classification:0,ReturnNumber:0,NumberOfReturns:0",
                 "keep_unspecified": False, "precision": 3}]
    result = subprocess.run([pdal, "pipeline", "--stdin", "--stream"], input=json.dumps(pipeline).encode(),
                            capture_output=True, check=True, timeout=1800)
    lines = result.stdout.decode().splitlines()[1:]
    if not lines:
        return np.empty(0, dtype=scanner.POINT)
    rows = np.loadtxt(lines, delimiter=",", ndmin=2)
    points = np.empty(len(rows), dtype=scanner.POINT)
    for i, axis in enumerate(("x", "y", "z", "classification", "return_number", "returns")):
        points[axis] = rows[:, i]
    return points


def local_ground(points):
    """Height above the nearest class-2 returns; NaN where no ground is within 10 m."""
    ground = points[points["classification"] == 2]
    height = np.full(len(points), np.nan)
    if len(ground) < 8:
        return height
    tree = cKDTree(np.column_stack([ground["x"], ground["y"]]))
    distances, index = tree.query(np.column_stack([points["x"], points["y"]]), k=8, distance_upper_bound=10, workers=1)
    valid = np.isfinite(distances)
    z = np.where(valid, ground["z"][np.minimum(index, len(ground)-1)], np.nan)
    with np.errstate(all="ignore"):
        height = points["z"] - np.nanmedian(z, axis=1)
    return height


def relabel_low_non_ground(points, last_only=False, max_scattering=None):
    """Treat low vegetation/building returns as unclassified. Optionally keep only last returns
    (pulses that reached a surface under the canopy) and only locally planar ones (rock, not foliage)."""
    above = local_ground(points)
    variant = points.copy()
    low = np.isin(points["classification"], NON_GROUND) & np.isfinite(above) & (above <= LOW_NON_GROUND_METRES)
    if last_only:
        low &= points["return_number"] >= points["returns"]
    if max_scattering is not None and low.any():
        keep = low | np.isin(points["classification"], [1, 2])
        subset = np.flatnonzero(keep)
        coordinates = np.column_stack([points[a][subset] for a in ("x", "y", "z")])
        scattering = np.ones(len(points))
        _, _, _, scatter, _, _ = scanner.neighbourhood_features(coordinates)
        scattering[subset] = scatter
        low &= scattering <= max_scattering
    variant["classification"][low] = 1
    return variant, int(low.sum())


VARIANTS = {"lowNonGround": {}, "lowLastReturn": {"last_only": True},
            "lowLastPlanar": {"last_only": True, "max_scattering": .12}}


def neighbourhood_stats(points, x, y, above):
    result = {}
    distance = np.hypot(points["x"]-x, points["y"]-y)
    for radius in (3, 6):
        near = distance <= radius
        classes = Counter(int(c) for c in points["classification"][near])
        result[f"r{radius}"] = {"points": int(near.sum()), "classes": dict(sorted(classes.items())),
            "multipleReturnFraction": float((points["returns"][near] > 1).mean()) if near.any() else None,
            "maxHeightAboveGround": float(np.nanmax(above[near])) if near.any() and np.isfinite(above[near]).any() else None}
    return result


def max_prominence_near(points, excluded, x, y):
    """The scanner's multiscale prominence on its eligible observed points, near one boulder."""
    eligible = np.isin(points["classification"], [1, 2])
    if excluded is not None:
        eligible &= ~intersects_xy(excluded, points["x"], points["y"])
    solid = points[eligible]
    if len(solid) < 40:
        return None
    coordinates = np.column_stack([solid[a] for a in ("x", "y", "z")])
    _, _, _, _, _, support = scanner.neighbourhood_features(coordinates)
    observed = coordinates[support >= 10]
    if len(observed) < 3:
        return None
    nodes = observed[detection.point_graph(observed)]
    tree = cKDTree(nodes[:, :2])
    prominence = np.zeros(len(nodes))
    for radius in (2., 4., 8.):
        floor = detection.radius_extreme(tree, nodes[:, :2], nodes[:, 2], radius, False)
        opened = detection.radius_extreme(tree, nodes[:, :2], floor, radius, True)
        np.maximum(prominence, nodes[:, 2]-opened, out=prominence)
    near = np.hypot(nodes[:, 0]-x, nodes[:, 1]-y) <= 4
    return float(prominence[near].max()) if near.any() else None


def trace_gates(points, owner, excluded, x, y):
    """Replay the default BOULDER gates for prominence objects near one boulder."""
    eligible = np.isin(points["classification"], [1, 2])
    if excluded is not None:
        eligible &= ~intersects_xy(excluded, points["x"], points["y"])
    solid = points[eligible]
    if len(solid) < 40:
        return [{"gate": "INSUFFICIENT_POINT_SUPPORT", "eligiblePoints": int(len(solid))}]
    coordinates = np.column_stack([solid[a] for a in ("x", "y", "z")])
    _, normals, planarity, scattering, _, support = scanner.neighbourhood_features(coordinates)
    slopes = np.degrees(np.arccos(np.clip(abs(normals[:, 2]), 0, 1)))
    observed = support >= 10
    faces = observed & (slopes >= 45) & (scattering <= .25)
    traces = []
    for nodes, prominence, summit, _ in detection.prominence_objects(coordinates[observed], Counter()):
        distance = math.hypot(summit[0]-x, summit[1]-y)
        if distance > TRACE_METRES:
            continue
        trace = {"summitDistanceMetres": round(distance, 2), "prominenceMetres": round(prominence, 2)}
        traces.append(trace)
        footprint, _ = detection.supported_polygon(nodes[:, :2], excluded, .65)
        if footprint is None:
            trace["gate"] = "MASKED_OR_DEGENERATE"; continue
        fw, fs, fe, fn = footprint.bounds
        trace["areaSquareMetres"] = round(footprint.area, 1)
        if footprint.area > 625 or max(fe-fw, fn-fs) > 40:
            trace["gate"] = "EXTENT_TOO_LARGE"; continue
        ids = np.flatnonzero(intersects_xy(footprint, coordinates[:, 0], coordinates[:, 1]) & observed)
        trace["observedPoints"] = int(len(ids))
        if len(ids) < 40:
            trace["gate"] = "INSUFFICIENT_OBJECT_SUPPORT"; continue
        height = float(prominence-(summit[2]-np.quantile(coordinates[ids, 2], .95)))
        trace["heightMetres"] = round(height, 2)
        if not 2 <= height <= 10:
            trace["gate"] = "HEIGHT_OUT_OF_RANGE"; continue
        eigenvalues = np.linalg.eigvalsh(np.cov(nodes[:, :2], rowvar=False))
        elongation = math.sqrt(float(max(eigenvalues[-1], 1e-8)/max(eigenvalues[0], 1e-8)))
        if elongation > 5:
            trace["gate"] = "ELONGATED"; continue
        face_ids = ids[faces[ids]]
        trace["facePoints"] = int(len(face_ids))
        if len(face_ids) < 12:
            trace["gate"] = "INSUFFICIENT_STEEP_SUPPORT"; continue
        local = points[intersects_xy(footprint, points["x"], points["y"])]
        competing = float(np.isin(local["classification"], [3, 4, 5, 6, 9, 26]).mean()) if len(local) else 0
        building = float((local["classification"] == 6).mean()) if len(local) else 0
        multiple = float((local["returns"] > 1).mean()) if len(local) else 0
        trace.update(competingFraction=round(competing, 3), buildingFraction=round(building, 3), multipleReturnFraction=round(multiple, 3))
        if building > .5 or competing > .85 and multiple > .6:
            trace["gate"] = "COMPETING_MATERIAL"; continue
        trace["gate"] = "PASSES_BOULDER_GATES"
    return sorted(traces, key=lambda t: t["summitDistanceMetres"])


def evaluate(points, boulders, configuration, excluded, to_geo, to_native, label):
    windows = {}
    for b in boulders:
        key = (math.floor(b["x"]/scanner.WINDOW), math.floor(b["y"]/scanner.WINDOW))
        windows.setdefault(key, []).append(b)
    per_boulder, per_window = {}, []
    for (wx, wy), members in sorted(windows.items()):
        owner = [wx*scanner.WINDOW, wy*scanner.WINDOW, (wx+1)*scanner.WINDOW, (wy+1)*scanner.WINDOW]
        context = [owner[0]-scanner.CONTEXT, owner[1]-scanner.CONTEXT, owner[2]+scanner.CONTEXT, owner[3]+scanner.CONTEXT]
        window = np.unique(points[scanner.core_points(points, context)])
        started = time.monotonic()
        assessed = scanner.assessed_coverage(window, owner, excluded)
        diagnostics = Counter()
        found = [c for c, _ in scanner.detect(window, owner, configuration, excluded, to_geo, diagnostics)]
        native = [(c["kind"], *to_native.transform(*c["location"]["coordinates"])) for c in found]
        per_window.append({"owner": owner, "points": int(len(window)), "candidates": Counter(k for k, _, _ in native),
            "assessedSquareMetres": 0 if assessed is None else round(assessed.area, 1), "seconds": round(time.monotonic()-started, 1),
            "diagnostics": dict(diagnostics)})
        above = local_ground(window)
        for b in members:
            reach = MATCH_METRES + max(0, b.get("uncertaintyMetres") or 0)
            boulders_near = sorted((math.hypot(x-b["x"], y-b["y"]), kind) for kind, x, y in native)
            nearest_boulder = next((d for d, kind in boulders_near if kind == "BOULDER"), None)
            per_boulder[b["id"]] = {
                "assessed": bool(assessed is not None and assessed.covers(Point(b["x"], b["y"]))),
                "distanceToAssessedMetres": None if assessed is None or assessed.is_empty else round(assessed.distance(Point(b["x"], b["y"])), 1),
                "nearestBoulderCandidateMetres": None if nearest_boulder is None else round(nearest_boulder, 1),
                "nearestAnyCandidate": None if not boulders_near else {"metres": round(boulders_near[0][0], 1), "kind": boulders_near[0][1]},
                "found": nearest_boulder is not None and nearest_boulder <= reach,
                "foundWithin5m": nearest_boulder is not None and nearest_boulder <= MATCH_METRES,
                "maxProminenceWithin4m": max_prominence_near(window, excluded, b["x"], b["y"]),
                "gates": trace_gates(window, owner, excluded, b["x"], b["y"])[:4],
                **({"neighbourhood": neighbourhood_stats(window, b["x"], b["y"], above)} if label == "v1" else {}),
            }
    return per_boulder, per_window


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--acquisition-root", type=Path, required=True)
    parser.add_argument("--pdal", default="pdal")
    parser.add_argument("--variants", help="comma-separated subset of " + ",".join(VARIANTS))
    args = parser.parse_args()
    work = json.loads(args.input.read_text())
    payload, boulders = work["payload"], work["boulders"]
    preparation = payload["terrain"]
    source = preparation["source"]
    crs = source["nativeCrs"]
    to_native = Transformer.from_crs("EPSG:4326", crs, always_xy=True)
    to_geo = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
    excluded = scanner.native_exclusion(preparation.get("scanPolicyMask", {}).get("geometry"), to_native)
    margin = scanner.WINDOW + scanner.CONTEXT
    bounds = [min(b["x"] for b in boulders)-margin, min(b["y"] for b in boulders)-margin,
              max(b["x"] for b in boulders)+margin, max(b["y"] for b in boulders)+margin]
    cache = args.output.with_suffix(".points.npy")
    if cache.exists():
        points = np.load(cache)
        pieces = None
    else:
        pieces = []
    for asset in (source["assets"] if pieces is not None else []):
        a = asset["metricBounds"]
        if a[0] >= bounds[2] or a[2] <= bounds[0] or a[1] >= bounds[3] or a[3] <= bounds[1]:
            continue
        path = scanner.source_path(args.acquisition_root, args.acquisition_root, asset)
        pieces.append(decode(args.pdal, path, bounds))
    if pieces is not None:
        points = np.unique(np.concatenate(pieces)) if pieces else np.empty(0, dtype=scanner.POINT)
        np.save(cache, points)
    configuration = payload.get("configuration", {})
    results = {"v1": evaluate(points, boulders, configuration, excluded, to_geo, to_native, "v1") + (0,)}
    for name, options in VARIANTS.items():
        if args.variants and name not in args.variants.split(","):
            continue
        variant_points, relabelled = relabel_low_non_ground(points, **options)
        results[name] = evaluate(variant_points, boulders, configuration, excluded, to_geo, to_native, name) + (relabelled,)
    def summary(result, windows, relabelled):
        area = len(windows) * scanner.WINDOW ** 2
        candidates = sum(w["candidates"].get("BOULDER", 0) for w in windows)
        return {"known": len(boulders), "assessed": sum(r["assessed"] for r in result.values()),
                "found": sum(r["found"] for r in result.values()), "foundWithin5m": sum(r["foundWithin5m"] for r in result.values()),
                "boulderCandidates": candidates, "boulderCandidatesPerHectare": round(candidates / (area / 10_000), 1),
                "assessedShare": round(sum(w["assessedSquareMetres"] for w in windows) / area, 3), "relabelledPoints": relabelled}
    report = {"contract": "topomare.rockdev.known-boulder-explanation.v2", "cellBounds": preparation["cell"]["bounds"],
        "decodedPoints": int(len(points)),
        "summary": {name: summary(*value) for name, value in results.items()},
        "boulders": [{"id": b["id"], "name": b.get("name"), **{name: value[0][b["id"]] for name, value in results.items()}} for b in boulders],
        "windows": {name: value[1] for name, value in results.items()}}
    args.output.write_text(json.dumps(report, indent=1, default=lambda o: dict(o) if isinstance(o, Counter) else str(o)))
    print(json.dumps(report["summary"]))


if __name__ == "__main__":
    main()
