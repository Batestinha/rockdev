#!/usr/bin/env python3
"""Bounded native-resolution discovery of objects, short faces and rockfall aprons.

Uses multiscale white top-hat prominence and marker watershed for objects,
independent crest/toe profiles for short faces, and D8 descent for aprons. It
never imports the retired proposal-only CNN. All measurements are estimates
from a 2.5D terrain surface; unresolved geometry is explicitly reported.
"""
from __future__ import annotations
import argparse
import hashlib
import heapq
import json
import math
import os
from pathlib import Path
import re
import stat
import time

import numpy as np
from scipy import ndimage as ndi
from discovery_policy_mask import statistics as policy_statistics
from shapely import make_valid
from shapely.geometry import Point, mapping, shape
import rasterio
from rasterio.features import shapes
from rasterio.windows import Window, from_bounds
from rasterio.warp import transform_geom

DEFAULTS = {
    "windowMetres": 128., "haloMetres": 200., "minimumBoulderHeightMetres": 2., "maximumBoulderHeightMetres": 10.,
    "maximumBoulderAreaSquareMetres": 625., "minimumFaceSlopeDegrees": 45.,
    "minimumAttachedBoulderHeightMetres": 2., "maximumAttachedBoulderHeightMetres": 10.,
    "minimumRockfallSourceHeightExclusiveMetres": 20.,
    "baseAlongMetres": 3., "baseOutwardMetres": 3., "baseMaximumMeanSlopeDegrees": 10.,
    "baseMaximumP90SlopeDegrees": 15., "baseMaximumStepMetres": .5,
    "maximumCandidates": 10_000,
}
CRS = {"EPSG:3763", "EPSG:5014", "EPSG:5015", "EPSG:5016"}
D8 = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]


def read_json(path, maximum=8*1024**2):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= maximum:
            raise ValueError("request is not one bounded regular file")
        return json.load(stream)


def configuration(value):
    if set(value) - set(DEFAULTS):
        raise ValueError("unknown discovery configuration key")
    c = {**DEFAULTS, **value}
    if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v <= 0 for v in c.values()):
        raise ValueError("discovery thresholds must be finite and positive")
    if not (64 <= c["windowMetres"] <= 256 and 192 <= c["haloMetres"] <= 256 and
            1 <= c["minimumBoulderHeightMetres"] <= c["maximumBoulderHeightMetres"] <= 10 and c["maximumBoulderAreaSquareMetres"] <= 2500 and
            30 <= c["minimumFaceSlopeDegrees"] <= 75 and
            1 <= c["minimumAttachedBoulderHeightMetres"] < c["maximumAttachedBoulderHeightMetres"] <= 10 and
            c["maximumAttachedBoulderHeightMetres"] <= c["minimumRockfallSourceHeightExclusiveMetres"] <= 100 and
            3 <= c["baseAlongMetres"] <= 10 and 3 <= c["baseOutwardMetres"] <= 10 and
            c["baseMaximumMeanSlopeDegrees"] <= c["baseMaximumP90SlopeDegrees"] <= 30 and
            c["baseMaximumStepMetres"] <= 1 and int(c["maximumCandidates"]) == c["maximumCandidates"] <= 10_000):
        raise ValueError("discovery configuration exceeds reviewed execution bounds")
    return c


def pixel_xy(affine, row, col):
    return affine * (float(col) + .5, float(row) + .5)


def rectangle(x, y, dx, dy, along, outward, before=0.):
    # dx/dy is unit outward direction, the transverse axis runs along the face.
    vertices = [[x+dx*t-dy*a, y+dy*t+dx*a] for t, a in
                [(before, -along/2), (outward, -along/2), (outward, along/2), (before, along/2)]]
    return {"type": "Polygon", "coordinates": [vertices + [vertices[0]]]}


def polygon_for_mask(mask, affine, center):
    found = [make_valid(shape(geometry)) for geometry, value in shapes(mask.astype(np.uint8), mask=mask, transform=affine, connectivity=4) if value == 1]
    if not found:
        raise ValueError("empty candidate footprint")
    # Watershed labels are contiguous. Tiny disconnected components at saddles
    # are not joined by an invented bounding rectangle.
    polygons = []
    for geometry in found:
        polygons.extend([geometry] if geometry.geom_type == "Polygon" else [g for g in geometry.geoms if g.geom_type == "Polygon"])
    containing = [polygon for polygon in polygons if polygon.covers(Point(center))]
    if not containing:
        raise ValueError("object peak is outside its valid footprint")
    polygon = max(containing, key=lambda g: g.area)
    return mapping(polygon), polygon.area


