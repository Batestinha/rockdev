#!/usr/bin/env python3
"""Bounded, deterministic LAZ discovery. No raster proposal or fallback path.

PDAL streams native points into disk partitions. Geometry is evaluated in small
neighbourhoods with overlapping context; only the owner window emits a result.
Thresholds are provisional until the geographically held-out quality gate passes.
"""
import argparse
from collections import Counter
from point_detection import detect_candidates, POLICY
import base64
import csv
import gzip
import hashlib
import json
import math
import os
import re
from pathlib import Path
import resource
import subprocess
import time
from point_io import partition_sources, PreparationYield, should_yield, progress

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"
import numpy as np
from scipy.spatial import cKDTree, Delaunay, QhullError
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from shapely.geometry import MultiPolygon, Point, MultiPoint, shape, mapping, box
from shapely.ops import transform, unary_union
from shapely import intersects_xy, polygons, make_valid
from discovery_crs import PointTransformer as Transformer

ENGINE = "POINT_CLOUD_V1"
WINDOW = 64
CONTEXT = 32
MAX_PARTITION_POINTS = 400_000
MAX_WINDOW_POINTS = 1_200_000
MAX_TOTAL_POINTS = 40_000_000
MAX_SOURCE_BYTES = 2 * 1024 ** 3
EXCERPT_LIMIT = 256 * 1024
CELL_EXCERPT_LIMIT = 8 * 1024 ** 2
COVERAGE_EDGE_METRES = 2.0
POINT = np.dtype([("x", "<f8"), ("y", "<f8"), ("z", "<f8"), ("classification", "u1"), ("return_number", "u1"), ("returns", "u1")])


def write_json(path, value):
    data = json.dumps(value, separators=(",", ":"), allow_nan=False).encode()
    if len(data) > 32 * 1024 ** 2:
        raise ValueError("point-cloud receipt exceeds its bound")
    temporary = path.with_name(path.name + ".partial")
    with temporary.open("wb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())
    temporary.replace(path)


def xyz(points):
    return np.column_stack([points[axis] for axis in ("x", "y", "z")])


def core_points(points, bounds):
    w, s, e, n = bounds
    return (points["x"] >= w) & (points["x"] < e) & (points["y"] >= s) & (points["y"] < n)


def exclusion_topology(excluded):
    if excluded.is_valid:
        return excluded
    # Repair components separately, then union them: treating an overlapping
    # MultiPolygon as one ring graph can turn its overlap into an eligible hole.
    if excluded.geom_type in ("MultiPolygon", "GeometryCollection"):
        return unary_union([exclusion_topology(part) for part in excluded.geoms])
    return make_valid(excluded)


def native_exclusion(geometry, to_native):
    """Retain exclusion edges and holes across native-coordinate conversion.

    Reprojection can turn touching component boundaries into tiny crossings.
    Repair their topology before point predicates or polygon overlays; never
    buffer, simplify, or silently discard a mandatory exclusion.
    """
    if geometry is None:
        return None
    excluded = exclusion_topology(shape(geometry))
    excluded = exclusion_topology(transform(to_native.transform, excluded))
    if not excluded.is_valid:
        raise ValueError("INVALID_SCAN_MASK: exclusion topology could not be repaired")
    return excluded


def assessed_coverage(points, bounds, excluded):
    """Conservative native-point support, never a raster or a source bounding box.

    Short triangles cannot span large gaps. A bounded subset is sufficient to
    prove support; dropping points only makes this proof more conservative.
    Detection and numerical measurements continue using every native point.
    """
    w, s, e, n = bounds
    selected = points[core_points(points, [w-6, s-6, e+6, n+6]) & np.isin(points["classification"], [1, 2])]
    if excluded is not None:
        selected = selected[~intersects_xy(excluded, selected["x"], selected["y"])]
    xy = np.unique(np.column_stack([selected["x"], selected["y"]]), axis=0)
    xy = xy[::max(1, math.ceil(len(xy)/60000))]
    if len(xy) < 3:
        return None
    # Require at least the detector's neighbourhood support. Sparse triangles
    # alone cannot prove that the scanner had enough points to assess a surface.
    distances = cKDTree(xy).query(xy, k=10, distance_upper_bound=1.5, workers=1)[0]
    xy = xy[np.isfinite(distances[:, -1])]
    if len(xy) < 3:
        return None
    try:
        triangles = xy[Delaunay(xy).simplices]
    except QhullError:
        return None
    edges = np.linalg.norm(triangles-np.roll(triangles, 1, axis=1), axis=2)
    triangles = triangles[np.max(edges, axis=1) <= COVERAGE_EDGE_METRES]
    if not len(triangles):
        return None
    supported = unary_union(polygons(triangles))
    if excluded is not None:
        supported = supported.difference(excluded)
    # The detector also needs a surrounding base patch. Erode before clipping
    # to each owner window so adjacent windows do not acquire artificial seams.
    supported = supported.buffer(-4).intersection(box(w, s, e, n))
    supported = polygonal(supported)
    return supported if not supported.is_empty else None


def polygonal(geometry):
    if geometry.geom_type == "Polygon":
        return MultiPolygon([geometry]) if not geometry.is_empty else MultiPolygon([])
    return MultiPolygon([part for g in getattr(geometry, "geoms", [])
                         for part in polygonal(g).geoms])


def source_path(source_root, acquisition_root, asset):
    key = asset.get("acquisitionObjectKey")
    root, relative = (acquisition_root, key) if key else (source_root, asset["fileName"])
    if key and key != f"sha256/{asset['sha256'][:2]}/{asset['sha256']}":
        raise ValueError("raw source key differs from its checksum")
    if Path(relative).is_absolute() or any(p in ("", ".", "..") for p in relative.split("/")):
        raise ValueError("unsafe raw source path")
    current = root
    for part in relative.split("/"):
        current /= part
        if current.is_symlink():
            raise ValueError("raw source symlinks are forbidden")
    if not current.is_file() or current.stat().st_size != asset["byteSize"] or not 0 < asset["byteSize"] <= MAX_SOURCE_BYTES:
        raise ValueError("raw source size differs from its receipt")
    sha = hashlib.sha256()
    with current.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 ** 2), b""):
            sha.update(chunk)
    if sha.hexdigest() != asset["sha256"]:
        raise ValueError("raw source checksum differs from its receipt")
    return current


