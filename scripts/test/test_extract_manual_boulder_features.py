import importlib.util
import pathlib
import unittest


SCRIPT = pathlib.Path(__file__).resolve().parents[1] / "extract-manual-boulder-features.py"
SPEC = importlib.util.spec_from_file_location("manual_boulder_features", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(MODULE)


class ManualBoulderFeatureTests(unittest.TestCase):
    def test_polygon_and_hole_coverage_are_deterministic(self):
        geometry = {
            "type": "Polygon",
            "coordinates": [
                [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
                [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]],
            ],
        }
        self.assertTrue(MODULE.point_in_geometry(2, 2, geometry))
        self.assertFalse(MODULE.point_in_geometry(5, 5, geometry))
        self.assertFalse(MODULE.point_in_geometry(11, 2, geometry))

    def test_feature_digest_uses_canonical_key_order(self):
        self.assertEqual(
            MODULE.canonical_sha256({"roughness": [0.1], "slope": [0.2]}),
            MODULE.canonical_sha256({"slope": [0.2], "roughness": [0.1]}),
        )

    def test_clipping_preserves_signed_curvature(self):
        self.assertEqual(MODULE.clipped(-2, -1, 1), -1)
        self.assertEqual(MODULE.clipped(2, -1, 1), 1)


if __name__ == "__main__":
    unittest.main()
