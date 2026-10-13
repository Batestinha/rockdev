#!/usr/bin/env python3
"""Bounded, deterministic LAZ discovery. No raster proposal or fallback path.

PDAL streams native points into disk partitions. Geometry is evaluated in small
neighbourhoods with overlapping context; only the owner window emits a result.
Thresholds are provisional until the geographically held-out quality gate passes.
"""
import argparse
import base64
import csv
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import resource
import subprocess
import time

os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = "1"
import numpy as np
from scipy.spatial import cKDTree, Delaunay, QhullError
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from shapely.geometry import MultiPolygon, Point, MultiPoint, shape, mapping, box
from shapely.ops import transform, unary_union
from shapely import intersects_xy, polygons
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


def partition_sources(preparation, source_root, acquisition_root, directory, pdal, deadline):
    bounds = preparation["cell"]["bounds"]
    halo = preparation["cell"]["haloMetres"]
    w, s, e, n = bounds
    extent = [w - halo, s - halo, e + halo, n + halo]
    partitions, total = {}, 0
    selected = [a for a in preparation["source"]["assets"] if a["metricBounds"][0] < e + halo and a["metricBounds"][2] > w - halo and a["metricBounds"][1] < n + halo and a["metricBounds"][3] > s - halo]
    if not selected:
        raise ValueError("POINT_CLOUD_SOURCE_REQUIRED: no raw LAZ covers this cell")
    for ordinal, asset in enumerate(selected):
        path = source_path(source_root, acquisition_root, asset)
        csv_path = directory / f"source-{ordinal}.csv"
        pipeline_path = directory / f"source-{ordinal}.pipeline.json"
        # PDAL's stream mode keeps decompression memory independent of file size.
        pipeline = [
            {"type": "readers.las", "filename": str(path)},
            {"type": "filters.crop", "bounds": f"([{extent[0]},{extent[2]}],[{extent[1]},{extent[3]}])"},
            {"type": "filters.expression", "expression": "Withheld == 0 && Classification != 7 && Classification != 18"},
            {"type": "writers.text", "filename": str(csv_path), "order": "X,Y,Z,Classification,ReturnNumber,NumberOfReturns", "keep_unspecified": False, "precision": 3},
        ]
        write_json(pipeline_path, pipeline)
        try:
            process = subprocess.Popen([pdal, "pipeline", str(pipeline_path), "--stream"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            try:
                while process.poll() is None:
                    if time.monotonic() >= deadline:
                        raise ValueError("POINT_DECODE_TIME_BOUND: subdivide the source window before retrying")
                    if csv_path.exists() and csv_path.stat().st_size > 3 * 1024 ** 3:
                        raise ValueError("decoded point stream exceeds its disk bound")
                    time.sleep(.1)
                if process.returncode:
                    raise ValueError("PDAL could not decode the verified native source")
            finally:
                if process.poll() is None:
                    process.kill()
                process.wait(timeout=10)
            if csv_path.stat().st_size > 3 * 1024 ** 3:
                raise ValueError("decoded point stream exceeds its disk bound")
            with csv_path.open(newline="") as stream:
                rows = csv.reader(stream)
                header = next(rows)
                if header != ["X", "Y", "Z", "Classification", "ReturnNumber", "NumberOfReturns"]:
                    raise ValueError("PDAL omitted required point dimensions")
                batch = []
                def flush():
                    nonlocal total
                    points = np.array(batch, dtype=POINT)
                    if not np.isfinite(xyz(points)).all():
                        raise ValueError("non-finite native point coordinates")
                    total += len(points)
                    if total > MAX_TOTAL_POINTS:
                        raise ValueError("POINT_DENSITY_BOUND: subdivide this cell before retrying")
                    indices = np.column_stack([np.floor(points["x"] / WINDOW), np.floor(points["y"] / WINDOW)]).astype(np.int64)
                    keys, inverse = np.unique(indices, axis=0, return_inverse=True)
                    for i, key in enumerate(keys):
                        key = tuple(int(v) for v in key)
                        selected_points = points[inverse == i]
                        count = partitions.get(key, 0) + len(selected_points)
                        if count > MAX_PARTITION_POINTS:
                            raise ValueError("POINT_DENSITY_BOUND: partition exceeds the inspected memory budget")
                        partitions[key] = count
                        with (directory / f"partition-{key[0]}-{key[1]}.bin").open("ab") as output:
                            selected_points.tofile(output)
                    batch.clear()
                for row in rows:
                    if len(row) != 6:
                        raise ValueError("invalid PDAL point record")
                    # writers.text formats integral dimensions with the requested
                    # decimal precision too (e.g. classification "2.000"). Check
                    # integrality and LAS bounds before casting into uint8.
                    dimensions = tuple(float(value) for value in row[3:])
                    if any(not math.isfinite(value) or not value.is_integer() or not 0 <= value <= limit
                           for value, limit in zip(dimensions, (255, 15, 15))):
                        raise ValueError("invalid LAS classification or return dimension")
                    batch.append((float(row[0]), float(row[1]), float(row[2]), *(int(value) for value in dimensions)))
                    if len(batch) == 100_000:
                        flush()
                        if time.monotonic() >= deadline:
                            raise ValueError("POINT_DECODE_TIME_BOUND: subdivide the source window before retrying")
                if batch:
                    flush()
        finally:
            csv_path.unlink(missing_ok=True)
            pipeline_path.unlink(missing_ok=True)
    return partitions, selected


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
    # Fixed seed and stable input ordering make reruns reproducible. Restrict
    # RANSAC to gentle planes; a sloping cliff cannot become its own base.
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
        if np.linalg.norm(plane[:2]) > math.tan(math.radians(15)):
            continue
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
    if slope > 10 or np.quantile(residual, .95) > .25:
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


def detect(points, owner, configuration, excluded, to_geo):
    eligible = np.isin(points["classification"], [1, 2])
    if excluded is not None:
        eligible &= ~intersects_xy(excluded, points["x"], points["y"])
    solid = points[eligible]
    if len(solid) < 40:
        return []
    coordinates = xyz(solid)
    tree, normals, planarity, scattering, curvature, support = neighbourhood_features(coordinates)
    xy_tree = cKDTree(coordinates[:, :2])
    slopes = np.degrees(np.arccos(np.clip(abs(normals[:, 2]), 0, 1)))
    face = (slopes >= 45) & (support >= 10) & (planarity >= .25) & (scattering <= .2)
    face_indices = np.flatnonzero(face)
    candidates = []
    for component in component_indices(coordinates[face]):
        ids = face_indices[component]
        face_xyz = coordinates[ids]
        footprint = MultiPoint(face_xyz[:, :2]).convex_hull.buffer(.35)
        if footprint.area < 1 or footprint.area > 2000 or excluded is not None and footprint.intersects(excluded):
            continue
        centre = np.array(footprint.centroid.coords[0])
        # Ownership is half-open. Reject faces reaching the context edge: a
        # truncated fragment must not be described as a complete rock object.
        fw, fs, fe, fn = footprint.bounds
        if fw <= owner[0]-CONTEXT+1 or fs <= owner[1]-CONTEXT+1 or fe >= owner[2]+CONTEXT-1 or fn >= owner[3]+CONTEXT-1:
            continue
        if not (owner[0] <= centre[0] < owner[2] and owner[1] <= centre[1] < owner[3]):
            continue
        ring = footprint.buffer(4).difference(footprint.buffer(.3))
        radius = max(8, float(np.linalg.norm(np.array(footprint.bounds[2:]) - np.array(footprint.bounds[:2]))) + 5)
        # XY query includes the whole height profile even at a >20m source.
        nearby_ids = xy_tree.query_ball_point(centre, radius, workers=1)
        nearby = coordinates[nearby_ids]
        ring_points = nearby[intersects_xy(ring, nearby[:, 0], nearby[:, 1])]
        base_fit = robust_base(ring_points)
        if base_fit is None:
            continue
        origin, plane, base_slope, uncertainty, base_points = base_fit
        heights = face_xyz[:, 2] - (face_xyz[:, :2] - origin) @ plane[:2] - plane[2]
        height = float(np.quantile(heights, .95))
        if height < 2:
            continue
        inside = intersects_xy(footprint.buffer(.5), nearby[:, 0], nearby[:, 1])
        surface = nearby[inside]
        surface_heights = surface[:, 2] - (surface[:, :2] - origin) @ plane[:2] - plane[2]
        cap = surface[surface_heights >= .8 * height]
        toe = face_xyz[heights <= max(.75, height * .2)]
        if len(cap) < 8 or len(toe) < 6:
            continue
        # Multiple independent crest/toe sections prevent one isolated high
        # point, a ridge crest, or a discontinuous face from setting the height.
        covariance = np.cov(face_xyz[:, :2], rowvar=False)
        values, vectors = np.linalg.eigh(covariance)
        axis = vectors[:, 1]
        along = (face_xyz[:, :2] - centre) @ axis
        edges = np.linspace(np.quantile(along, .02), np.quantile(along, .98), 6)
        profiles = []
        for left, right in zip(edges[:-1], edges[1:]):
            h = heights[(along >= left) & (along <= right)]
            if len(h) >= 6 and np.quantile(h, .1) <= max(.75, height * .2) and np.quantile(h, .9) >= height * .7:
                profiles.append(float(np.quantile(h, .9) - np.quantile(h, .1)))
        if len(profiles) < 3:
            continue
        # The lower face must meet an observed gentle support patch. No gap is
        # filled or assumed safe. Support is retained as its own footprint.
        base_tree = cKDTree(base_points)
        connected = np.isfinite(base_tree.query(toe, k=1, distance_upper_bound=1.25, workers=1)[0])
        if connected.mean() < .5:
            continue
        base_polygon = MultiPoint(base_points[:, :2]).convex_hull
        if base_polygon.area < 9 or excluded is not None and base_polygon.intersects(excluded):
            continue
        _, base_normals, _, _, _, base_support = neighbourhood_features(base_points)
        supported = base_support >= 10
        if supported.sum() < 20:
            continue
        base_slopes = np.degrees(np.arccos(np.clip(abs(base_normals[supported, 2]), 0, 1)))
        base_mean, base_p90 = float(base_slopes.mean()), float(np.quantile(base_slopes, .9))
        distances, adjacent = cKDTree(base_points[:, :2]).query(base_points[:, :2], k=min(4, len(base_points)), distance_upper_bound=.75)
        valid = np.isfinite(distances) & (adjacent < len(base_points))
        dz = abs(base_points[np.minimum(adjacent, len(base_points)-1), 2]-base_points[:, 2, None])
        base_step = float(dz[valid].max())
        if base_mean > 10 or base_p90 > 15 or base_step > .5:
            continue
        elongation = math.sqrt(float(max(values[1], 1e-8) / max(values[0], 1e-8)))
        all_local = points[(points["x"] >= footprint.bounds[0]) & (points["x"] <= footprint.bounds[2]) & (points["y"] >= footprint.bounds[1]) & (points["y"] <= footprint.bounds[3])]
        competing = np.isin(all_local["classification"], [3, 4, 5, 6, 9, 26]).mean() if len(all_local) else 0
        multiple_returns = (all_local["returns"] > 1).mean() if len(all_local) else 0
        if competing > .2 or multiple_returns > .4:
            continue
        normal_xy = normals[ids, :2].copy()
        radial = face_xyz[:, :2]-centre
        normal_xy *= np.where(np.sum(normal_xy*radial, axis=1)<0,-1,1)[:, None]
        direction_spread = 1 - np.linalg.norm(normal_xy.mean(axis=0)) / max(np.linalg.norm(normal_xy, axis=1).mean(), 1e-8)
        # Near-perfect planar, narrow vertical faces with a flat cap are more
        # plausibly walls/structures; uncertain cases do not become candidates.
        cap_cov = np.linalg.eigvalsh(np.cov(cap, rowvar=False)) if len(cap) >= 8 else np.ones(3)
        planar_cap = cap_cov[0] / max(cap_cov.sum(), 1e-8) < .002
        planar_face = float(np.median(planarity[ids])) > .85
        if planar_cap and planar_face or elongation > 25:
            continue
        if 2 <= height <= 10 and elongation < 2.8 and footprint.area <= 150:
            kind = "BOULDER"
            if direction_spread < .25:
                continue
        elif 2 <= height <= 10 and elongation >= 2.8:
            kind = "LOW_CLIFF"
        elif height > 20:
            kind = "CLIFF_TO_APRON"
        else:
            continue
        geo = transform(to_geo.transform, footprint.simplify(.15, preserve_topology=True))
        base_geo = transform(to_geo.transform, base_polygon.simplify(.15, preserve_topology=True))
        location = list(to_geo.transform(*centre))
        key = hashlib.sha256(f"{kind}:{round(centre[0], 1)}:{round(centre[1], 1)}".encode()).hexdigest()
        score = float(np.clip(.4 + .2 * min(len(profiles) / 5, 1) + .2 * connected.mean() + .2 * (1 - competing), 0, 1))
        candidate = {"stableKey": "point-cloud-v1:" + key, "kind": kind,
            "location": {"type": "Point", "coordinates": location}, "footprint": mapping(geo),
            "base": mapping(base_geo), "sourceFace": mapping(geo) if kind == "CLIFF_TO_APRON" else None,
            "metrics": {"heightMetres": height, "heightUncertaintyMetres": max(.1, uncertainty),
                "faceSlopeDegrees": float(np.median(slopes[ids])), "baseMeanSlopeDegrees": base_mean,
                "baseP90SlopeDegrees": base_p90, "baseMaxStepMetres": base_step,
                "prominenceMetres": height, "areaSquareMetres": float(footprint.area)},
            "pointEvidence": {"surfacePoints": len(surface), "facePoints": len(ids), "capPoints": len(cap), "toePoints": len(toe),
                "basePoints": len(base_points), "supportedProfiles": len(profiles), "elongation": elongation,
                "medianPlanarity": float(np.median(planarity[ids])), "medianScattering": float(np.median(scattering[ids])),
                "medianCurvature": float(np.median(curvature[ids])), "baseConnectionFraction": float(connected.mean()),
                "competingClassFraction": float(competing), "multipleReturnFraction": float(multiple_returns)},
            "score": score, "reasonCodes": ["RAW_POINT_CLOUD", "SUPPORTED_CAP_FLANK_BASE", "MULTIPLE_CREST_TOE_PROFILES", "GENTLE_CONNECTED_BASE"],
            "reviewFlags": ["RANKING_NOT_PROBABILITY", "FIELD_REVIEW_REQUIRED"]}
        excerpt = points[core_points(points, footprint.buffer(4).bounds)]
        candidates.append((candidate, excerpt))
    return candidates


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


def run(work, source_root, acquisition_root, directory, pdal, time_budget=900):
    started = time.monotonic()
    preparation = work["terrain"]
    source = preparation["source"]
    if source.get("format") != "LAS_LAZ" or not source.get("pointCloud") or work.get("models", {}).get("lidar"):
        raise ValueError("POINT_CLOUD_SOURCE_REQUIRED: raster proposals and raster model inference are forbidden")
    mask = preparation.get("scanPolicyMask", {})
    if mask.get("version") != "mandatory-exclusion-v2" or not mask.get("waterSnapshotId"):
        raise ValueError("WATER_SNAPSHOT_REQUIRED: mandatory exclusions must be verified")
    directory.mkdir(parents=True, exist_ok=True)
    # A retry rebuilds only known partition files recorded by this attempt.
    manifest = directory / "partitions.json"
    if manifest.exists():
        old = json.loads(manifest.read_bytes())
        for x, y in old:
            (directory / f"partition-{int(x)}-{int(y)}.bin").unlink(missing_ok=True)
    # On interruption before the final manifest, exact potential keys are known
    # from issued bounds; their scope is exclusively this job directory.
    w, s, e, n = preparation["cell"]["bounds"]
    halo = preparation["cell"]["haloMetres"]
    keys = [(x, y) for x in range(math.floor((w-halo)/WINDOW), math.floor((e+halo)/WINDOW)+1) for y in range(math.floor((s-halo)/WINDOW), math.floor((n+halo)/WINDOW)+1)]
    for x, y in keys:
        (directory / f"partition-{x}-{y}.bin").unlink(missing_ok=True)
    write_json(manifest, keys)
    partitions, assets = partition_sources(preparation, source_root, acquisition_root, directory, pdal, started + max(10, time_budget - 90))
    crs = source["nativeCrs"]
    to_native = Transformer.from_crs("EPSG:4326", crs, always_xy=True)
    to_geo = Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
    excluded_geometry = transform(to_native.transform, shape(mask["geometry"])) if mask.get("geometry") else None
    excluded = excluded_geometry
    candidates, excerpts, omitted, coverage_parts = [], [], [], []
    total_core, eligible_core, excluded_core = 0, 0, 0
    windows = [(x, y) for x in range(math.floor(w/WINDOW), math.ceil(e/WINDOW)) for y in range(math.floor(s/WINDOW), math.ceil(n/WINDOW))]
    checkpoint = directory / "checkpoint.json"
    binding = hashlib.sha256(json.dumps(work, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    state = json.loads(checkpoint.read_bytes()) if checkpoint.exists() else None
    if state is not None and (state.get("binding") != binding or state.get("contract") != "topomare.rockdev.point-cloud-checkpoint.v1"):
        raise ValueError("checkpoint belongs to different work")
    completed = 0
    candidate_points = {}
    preferred = set(work.get("preferredEvidenceKeys", []))
    def rank(c):
        return (c["stableKey"] not in preferred, -c["score"], c["stableKey"])
    if state:
        candidates = state["candidates"]
        completed = state["completed"]
        total_core, eligible_core, excluded_core = state["counts"]
        if "coverage" not in state:
            raise ValueError("checkpoint predates spatial coverage; restart this bounded scan")
        coverage_parts = [shape(part) for part in state["coverage"]]
        candidate_points = {key: (base64.b64decode(v[0], validate=True) if v[0] else None, v[1], v[2]) for key, v in state["excerpts"].items()}
        if sum(len(v[0] or b"") for v in candidate_points.values()) > CELL_EXCERPT_LIMIT:
            raise ValueError("checkpoint exceeds excerpt budget")
    def save_checkpoint():
        write_json(checkpoint, {"contract": "topomare.rockdev.point-cloud-checkpoint.v1", "binding": binding,
            "workSha256": work.get("workSha256"), "workerImageDigest": work.get("workerImageDigest"),
            "completed": completed, "counts": [total_core, eligible_core, excluded_core], "candidates": candidates,
            "coverage": [mapping(part) for part in coverage_parts],
            "excerpts": {key: [base64.b64encode(v[0]).decode() if v[0] else None, v[1], v[2]] for key, v in candidate_points.items()}})
    try:
        for x, y in windows[completed:]:
            if time.monotonic()-started > max(30, time_budget-60):
                save_checkpoint()
                return {"status": "CHECKPOINT", "checkpoint": str(checkpoint), "resources": {"peakRssMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024}}
            owner = [max(w, x*WINDOW), max(s, y*WINDOW), min(e, (x+1)*WINDOW), min(n, (y+1)*WINDOW)]
            points = read_window(directory, partitions, [owner[0]-CONTEXT, owner[1]-CONTEXT, owner[2]+CONTEXT, owner[3]+CONTEXT])
            core = points[core_points(points, owner)]
            total_core += len(core)
            policy_excluded = intersects_xy(excluded, core["x"], core["y"]) if excluded is not None else np.zeros(len(core), dtype=bool)
            excluded_core += int(policy_excluded.sum())
            eligible_core += int((~policy_excluded & np.isin(core["classification"], [1, 2])).sum())
            assessed = assessed_coverage(points, owner, excluded)
            if assessed is not None:
                coverage_parts.append(assessed)
            for candidate, excerpt in detect(points, owner, work["configuration"], excluded, to_geo):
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
        statistics = {"complete": True, "windowsCompleted": len(windows), "windowsTotal": len(windows),
            "policyMaskSha256": mask["sha256"], "pointPolicy": "supported-surfaces-v1", "totalCorePoints": total_core,
            "eligibleCorePoints": eligible_core, "excludedCorePoints": excluded_core,
            "minimumBoulderHeightMetres": 2, "maximumBoulderHeightMetres": 10,
            "minimumLowCliffHeightMetres": 2, "maximumLowCliffHeightMetres": 10,
            "apronMinimumSourceHeightExclusiveMetres": 20, "apronPolicy": "point-connected-gentle-base-v1",
            "excerptBytes": used, "omittedExcerpts": len(omitted), "scoreMeaning": "RANKING_NOT_PROBABILITY"}
        result = {"schemaVersion": 1, "contract": "topomare.rockdev.discovery-native-run.v1", "modality": "LIDAR", "engine": ENGINE,
            "sourceEvidence": {"sourceId": source["sourceId"], "sourceSha256": preparation["sourceManifestSha256"], "format": "LAS_LAZ",
                "crs": crs, "resolutionMetres": source["resolutionMetres"], "metricBounds": [w-CONTEXT,s-CONTEXT,e+CONTEXT,n+CONTEXT], "coreBounds": [w,s,e,n]},
            "candidates": candidates, "statistics": statistics}
        write_json(directory / "point-run.json", result)
        return {"status": "COMPLETED", "run": result, "measurement": measurement, "excerpts": excerpts, "omitted": omitted,
            "resources": {"wallSeconds": time.monotonic()-started, "peakRssMiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024, "cpuThreads": 1}}
    finally:
        for x, y in partitions:
            (directory / f"partition-{x}-{y}.bin").unlink(missing_ok=True)
        manifest.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--source-root", type=Path, required=True)
    parser.add_argument("--acquisition-root", type=Path, required=True)
    parser.add_argument("--pdal", default="pdal")
    parser.add_argument("--time-budget", type=int, default=900)
    args = parser.parse_args()
    if args.input.stat().st_size > 8*1024**2:
        raise ValueError("point-cloud work exceeds its input bound")
    try:
        result = run(json.loads(args.input.read_bytes()), args.source_root, args.acquisition_root, args.output.parent / "point-cloud", args.pdal, args.time_budget)
        write_json(args.output, result)
    except ValueError as error:
        code = str(error).split(":", 1)[0]
        if code in {"POINT_CLOUD_SOURCE_REQUIRED", "WATER_SNAPSHOT_REQUIRED", "POINT_DENSITY_BOUND", "POINT_DECODE_TIME_BOUND"}:
            # Only known policy codes cross the worker boundary. File paths and
            # raw native diagnostics stay in the operator log.
            write_json(args.output, {"status": "FAILED", "code": code})
        raise