def read_window(directory, partitions, bounds):
    w, s, e, n = bounds
    pieces = []
    for key in sorted(partitions):
        x, y = key
        if (x + 1) * WINDOW <= w or x * WINDOW >= e or (y + 1) * WINDOW <= s or y * WINDOW >= n:
            continue
        piece = np.fromfile(directory / f"partition-{x}-{y}.bin", dtype=POINT)
        pieces.append(piece[core_points(piece, bounds)])
    points = np.concatenate(pieces) if pieces else np.empty(0, dtype=POINT)
    if len(points) > MAX_WINDOW_POINTS:
        raise ValueError("POINT_DENSITY_BOUND: neighbourhood exceeds the memory budget")
    # Exact repeats across files/flight lines must not inflate support.
    return np.unique(points)


def neighbourhood_features(coordinates, radius=1.5):
    tree = cKDTree(coordinates)
    normals = np.zeros_like(coordinates)
    planarity = np.zeros(len(coordinates))
    scattering = np.ones(len(coordinates))
    curvature = np.ones(len(coordinates))
    support = np.zeros(len(coordinates), dtype=np.int32)
    for start in range(0, len(coordinates), 4096):
        distances, neighbours = tree.query(coordinates[start:start + 4096], k=24, distance_upper_bound=radius, workers=1)
        valid = np.isfinite(distances)
        count = valid.sum(axis=1)
        safe = np.minimum(neighbours, len(coordinates) - 1)
        local = coordinates[safe]
        mean = (local * valid[:, :, None]).sum(axis=1) / np.maximum(count[:, None], 1)
        centred = (local - mean[:, None, :]) * valid[:, :, None]
        covariance = np.einsum("nki,nkj->nij", centred, centred) / np.maximum(count[:, None, None], 1)
        eigenvalues, eigenvectors = np.linalg.eigh(covariance)
        span = slice(start, start + len(local))
        normals[span] = eigenvectors[:, :, 0]
        planarity[span] = (eigenvalues[:, 1] - eigenvalues[:, 0]) / np.maximum(eigenvalues[:, 2], 1e-10)
        scattering[span] = eigenvalues[:, 0] / np.maximum(eigenvalues[:, 2], 1e-10)
        curvature[span] = eigenvalues[:, 0] / np.maximum(eigenvalues.sum(axis=1), 1e-10)
        support[span] = count
    return tree, normals, planarity, scattering, curvature, support


