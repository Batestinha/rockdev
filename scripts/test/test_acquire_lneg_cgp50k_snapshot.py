import importlib.util
import unittest
from pathlib import Path


SPEC = importlib.util.spec_from_file_location("acquire_lneg_cgp50k", Path(__file__).parents[1] / "acquire-lneg-cgp50k-snapshot.py")
module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(module)


class Cgp50kSnapshot(unittest.TestCase):
    def feature(self, object_id=7):
        return {"type": "Feature", "id": object_id, "properties": {
            "service.geUnitS.OBJECTID": object_id,
            "service.geUnit.featureName": "Areias de praia",
            "service.geUnit.representativeLithology_label": "sand",
            "service.geUnit.representativeAge_label": "Holocene",
            "service.geUnit.id_localId": "CGP50k_170",
            "service.geUnitS.mappingFrame_label": "surface geology",
        }, "geometry": {"type": "Polygon", "coordinates": [[[-9.1, 38.4], [-9.0, 38.4],
            [-9.0, 38.5], [-9.1, 38.5], [-9.1, 38.4]]]}}

    def test_validates_exact_complete_page_and_normalizes_source_terms(self):
        feature = self.feature()
        result = module.validate_page({"type": "FeatureCollection", "features": [feature]}, [7])
        unit = module.packet_units(7, result[7])[0]
        self.assertEqual(unit["unitId"], "CGP50k:7")
        self.assertEqual(unit["properties"]["normalized"], {
            "unitName": "Areias de praia", "representativeLithology": "sand",
            "representativeAge": "Holocene", "mappingFrame": "surface geology", "localId": "CGP50k_170"})

    def test_rejects_missing_duplicate_unexpected_and_open_geometry(self):
        with self.assertRaisesRegex(ValueError, "omitted"):
            module.validate_page({"type": "FeatureCollection", "features": []}, [7])
        with self.assertRaisesRegex(ValueError, "duplicate"):
            module.validate_page({"type": "FeatureCollection", "features": [self.feature(), self.feature()]}, [7])
        with self.assertRaisesRegex(ValueError, "unexpected"):
            module.validate_page({"type": "FeatureCollection", "features": [self.feature(8)]}, [7])
        feature = self.feature();feature["geometry"]["coordinates"][0][-1] = [-9.2, 38.4]
        with self.assertRaisesRegex(ValueError, "open ring"):
            module.validate_page({"type": "FeatureCollection", "features": [feature]}, [7])

    @unittest.skipUnless(importlib.util.find_spec("shapely"), "geospatial container test")
    def test_subdivides_a_polygon_with_more_than_one_thousand_holes(self):
        outer = [[-9.2, 38.3], [-8.8, 38.3], [-8.8, 38.7], [-9.2, 38.7], [-9.2, 38.3]]
        holes = []
        for index in range(1001):
            x = -9.19 + (index % 50) * .0075; y = 38.31 + (index // 50) * .017
            holes.append([[x, y], [x + .001, y], [x + .001, y + .001], [x, y + .001], [x, y]])
        feature = self.feature();feature["geometry"] = {"type": "Polygon", "coordinates": [outer, *holes]}
        units = module.packet_units(7, feature)
        self.assertGreater(len(units), 1)
        self.assertTrue(all(module.geometry_within_import_bounds(unit["geometry"]) for unit in units))
        self.assertEqual({unit["properties"]["original"]["rockdevSourcePartCount"] for unit in units}, {len(units)})

    @unittest.skipUnless(importlib.util.find_spec("shapely"), "geospatial container test")
    def test_repairs_invalid_polygon_area_and_records_normalization(self):
        from shapely.geometry import shape
        feature = self.feature();feature["geometry"] = {"type": "Polygon", "coordinates": [[
            [-9.2, 38.3], [-8.8, 38.7], [-8.8, 38.3], [-9.2, 38.7], [-9.2, 38.3]]]}
        units = module.packet_units(7, feature)
        self.assertTrue(units)
        self.assertTrue(all(shape(unit["geometry"]).is_valid and not shape(unit["geometry"]).is_empty for unit in units))
        self.assertTrue(all(unit["properties"]["original"]["rockdevGeometryNormalized"] for unit in units))
        feature["geometry"] = {"type": "Polygon", "coordinates": [[
            [-9.2, 38.3], [-9.1, 38.3], [-9.0, 38.3], [-9.2, 38.3]]]}
        self.assertEqual(module.packet_units(7, feature), [])


if __name__ == "__main__":
    unittest.main()
