import importlib.util
import json
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("extract_osm_candidates", Path(__file__).resolve().parents[1] / "extract-osm-candidates.py")
extract = importlib.util.module_from_spec(spec); spec.loader.exec_module(extract)


class OsmCandidateSelectionTest(unittest.TestCase):
    def test_keeps_rock_and_cave_points_and_rock_areas_only(self):
        self.assertEqual(extract.candidate_kind({"natural": "stone"}, "point"), "stone")
        self.assertEqual(extract.candidate_kind({"natural": "cave_entrance"}, "point"), "cave_entrance")
        self.assertEqual(extract.candidate_kind({"natural": "rock"}, "area"), "rock")
        self.assertEqual(extract.candidate_kind({"natural": "bare_rock"}, "area"), "bare_rock")
        self.assertIsNone(extract.candidate_kind({"natural": "bare_rock"}, "point"))
        self.assertIsNone(extract.candidate_kind({"natural": "cave_entrance"}, "area"))
        self.assertIsNone(extract.candidate_kind({"natural": "peak"}, "point"))
        self.assertIsNone(extract.candidate_kind({"natural": "rock"}, "line"))

    def test_feature_keeps_osm_identity_and_tags(self):
        line = extract.feature_line("node", 42, "point", {"natural": "stone", "name": "Pedra"}, {"type": "Point", "coordinates": [-8.1, 40.2]})
        feature = json.loads(line)
        self.assertEqual(feature["id"], "node/42")
        self.assertEqual(feature["properties"], {"natural": "stone", "name": "Pedra", "@type": "node", "@id": "42", "@geometry": "point"})
        self.assertIsNone(extract.feature_line("node", 43, "point", {"natural": "tree"}, {"type": "Point", "coordinates": [0, 0]}))


if __name__ == "__main__":
    unittest.main()