def robust_base(coordinates):
    if len(coordinates) < 20:
        return None
    # Fixed seed and stable input ordering make measurements reproducible.
    # Slope is measured, never used to exclude a candidate or support patch.
    random = np.random.default_rng(0)
    sample = coordinates[np.linspace(0, len(coordinates) - 1, min(3000, len(coordinates))).astype(int)]
    origin = np.median(sample[:, :2], axis=0)
    a = np.column_stack([sample[:, :2] - origin, np.ones(len(sample))])
    best = None
    for _ in range(96):
        selected = random.choice(len(sample), 3, replace=False)
        if abs(np.linalg.det(a[selected])) < .01:
            continue
        plane = np.linalg.solve(a[selected], sample[selected, 2])
        residual = np.abs(a @ plane - sample[:, 2])
        inliers = residual < .25
        if inliers.sum() >= 20 and (best is None or inliers.sum() > best[0].sum()):
            best = inliers, plane
    if best is None or best[0].mean() < .45:
        return None
    inliers, _ = best
    plane = np.linalg.lstsq(a[inliers], sample[inliers, 2], rcond=None)[0]
    residual = np.abs(a[inliers] @ plane - sample[inliers, 2])
    slope = math.degrees(math.atan(np.linalg.norm(plane[:2])))
    if np.quantile(residual, .95) > .25:
        return None
    return origin, plane, slope, float(np.quantile(residual, .95)), sample[inliers]


def component_indices(coordinates, radius=1.0):
    if len(coordinates) < 12:
        return []
    # A fixed neighbour ceiling bounds dense scenes. Edges are accepted only
    # within metric distance; no pixel adjacency or raster connectivity exists.
    tree = cKDTree(coordinates)
    distances, neighbours = tree.query(coordinates, k=min(16, len(coordinates)), distance_upper_bound=radius, workers=1)
    rows = np.repeat(np.arange(len(coordinates)), neighbours.shape[1])
    cols = neighbours.reshape(-1)
    valid = np.isfinite(distances.reshape(-1)) & (cols < len(coordinates))
    graph = coo_matrix((np.ones(valid.sum(), dtype=np.uint8), (rows[valid], cols[valid])), shape=(len(coordinates), len(coordinates))).tocsr()
    count, labels = connected_components(graph, directed=False)
    order = np.argsort(labels, kind="stable")
    cuts = np.searchsorted(labels[order], np.arange(count + 1))
    return [order[cuts[i]:cuts[i + 1]] for i in range(count) if cuts[i + 1] - cuts[i] >= 12]


def detect(points, owner, configuration, excluded, to_geo, diagnostics=None, selection=None):
    counters = diagnostics if diagnostics is not None else Counter()
    if selection is not None:
        from climbing_feature_detection import detect_candidates as detect_features
        return detect_features(points, owner, configuration, excluded, to_geo,
            neighbourhood_features, robust_base, component_indices, counters, selection)
    return detect_candidates(points, owner, configuration, excluded, to_geo,
        neighbourhood_features, robust_base, component_indices, counters)


def excerpt_bytes(points, source_sha, key, crs):
    original = len(points)
    count = min(original, 16000)
    while count >= 16:
        chosen = points[np.linspace(0, original - 1, count).astype(int)]
        origin = np.round(np.min(xyz(chosen), axis=0), 3)
        quantized = np.round((xyz(chosen) - origin) * 1000).astype(np.int32)
        document = {"contract": "topomare.rockdev.point-cloud-excerpt.v1", "sourceSha256": source_sha,
            "stableKey": key, "crs": crs, "origin": origin.tolist(), "scaleMetres": .001,
            "originalPoints": original, "retainedPoints": count, "thinned": count < original,
            "points": np.column_stack([quantized, chosen["classification"], chosen["return_number"], chosen["returns"]]).tolist()}
        data = gzip.compress(json.dumps(document, separators=(",", ":"), allow_nan=False).encode(), mtime=0)
        if len(data) <= EXCERPT_LIMIT:
            return data, count
        count = int(count * .75)
    return None, 0


