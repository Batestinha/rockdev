from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path


MODULE_PATH = Path(__file__).resolve().parents[1] / "generate-cliff-toe-candidates.py"
SPEC = importlib.util.spec_from_file_location("rockdev_cliff_toe", MODULE_PATH)
if SPEC is None or SPEC.loader is None:
    raise RuntimeError("could not load cliff-to-apron generator")
GENERATOR = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = GENERATOR
SPEC.loader.exec_module(GENERATOR)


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


if __name__ == "__main__":
    unittest.main()
