from __future__ import annotations

import argparse
import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

try:
    import numpy as np
    import rasterio
    from rasterio.transform import from_origin
    from rasterio.warp import transform
except ModuleNotFoundError:
    np = None
    rasterio = None
    from_origin = None
    transform = None


MODULE_PATH = Path(__file__).resolve().parents[1] / "generate-cliff-toe-candidates.py"
SPEC = importlib.util.spec_from_file_location("rockdev_cliff_toe", MODULE_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("could not load cliff-to-apron generator")
GENERATOR = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = GENERATOR
SPEC.loader.exec_module(GENERATOR)
TUNING_SPEC = importlib.util.spec_from_file_location("rockdev_tuning_terrain", MODULE_PATH.with_name("detector-tuning-terrain.py"))
if TUNING_SPEC is None or TUNING_SPEC.loader is None:
    raise RuntimeError("could not load tuning terrain reader")
TUNING = importlib.util.module_from_spec(TUNING_SPEC)
TUNING_SPEC.loader.exec_module(TUNING)


def configuration() -> dict:
    return {
        "descent": {"minimumTraceMetres": 1, "minimumVerticalDropMetres": 1},
        "landing": {
            "maximumMeanSlopeDegrees": 18,
            "minimumRoughnessMetres": 0.3,
            "minimumLocalReliefMetres": 0.7,
            "minimumQualifyingFraction": 0.5,
        },
    }


class CliffToeCoreTests(unittest.TestCase):
    def test_d8_uses_steepest_descent_and_deterministic_ties(self) -> None:
        elevation = [[10.0, 8.0, 8.0], [9.0, 7.0, 7.0], [9.0, 7.0, 6.0]]
        valid = [[True] * 3 for _ in range(3)]
        trace = GENERATOR.d8_trace(elevation, valid, (0, 0), 2.0, 20.0)
        self.assertEqual(trace[:3], ((0, 0), (1, 1), (2, 2)))

    def test_d8_compares_gradient_and_honours_diagonal_distance(self) -> None:
        elevation = [[8.0, 20.0, 20.0], [8.5, 10.0, 20.0], [20.0, 20.0, 20.0]]
        valid = [[True] * 3 for _ in range(3)]
        # The cardinal 1.5 m drop is steeper than the diagonal 2 m drop once
        # their one-cell and sqrt(2)-cell distances are respected.
        trace = GENERATOR.d8_trace(elevation, valid, (1, 1), 1.0, 2.0)
        self.assertEqual(trace[:2], ((1, 1), (1, 0)))
        self.assertLessEqual(GENERATOR.trace_length(trace, 1.0), 2.0)

    def test_d8_never_exceeds_exact_trace_distance(self) -> None:
        elevation = [[3.0, 2.0], [2.0, 1.0]]
        valid = [[True] * 2 for _ in range(2)]
        trace = GENERATOR.d8_trace(elevation, valid, (0, 0), 2.0, 2.5)
        self.assertEqual(len(trace), 2)
        self.assertLessEqual(GENERATOR.trace_length(trace, 2.0), 2.5)

    def test_flat_terrain_terminates_without_a_landing(self) -> None:
        elevation = [[5.0] * 3 for _ in range(3)]
        valid = [[True] * 3 for _ in range(3)]
        self.assertEqual(GENERATOR.d8_trace(elevation, valid, (1, 1), 2.0, 20.0), ((1, 1),))

    def test_first_apron_is_selected_and_source_face_is_never_proposed(self) -> None:
        trace = ((0, 0), (0, 1), (0, 2), (0, 3))
        elevation = [[10.0, 8.0, 6.0, 4.0]]
        metrics = {
            (0, 1): (5.0, 0.8, 1.2, 1.0),
            (0, 2): (8.0, 0.8, 1.2, 0.8),
            (0, 3): (4.0, 0.9, 1.5, 1.0),
        }
        landing = GENERATOR.first_qualifying_landing(
            trace,
            elevation,
            {(0, 0), (0, 1)},
            2.0,
            configuration(),
            lambda center: [center],
            lambda row, column: metrics.get((row, column)),
        )
        self.assertIsNotNone(landing)
        self.assertEqual((landing.row, landing.column, landing.trace_step), (0, 2, 2))

    def test_missing_landing_zone_yields_no_candidate(self) -> None:
        landing = GENERATOR.first_qualifying_landing(
            ((0, 0), (0, 1), (0, 2)),
            [[10.0, 8.0, 6.0]],
            {(0, 0)},
            2.0,
            configuration(),
            lambda center: [center],
            lambda _row, _column: (30.0, 0.1, 0.2, 0.1),
        )
        self.assertIsNone(landing)

    def test_component_seed_buckets_preserve_sorted_separation(self) -> None:
        class Matrix:
            def __init__(self, values: list[list[float | bool]]) -> None:
                self.values = values
                self.shape = (len(values), len(values[0]))

            def __getitem__(self, location: tuple[int, int]) -> float | bool:
                return self.values[location[0]][location[1]]

        elevations = Matrix([
            [10.0] * 20,
            [10.0] * 20,
            [9.0] * 20,
            [10.0] * 20,
        ])
        valid = Matrix([[True] * 20 for _ in range(4)])
        component = tuple((1, column) for column in range(1, 19))
        self.assertEqual(
            GENERATOR.component_seeds(component, elevations, valid, 1.0, 4.0),
            [(1, 1), (1, 5), (1, 9), (1, 13), (1, 17)],
        )

    def test_nms_buckets_match_the_global_distance_rule(self) -> None:
        def proposal(row: int, column: int, score: float) -> object:
            landing = GENERATOR.Landing(row, column, 1, 1.0, 1.0, 1.0, 1.0)
            return GENERATOR.Proposal(
                row,
                column,
                f"component-{row}-{column}",
                ((row, column),),
                (row, column),
                ((row, column),),
                landing,
                1.0,
                1.0,
                {},
                score,
                {},
                None,
                (),
            )

        proposals = [
            proposal(4, 4, 0.9),
            proposal(8, 8, 0.8),
            proposal(4, 9, 0.7),
            proposal(15, 4, 0.6),
            proposal(0, 0, 0.5),
        ]
        expected = []
        for candidate in sorted(
            proposals,
            key=lambda item: (-item.weighted_score, item.row, item.column,
                              item.component_id, item.seed),
        ):
            if all(
                ((candidate.row - retained.row) ** 2 +
                 (candidate.column - retained.column) ** 2) ** 0.5 >= 6
                for retained in expected
            ):
                expected.append(candidate)
        self.assertEqual(GENERATOR.deterministic_nms(proposals, 6, 1, 100), expected)

    def test_access_score_ignores_restriction_classification(self) -> None:
        access = {"fullScoreThroughMetres": 25, "zeroScoreAtMetres": 1000, "hardMaximumMetres": None}
        private = GENERATOR.classify_access({"access": "private"})
        allowed = GENERATOR.classify_access({"access": "yes"})
        self.assertEqual(private, "PRIVATE")
        self.assertEqual(allowed, "ALLOWED")
        self.assertEqual(GENERATOR.access_score(100, access), GENERATOR.access_score(100, access))

    def test_motorways_and_all_nonphysical_highways_are_excluded(self) -> None:
        features = []
        for index, highway in enumerate(sorted(GENERATOR.EXCLUDED_HIGHWAYS), 1):
            features.append({
                "type": "Feature", "id": index,
                "properties": {"way_id": str(index), "highway": highway},
                "geometry": {"type": "LineString", "coordinates": [[0, 0], [1, 1]]},
            })
        features.append({
            "type": "Feature", "id": 10,
            "properties": {"way_id": "10", "highway": "path"},
            "geometry": {"type": "LineString", "coordinates": [[0, 0], [1, 1]]},
        })
        segments = GENERATOR.parse_access_ways({"type": "FeatureCollection", "features": features})
        self.assertEqual(len(segments), 1)
        self.assertEqual(segments[0]["highwayClass"], "path")

    def test_every_other_bounded_road_class_and_normalized_access_are_retained(self) -> None:
        feature = {
            "type": "Feature",
            "properties": {
                "osmWayId": "9223372036854775807",
                "highway": "future_road_class",
                "access_class": "PRIVATE",
                "access": "yes",
            },
            "geometry": {"type": "LineString", "coordinates": [[0, 0], [1, 1]]},
        }
        segments = GENERATOR.parse_access_ways({"type": "FeatureCollection", "features": [feature]})
        self.assertEqual(len(segments), 1)
        self.assertEqual(segments[0]["wayId"], "9223372036854775807")
        self.assertEqual(segments[0]["highwayClass"], "future_road_class")
        self.assertEqual(segments[0]["access"], "PRIVATE")

    @unittest.skipUnless(rasterio is not None and np is not None, "geospatial runtime is unavailable")
    def test_disk_backed_tiles_match_a_single_numerical_tile(self) -> None:
        assert rasterio is not None and np is not None and from_origin is not None and transform is not None
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            analysis = root / "analysis.tif"
            aoi = root / "aoi.geojson"
            access = root / "access.geojson"
            raster_transform = from_origin(-90_000, -120_000, 1, 1)
            values = np.fromfunction(lambda row, column: 100 + row * 0.05 + column * 0.02,
                                     (24, 32), dtype=np.float32).astype(np.float32)
            values[5:7, 7:9] = -9999
            with rasterio.open(
                analysis,
                "w",
                driver="GTiff",
                width=values.shape[1],
                height=values.shape[0],
                count=1,
                dtype="float32",
                crs="EPSG:3763",
                transform=raster_transform,
                nodata=-9999,
            ) as dataset:
                dataset.write(values, 1)
            projected_x = [-89_999, -89_969, -89_969, -89_999, -89_999]
            projected_y = [-120_001, -120_001, -120_023, -120_023, -120_001]
            longitudes, latitudes = transform("EPSG:3763", "EPSG:4326", projected_x, projected_y)
            aoi.write_text(json.dumps({
                "type": "Polygon",
                "coordinates": [[list(point) for point in zip(longitudes, latitudes, strict=True)]],
            }), encoding="utf-8")
            access.write_text(json.dumps({"type": "FeatureCollection", "features": []}), encoding="utf-8")
            detector_configuration = {
                "algorithm": "CLIFF_TOE_APRON_V1",
                "analysisResolutionMetres": 2,
                "minimumCandidateSeparationMetres": 12,
                "maximumCandidates": 5_000,
                "sourceFace": {
                    "minimumSlopeDegrees": 33,
                    "minimumAbsoluteCurvaturePerMetre": 0.4,
                    "minimumConnectedAreaSquareMetres": 16,
                    "seedSpacingMetres": 16,
                    "slopeSaturationDegrees": 60,
                    "curvatureSaturationPerMetre": 2,
                },
                "descent": {
                    "minimumTraceMetres": 8,
                    "maximumTraceMetres": 180,
                    "minimumVerticalDropMetres": 4,
                    "corridorHalfWidthMetres": 8,
                    "dropSaturationMetres": 30,
                },
                "landing": {
                    "maximumMeanSlopeDegrees": 18,
                    "minimumRoughnessMetres": 0.3,
                    "minimumLocalReliefMetres": 0.7,
                    "patchRadiusMetres": 8,
                    "minimumQualifyingFraction": 0.5,
                    "slopeSaturationDegrees": 0,
                    "roughnessSaturationMetres": 1.5,
                    "reliefSaturationMetres": 2,
                },
                "access": {
                    "fullScoreThroughMetres": 25,
                    "zeroScoreAtMetres": 1_000,
                    "hardMaximumMetres": None,
                },
                "weights": {
                    "sourceSlope": 10,
                    "sourceCurvature": 10,
                    "verticalDrop": 15,
                    "landingGentleness": 15,
                    "landingRoughness": 20,
                    "landingRelief": 20,
                    "access": 10,
                },
                "acceptanceScore": 0.35,
                "reasonThresholds": {
                    "strongSourceFace": 0.7,
                    "strongLanding": 0.7,
                    "accessible": 0.5,
                },
            }
            arguments = argparse.Namespace(
                analysis=str(analysis),
                aoi=str(aoi),
                access=str(access),
                output=str(root / "unused-output.json"),
            )
            original_tile_cells = GENERATOR.MAXIMUM_ANALYSIS_TILE_CELLS
            try:
                GENERATOR.MAXIMUM_ANALYSIS_TILE_CELLS = 40
                tiled = GENERATOR.build_runtime_candidates(arguments, detector_configuration)
                GENERATOR.MAXIMUM_ANALYSIS_TILE_CELLS = 4_000_000
                single_tile = GENERATOR.build_runtime_candidates(arguments, detector_configuration)
            finally:
                GENERATOR.MAXIMUM_ANALYSIS_TILE_CELLS = original_tile_cells
            self.assertEqual(tiled, single_tile)
            self.assertEqual(tiled["resolutionMetres"], 2)
            # Reuse the raster to verify actual covered cells, including the
            # nodata hole, and the tuning adapter's source-clipped window path.
            from osgeo import ogr
            coverage = TUNING.index_source(str(analysis), str(aoi))
            expected = ogr.CreateGeometryFromWkt("POLYGON((-89999 -120023,-89969 -120023,-89969 -120001,-89999 -120001,-89999 -120023),(-89993 -120007,-89993 -120005,-89991 -120005,-89991 -120007,-89993 -120007))")
            self.assertLess(ogr.CreateGeometryFromJson(json.dumps(coverage)).SymDifference(expected).GetArea(), 0.0001)
            windows = root / "windows.json"
            configuration_path = root / "configuration.json"
            windows.write_text(json.dumps([coverage]), encoding="utf8")
            configuration_path.write_text(json.dumps(detector_configuration), encoding="utf8")
            evaluated = TUNING.evaluate_windows(argparse.Namespace(analysis=str(analysis), access=str(access),
                windows=str(windows), configuration=str(configuration_path), output=str(root / "tuning.json")))
            self.assertEqual(evaluated["fullWindowCandidateCount"], len(single_tile["proposals"]))
            # A real cliff and gentle apron exercise nonempty native predictions,
            # global NMS, context deduplication and publication precision.
            cliff = np.fromfunction(lambda row, column: np.where(column < 10, 100, 80) - column * 0.02,
                                    values.shape, dtype=np.float32).astype(np.float32)
            with rasterio.open(analysis, "r+") as dataset:
                dataset.write(cliff, 1)
            detector_configuration["analysisResolutionMetres"] = 1
            detector_configuration["minimumCandidateSeparationMetres"] = 4
            detector_configuration["acceptanceScore"] = 0
            detector_configuration["sourceFace"].update(minimumSlopeDegrees=15, minimumAbsoluteCurvaturePerMetre=0,
                minimumConnectedAreaSquareMetres=4, seedSpacingMetres=4)
            detector_configuration["descent"].update(minimumTraceMetres=1, minimumVerticalDropMetres=0, corridorHalfWidthMetres=2)
            detector_configuration["landing"].update(patchRadiusMetres=2, minimumRoughnessMetres=0, minimumLocalReliefMetres=0)
            configuration_path.write_text(json.dumps(detector_configuration), encoding="utf8")
            context = {"type": "Polygon", "coordinates": [[list(point) for point in zip(projected_x, projected_y, strict=True)]]}
            windows.write_text(json.dumps([context]), encoding="utf8")
            tuning_arguments = argparse.Namespace(analysis=str(analysis), access=str(access), windows=str(windows),
                configuration=str(configuration_path), output=str(root / "nonempty-tuning.json"))
            nonempty = TUNING.evaluate_windows(tuning_arguments)
            published = GENERATOR.build_runtime_candidates(arguments, detector_configuration)["proposals"]
            self.assertGreater(len(published), 0)
            expected_x, expected_y = transform("EPSG:4326", "EPSG:3763",
                [proposal["location"]["coordinates"][0] for proposal in published],
                [proposal["location"]["coordinates"][1] for proposal in published])
            self.assertEqual([prediction["point"] for prediction in nonempty["predictions"]],
                [list(point) for point in zip(expected_x, expected_y, strict=True)])
            overlap = {"type": "Polygon", "coordinates": [[[x + 1, y] for x, y in context["coordinates"][0]]]}
            windows.write_text(json.dumps([context, overlap, context]), encoding="utf8")
            combined = TUNING.evaluate_windows(tuning_arguments)
            windows.write_text(json.dumps([overlap, context]), encoding="utf8")
            self.assertEqual(TUNING.evaluate_windows(tuning_arguments), combined)
            # Native integration reuses these exact raster/vector inputs and
            # expected results; ordinary numerical tests need no Node runtime.
            bridge = os.environ.get("ROCKDEV_TEST_TUNING_NATIVE_BRIDGE")
            if bridge:
                completed = subprocess.run(["node", bridge], input=json.dumps({
                    "root": str(root), "python": sys.executable,
                    "terrainScript": str(MODULE_PATH.with_name("detector-tuning-terrain.py")),
                    "imageDigest": os.environ["ROCKDEV_TEST_NATIVE_IMAGE_DIGEST"],
                    "configuration": detector_configuration, "windows": [overlap, context],
                    "coverage": TUNING.index_source(str(analysis), str(aoi)), "expected": combined,
                }), text=True, capture_output=True, check=False, timeout=50)
                self.assertEqual(completed.returncode, 0, completed.stderr)
                self.assertEqual(completed.stdout, "TUNING_NATIVE_BRIDGE_OK\n")
            detector_configuration["maximumCandidates"] = 1
            configuration_path.write_text(json.dumps(detector_configuration), encoding="utf8")
            self.assertEqual(TUNING.evaluate_windows(tuning_arguments)["fullWindowCandidateCount"], 1)
            context["coordinates"][0][1][0] += 1_000
            windows.write_text(json.dumps([context]), encoding="utf8")
            with self.assertRaisesRegex(ValueError, "600 metre"):
                TUNING.evaluate_windows(tuning_arguments)


if __name__ == "__main__":
    unittest.main()