def make_candidate(kind, x, y, footprint, crs, metrics, score, reasons, flags=(), base=None, source_face=None):
    location = transform_geom(crs, "EPSG:4326", {"type": "Point", "coordinates": [x, y]}, precision=8)
    # World metric position has no dependency on the scheduling/window origin.
    key = f"{crs}:{kind}:{round(x*4)}:{round(y*4)}"
    return {"stableKey": key, "kind": kind, "location": location,
        "footprint": transform_geom(crs, "EPSG:4326", footprint, precision=8),
        "base": transform_geom(crs, "EPSG:4326", base, precision=8) if base else None,
        "sourceFace": transform_geom(crs, "EPSG:4326", source_face, precision=8) if source_face else None,
        "metrics": {"heightMetres": None, "heightUncertaintyMetres": None, "faceSlopeDegrees": None,
            "baseMeanSlopeDegrees": None, "baseP90SlopeDegrees": None, "baseMaxStepMetres": None,
            "prominenceMetres": None, "areaSquareMetres": 0., **{k: round(float(v), 4) if v is not None else None for k, v in metrics.items()}},
        "score": round(float(np.clip(score, 0, 1)), 6), "reasonCodes": list(reasons), "reviewFlags": list(flags)}


def terrain_arrays(elevation, valid, resolution, policy_masked=False):
    # Nodata cannot become an artificial cliff. Fill only for numerical kernels
    # and keep an eroded validity mask for all retained features.
    if not valid.any():
        return None
    if policy_masked:
        filled = np.where(valid, elevation, np.nan).astype(np.float32)
    elif valid.all():
        filled = elevation.astype(np.float32)
    else:
        indices = ndi.distance_transform_edt(~valid, return_distances=False, return_indices=True)
        filled = elevation[tuple(indices)].astype(np.float32)
    gy, gx = np.gradient(filled, resolution)
    slope = np.degrees(np.arctan(np.hypot(gx, gy))).astype(np.float32)
    return filled, slope, gx, gy