def run(work, source_root, acquisition_root, directory, pdal, time_budget=900, cache_root=None):
    started = time.monotonic()
    preparation = work["terrain"]
    source = preparation["source"]
    if source.get("format") != "LAS_LAZ" or not source.get("pointCloud") or work.get("models", {}).get("lidar"):
        raise ValueError("POINT_CLOUD_SOURCE_REQUIRED: raster proposals and raster model inference are forbidden")
    mask = preparation.get("scanPolicyMask", {})
    if mask.get("version") != "mandatory-exclusion-v2" or not mask.get("waterSnapshotId"):
        raise ValueError("WATER_SNAPSHOT_REQUIRED: mandatory exclusions must be verified")
    directory.mkdir(parents=True, exist_ok=True)
    w, s, e, n = preparation["cell"]["bounds"]
    crs = source["nativeCrs"]
    to_native = Transformer.from_crs("EPSG:4326", crs, always_xy=True)
    to_geo = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
    excluded = native_exclusion(mask.get("geometry"), to_native)
    candidates, excerpts, omitted, coverage_parts = [], [], [], []
    total_core, eligible_core, excluded_core = 0, 0, 0
    diagnostics = Counter()
    windows = [(x, y) for x in range(math.floor(w/WINDOW), math.ceil(e/WINDOW)) for y in range(math.floor(s/WINDOW), math.ceil(n/WINDOW))]
    checkpoint = directory / "checkpoint.json"
    binding = hashlib.sha256(json.dumps({k:v for k,v in work.items() if k != "verifiedInputs"}, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    state = json.loads(checkpoint.read_bytes()) if checkpoint.exists() else None
    if state is not None and (state.get("binding") != binding or state.get("contract") != "topomare.rockdev.point-cloud-checkpoint.v1"):
        same_work = (state.get("contract") == "topomare.rockdev.point-cloud-checkpoint.v1"
                     and re.fullmatch(r"[a-f0-9]{64}", work.get("workSha256", ""))
                     and state.get("workSha256") == work["workSha256"])
        previous_image, current_image = state.get("workerImageDigest", ""), work.get("workerImageDigest", "")
        if (same_work and re.fullmatch(r"sha256:[a-f0-9]{64}", previous_image)
                and re.fullmatch(r"sha256:[a-f0-9]{64}", current_image) and previous_image != current_image):
            # The worker copied a hash-verified immutable checkpoint into this
            # image's job directory. Recompute its unfinished geometry using
            # the shared raw-point cache; keep the original artifact and avoid
            # mixing partial measurements from different implementations.
            state = None
        else:
            raise ValueError("checkpoint belongs to different work")
    completed = 0
    candidate_points = {}
    preferred = set(work.get("preferredEvidenceKeys", []))
    def rank(c):
        return (c["stableKey"] not in preferred, -c["score"], c["stableKey"])
    if state:
        candidates = state["candidates"]
        diagnostics.update(state.get("diagnostics", {}))
        completed = state["completed"]
        total_core, eligible_core, excluded_core = state["counts"]
        if "coverage" not in state:
            raise ValueError("checkpoint predates spatial coverage; restart this bounded scan")
        coverage_parts = [shape(part) for part in state["coverage"]]
        candidate_points = {key: (base64.b64decode(v[0], validate=True) if v[0] else None, v[1], v[2]) for key, v in state["excerpts"].items()}
        if sum(len(v[0] or b"") for v in candidate_points.values()) > CELL_EXCERPT_LIMIT:
            raise ValueError("checkpoint exceeds excerpt budget")
    def save_checkpoint():
        progress(directory,'CHECKPOINTING')
        write_json(checkpoint, {"contract": "topomare.rockdev.point-cloud-checkpoint.v1", "binding": binding,
            "workSha256": work.get("workSha256"), "workerImageDigest": work.get("workerImageDigest"),
            "diagnostics": dict(diagnostics), "completed": completed, "counts": [total_core, eligible_core, excluded_core], "candidates": candidates,
            "coverage": [mapping(part) for part in coverage_parts],
            "excerpts": {key: [base64.b64encode(v[0]).decode() if v[0] else None, v[1], v[2]] for key, v in candidate_points.items()}})
    try:
        partitions, assets = partition_sources(preparation, source_root, acquisition_root, directory, pdal,
            started + max(0, time_budget - 60), work.get("verifiedInputs", []), cache_root)
    except PreparationYield as pause:
        save_checkpoint()
        return {"status": "CHECKPOINT", "resourceWait": bool(str(pause)), "checkpoint": str(checkpoint), "resources": {"peakRssMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024}}
    try:
        for x, y in windows[completed:]:
            window_started = time.monotonic()
            progress(directory,'GEOMETRY',completed,len(windows))
            if should_yield(started + max(0, time_budget-60)):
                save_checkpoint()
                return {"status": "CHECKPOINT", "checkpoint": str(checkpoint), "resources": {"peakRssMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024}}
            owner = [max(w, x*WINDOW), max(s, y*WINDOW), min(e, (x+1)*WINDOW), min(n, (y+1)*WINDOW)]
            points = read_window(directory, partitions, [owner[0]-CONTEXT, owner[1]-CONTEXT, owner[2]+CONTEXT, owner[3]+CONTEXT])
            core = points[core_points(points, owner)]
            total_core += len(core)
            for classification in np.unique(core["classification"]):
                diagnostics[f"class{int(classification)}CorePoints"] += int((core["classification"] == classification).sum())
            policy_excluded = intersects_xy(excluded, core["x"], core["y"]) if excluded is not None else np.zeros(len(core), dtype=bool)
            excluded_core += int(policy_excluded.sum())
            eligible_core += int((~policy_excluded & np.isin(core["classification"], [1, 2])).sum())
            assessed = assessed_coverage(points, owner, excluded)
            if assessed is not None:
                coverage_parts.append(assessed)
            for candidate, excerpt in detect(points, owner, work["configuration"], excluded, to_geo, diagnostics, work.get("detectors")):
                if len(candidates) >= 1000:
                    raise ValueError("CANDIDATE_BOUND: subdivide dense candidate coverage")
                candidates.append(candidate)
                # Compress immediately: candidate evidence cannot accumulate
                # unbounded point arrays while subsequent windows are scanned.
                data, retained = excerpt_bytes(excerpt, preparation["sourceManifestSha256"], candidate["stableKey"], crs)
                candidate_points[candidate["stableKey"]] = (data, len(excerpt), retained)
                # Keep at most one cell budget in memory, retaining the best
                # ranked evidence. Numeric measurements are never thinned.
                used = 0
                for c in sorted(candidates, key=rank):
                    key = c["stableKey"]
                    blob, original, count = candidate_points[key]
                    if blob is not None and used + len(blob) <= CELL_EXCERPT_LIMIT:
                        used += len(blob)
                    elif blob is not None:
                        candidate_points[key] = (None, original, count)
            diagnostics['maximumWindowMilliseconds'] = max(diagnostics['maximumWindowMilliseconds'], round((time.monotonic()-window_started)*1000))
            completed += 1
            if completed % 8 == 0:
                save_checkpoint()
        # Score order is stable. A reviewed/displayed list can reserve evidence
        # ahead of unreviewed candidates without changing candidate metrics.
        candidates.sort(key=rank)
        used = 0
        for ordinal, candidate in enumerate(candidates):
            key = candidate["stableKey"]
            data, original, retained = candidate_points.pop(key)
            if data is None or used + len(data) > CELL_EXCERPT_LIMIT:
                omitted.append({"stableKey": key, "reason": "INSUFFICIENT_POINTS" if retained == 0 else "CELL_BYTE_LIMIT"})
                continue
            path = directory / f"excerpt-{ordinal}.json.gz"
            path.write_bytes(data)
            used += len(data)
            excerpts.append({"stableKey": key, "path": str(path), "originalPoints": original, "retainedPoints": retained, "thinned": retained < original})
        assessed = polygonal(unary_union(coverage_parts)) if coverage_parts else None
        # Normalize polygonal output without smoothing over unobserved holes.
        assessed_json = None if assessed is None or assessed.is_empty else mapping(assessed)
        if assessed_json and assessed_json["type"] == "Polygon":
            assessed_json = {"type": "MultiPolygon", "coordinates": [assessed_json["coordinates"]]}
        coverage = {"contract": "topomare.rockdev.point-coverage.v1", "maximumSupportEdgeMetres": COVERAGE_EDGE_METRES,
            "minimumSupportPoints": 10, "supportRadiusMetres": 1.5, "contextMarginMetres": 4,
            "assessed": assessed_json, "assessedSquareMetres": 0 if assessed is None else assessed.area}
        if len(json.dumps(coverage, separators=(",", ":"))) > 4*1024**2:
            raise ValueError("POINT_COVERAGE_BOUND: subdivide complex coverage before retrying")
        measurement = {"contract": "topomare.rockdev.point-cloud-measurement.v1", "sourceId": source["sourceId"],
            "sourceSha256": preparation["sourceManifestSha256"], "crs": crs, "coreBounds": [w,s,e,n], "maskSha256": mask["sha256"],
            "totalCorePoints": total_core, "eligibleCorePoints": eligible_core, "excludedCorePoints": excluded_core,
            "sourceSha256s": sorted({a["sha256"] for a in assets}), "meanPointSpacingMetres": source["resolutionMetres"],
            "windowsCompleted": len(windows), "windowsTotal": len(windows), "coverage": coverage}
        write_json(directory / "point-measurement.json", measurement)
        algorithm = None
        if work.get('detectors'):
            from climbing_feature_detection import algorithm_sha256
            algorithm = algorithm_sha256()
        statistics = {**({'algorithmSha256': algorithm, 'shadow': work['detectors'].get('shadow', False)} if algorithm else {}), "complete": True, "windowsCompleted": len(windows), "windowsTotal": len(windows),
            "policyMaskSha256": mask["sha256"], "pointPolicy": work.get("detectors", {}).get("policy", POLICY), "totalCorePoints": total_core,
            "eligibleCorePoints": eligible_core, "excludedCorePoints": excluded_core,
            "minimumBoulderHeightMetres": 2, "maximumBoulderHeightMetres": 10,
            "minimumAttachedBoulderHeightMetres": 2, "maximumAttachedBoulderHeightMetres": 10,
            "apronMinimumSourceHeightExclusiveMetres": 20, "apronPolicy": "connected-receiving-terrain-v1" if work.get("detectors") else "point-source-face-v2",
            "diagnosticsVersion": "point-stage-counts-v2", **{f"diagnostic_{k}":v for k,v in diagnostics.items()},
            "maximumWindowSeconds": diagnostics["maximumWindowMilliseconds"]/1000, "excerptBytes": used, "omittedExcerpts": len(omitted), "scoreMeaning": "RANKING_NOT_PROBABILITY"}
        result = {"schemaVersion": 1, "contract": "topomare.rockdev.discovery-native-run.v1", "modality": "LIDAR", "engine": ENGINE,
            "sourceEvidence": {"sourceId": source["sourceId"], "sourceSha256": preparation["sourceManifestSha256"], "format": "LAS_LAZ",
                "crs": crs, "resolutionMetres": source["resolutionMetres"], "metricBounds": [w-CONTEXT,s-CONTEXT,e+CONTEXT,n+CONTEXT], "coreBounds": [w,s,e,n]},
            "candidates": candidates, "statistics": statistics}
        write_json(directory / "point-run.json", result)
        return {"status": "COMPLETED", "run": result, "measurement": measurement, "excerpts": excerpts, "omitted": omitted,
            "resources": {"wallSeconds": time.monotonic()-started, "peakRssMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024, "cpuThreads": 1}}
    finally:
        # Preparation belongs to the job checkpoint. The worker's acknowledged
        # terminal-job retention releases it; a normal yield must keep it.
        pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--source-root", type=Path, required=True)
    parser.add_argument("--acquisition-root", type=Path, required=True)
    parser.add_argument("--pdal", default="pdal")
    parser.add_argument("--cache-root", type=Path)
    parser.add_argument("--time-budget", type=int, default=900)
    args = parser.parse_args()
    if args.input.stat().st_size > 8*1024**2:
        raise ValueError("point-cloud work exceeds its input bound")
    try:
        result = run(json.loads(args.input.read_bytes()), args.source_root, args.acquisition_root, args.output.parent / "point-cloud", args.pdal, args.time_budget, args.cache_root)
        write_json(args.output, result)
    except ValueError as error:
        code = str(error).split(":", 1)[0]
        if code in {"POINT_CLOUD_SOURCE_REQUIRED", "WATER_SNAPSHOT_REQUIRED", "POINT_DENSITY_BOUND", "POINT_DECODE_TIME_BOUND", "POINT_CACHE_CAPACITY", "POINT_COVERAGE_BOUND"}:
            # Only known policy codes cross the worker boundary. File paths and
            # raw native diagnostics stay in the operator log.
            write_json(args.output, {"status": "FAILED", "code": code})
        raise
