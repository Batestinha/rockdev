#!/usr/bin/env python3
"""Generate bounded, deterministic terrain patches from a Rockdev LiDAR analysis COG."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import stat
from dataclasses import dataclass
from typing import Any

import numpy as np
import rasterio
from affine import Affine
from rasterio.enums import Resampling
from rasterio.features import geometry_mask
from rasterio.transform import from_bounds, xy
from rasterio.warp import transform, transform_geom
from rasterio.windows import Window, bounds as window_bounds


GENERATOR_VERSION = "rockdev-terrain-patches-v1"
INPUT_SIZE = 16
MAXIMUM_COG_BYTES = 64 * 1_073_741_824
MAXIMUM_AOI_BYTES = 32 * 1_048_576
MAXIMUM_CANDIDATES = 10_000
BLOCK_SIZE = 512
HALO = 4


@dataclass(frozen=True)
class Proposal:
    row: int
    column: int
    score: float
    kind: str


def absolute_path(value: str) -> str:
    if not os.path.isabs(value) or os.path.normpath(value) != value or value == "/":
        raise ValueError("terrain candidate paths must be absolute and normalized")
    return value


def require_regular_file(path: str, maximum_bytes: int) -> None:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        metadata = os.fstat(descriptor)
        if (
            not stat.S_ISREG(metadata.st_mode)
            or metadata.st_size < 2
            or metadata.st_size > maximum_bytes
        ):
            raise ValueError("terrain candidate input is not one bounded regular file")
    finally:
        os.close(descriptor)


def iso_datetime(value: str) -> str:
    if not value.endswith("Z"):
        raise ValueError("generated-at must be one UTC ISO timestamp")
    parsed = dt.datetime.fromisoformat(value[:-1] + "+00:00")
    if parsed.tzinfo != dt.timezone.utc or parsed.isoformat(timespec="milliseconds").replace(
        "+00:00", "Z"
    ) != value:
        raise ValueError("generated-at must use canonical millisecond UTC form")
    return value


def probability(value: str) -> float:
    result = float(value)
    if not math.isfinite(result) or result < 0 or result > 1:
        raise ValueError("detector thresholds must be finite probabilities")
    return result


def load_aoi(path: str, destination_crs: Any) -> list[dict[str, Any]]:
    require_regular_file(path, MAXIMUM_AOI_BYTES)
    with open(path, "r", encoding="utf-8") as stream:
        document = json.load(stream)
    if not isinstance(document, dict):
        raise ValueError("terrain candidate AOI must be GeoJSON")
    if document.get("type") == "FeatureCollection":
        features = document.get("features")
        if not isinstance(features, list) or not 1 <= len(features) <= 10_000:
            raise ValueError("terrain candidate AOI has an invalid feature count")
        geometries = [feature.get("geometry") for feature in features if isinstance(feature, dict)]
    elif document.get("type") == "Feature":
        geometries = [document.get("geometry")]
    else:
        geometries = [document]
    if not geometries or any(
        not isinstance(geometry, dict)
        or geometry.get("type") not in {"Polygon", "MultiPolygon"}
        for geometry in geometries
    ):
        raise ValueError("terrain candidate AOI must contain only polygon geometry")
    return [
        transform_geom("EPSG:4326", destination_crs, geometry, precision=-1)
        for geometry in geometries
    ]


def box_mean_and_std(values: np.ndarray, valid: np.ndarray, radius: int) -> tuple[np.ndarray, np.ndarray]:
    height, width = values.shape
    padded_values = np.pad(np.where(valid, values, 0), radius, mode="constant")
    padded_valid = np.pad(valid.astype(np.float32), radius, mode="constant")
    total = np.zeros((height, width), dtype=np.float32)
    total_squared = np.zeros((height, width), dtype=np.float32)
    count = np.zeros((height, width), dtype=np.float32)
    size = radius * 2 + 1
    for row in range(size):
        row_slice = slice(row, row + height)
        for column in range(size):
            column_slice = slice(column, column + width)
            sample = padded_values[row_slice, column_slice]
            included = padded_valid[row_slice, column_slice]
            total += sample
            total_squared += sample * sample
            count += included
    safe_count = np.maximum(count, 1)
    mean = total / safe_count
    variance = np.maximum(0, total_squared / safe_count - mean * mean)
    return mean, np.sqrt(variance, dtype=np.float32)


def terrain_channels(
    elevations: np.ndarray,
    valid: np.ndarray,
    resolution_metres: float,
) -> tuple[dict[str, np.ndarray], np.ndarray]:
    local_mean, roughness_metres = box_mean_and_std(elevations, valid, 1)
    broad_mean, _unused = box_mean_and_std(elevations, valid, 2)
    filled = np.where(valid, elevations, local_mean).astype(np.float32, copy=False)
    gradient_y, gradient_x = np.gradient(filled, resolution_metres)
    slope_degrees = np.degrees(np.arctan(np.hypot(gradient_x, gradient_y)))
    local_relief_metres = np.abs(filled - broad_mean)
    padded = np.pad(filled, 1, mode="edge")
    curvature = (
        padded[:-2, 1:-1]
        + padded[2:, 1:-1]
        + padded[1:-1, :-2]
        + padded[1:-1, 2:]
        - 4 * filled
    ) / (resolution_metres * resolution_metres)
    channels = {
        "slope": np.clip(slope_degrees / 60, 0, 1).astype(np.float32),
        "roughness": np.clip(roughness_metres / 1.5, 0, 1).astype(np.float32),
        "localRelief": np.clip(local_relief_metres / 2, 0, 1).astype(np.float32),
        "curvature": np.clip(curvature / 2, -1, 1).astype(np.float32),
    }
    score = (
        channels["slope"] * 0.25
        + channels["roughness"] * 0.30
        + channels["localRelief"] * 0.30
        + np.abs(channels["curvature"]) * 0.15
    )
    score[~valid] = -1
    return channels, score


def classify(channels: dict[str, np.ndarray], row: int, column: int) -> str:
    slope = float(channels["slope"][row, column])
    roughness = float(channels["roughness"][row, column])
    relief = float(channels["localRelief"][row, column])
    curvature = abs(float(channels["curvature"][row, column]))
    if relief >= 0.35 and roughness >= 0.2:
        return "BOULDER_CLUSTER"
    if slope >= 0.55 and curvature >= 0.2:
        return "CLIFF_OUTCROP"
    return "TALUS"


def analysis_window(
    dataset: rasterio.io.DatasetReader,
    factor: int,
    left: int,
    top: int,
    width: int,
    height: int,
) -> tuple[np.ndarray, Affine]:
    raw_window = Window(
        left * factor,
        top * factor,
        min(width * factor, dataset.width - left * factor),
        min(height * factor, dataset.height - top * factor),
    )
    data = dataset.read(
        1,
        window=raw_window,
        out_shape=(height, width),
        resampling=Resampling.average,
        masked=True,
    )
    west, south, east, north = window_bounds(raw_window, dataset.transform)
    return np.asarray(data.filled(np.nan), dtype=np.float32), from_bounds(
        west, south, east, north, width, height
    )


def scan_proposals(
    dataset: rasterio.io.DatasetReader,
    aoi: list[dict[str, Any]],
    factor: int,
    resolution_metres: float,
    proposal_threshold: float,
) -> list[Proposal]:
    analysis_width = math.ceil(dataset.width / factor)
    analysis_height = math.ceil(dataset.height / factor)
    proposals: list[Proposal] = []
    for top in range(0, analysis_height, BLOCK_SIZE):
        core_height = min(BLOCK_SIZE, analysis_height - top)
        for left in range(0, analysis_width, BLOCK_SIZE):
            core_width = min(BLOCK_SIZE, analysis_width - left)
            extended_left = max(0, left - HALO)
            extended_top = max(0, top - HALO)
            extended_right = min(analysis_width, left + core_width + HALO)
            extended_bottom = min(analysis_height, top + core_height + HALO)
            elevations, block_transform = analysis_window(
                dataset,
                factor,
                extended_left,
                extended_top,
                extended_right - extended_left,
                extended_bottom - extended_top,
            )
            inside = geometry_mask(
                aoi,
                out_shape=elevations.shape,
                transform=block_transform,
                invert=True,
                all_touched=False,
            )
            valid = np.isfinite(elevations) & inside
            if np.count_nonzero(valid) < INPUT_SIZE * INPUT_SIZE:
                continue
            channels, score = terrain_channels(elevations, valid, resolution_metres)
            row_offset = top - extended_top
            column_offset = left - extended_left
            core = score[
                row_offset : row_offset + core_height,
                column_offset : column_offset + core_width,
            ]
            eligible = np.flatnonzero(core >= proposal_threshold)
            if eligible.size == 0:
                continue
            per_block = min(128, eligible.size)
            if eligible.size > per_block:
                eligible = eligible[np.argpartition(core.flat[eligible], -per_block)[-per_block:]]
            for index in eligible:
                local_row, local_column = np.unravel_index(int(index), core.shape)
                channel_row = row_offset + local_row
                channel_column = column_offset + local_column
                proposals.append(Proposal(
                    row=top + local_row,
                    column=left + local_column,
                    score=float(core[local_row, local_column]),
                    kind=classify(channels, channel_row, channel_column),
                ))
    return proposals


def suppress_nearby(
    proposals: list[Proposal],
    resolution_metres: float,
    minimum_separation_metres: float,
    maximum_candidates: int,
) -> list[Proposal]:
    separation_pixels = max(1, int(math.ceil(minimum_separation_metres / resolution_metres)))
    cells: dict[tuple[int, int], list[Proposal]] = {}
    selected: list[Proposal] = []
    for proposal in sorted(proposals, key=lambda item: (-item.score, item.row, item.column)):
        cell = (proposal.row // separation_pixels, proposal.column // separation_pixels)
        duplicate = False
        for row_delta in (-1, 0, 1):
            for column_delta in (-1, 0, 1):
                for existing in cells.get((cell[0] + row_delta, cell[1] + column_delta), []):
                    if math.hypot(
                        proposal.row - existing.row, proposal.column - existing.column
                    ) < separation_pixels:
                        duplicate = True
                        break
                if duplicate:
                    break
            if duplicate:
                break
        if duplicate:
            continue
        selected.append(proposal)
        cells.setdefault(cell, []).append(proposal)
        if len(selected) >= maximum_candidates:
            break
    return sorted(selected, key=lambda item: (item.row, item.column))


def rounded_channel(values: np.ndarray) -> list[float]:
    return [round(float(value), 6) for value in values.reshape(-1)]


def build_candidates(
    dataset: rasterio.io.DatasetReader,
    proposals: list[Proposal],
    factor: int,
    resolution_metres: float,
) -> list[dict[str, Any]]:
    analysis_transform = dataset.transform * Affine.scale(factor, factor)
    patch_records: list[tuple[Proposal, dict[str, list[float]], float, float]] = []
    for proposal in proposals:
        left = proposal.column - INPUT_SIZE // 2
        top = proposal.row - INPUT_SIZE // 2
        if left < 0 or top < 0:
            continue
        if left + INPUT_SIZE > math.ceil(dataset.width / factor) or top + INPUT_SIZE > math.ceil(
            dataset.height / factor
        ):
            continue
        elevations, _patch_transform = analysis_window(
            dataset, factor, left, top, INPUT_SIZE, INPUT_SIZE
        )
        valid = np.isfinite(elevations)
        if not bool(np.all(valid)):
            continue
        channels, _score = terrain_channels(elevations, valid, resolution_metres)
        projected_x, projected_y = xy(
            analysis_transform, proposal.row, proposal.column, offset="center"
        )
        patch_records.append((
            proposal,
            {name: rounded_channel(values) for name, values in channels.items()},
            float(projected_x),
            float(projected_y),
        ))
    if not patch_records:
        return []
    longitudes, latitudes = transform(
        dataset.crs,
        "EPSG:4326",
        [record[2] for record in patch_records],
        [record[3] for record in patch_records],
    )
    half_footprint = max(2.0, resolution_metres * 2)
    candidates: list[dict[str, Any]] = []
    for index, (proposal, channels, projected_x, projected_y) in enumerate(patch_records):
        corners_x = [
            projected_x - half_footprint,
            projected_x + half_footprint,
            projected_x + half_footprint,
            projected_x - half_footprint,
            projected_x - half_footprint,
        ]
        corners_y = [
            projected_y - half_footprint,
            projected_y - half_footprint,
            projected_y + half_footprint,
            projected_y + half_footprint,
            projected_y - half_footprint,
        ]
        footprint_longitudes, footprint_latitudes = transform(
            dataset.crs, "EPSG:4326", corners_x, corners_y
        )
        candidates.append({
            "location": {
                "type": "Point",
                "coordinates": [round(longitudes[index], 8), round(latitudes[index], 8)],
            },
            "footprint": {
                "type": "Polygon",
                "coordinates": [[
                    [round(longitude, 8), round(latitude, 8)]
                    for longitude, latitude in zip(
                        footprint_longitudes, footprint_latitudes, strict=True
                    )
                ]],
            },
            "candidateKind": proposal.kind,
            "channels": channels,
        })
    return candidates


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--analysis", required=True, type=absolute_path)
    parser.add_argument("--aoi", required=True, type=absolute_path)
    parser.add_argument("--output", required=True, type=absolute_path)
    parser.add_argument("--generated-at", required=True, type=iso_datetime)
    parser.add_argument("--mode", required=True, choices=("SHADOW", "AUTO_CREATE"))
    parser.add_argument("--heuristic-threshold", required=True, type=probability)
    parser.add_argument("--model-threshold", required=True, type=probability)
    parser.add_argument("--ensemble-threshold", required=True, type=probability)
    parser.add_argument("--proposal-threshold", type=probability, default=0.35)
    parser.add_argument("--analysis-resolution-metres", type=float, default=2.0)
    parser.add_argument("--minimum-separation-metres", type=float, default=12.0)
    parser.add_argument("--maximum-candidates", type=int, default=5_000)
    arguments = parser.parse_args()
    if (
        not math.isfinite(arguments.analysis_resolution_metres)
        or arguments.analysis_resolution_metres < 1
        or arguments.analysis_resolution_metres > 8
        or not math.isfinite(arguments.minimum_separation_metres)
        or arguments.minimum_separation_metres < 4
        or arguments.minimum_separation_metres > 100
        or arguments.maximum_candidates < 1
        or arguments.maximum_candidates > MAXIMUM_CANDIDATES
    ):
        parser.error("terrain scan bounds are invalid")
    return arguments


def main() -> None:
    arguments = parse_arguments()
    require_regular_file(arguments.analysis, MAXIMUM_COG_BYTES)
    if os.path.exists(arguments.output):
        raise ValueError("terrain candidate output already exists")
    with rasterio.open(arguments.analysis) as dataset:
        if (
            dataset.driver != "GTiff"
            or dataset.count != 1
            or dataset.crs is None
            or dataset.crs.to_epsg() != 3763
            or dataset.width < INPUT_SIZE
            or dataset.height < INPUT_SIZE
            or dataset.width * dataset.height > 20_000_000_000
            or dataset.nodata is None
        ):
            raise ValueError("analysis input is not the reviewed one-band EPSG:3763 DTM")
        source_resolution = (abs(dataset.transform.a) + abs(dataset.transform.e)) / 2
        if source_resolution < 0.1 or source_resolution > 2:
            raise ValueError("analysis DTM resolution is outside the reviewed range")
        factor = max(1, round(arguments.analysis_resolution_metres / source_resolution))
        resolution_metres = source_resolution * factor
        aoi = load_aoi(arguments.aoi, dataset.crs)
        proposals = scan_proposals(
            dataset,
            aoi,
            factor,
            resolution_metres,
            arguments.proposal_threshold,
        )
        selected = suppress_nearby(
            proposals,
            resolution_metres,
            arguments.minimum_separation_metres,
            arguments.maximum_candidates,
        )
        candidates = build_candidates(dataset, selected, factor, resolution_metres)
    document = {
        "schemaVersion": 1,
        "contract": "topomare.rockdev.terrain-candidates.v1",
        "mode": arguments.mode,
        "generatedAt": arguments.generated_at,
        "thresholds": {
            "heuristic": arguments.heuristic_threshold,
            "model": arguments.model_threshold,
            "ensemble": arguments.ensemble_threshold,
        },
        "candidates": candidates,
    }
    encoded = (json.dumps(document, ensure_ascii=True, separators=(",", ":")) + "\n").encode()
    if len(encoded) > 256 * 1_048_576:
        raise ValueError("terrain candidate output exceeds its byte bound")
    descriptor = os.open(
        arguments.output,
        os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
        0o600,
    )
    try:
        remaining = memoryview(encoded)
        while remaining:
            written = os.write(descriptor, remaining)
            if written < 1:
                raise OSError("terrain candidate output write made no progress")
            remaining = remaining[written:]
        os.fsync(descriptor)
    finally:
        os.close(descriptor)
    print(
        json.dumps({
            "generatorVersion": GENERATOR_VERSION,
            "proposals": len(proposals),
            "selected": len(candidates),
            "analysisResolutionMetres": resolution_metres,
        }, separators=(",", ":"))
    )


if __name__ == "__main__":
    main()