def merge_shallow_saddles(labels, seeds, elevation, minimum_relief=1.):
    """Join touching watershed basins whose subsidiary peak has little relief.

    A broad block can have several noisy summits. Their shared ridge, rather
    than the distance between them, determines whether they form one proposal.
    Distinct nearby blocks separated by ground keep separate footprints.
    """
    if len(seeds) < 2:
        return labels, seeds
    stride = int(labels.max()) + 1
    pair_codes, boundary_heights = [], []
    for first, second, za, zb in ((labels[:-1, :], labels[1:, :], elevation[:-1, :], elevation[1:, :]),
                                  (labels[:, :-1], labels[:, 1:], elevation[:, :-1], elevation[:, 1:])):
        contact = (first > 0) & (second > 0) & (first != second)
        if contact.any():
            a, b = first[contact].astype(np.int64), second[contact].astype(np.int64)
            pair_codes.append(np.minimum(a, b)*stride + np.maximum(a, b))
            boundary_heights.append(np.minimum(za[contact], zb[contact]))
    if not pair_codes:
        return labels, seeds
    codes, inverse = np.unique(np.concatenate(pair_codes), return_inverse=True)
    saddles = np.full(len(codes), -np.inf, dtype=np.float32)
    np.maximum.at(saddles, inverse, np.concatenate(boundary_heights))
    parents = {label: label for label in seeds}
    peaks = {label: float(elevation[point]) for label, point in seeds.items()}

    def root(label):
        while parents[label] != label:
            parents[label] = parents[parents[label]]
            label = parents[label]
        return label

    for edge in np.argsort(-saddles, kind="stable"):
        a, b = root(int(codes[edge] // stride)), root(int(codes[edge] % stride))
        if a == b or min(peaks[a], peaks[b]) - float(saddles[edge]) >= minimum_relief:
            continue
        high, low = (a, b) if (peaks[a], -a) >= (peaks[b], -b) else (b, a)
        parents[low] = high
    lookup = np.arange(stride, dtype=labels.dtype)
    for label in seeds:
        lookup[label] = root(label)
    return lookup[labels], {label: point for label, point in seeds.items() if root(label) == label}


def supported_object_flank(object_mask, slope, resolution, minimum_slope):
    """Require resolved steep terrain on the object's own surface.

    Prominence alone also selects broad smooth mounds. A connected flank of
    at least 1 m² and four native samples provides geometric face support;
    an isolated steep sample does not. This says nothing about rock material
    and does not exclude objects because they stand on sand or sloping ground.
    """
    labels, count = ndi.label(object_mask & (slope >= minimum_slope), structure=np.ones((3, 3), dtype=bool))
    if not count:
        return False
    largest = int(np.bincount(labels.ravel())[1:].max())
    return largest >= max(4, math.ceil(1 / resolution**2))


def peak_component(mask, row, col):
    # GeoJSON footprints use edge connectivity. Diagonal watershed contacts
    # must not lend a separate fragment's area or surrounding base to this peak.
    labels, _ = ndi.label(mask)
    label = labels[row, col]
    return labels == label if label else np.zeros_like(mask)


def supported_object_summit(object_mask, elevation, row, col, resolution, minimum_height):
    # A high single pixel on an unresolved 2.5D cliff edge can inherit tens of
    # metres of apparent height from the ground below. Require a resolved cap
    # around the measured summit, using the same 1 m saddle relief as grouping.
    depth = min(1., minimum_height / 2)
    cap = peak_component(object_mask & (elevation >= elevation[row, col] - depth), row, col)
    return int(cap.sum()) >= max(4, math.ceil(1 / resolution**2))


def boulders(elevation, valid, slope, affine, crs, c, height_rejections=None):
    resolution = abs(affine.a)
    prominence = np.zeros(elevation.shape, dtype=np.float32)
    for radius_metres in (2., 4., 8.):
        width = 2 * math.ceil(radius_metres/resolution) + 1
        floor = ndi.minimum_filter(np.where(valid, elevation, np.inf), size=width, mode="nearest")
        background = ndi.maximum_filter(floor, size=width, mode="nearest")
        np.maximum(prominence, elevation-background, out=prominence)
    usable = ndi.binary_erosion(valid, iterations=max(1, math.ceil((16 if np.isnan(elevation).any() else 8)/resolution)), border_value=0)
    mask = usable & (prominence >= .5)
    # A residual maximum on a monotone cliff face is not an object summit.
    # Require an actual local topographic high, independently of background
    # removal, so small cliff-rim ripples cannot inherit the full cliff height.
    maximum = ndi.maximum_filter(elevation, size=max(3, 2*math.ceil(.75/resolution)+1))
    peaks = mask & (prominence >= c["minimumBoulderHeightMetres"]) & (elevation >= maximum - 1e-6)
    plateaus, count = ndi.label(peaks)
    if count > 10_000:
        raise ValueError("object markers exceed their per-window bound")
    markers = np.zeros(elevation.shape, dtype=np.int32)
    seeds = {}
    for label, bounds in enumerate(ndi.find_objects(plateaus), 2):
        if bounds is None:
            continue
        rr, cc = np.nonzero(plateaus[bounds] == label-1)
        rr, cc = rr+bounds[0].start, cc+bounds[1].start
        middle = np.lexsort((cc, rr, -(prominence[rr, cc])))[0]
        row, col = int(rr[middle]), int(cc[middle])
        markers[row, col] = label
        seeds[label] = (row, col)
    if not seeds:
        return [], np.zeros_like(valid)
    # Flood only the object support mask. Background markers in an image-forest
    # transform can steal the lower flanks and reduce every footprint to its peak.
    labels = markers
    queue = [(-float(prominence[r, col]), r, col, label) for label, (r, col) in seeds.items()]
    heapq.heapify(queue)
    flooded = 0
    while queue:
        cost, row, col, label = heapq.heappop(queue)
        flooded += 1
        if flooded > 1_000_000:
            raise ValueError("watershed support exceeds its bounded flood budget")
        for dr, dc in D8:
            rr, cc = row+dr, col+dc
            if 0 <= rr < mask.shape[0] and 0 <= cc < mask.shape[1] and mask[rr, cc] and labels[rr, cc] == 0:
                labels[rr, cc] = label
                heapq.heappush(queue, (max(cost, -float(prominence[rr, cc])), rr, cc, label))
    labels, seeds = merge_shallow_saddles(labels, seeds, elevation)
    output, resolved_object_mask = [], np.zeros_like(valid)
    label_bounds = ndi.find_objects(labels)
    for label, (row, col) in seeds.items():
        bounds = label_bounds[label-1]
        if bounds is None:
            continue
        padding = math.ceil(1/resolution)+1
        sub = tuple(slice(max(0, axis.start-padding), min(labels.shape[i], axis.stop+padding)) for i, axis in enumerate(bounds))
        local_row, local_col = row-sub[0].start, col-sub[1].start
        object_mask = peak_component(labels[sub] == label, local_row, local_col)
        area = float(object_mask.sum() * resolution**2)
        if not 1 <= area <= c["maximumBoulderAreaSquareMetres"]:
            continue
        rr, cc = np.nonzero(object_mask)
        if not len(rr):
            continue
        # Long narrow terrain ridges are not individual block proposals.
        spans = [(rr.max()-rr.min()+1)*resolution, (cc.max()-cc.min()+1)*resolution]
        if max(spans) > 40 or max(spans)/max(min(spans), resolution) > 5:
            continue
        if not supported_object_summit(object_mask, elevation[sub], local_row, local_col, resolution, c["minimumBoulderHeightMetres"]):
            continue
        ring = ndi.binary_dilation(object_mask, iterations=max(1, math.ceil(1/resolution))) & ~object_mask
        if not ring.any() or not valid[sub][ring].all():
            continue
        height = float(elevation[row, col] - np.median(elevation[sub][ring]))
        if height < c["minimumBoulderHeightMetres"]:
            continue
        if not supported_object_flank(object_mask, slope[sub], resolution, c["minimumFaceSlopeDegrees"]):
            continue
        flags = ["HEIGHT_FROM_DTM_SURROUNDING_BASE", "HEIGHT_UNCERTAINTY_NOT_CALIBRATED", "ROCK_MATERIAL_UNVERIFIED"]
        if float(np.median(slope[sub][ring])) > 15:
            flags.append("SLOPING_BASE_HEIGHT_UNCERTAIN")
        x, y = pixel_xy(affine, row, col)
        object_affine = rasterio.windows.transform(Window.from_slices(*sub), affine)
        footprint, area = polygon_for_mask(object_mask, object_affine, (x, y))
        if area < 1:
            continue
        # Object identity survives height eligibility. A tall block's terrace
        # or flank must not become a short cliff merely because the full block
        # is too tall. The mask is its measured footprint, never a buffer that
        # could remove a genuinely separate adjacent face.
        resolved_object_mask[sub] |= object_mask
        if height > c["maximumBoulderHeightMetres"]:
            if height_rejections is not None:
                height_rejections.append((x, y, height))
            continue
        output.append(make_candidate("BOULDER", x, y, footprint, crs,
            {"heightMetres": height, "heightUncertaintyMetres": None,
             "prominenceMetres": float(prominence[row, col]), "areaSquareMetres": area},
            .45 + .25*min(height/10, 1) + .1*min(area/12, 1), ["NATIVE_MULTISCALE_PROMINENCE", "TOPOGRAPHIC_OBJECT_SUMMIT", "INDIVIDUAL_OBJECT_WATERSHED", "SADDLE_BASED_OBJECT_GROUPING", "RESOLVED_STEEP_OBJECT_FLANK", "RESOLVED_EDGE_CONNECTED_SUMMIT"], flags))
    return output, resolved_object_mask


def sample(a, row, col):
    return float(ndi.map_coordinates(a, [[row], [col]], order=1, mode="nearest")[0])


def face_profile(elevation, valid, slope, gx, gy, row, col, resolution, maximum=32.):
    dx, dy = float(gx[row, col]), float(gy[row, col])
    norm = math.hypot(dx, dy)
    if norm < .1:
        return None
    # Row-axis dy has the opposite sign to map Y. Here directions remain pixels.
    uphill = np.array([dy/norm, dx/norm])
    center = np.array([float(row), float(col)])
    points = {}
    for name, sign, threshold in (("crest", 1, 20.), ("toe", -1, 20.)):
        consecutive = 0
        last = None
        for distance in np.arange(resolution/2, maximum+resolution/4, resolution/2):
            point = center + uphill * sign * distance/resolution
            r, col2 = point
            if r < 1 or col2 < 1 or r >= elevation.shape[0]-2 or col2 >= elevation.shape[1]-2 or not valid[round(r), round(col2)]:
                return None
            if sample(slope, r, col2) <= threshold:
                consecutive += 1
                if consecutive == 1:
                    last = point
                if consecutive >= max(3, math.ceil(1/resolution)):
                    points[name] = last
                    break
            else:
                consecutive = 0
        if name not in points:
            return None
    crest, toe = points["crest"], points["toe"]
    height = sample(elevation, *crest) - sample(elevation, *toe)
    return crest, toe, height, uphill


def base_metrics(elevation, valid, slope, toe, uphill, resolution, c):
    across = np.array([-uphill[1], uphill[0]])
    distances = np.arange(resolution/2, c["baseOutwardMetres"], resolution)
    lateral = np.arange(-c["baseAlongMetres"]/2+resolution/2, c["baseAlongMetres"]/2, resolution)
    coords = toe[:, None, None] - uphill[:, None, None] * distances[None, :, None]/resolution + across[:, None, None] * lateral[None, None, :]/resolution
    rr, cc = np.broadcast_arrays(coords[0], coords[1])
    if rr.min() < 0 or cc.min() < 0 or rr.max() >= elevation.shape[0]-1 or cc.max() >= elevation.shape[1]-1:
        return None
    if not np.all(ndi.map_coordinates(valid.astype(np.uint8), [rr, cc], order=0, mode="constant", cval=0)):
        return None
    values = ndi.map_coordinates(elevation, [rr, cc], order=1)
    slopes = ndi.map_coordinates(slope, [rr, cc], order=1)
    step = max(float(np.max(np.abs(np.diff(values, axis=axis)))) if values.shape[axis] > 1 else 0. for axis in (0, 1))
    return float(slopes.mean()), float(np.quantile(slopes, .9)), step


def select_face_seeds(mask, affine, spacing):
    # Stable world buckets avoid random component/seed selection across windows.
    rr, cc = np.nonzero(mask)
    if not len(rr):
        return []
    xx = affine.a*(cc+.5)+affine.c
    yy = affine.e*(rr+.5)+affine.f
    buckets = np.column_stack((np.floor(xx/spacing), np.floor(yy/spacing))).astype(np.int64)
    _, first = np.unique(buckets, axis=0, return_index=True)
    first.sort()
    if len(first) > 30_000:
        raise ValueError("face seeds exceed the window execution bound")
    return zip(rr[first], cc[first])


def profile_crosses_object(crest, toe, object_mask):
    # Test the measured face itself, not a distance buffer around its seed.
    # The gradient can put the seed one pixel outside a block while its crest
    # and flank are that same block. Half-pixel steps also cover diagonal faces.
    count = max(2, math.ceil(float(np.linalg.norm(crest-toe))*2)+1)
    coords = np.linspace(toe, crest, count)
    rr, cc = np.rint(coords).astype(int).T
    return bool(object_mask[rr, cc].any())


def attached_boulders(elevation, valid, slope, gx, gy, affine, crs, c, object_mask, keep_bounds):
    resolution = abs(affine.a)
    interior = ndi.binary_erosion(valid, iterations=2)
    face = interior & (slope >= c["minimumFaceSlopeDegrees"]) & ~object_mask
    output = []
    occupied = set()
    for row, col in select_face_seeds(face, affine, 3.):
        x, y = pixel_xy(affine, row, col)
        if not (keep_bounds[0]-16 <= x < keep_bounds[2]+16 and keep_bounds[1]-16 <= y < keep_bounds[3]+16):
            continue
        profile = face_profile(elevation, valid, slope, gx, gy, row, col, resolution)
        if profile is None:
            continue
        crest, toe, height, uphill = profile
        if profile_crosses_object(crest, toe, object_mask):
            continue
        if not c["minimumAttachedBoulderHeightMetres"] <= height <= c["maximumAttachedBoulderHeightMetres"]:
            continue
        metrics = base_metrics(elevation, valid, slope, toe, uphill, resolution, c)
        if metrics is None:
            continue
        mean, p90, step = metrics
        if mean > c["baseMaximumMeanSlopeDegrees"] or p90 > c["baseMaximumP90SlopeDegrees"] or step > c["baseMaximumStepMetres"]:
            continue
        tx, ty = pixel_xy(affine, *toe)
        # One position per 3 m face segment, not a blanket exclusion around other kinds.
        bucket = (round(tx/3), round(ty/3))
        if bucket in occupied:
            continue
        occupied.add(bucket)
        dx, dy = -uphill[1], uphill[0]
        distance = float(np.linalg.norm(crest-toe)*resolution)
        footprint = rectangle(tx, ty, dx, dy, c["baseAlongMetres"], .25, -distance)
        base = rectangle(tx, ty, dx, dy, c["baseAlongMetres"], c["baseOutwardMetres"], 0.)
        output.append(make_candidate("BOULDER", tx, ty, footprint, crs,
            {"heightMetres": height, "heightUncertaintyMetres": None, "faceSlopeDegrees": float(slope[row, col]),
             "baseMeanSlopeDegrees": mean, "baseP90SlopeDegrees": p90, "baseMaxStepMetres": step,
             "areaSquareMetres": c["baseAlongMetres"]*distance},
            .6 + .15*(1-mean/c["baseMaximumMeanSlopeDegrees"]),
            ["ACTUAL_CREST_TO_TOE_2_TO_10M", "CONTIGUOUS_GENTLE_BASE"],
            ["HEIGHT_FROM_DTM_PROFILE", "HEIGHT_UNCERTAINTY_NOT_CALIBRATED", "ROCK_MATERIAL_UNVERIFIED", "BASE_OBSTACLES_BELOW_SOURCE_RESOLUTION_UNRESOLVED"], base, footprint))
    return output


def connected_apron_base(elevation, valid, slope, affine, row, col):
    """Measure the connected gentle ground at a cliff's foot.

    The 12 m search radius bounds work and the published extent; surrounding
    steep ground never enters the base average. Require at least 9 m² of
    observed ground with a resolved 2 m by 2 m core, so one-pixel channels and
    tiny flat pockets cannot establish an opportunity. Smooth ground is valid.
    """
    resolution = abs(affine.a)
    if not valid[row, col] or slope[row, col] > 18:
        return None
    radius = math.ceil(12 / resolution)
    sub = (slice(max(0, row-radius), min(elevation.shape[0], row+radius+1)),
           slice(max(0, col-radius), min(elevation.shape[1], col+radius+1)))
    local_row, local_col = row-sub[0].start, col-sub[1].start
    rr, cc = np.ogrid[sub[0], sub[1]]
    mask = valid[sub] & (slope[sub] <= 18) & (((rr-row)*resolution)**2 + ((cc-col)*resolution)**2 <= 12**2)
    mask = peak_component(mask, local_row, local_col)
    if int(mask.sum()) * resolution**2 < 9:
        return None
    core_width = max(1, math.ceil(2 / resolution))
    if not ndi.binary_erosion(mask, structure=np.ones((core_width, core_width), bool)).any():
        return None
    x, y = pixel_xy(affine, row, col)
    local_affine = rasterio.windows.transform(Window.from_slices(*sub), affine)
    footprint, area = polygon_for_mask(mask, local_affine, (x, y))
    # Detrend the measured base itself. Adjacent cliffs and an otherwise smooth
    # tilted plane must not provide a spurious roughness bonus.
    rr, cc = np.nonzero(mask)
    design = np.column_stack(((rr-local_row)*resolution, (cc-local_col)*resolution, np.ones(len(rr))))
    values = elevation[sub][mask].astype(np.float64)
    plane = np.linalg.lstsq(design, values, rcond=None)[0]
    roughness = float(np.sqrt(np.mean((values-design@plane)**2)))
    slopes = slope[sub][mask]
    return footprint, area, float(slopes.mean()), float(np.quantile(slopes, .9)), roughness


def aprons(elevation, valid, slope, affine, crs, c, keep_bounds):
    resolution = abs(affine.a)
    face = ndi.binary_erosion(valid, iterations=2) & (slope >= 33.)
    labels, _ = ndi.label(face)
    counts = np.bincount(labels.ravel())
    face &= counts[labels] * resolution**2 >= 16
    # Precompute the deterministic D8 successor once. Rebuilding eight Python
    # neighbor tuples at every descent step dominates a native coastal scan.
    next_dr = np.zeros(elevation.shape, dtype=np.int8)
    next_dc = np.zeros(elevation.shape, dtype=np.int8)
    best = elevation.copy()
    h, w = elevation.shape
    for dr, dc in D8:
        core = (slice(1, h-1), slice(1, w-1))
        neighbor = (slice(1+dr, h-1+dr), slice(1+dc, w-1+dc))
        improves = valid[neighbor] & (elevation[neighbor] < best[core]-.0001)
        best[core][improves] = elevation[neighbor][improves]
        next_dr[core][improves], next_dc[core][improves] = dr, dc
    gy, gx = np.gradient(elevation, resolution)
    output = {}
    complete_source_object_mask = None
    for row, col in select_face_seeds(face, affine, 16.):
        source_x, source_y = pixel_xy(affine, row, col)
        # Source seeds up to the descent radius away can land within this core.
        if not (keep_bounds[0]-180 <= source_x < keep_bounds[2]+180 and keep_bounds[1]-180 <= source_y < keep_bounds[3]+180):
            continue
        start = (row, col)
        # Source height is the actual crest-to-toe face height, not cumulative
        # descent down a hillside. Rockfall uses its own conservative source
        # threshold rather than inheriting the direct short-cliff maximum.
        profile = face_profile(elevation, valid, slope, gx, gy, row, col, resolution, maximum=64.)
        if profile is None:
            continue
        crest, toe, source_height, uphill = profile
        if source_height <= c["minimumRockfallSourceHeightExclusiveMetres"]:
            continue
        tx, ty = pixel_xy(affine, *toe)
        distance = float(np.linalg.norm(crest-toe)*resolution)
        source_face = rectangle(tx, ty, -uphill[1], uphill[0], 3., .25, -distance)
        row, col = np.rint(toe).astype(int)
        length = 0.
        while length <= 180:
            base = connected_apron_base(elevation, valid, slope, affine, row, col)
            if base is not None:
                footprint, area, mean, p90, roughness = base
                x, y = pixel_xy(affine, row, col)
                # Only the owned landing needs publication work. The first
                # eligible base outside this core belongs to its neighboring
                # scan, even if the descent could continue into this core.
                if not (keep_bounds[0] <= x < keep_bounds[2] and keep_bounds[1] <= y < keep_bounds[3]):
                    break
                # A source may stand beyond the smaller object-analysis halo.
                # Classify the complete acquired window lazily once before
                # publishing any apron; a distant oversized block must not
                # masquerade as an adjacent cliff after a long downhill path.
                # The same per-window cell/marker/flood bounds still apply.
                if complete_source_object_mask is None:
                    _, complete_source_object_mask = boulders(elevation, valid, slope, affine, crs, c)
                if profile_crosses_object(crest, toe, complete_source_object_mask):
                    break
                candidate = make_candidate("CLIFF_TO_APRON", x, y, footprint, crs,
                    {"heightMetres": source_height, "heightUncertaintyMetres": None,
                     "faceSlopeDegrees": float(slope[start]), "baseMeanSlopeDegrees": mean,
                     "baseP90SlopeDegrees": p90, "areaSquareMetres": area},
                    .5 + .15*min(source_height/20, 1) + .15*min(roughness, 1),
                    ["SOURCE_CLIFF_ABOVE_ROCKFALL_MINIMUM", "SOURCE_FACE_D8_DESCENT", "CONNECTED_GENTLE_BASE", "GROUND_ROUGHNESS_RANKING_ONLY"],
                    ["OPPORTUNITY_NOT_INDIVIDUAL_BOULDER", "HEIGHT_UNCERTAINTY_NOT_CALIBRATED", "ROCK_MATERIAL_UNVERIFIED"], footprint, source_face)
                bucket = (math.floor(x/8), math.floor(y/8))
                old = output.get(bucket)
                if old is None or (candidate["score"], candidate["stableKey"]) > (old["score"], old["stableKey"]):
                    output[bucket] = candidate
                break
            dr, dc = int(next_dr[row, col]), int(next_dc[row, col])
            if dr == 0 and dc == 0:
                break
            row, col = row+dr, col+dc
            length += math.hypot(dr, dc)*resolution
    return list(output.values())


def scan_window(elevation, valid, affine, crs, c, keep_bounds, height_rejections=None, policy_masked=False):
    values = terrain_arrays(elevation, valid, abs(affine.a), policy_masked)
    if values is None:
        return []
    filled, slope, gx, gy = values
    # Apron descent needs a 200 m source halo; individual-object morphology and
    # short profiles need only 64 m. Do not segment every far-away halo object
    # again for each adjacent processing window.
    raw = from_bounds(keep_bounds[0]-64, keep_bounds[1]-64, keep_bounds[2]+64, keep_bounds[3]+64, affine).round_offsets().round_lengths()
    local = raw.intersection(Window(0, 0, elevation.shape[1], elevation.shape[0]))
    sub = local.toslices()
    local_affine = rasterio.windows.transform(local, affine)
    rejected = [] if height_rejections is not None else None
    objects, object_mask = boulders(filled[sub], valid[sub], slope[sub], local_affine, crs, c, rejected)
    for x, y, height in rejected or ():
        if keep_bounds[0] <= x < keep_bounds[2] and keep_bounds[1] <= y < keep_bounds[3]:
            height_rejections[f"{crs}:BOULDER:{round(x*4)}:{round(y*4)}"] = height
    candidates = objects + attached_boulders(filled[sub], valid[sub], slope[sub], gx[sub], gy[sub], local_affine, crs, c, object_mask, keep_bounds) + aprons(filled, valid, slope, affine, crs, c, keep_bounds)
    result = []
    for candidate in candidates:
        metric = transform_geom("EPSG:4326", crs, candidate["location"])["coordinates"]
        x, y = metric
        if keep_bounds[0] <= x < keep_bounds[2] and keep_bounds[1] <= y < keep_bounds[3]:
            result.append(candidate)
    return result


def run(request):
    if request.get("schemaVersion") != 1 or request.get("contract") != "topomare.rockdev.discovery-native-request.v1":
        raise ValueError("current discovery request contract required")
    if set(request) - {"schemaVersion", "contract", "analysisPath", "sourceId", "sourceSha256", "coreBounds", "configuration"}:
        raise ValueError("unknown native discovery request field")
    c = configuration(request.get("configuration", {}))
    path = Path(request["analysisPath"])
    if not path.is_absolute() or path.is_symlink() or not path.is_file() or path.stat().st_size > 64*1024**3:
        raise ValueError("analysis must be a bounded absolute regular raster")
    if not re.fullmatch(r"[a-f0-9]{64}", request["sourceSha256"]) or not isinstance(request["sourceId"], str) or not 1 <= len(request["sourceId"]) <= 200:
        raise ValueError("immutable source identity required")
    started, output, windows, covered_core_cells = time.monotonic(), {}, 0, 0
    height_rejections = {}
    with rasterio.Env(GDAL_CACHEMAX=64*1024**2, GDAL_NUM_THREADS="1", VSI_CACHE=False), rasterio.open(path) as dataset:
        crs = str(dataset.crs)
        resolution = dataset.res[0]
        if crs not in CRS or dataset.count != 1 or dataset.nodata is None or not .1 <= resolution <= 2 or abs(dataset.res[1]-resolution) > 1e-6:
            raise ValueError("discovery requires native square metric DTM pixels")
        mask_statistics = policy_statistics(dataset.tags())
        digest_tag = dataset.tags().get("source_manifest_sha256")
        if digest_tag and digest_tag != request["sourceSha256"]:
            raise ValueError("prepared raster differs from source evidence")
        core = request.get("coreBounds", list(dataset.bounds))
        if len(core) != 4 or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in core) or not (core[0] < core[2] and core[1] < core[3]):
            raise ValueError("invalid native metric core bounds")
        if (core[2]-core[0])*(core[3]-core[1]) > 4_000_000:
            raise ValueError("one scan may cover at most one 2 km scheduling cell")
        edge = c["windowMetres"]
        for bottom in np.arange(math.floor(core[1]/edge)*edge, core[3], edge):
            for left in np.arange(math.floor(core[0]/edge)*edge, core[2], edge):
                keep = [max(core[0], left), max(core[1], bottom), min(core[2], left+edge), min(core[3], bottom+edge)]
                halo = c["haloMetres"]
                raw = from_bounds(left-halo, bottom-halo, left+edge+halo, bottom+edge+halo, dataset.transform).round_offsets().round_lengths()
                try:
                    window = raw.intersection(Window(0, 0, dataset.width, dataset.height))
                except rasterio.errors.WindowError:
                    continue
                if window.width*window.height > 4_000_000:
                    raise ValueError("native processing window exceeds its memory bound; increase source resolution or reduce window/halo")
                data = dataset.read(1, window=window, masked=True)
                valid = ~np.ma.getmaskarray(data) & np.isfinite(data.data)
                local_affine = dataset.window_transform(window)
                try:
                    core_window = from_bounds(*keep, local_affine).round_offsets().round_lengths().intersection(Window(0, 0, data.shape[1], data.shape[0]))
                    owned_valid = int(np.count_nonzero(valid[core_window.toslices()]))
                    covered_core_cells += owned_valid
                    if owned_valid == 0: continue
                except rasterio.errors.WindowError:
                    pass
                if min(data.shape) < 8 or not valid.any():
                    continue
                candidates = scan_window(data.data, valid, local_affine, crs, c, keep, height_rejections, bool(mask_statistics))
                windows += 1
                for candidate in candidates:
                    if resolution > .5:
                        candidate["reviewFlags"].append("SOURCE_RESOLUTION_LIMITS_SMALL_OBJECTS")
                    old = output.get(candidate["stableKey"])
                    if old is None or candidate["score"] > old["score"]:
                        output[candidate["stableKey"]] = candidate
                if len(output) + len(height_rejections) > c["maximumCandidates"]:
                    raise ValueError("candidate limit exceeded; subdivide the requested core")
        candidates = sorted(output.values(), key=lambda candidate: candidate["stableKey"])
        core_cells = round((core[2]-core[0])*(core[3]-core[1])/resolution**2)
        return {"schemaVersion": 1, "contract": "topomare.rockdev.discovery-native-run.v1", "modality": "LIDAR", "engine": "GEOMETRY",
            "sourceEvidence": {"sourceId": request["sourceId"], "sourceSha256": request["sourceSha256"], "crs": crs,
                "resolutionMetres": resolution, "metricBounds": list(dataset.bounds), "coreBounds": list(core)},
            "candidates": candidates, "statistics": {**mask_statistics, "windows": windows, "candidates": len(candidates),
                "minimumBoulderHeightMetres": c["minimumBoulderHeightMetres"], "maximumBoulderHeightMetres": c["maximumBoulderHeightMetres"],
                "minimumAttachedBoulderHeightMetres": c["minimumAttachedBoulderHeightMetres"], "maximumAttachedBoulderHeightMetres": c["maximumAttachedBoulderHeightMetres"],
                "apronPolicy": "connected-gentle-base-v1", "apronMinimumSourceHeightExclusiveMetres": c["minimumRockfallSourceHeightExclusiveMetres"],
                "apronMaximumBaseSlopeDegrees": 18., "apronMinimumBaseAreaSquareMetres": 9., "apronMinimumBaseCoreWidthMetres": 2.,
                "apronBaseSearchRadiusMetres": 12., "apronRoughnessRanksOnly": True,
                "bouldersRejectedByExposedHeight": len(height_rejections),
                "maximumRejectedBoulderHeightMetres": round(max(height_rejections.values()), 4) if height_rejections else None,
                "durationSeconds": round(time.monotonic()-started, 3), "maximumWindowCells": 4_000_000,
                "coveredCoreCells": covered_core_cells, "totalCoreCells": core_cells,
                "validCoreFraction": round(min(1, covered_core_cells/max(core_cells, 1)), 6)}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    result = run(read_json(args.input))
    encoded = json.dumps(result, separators=(",", ":"), allow_nan=False).encode()
    if len(encoded) > 64*1024**2:
        raise ValueError("discovery receipt exceeds its byte bound")
    partial = args.output.with_name(args.output.name + ".partial")
    partial.write_bytes(encoded)
    os.replace(partial, args.output)
    print(json.dumps(result["statistics"], separators=(",", ":")))
