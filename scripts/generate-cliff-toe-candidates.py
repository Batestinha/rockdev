#!/usr/bin/env python3
"""Deterministic CLIFF_TOE_APRON_V1 generation from reviewed EPSG:3763 inputs.

The command reads one immutable LiDAR COG, polygon AOI and physical-access-way
GeoJSON.  It never proposes a source-face cell: candidates are the first
qualifying gentle/rough landing patches reached by deterministic D8 descent.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import stat
from collections import deque
from contextlib import ExitStack
from dataclasses import dataclass
from functools import lru_cache
from tempfile import TemporaryFile
from typing import Any, Iterable


MAXIMUM_COG_BYTES = 64 * 1_073_741_824
MAXIMUM_AOI_BYTES = 32 * 1_048_576
MAXIMUM_ACCESS_BYTES = 512 * 1_048_576
MAXIMUM_CONFIGURATION_BYTES = 64 * 1_024
MAXIMUM_OUTPUT_BYTES = 256 * 1_048_576
# The complete analysis grid is backed by anonymous files in the detector
# volume. Numerical work remains bounded to one in-memory tile at a time.
MAXIMUM_ANALYSIS_CELLS = 160_000_000
MAXIMUM_ANALYSIS_TILE_CELLS = 4_000_000
MAXIMUM_FACE_CELLS = 5_000_000
D8 = ((-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1))
EXCLUDED_HIGHWAYS = {
    "motorway", "motorway_link", "construction", "proposed", "platform", "planned",
    "abandoned", "disused", "razed", "demolished", "bus_stop", "street_lamp",
    "traffic_signals", "crossing", "elevator", "emergency_bay", "services", "rest_area",
    "turning_circle", "turning_loop", "give_way", "stop", "milestone", "speed_camera",
    "toll_gantry",
}
ACCESS_CLASSES = {"ALLOWED", "DESIGNATED", "PERMISSIVE", "PRIVATE", "PROHIBITED", "UNKNOWN"}


@dataclass(frozen=True)
class Landing:
    row: int
    column: int
    trace_step: int
    mean_slope: float
    roughness: float
    relief: float
    qualifying_fraction: float


@dataclass(frozen=True)
class Proposal:
    row: int
    column: int
    component_id: str
    component_cells: tuple[tuple[int, int], ...]
    seed: tuple[int, int]
    trace: tuple[tuple[int, int], ...]
    landing: Landing
    maximum_slope: float
    maximum_curvature: float
    component_scores: dict[str, float]
    weighted_score: float
    terrain_channels: dict[str, list[float]]
    nearest_way: dict[str, Any] | None
    reason_codes: tuple[str, ...]


def absolute_path(value: str) -> str:
    if not os.path.isabs(value) or os.path.normpath(value) != value or value == "/":
        raise ValueError("detector paths must be absolute, normalized, and scoped")
    return value


def require_regular_file(path: str, maximum_bytes: int) -> int:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        metadata = os.fstat(descriptor)
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_size < 2 or metadata.st_size > maximum_bytes:
            raise ValueError(f"{path} is not one bounded regular file")
        return metadata.st_size
    finally:
        os.close(descriptor)


def load_json(path: str, maximum_bytes: int) -> Any:
    require_regular_file(path, maximum_bytes)
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        with os.fdopen(descriptor, "r", encoding="utf-8", closefd=False) as stream:
            return json.load(stream)
    finally:
        os.close(descriptor)


def clipped(value: float, minimum: float = 0.0, maximum: float = 1.0) -> float:
    return max(minimum, min(maximum, value))


def cell_value(values: Any, cell: tuple[int, int]) -> float:
    try:
        return float(values[cell])
    except TypeError:
        return float(values[cell[0]][cell[1]])


def canonical_sha256(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=True, separators=(",", ":"),
                                     sort_keys=True).encode("utf-8")).hexdigest()


def d8_trace(
    elevation: Any,
    valid: Any,
    start: tuple[int, int],
    resolution_metres: float,
    maximum_distance_metres: float,
) -> tuple[tuple[int, int], ...]:
    """Follow strict steepest gradient within the exact distance bound."""
    height, width = len(elevation), len(elevation[0])
    trace = [start]
    visited = {start}
    travelled = 0.0
    while True:
        row, column = trace[-1]
        current = float(elevation[row][column])
        choices: list[tuple[float, int, int, float]] = []
        for delta_row, delta_column in D8:
            candidate_row, candidate_column = row + delta_row, column + delta_column
            if not (0 <= candidate_row < height and 0 <= candidate_column < width):
                continue
            if not bool(valid[candidate_row][candidate_column]) or (candidate_row, candidate_column) in visited:
                continue
            step_distance = resolution_metres * (
                math.sqrt(2) if delta_row != 0 and delta_column != 0 else 1
            )
            if travelled + step_distance > maximum_distance_metres + 1e-9:
                continue
            candidate_elevation = float(elevation[candidate_row][candidate_column])
            if candidate_elevation < current - 1e-9:
                descent_gradient = (current - candidate_elevation) / step_distance
                choices.append((-descent_gradient, candidate_row, candidate_column, step_distance))
        if not choices:
            break
        _gradient, next_row, next_column, step_distance = min(choices)
        trace.append((next_row, next_column))
        visited.add((next_row, next_column))
        travelled += step_distance
    return tuple(trace)


def trace_length(trace: tuple[tuple[int, int], ...], resolution_metres: float) -> float:
    return sum(
        resolution_metres * (math.sqrt(2) if left[0] != right[0] and left[1] != right[1] else 1)
        for left, right in zip(trace, trace[1:])
    )


def first_qualifying_landing(
    trace: tuple[tuple[int, int], ...],
    elevation: Any,
    source_members: set[tuple[int, int]],
    resolution_metres: float,
    configuration: dict[str, Any],
    candidate_cells: Any,
    metric_reader: Any,
) -> Landing | None:
    """Return the first qualifying downslope patch, never a source-face cell."""
    travelled = 0.0
    seed_elevation = cell_value(elevation, trace[0])
    for step in range(1, len(trace)):
        travelled += resolution_metres * (
            math.sqrt(2) if trace[step - 1][0] != trace[step][0] and
            trace[step - 1][1] != trace[step][1] else 1
        )
        if travelled < configuration["descent"]["minimumTraceMetres"]:
            continue
        center = trace[step]
        if seed_elevation - cell_value(elevation, center) < configuration["descent"]["minimumVerticalDropMetres"]:
            continue
        for row, column in candidate_cells(center):
            if (row, column) in source_members:
                continue
            metrics = metric_reader(row, column)
            if metrics is None:
                continue
            mean_slope, roughness, relief, fraction = metrics
            landing = configuration["landing"]
            if (mean_slope <= landing["maximumMeanSlopeDegrees"] and
                    roughness >= landing["minimumRoughnessMetres"] and
                    relief >= landing["minimumLocalReliefMetres"] and
                    fraction >= landing["minimumQualifyingFraction"]):
                return Landing(row, column, step, mean_slope, roughness, relief, fraction)
    return None


def nearest_segment_distance(
    x: float, y: float, start: tuple[float, float], end: tuple[float, float],
) -> float:
    delta_x, delta_y = end[0] - start[0], end[1] - start[1]
    denominator = delta_x * delta_x + delta_y * delta_y
    if denominator == 0:
        return math.hypot(x - start[0], y - start[1])
    ratio = clipped(((x - start[0]) * delta_x + (y - start[1]) * delta_y) / denominator)
    return math.hypot(x - (start[0] + ratio * delta_x), y - (start[1] + ratio * delta_y))


def classify_access(properties: dict[str, Any]) -> str:
    normalized = properties.get("access_class", properties.get("accessClass"))
    if normalized is not None:
        if not isinstance(normalized, str) or normalized not in ACCESS_CLASSES:
            raise ValueError("access way contains an invalid normalized access class")
        return normalized
    values = [str(properties.get(key, "")).strip().lower() for key in ("access", "foot")]
    if any(value in {"private"} for value in values):
        return "PRIVATE"
    if any(value in {"no", "prohibited"} for value in values):
        return "PROHIBITED"
    if any(value == "designated" for value in values):
        return "DESIGNATED"
    if any(value == "permissive" for value in values):
        return "PERMISSIVE"
    if any(value in {"yes", "public", "destination"} for value in values):
        return "ALLOWED"
    return "UNKNOWN"


def parse_access_ways(document: Any) -> list[dict[str, Any]]:
    if not isinstance(document, dict) or document.get("type") != "FeatureCollection":
        raise ValueError("access artifact must be one GeoJSON FeatureCollection")
    features = document.get("features")
    if not isinstance(features, list) or len(features) > 1_000_000:
        raise ValueError("access artifact feature count is invalid")
    segments: list[dict[str, Any]] = []
    for feature in features:
        if not isinstance(feature, dict) or not isinstance(feature.get("properties"), dict):
            raise ValueError("access artifact contains a malformed feature")
        properties = feature["properties"]
        highway = str(properties.get("highway", "")).strip().lower()
        if (not highway or len(highway) > 40 or not ("a" <= highway[0] <= "z") or
                not all("a" <= character <= "z" or "0" <= character <= "9" or character == "_"
                        for character in highway) or highway in EXCLUDED_HIGHWAYS):
            continue
        way_id = str(properties.get(
            "way_id", properties.get("osmWayId", properties.get("osm_id", feature.get("id", ""))),
        ))
        if (not way_id.isdigit() or way_id.startswith("0") or len(way_id) > 19 or
                int(way_id) > 9_223_372_036_854_775_807):
            raise ValueError("access way lacks a bounded positive OSM way ID")
        geometry = feature.get("geometry")
        if not isinstance(geometry, dict) or geometry.get("type") not in {"LineString", "MultiLineString"}:
            raise ValueError("physical access ways must be line geometry")
        lines = [geometry.get("coordinates")] if geometry["type"] == "LineString" else geometry.get("coordinates")
        if not isinstance(lines, list):
            raise ValueError("access way coordinates are malformed")
        for line in lines:
            if not isinstance(line, list) or len(line) < 2:
                raise ValueError("access way line is malformed")
            points = []
            for coordinate in line:
                if (not isinstance(coordinate, list) or len(coordinate) < 2 or
                        not all(isinstance(value, (int, float)) and math.isfinite(value) for value in coordinate[:2])):
                    raise ValueError("access way coordinate is malformed")
                points.append((float(coordinate[0]), float(coordinate[1])))
            for start, end in zip(points, points[1:]):
                segments.append({
                    "wayId": way_id,
                    "highwayClass": highway,
                    "access": classify_access(properties),
                    "start": start,
                    "end": end,
                })
    return segments


def nearest_way(x: float, y: float, segments: Iterable[dict[str, Any]]) -> dict[str, Any] | None:
    best: tuple[float, int, str, dict[str, Any]] | None = None
    for segment in segments:
        distance = nearest_segment_distance(x, y, segment["start"], segment["end"])
        rank = (distance, int(segment["wayId"]), segment["highwayClass"], segment)
        if best is None or rank[:3] < best[:3]:
            best = rank
    if best is None or best[0] > 50_000:
        return None
    return {
        "wayId": best[3]["wayId"],
        "highwayClass": best[3]["highwayClass"],
        "access": best[3]["access"],
        "distanceMetres": round(best[0], 6),
    }


def access_score(distance: float | None, configuration: dict[str, Any]) -> float:
    if distance is None:
        return 0.0
    hard = configuration["hardMaximumMetres"]
    if hard is not None and distance > hard:
        return -1.0
    full, zero = configuration["fullScoreThroughMetres"], configuration["zeroScoreAtMetres"]
    if distance <= full:
        return 1.0
    if distance >= zero:
        return 0.0
    return (zero - distance) / (zero - full)


def score_components(
    maximum_slope: float,
    maximum_curvature: float,
    vertical_drop: float,
    landing: Landing,
    access: float,
    configuration: dict[str, Any],
) -> tuple[dict[str, float], float, tuple[str, ...]]:
    source = configuration["sourceFace"]
    descent = configuration["descent"]
    landing_configuration = configuration["landing"]
    gentleness_denominator = max(
        1e-9,
        landing_configuration["maximumMeanSlopeDegrees"] - landing_configuration["slopeSaturationDegrees"],
    )
    components = {
        "sourceSlope": clipped(maximum_slope / source["slopeSaturationDegrees"]),
        "sourceCurvature": clipped(maximum_curvature / source["curvatureSaturationPerMetre"]),
        "verticalDrop": clipped(vertical_drop / descent["dropSaturationMetres"]),
        "landingGentleness": clipped(
            (landing_configuration["maximumMeanSlopeDegrees"] - landing.mean_slope) /
            gentleness_denominator
        ),
        "landingRoughness": clipped(landing.roughness / landing_configuration["roughnessSaturationMetres"]),
        "landingRelief": clipped(landing.relief / landing_configuration["reliefSaturationMetres"]),
        "access": max(0.0, access),
    }
    components = {key: round(value, 8) for key, value in components.items()}
    weighted = round(sum(
        components[key] * configuration["weights"][key] / 100 for key in components
    ), 8)
    reasons = []
    thresholds = configuration["reasonThresholds"]
    if min(components["sourceSlope"], components["sourceCurvature"]) >= thresholds["strongSourceFace"]:
        reasons.append("strong_source_face")
    if min(components["landingGentleness"], components["landingRoughness"], components["landingRelief"]) >= thresholds["strongLanding"]:
        reasons.append("strong_landing")
    if components["access"] >= thresholds["accessible"]:
        reasons.append("accessible")
    return components, weighted, tuple(reasons)


def deterministic_nms(
    proposals: Iterable[Proposal], separation_metres: float, resolution_metres: float,
    maximum_candidates: int,
) -> list[Proposal]:
    selected: list[Proposal] = []
    bucket_size = max(1, math.ceil(separation_metres / resolution_metres))
    buckets: dict[tuple[int, int], list[Proposal]] = {}
    for proposal in sorted(
        proposals,
        key=lambda item: (-item.weighted_score, item.row, item.column, item.component_id, item.seed),
    ):
        bucket = (proposal.row // bucket_size, proposal.column // bucket_size)
        nearby = (
            retained
            for row_delta in (-1, 0, 1)
            for column_delta in (-1, 0, 1)
            for retained in buckets.get((bucket[0] + row_delta, bucket[1] + column_delta), [])
        )
        if any(math.hypot(proposal.row - retained.row, proposal.column - retained.column) *
               resolution_metres < separation_metres for retained in nearby):
            continue
        selected.append(proposal)
        buckets.setdefault(bucket, []).append(proposal)
        if len(selected) >= maximum_candidates:
            break
    return selected


def validate_configuration(configuration: Any) -> dict[str, Any]:
    if not isinstance(configuration, dict) or configuration.get("algorithm") != "CLIFF_TOE_APRON_V1":
        raise ValueError("generation configuration is not CLIFF_TOE_APRON_V1")
    required = {
        "analysisResolutionMetres", "minimumCandidateSeparationMetres", "maximumCandidates",
        "sourceFace", "descent", "landing", "access", "weights", "acceptanceScore",
        "reasonThresholds",
    }
    if set(configuration) != required | {"algorithm"}:
        raise ValueError("generation configuration contains missing or unknown fields")
    weights = configuration.get("weights")
    if not isinstance(weights, dict) or set(weights) != {
        "sourceSlope", "sourceCurvature", "verticalDrop", "landingGentleness",
        "landingRoughness", "landingRelief", "access",
    } or any(not isinstance(value, int) or value < 0 or value > 100 for value in weights.values()) or sum(weights.values()) != 100:
        raise ValueError("generation weights must be integer percentages summing to 100")
    # The API contract performs the complete numeric validation. Repeat the
    # safety-critical cross-field checks at the execution boundary.
    if not (1 <= configuration["analysisResolutionMetres"] <= 8 and
            4 <= configuration["minimumCandidateSeparationMetres"] <= 100 and
            1 <= configuration["maximumCandidates"] <= 10_000 and
            configuration["descent"]["maximumTraceMetres"] > configuration["descent"]["minimumTraceMetres"] and
            configuration["access"]["zeroScoreAtMetres"] > configuration["access"]["fullScoreThroughMetres"] and
            0 <= configuration["acceptanceScore"] <= 1):
        raise ValueError("generation configuration is outside execution bounds")
    return configuration


def _window_values(values: Any, valid: Any, row: int, column: int, radius: int) -> list[float]:
    height, width = values.shape
    result = []
    for candidate_row in range(max(0, row - radius), min(height, row + radius + 1)):
        for candidate_column in range(max(0, column - radius), min(width, column + radius + 1)):
            if bool(valid[candidate_row, candidate_column]):
                result.append(float(values[candidate_row, candidate_column]))
    return result


def landing_metrics(
    elevation: Any, slope: Any, valid: Any, row: int, column: int,
    radius_cells: int, configuration: dict[str, Any],
    qualifying_reader: Any | None = None,
) -> tuple[float, float, float, float] | None:
    import numpy as np

    height, width = elevation.shape
    rows = range(max(0, row - radius_cells), min(height, row + radius_cells + 1))
    columns = range(max(0, column - radius_cells), min(width, column + radius_cells + 1))
    cells = [(candidate_row, candidate_column) for candidate_row in rows for candidate_column in columns
             if (candidate_row - row) ** 2 + (candidate_column - column) ** 2 <= radius_cells ** 2]
    included = [(candidate_row, candidate_column) for candidate_row, candidate_column in cells
                if bool(valid[candidate_row, candidate_column])]
    if not cells or len(included) / len(cells) < 0.8:
        return None
    elevations = np.asarray([elevation[candidate_row, candidate_column] for candidate_row, candidate_column in included])
    slopes = np.asarray([slope[candidate_row, candidate_column] for candidate_row, candidate_column in included])
    roughness = float(np.std(elevations))
    relief = float(np.max(elevations) - np.min(elevations))
    landing = configuration["landing"]

    def qualifies(candidate_row: int, candidate_column: int) -> bool:
        if float(slope[candidate_row, candidate_column]) > landing["maximumMeanSlopeDegrees"]:
            return False
        if qualifying_reader is not None:
            return bool(qualifying_reader(candidate_row, candidate_column))
        local = _window_values(elevation, valid, candidate_row, candidate_column, 1)
        return (len(local) >= 4 and float(np.std(local)) >= landing["minimumRoughnessMetres"]
                and max(local) - min(local) >= landing["minimumLocalReliefMetres"])

    qualifying = sum(
        1 for candidate_row, candidate_column in included
        if qualifies(candidate_row, candidate_column)
    )
    return float(np.mean(slopes)), roughness, relief, qualifying / len(included)


def terrain_channels(
    elevation: Any, slope: Any, curvature: Any, valid: Any, row: int, column: int,
) -> dict[str, list[float]] | None:
    """Extract the immutable production 16x16 normalized LiDAR channels.

    The asymmetric -7..+8 window is intentional: it gives a deterministic
    center-cell convention for an even-width patch.  A candidate without a
    completely valid source patch is retained by neither training nor review.
    """
    import numpy as np

    row_start, column_start = row - 7, column - 7
    row_end, column_end = row_start + 16, column_start + 16
    if row_start < 0 or column_start < 0 or row_end > elevation.shape[0] or column_end > elevation.shape[1]:
        return None
    patch_valid = valid[row_start:row_end, column_start:column_end]
    if patch_valid.shape != (16, 16) or not bool(np.all(patch_valid)):
        return None
    channel_roughness: list[float] = []
    channel_relief: list[float] = []
    for patch_row in range(row_start, row_end):
        for patch_column in range(column_start, column_end):
            local = _window_values(elevation, valid, patch_row, patch_column, 1)
            if len(local) < 4:
                return None
            channel_roughness.append(round(clipped(float(np.std(local)) / 1.5), 8))
            channel_relief.append(round(clipped((max(local) - min(local)) / 2.0), 8))
    return {
        "slope": [round(clipped(float(value) / 60.0), 8)
                  for value in slope[row_start:row_end, column_start:column_end].reshape(-1)],
        "roughness": channel_roughness,
        "localRelief": channel_relief,
        "curvature": [round(clipped(float(value) / 2.0, -1.0, 1.0), 8)
                      for value in curvature[row_start:row_end, column_start:column_end].reshape(-1)],
    }


def bounded_local_nms(proposals: list[Proposal], separation: float, resolution: float) -> list[Proposal]:
    """Keep local rank maxima, including competition from suppressed neighbours.

    Unlike greedy NMS this has a finite dependency radius: changing a distant
    proposal cannot propagate a suppression chain into another processing cell.
    """
    bucket_size = max(1, math.ceil(separation / resolution))
    buckets: dict[tuple[int, int], list[Proposal]] = {}
    ordered = sorted(proposals, key=lambda p: (-p.weighted_score, p.row, p.column, p.component_id, p.seed))
    selected = []
    for proposal in ordered:
        bucket = (proposal.row // bucket_size, proposal.column // bucket_size)
        competitors = (p for dy in (-1, 0, 1) for dx in (-1, 0, 1)
                       for p in buckets.get((bucket[0] + dy, bucket[1] + dx), []))
        if not any(math.hypot(proposal.row - p.row, proposal.column - p.column) * resolution < separation
                   for p in competitors):
            selected.append(proposal)
        buckets.setdefault(bucket, []).append(proposal)
    return selected


def connected_components(mask: Any, block_for_cell: Any = None) -> list[tuple[tuple[int, int], ...]]:
    import numpy as np

    eligible = {int(index) for index in np.flatnonzero(mask)}
    height, width = mask.shape
    components = []
    while eligible:
        first = min(eligible)
        eligible.remove(first)
        queue = deque([divmod(first, width)])
        component = []
        while queue:
            row, column = queue.popleft()
            component.append((row, column))
            for delta_row, delta_column in D8:
                candidate_row, candidate_column = row + delta_row, column + delta_column
                if 0 <= candidate_row < height and 0 <= candidate_column < width:
                    flat = candidate_row * width + candidate_column
                    if flat in eligible and (block_for_cell is None or
                            block_for_cell(row, column) == block_for_cell(candidate_row, candidate_column)):
                        eligible.remove(flat)
                        queue.append((candidate_row, candidate_column))
        components.append(tuple(sorted(component)))
    return components


def component_seeds(
    component: tuple[tuple[int, int], ...], elevation: Any, valid: Any,
    resolution_metres: float, spacing_metres: float,
) -> list[tuple[int, int]]:
    members = set(component)
    boundary = []
    for row, column in component:
        height = float(elevation[row, column])
        if any(
            (row + delta_row, column + delta_column) not in members and
            0 <= row + delta_row < elevation.shape[0] and 0 <= column + delta_column < elevation.shape[1] and
            bool(valid[row + delta_row, column + delta_column]) and
            float(elevation[row + delta_row, column + delta_column]) < height - 1e-9
            for delta_row, delta_column in D8
        ):
            boundary.append((row, column))
    selected = []
    bucket_size = max(1, math.ceil(spacing_metres / resolution_metres))
    buckets: dict[tuple[int, int], list[tuple[int, int]]] = {}
    for seed in sorted(boundary):
        bucket = (seed[0] // bucket_size, seed[1] // bucket_size)
        nearby = (
            old
            for row_delta in (-1, 0, 1)
            for column_delta in (-1, 0, 1)
            for old in buckets.get((bucket[0] + row_delta, bucket[1] + column_delta), [])
        )
        if all(math.hypot(seed[0] - old[0], seed[1] - old[1]) * resolution_metres >= spacing_metres
               for old in nearby):
            selected.append(seed)
            buckets.setdefault(bucket, []).append(seed)
    return selected


def build_runtime_candidates(arguments: argparse.Namespace, configuration: dict[str, Any], *,
                             tuning_window: dict[str, Any] | None = None,
                             tuning_access_segments: Any = None) -> dict[str, Any]:
    import numpy as np
    import rasterio
    from rasterio.enums import Resampling
    from rasterio.features import geometry_mask
    from rasterio.transform import xy
    from rasterio.warp import transform, transform_geom
    from rasterio.windows import Window, bounds as window_bounds, from_bounds, transform as window_transform

    national_core = getattr(arguments, "national_core", None)
    national = national_core is not None
    aoi_document = tuning_window if tuning_window is not None else load_json(arguments.aoi, MAXIMUM_AOI_BYTES)
    if isinstance(aoi_document, dict) and aoi_document.get("type") == "FeatureCollection":
        geometries = [feature.get("geometry") for feature in aoi_document.get("features", [])]
    elif isinstance(aoi_document, dict) and aoi_document.get("type") == "Feature":
        geometries = [aoi_document.get("geometry")]
    else:
        geometries = [aoi_document]
    if not geometries or any(not isinstance(geometry, dict) or geometry.get("type") not in {"Polygon", "MultiPolygon"}
                             for geometry in geometries):
        raise ValueError("detector AOI must contain polygon geometry")
    access_segments = tuning_access_segments if tuning_access_segments is not None else parse_access_ways(load_json(arguments.access, MAXIMUM_ACCESS_BYTES))
    require_regular_file(arguments.analysis, MAXIMUM_COG_BYTES)
    with rasterio.open(arguments.analysis) as dataset, ExitStack() as temporary_arrays:
        if (dataset.driver != "GTiff" or dataset.count != 1 or dataset.crs is None or
                dataset.crs.to_epsg() not in ({3763, 5014, 5015, 5016} if national else {3763}) or dataset.nodata is None):
            raise ValueError("analysis input is not a reviewed one-band metric DTM")
        projected_aoi = geometries if tuning_window is not None else [transform_geom("EPSG:4326", dataset.crs, geometry, precision=-1) for geometry in geometries]
        all_coordinates = []
        def collect(value: Any) -> None:
            if isinstance(value, (list, tuple)) and len(value) >= 2 and all(isinstance(item, (int, float)) for item in value[:2]):
                all_coordinates.append((float(value[0]), float(value[1])))
            elif isinstance(value, (list, tuple)):
                for item in value:
                    collect(item)
        for geometry in projected_aoi:
            collect(geometry["coordinates"])
        west = min(point[0] for point in all_coordinates)
        east = max(point[0] for point in all_coordinates)
        south = min(point[1] for point in all_coordinates)
        north = max(point[1] for point in all_coordinates)
        if tuning_window is not None and (east - west > 600.000001 or north - south > 600.000001):
            raise ValueError("tuning context exceeds its 600 metre bound")
        raw = from_bounds(west, south, east, north, dataset.transform).round_offsets().round_lengths()
        raw = raw.intersection(Window(0, 0, dataset.width, dataset.height))
        if national:
            raw = Window(0, 0, dataset.width, dataset.height)
        source_resolution = (abs(dataset.transform.a) + abs(dataset.transform.e)) / 2
        factor = max(1, round(configuration["analysisResolutionMetres"] / source_resolution))
        output_height = max(1, math.ceil(raw.height / factor))
        output_width = max(1, math.ceil(raw.width / factor))
        if output_height * output_width > (1_000_000 if tuning_window is not None else MAXIMUM_ANALYSIS_CELLS):
            raise ValueError("detector Area exceeds the bounded analysis grid")
        if output_width > MAXIMUM_ANALYSIS_TILE_CELLS:
            raise ValueError("detector analysis row exceeds the in-memory tile bound")

        def temporary_memmap(dtype: Any) -> Any:
            stream = temporary_arrays.enter_context(TemporaryFile(
                mode="w+b", dir=os.path.dirname(arguments.output),
            ))
            stream.truncate(output_height * output_width * np.dtype(dtype).itemsize)
            return np.memmap(stream, dtype=dtype, mode="r+", shape=(output_height, output_width))

        elevations = temporary_memmap(np.float32)
        valid = temporary_memmap(np.bool_)
        slope = temporary_memmap(np.float32)
        curvature = temporary_memmap(np.float32)
        face_mask = temporary_memmap(np.bool_)
        west, south, east, north = window_bounds(raw, dataset.transform)
        analysis_transform = rasterio.transform.from_bounds(west, south, east, north, output_width, output_height)
        def world_cell(row: int, column: int) -> tuple[int, int]:
            x, y = xy(analysis_transform, row, column, offset="center")
            return (math.floor(x / 2), math.floor(y / 2))
        def face_block(row: int, column: int) -> tuple[int, int]:
            x, y = world_cell(row, column)
            return (x // 32, y // 32)
        if national and (abs(analysis_transform.a - 2) > 1e-8 or abs(analysis_transform.e + 2) > 1e-8 or
                abs(west / 2 - round(west / 2)) > 1e-8 or abs(north / 2 - round(north / 2)) > 1e-8):
            raise ValueError("national analysis must use the world-aligned 2 metre grid")
        tile_rows = max(1, MAXIMUM_ANALYSIS_TILE_CELLS // output_width)
        source_rows_per_output_row = raw.height / output_height
        for row_start in range(0, output_height, tile_rows):
            row_end = min(output_height, row_start + tile_rows)
            rows = row_end - row_start
            source_window = Window(
                raw.col_off,
                raw.row_off + row_start * source_rows_per_output_row,
                raw.width,
                rows * source_rows_per_output_row,
            )
            masked = dataset.read(
                1,
                window=source_window,
                out_shape=(rows, output_width),
                resampling=Resampling.average,
                masked=True,
            )
            tile_elevations = np.asarray(masked.filled(np.nan), dtype=np.float32)
            tile_transform = window_transform(
                Window(0, row_start, output_width, rows), analysis_transform,
            )
            inside = geometry_mask(
                projected_aoi,
                out_shape=tile_elevations.shape,
                transform=tile_transform,
                invert=True,
                all_touched=False,
            )
            elevations[row_start:row_end, :] = tile_elevations
            valid[row_start:row_end, :] = np.isfinite(tile_elevations) & inside
        valid_count = int(np.count_nonzero(valid))
        if valid_count < 16:
            return {"resolutionMetres": configuration["analysisResolutionMetres"], "proposals": []}
        valid_elevations = np.asarray(elevations[valid], dtype=np.float32)
        fill_value = 0.0 if national else float(np.median(valid_elevations))
        del valid_elevations
        resolution = (abs(analysis_transform.a) + abs(analysis_transform.e)) / 2

        # A one-cell halo makes the tiled gradient and curvature calculations
        # identical to their global-grid definitions at every retained row.
        for row_start in range(0, output_height, tile_rows):
            row_end = min(output_height, row_start + tile_rows)
            halo_start = max(0, row_start - 1)
            halo_end = min(output_height, row_end + 1)
            local_valid = np.asarray(valid[halo_start:halo_end, :])
            local_elevations = np.asarray(elevations[halo_start:halo_end, :])
            filled = np.where(local_valid, local_elevations, fill_value).astype(np.float32)
            gradient_y, gradient_x = np.gradient(filled, resolution)
            local_slope = np.degrees(np.arctan(np.hypot(gradient_x, gradient_y))).astype(np.float32)
            padded = np.pad(filled, 1, mode="edge")
            local_curvature = ((
                padded[:-2, 1:-1] + padded[2:, 1:-1] + padded[1:-1, :-2] +
                padded[1:-1, 2:] - 4 * filled
            ) / (resolution * resolution)).astype(np.float32)
            retained_start = row_start - halo_start
            retained_end = retained_start + row_end - row_start
            slope[row_start:row_end, :] = local_slope[retained_start:retained_end, :]
            curvature[row_start:row_end, :] = local_curvature[retained_start:retained_end, :]

        source = configuration["sourceFace"]
        face_count = 0
        for row_start in range(0, output_height, tile_rows):
            row_end = min(output_height, row_start + tile_rows)
            halo_start = max(0, row_start - 1)
            halo_end = min(output_height, row_end + 1)
            local_valid = np.asarray(valid[halo_start:halo_end, :])
            padded_valid = np.pad(local_valid, 1, mode="constant", constant_values=False)
            retained_start = row_start - halo_start
            rows = row_end - row_start
            core_valid = local_valid[retained_start:retained_start + rows, :].copy()
            for delta_row, delta_column in D8:
                core_valid &= padded_valid[
                    1 + retained_start + delta_row:1 + retained_start + rows + delta_row,
                    1 + delta_column:1 + output_width + delta_column,
                ]
            local_face_mask = core_valid & (
                slope[row_start:row_end, :] >= source["minimumSlopeDegrees"]
            ) & (
                np.abs(curvature[row_start:row_end, :]) >=
                source["minimumAbsoluteCurvaturePerMetre"]
            )
            face_mask[row_start:row_end, :] = local_face_mask
            face_count += int(np.count_nonzero(local_face_mask))
        if face_count > MAXIMUM_FACE_CELLS:
            raise ValueError("source-face mask exceeds its deterministic component bound")
        # GRID_V2 bounds component statistics and seed selection to stable 64 m
        # world blocks. This removes whole-cliff dependencies across job edges.
        # V1 remains unchanged for historical runs and tuning receipts.
        components = connected_components(face_mask, face_block if national else None)
        proposals: list[Proposal] = []
        radius_cells = max(1, int(math.ceil(configuration["landing"]["patchRadiusMetres"] / resolution)))
        corridor_cells = max(0, int(math.floor(configuration["descent"]["corridorHalfWidthMetres"] / resolution)))
        corridor_offsets = sorted(
            (row_delta, column_delta)
            for row_delta in range(-corridor_cells, corridor_cells + 1)
            for column_delta in range(-corridor_cells, corridor_cells + 1)
            if row_delta * row_delta + column_delta * column_delta <= corridor_cells * corridor_cells
        )

        def corridor(center: tuple[int, int]) -> list[tuple[int, int]]:
            center_row, center_column = center
            return [
                (center_row + row_delta, center_column + column_delta)
                for row_delta, column_delta in corridor_offsets
                if 0 <= center_row + row_delta < elevations.shape[0]
                and 0 <= center_column + column_delta < elevations.shape[1]
            ] or [(center_row, center_column)]

        @lru_cache(maxsize=250_000)
        def metrics(candidate_row: int, candidate_column: int) -> tuple[float, float, float, float] | None:
            if not bool(valid[candidate_row, candidate_column]):
                return None
            return landing_metrics(
                elevations,
                slope,
                valid,
                candidate_row,
                candidate_column,
                radius_cells,
                configuration,
                qualifying_cell,
            )

        @lru_cache(maxsize=500_000)
        def qualifying_cell(candidate_row: int, candidate_column: int) -> bool:
            if (not bool(valid[candidate_row, candidate_column]) or
                    float(slope[candidate_row, candidate_column]) >
                    configuration["landing"]["maximumMeanSlopeDegrees"]):
                return False
            local = _window_values(elevations, valid, candidate_row, candidate_column, 1)
            return (
                len(local) >= 4 and
                float(np.std(local)) >= configuration["landing"]["minimumRoughnessMetres"] and
                max(local) - min(local) >= configuration["landing"]["minimumLocalReliefMetres"]
            )

        @lru_cache(maxsize=100_000)
        def channels(candidate_row: int, candidate_column: int) -> dict[str, list[float]] | None:
            return terrain_channels(
                elevations, slope, curvature, valid, candidate_row, candidate_column,
            )

        ways_by_cell: dict[tuple[int, int], dict[str, Any] | None] = {}
        for component_index, component in enumerate(components):
            area = len(component) * resolution * resolution
            if area < source["minimumConnectedAreaSquareMetres"]:
                continue
            maximum_slope = max(float(slope[row, column]) for row, column in component)
            maximum_curvature = max(abs(float(curvature[row, column])) for row, column in component)
            component_id = ("face-" + canonical_sha256(sorted(world_cell(*cell) for cell in component))
                            if national else f"component-{component_index:08d}")
            members = set(component)
            for seed in component_seeds(component, elevations, valid, resolution, source["seedSpacingMetres"]):
                trace = d8_trace(elevations, valid, seed, resolution, configuration["descent"]["maximumTraceMetres"])
                if len(trace) < 2:
                    continue
                landing_result = first_qualifying_landing(
                    trace, elevations, members, resolution, configuration, corridor, metrics,
                )
                if landing_result is None:
                    continue
                terrain = channels(landing_result.row, landing_result.column)
                if terrain is None:
                    continue
                projected_x, projected_y = xy(analysis_transform, landing_result.row, landing_result.column, offset="center")
                landing_cell = (landing_result.row, landing_result.column)
                if landing_cell not in ways_by_cell:
                    ways_by_cell[landing_cell] = nearest_way(
                        float(projected_x), float(projected_y), access_segments,
                    )
                way = ways_by_cell[landing_cell]
                proximity = access_score(way["distanceMetres"] if way else None, configuration["access"])
                if proximity < 0:
                    continue
                drop = float(elevations[seed]) - float(elevations[landing_result.row, landing_result.column])
                components_score, weighted, reasons = score_components(
                    maximum_slope, maximum_curvature, drop, landing_result, proximity, configuration,
                )
                if weighted < configuration["acceptanceScore"]:
                    continue
                if (tuning_window is not None or national) and len(proposals) >= 50_000:
                    raise ValueError("context exceeds its raw candidate capacity")
                proposals.append(Proposal(
                    landing_result.row, landing_result.column, component_id, component, seed, trace[:landing_result.trace_step + 1],
                    landing_result, maximum_slope, maximum_curvature, components_score, weighted,
                    terrain, way, reasons,
                ))
        if tuning_window is not None:
            # The tuner merges all contexts before NMS and candidate limiting.
            # Relative raster keys cannot identify predictions across windows.
            return {"proposals": [{"point": list(xy(analysis_transform, proposal.row, proposal.column, offset="center")),
                    "seed": list(xy(analysis_transform, *proposal.seed, offset="center")), "weight": proposal.weighted_score}
                    for proposal in proposals]}
        if national:
            selected = bounded_local_nms(proposals, configuration["minimumCandidateSeparationMetres"], resolution)
            selected = [p for p in selected if national_core[0] <= xy(analysis_transform, p.row, p.column)[0] < national_core[2]
                        and national_core[1] <= xy(analysis_transform, p.row, p.column)[1] < national_core[3]]
            if len(selected) > configuration["maximumCandidates"]:
                raise ValueError("national cell exceeds candidate capacity; no partial cell is published")
        else:
            selected = deterministic_nms(proposals, configuration["minimumCandidateSeparationMetres"],
                                         resolution, configuration["maximumCandidates"])
        if not selected:
            return {"resolutionMetres": round(resolution, 8), "proposals": []}
        projected = [xy(analysis_transform, proposal.row, proposal.column, offset="center") for proposal in selected]
        seeds = [xy(analysis_transform, proposal.seed[0], proposal.seed[1], offset="center") for proposal in selected]
        longitudes, latitudes = transform(dataset.crs, "EPSG:4326", [point[0] for point in projected], [point[1] for point in projected])
        seed_longitudes, seed_latitudes = transform(dataset.crs, "EPSG:4326", [point[0] for point in seeds], [point[1] for point in seeds])
        output = []
        for index, proposal in enumerate(selected):
            half = max(2.0, resolution * 2)
            x, y = projected[index]
            corner_x = [x - half, x + half, x + half, x - half, x - half]
            corner_y = [y - half, y - half, y + half, y + half, y - half]
            footprint_x, footprint_y = transform(dataset.crs, "EPSG:4326", corner_x, corner_y)
            trace_cells = [list(world_cell(row,column)) if national else [row, column] for row, column in proposal.trace]
            component_cells = [list(world_cell(row,column)) if national else [row, column] for row, column in proposal.component_cells]
            landing_cells = [[proposal.landing.row + row_delta, proposal.landing.column + column_delta]
                             for row_delta in range(-radius_cells, radius_cells + 1)
                             for column_delta in range(-radius_cells, radius_cells + 1)
                             if row_delta * row_delta + column_delta * column_delta <= radius_cells * radius_cells]
            if national:
                landing_cells = [list(world_cell(*cell)) for cell in landing_cells]
            output.append({
                "stableGridKey": (f"EPSG:{dataset.crs.to_epsg()}:{world_cell(proposal.row,proposal.column)[0]}:{world_cell(proposal.row,proposal.column)[1]}:{world_cell(*proposal.seed)[0]}:{world_cell(*proposal.seed)[1]}"
                                  if national else f"{proposal.row}:{proposal.column}:{proposal.component_id}:{proposal.seed[0]}:{proposal.seed[1]}"),
                "location": {"type": "Point", "coordinates": [round(longitudes[index], 8), round(latitudes[index], 8)]},
                "footprint": {"type": "Polygon", "coordinates": [[[round(lon, 8), round(lat, 8)]
                    for lon, lat in zip(footprint_x, footprint_y, strict=True)]]},
                "componentScores": proposal.component_scores,
                "weightedScore": proposal.weighted_score,
                "sourceCliff": {
                    "componentId": proposal.component_id,
                    "areaSquareMetres": round(len(proposal.component_cells) * resolution * resolution, 6),
                    "maximumSlopeDegrees": round(proposal.maximum_slope, 6),
                    "maximumAbsoluteCurvaturePerMetre": round(proposal.maximum_curvature, 6),
                    "seedLocation": {"type": "Point", "coordinates": [round(seed_longitudes[index], 8), round(seed_latitudes[index], 8)]},
                    "cellsSha256": canonical_sha256(component_cells),
                },
                "descent": {
                    "lengthMetres": round(trace_length(proposal.trace, resolution), 6),
                    "verticalDropMetres": round(float(elevations[proposal.seed]) - float(elevations[proposal.row, proposal.column]), 6),
                    "stepCount": len(proposal.trace),
                },
                "landing": {
                    "firstQualifyingStep": proposal.landing.trace_step,
                    "meanSlopeDegrees": round(proposal.landing.mean_slope, 6),
                    "roughnessMetres": round(proposal.landing.roughness, 6),
                    "localReliefMetres": round(proposal.landing.relief, 6),
                    "qualifyingFraction": round(proposal.landing.qualifying_fraction, 8),
                    "patchCellsSha256": canonical_sha256(landing_cells),
                },
                "terrainChannels": proposal.terrain_channels,
                "nearestWay": proposal.nearest_way,
                "reasonCodes": list(proposal.reason_codes),
                "traceSha256": canonical_sha256(trace_cells),
            })
            if national:
                output[-1]["metricLocation"] = [float(x), float(y)]
        return {"resolutionMetres": round(resolution, 8), "proposals": output}


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--analysis", required=True, type=absolute_path)
    parser.add_argument("--aoi", required=True, type=absolute_path)
    parser.add_argument("--access", required=True, type=absolute_path)
    parser.add_argument("--configuration", required=True, type=absolute_path)
    parser.add_argument("--output", required=True, type=absolute_path)
    parser.add_argument("--national-core", nargs=4, type=float)
    return parser.parse_args()


def main() -> None:
    arguments = parse_arguments()
    if os.path.exists(arguments.output):
        raise ValueError("cliff-to-apron output already exists")
    configuration = validate_configuration(load_json(arguments.configuration, MAXIMUM_CONFIGURATION_BYTES))
    generated = build_runtime_candidates(arguments, configuration)
    document = {
        "schemaVersion": 1,
        "contract": "topomare.rockdev.cliff-toe-candidates.v1",
        "algorithm": "CLIFF_TOE_APRON_GRID_V2" if arguments.national_core else "CLIFF_TOE_APRON_V1",
        **generated,
    }
    encoded = (json.dumps(document, ensure_ascii=True, separators=(",", ":")) + "\n").encode("utf-8")
    if len(encoded) > MAXIMUM_OUTPUT_BYTES:
        raise ValueError("cliff-to-apron output exceeds its byte bound")
    descriptor = os.open(arguments.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        remaining = memoryview(encoded)
        while remaining:
            written = os.write(descriptor, remaining)
            if written < 1:
                raise OSError("cliff-to-apron output write made no progress")
            remaining = remaining[written:]
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    print(json.dumps({
        "algorithm": document["algorithm"],
        "candidateCount": len(document["proposals"]),
        "outputSha256": hashlib.sha256(encoded).hexdigest(),
    }, separators=(",", ":")))


if __name__ == "__main__":
    main()
