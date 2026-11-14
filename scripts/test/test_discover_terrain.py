import copy
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

import numpy as np
import rasterio
from rasterio.warp import transform_geom
from shapely.geometry import shape

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("discovery", ROOT / "scripts/discover-terrain.py")
D = importlib.util.module_from_spec(spec)
spec.loader.exec_module(D)


class DiscoveryNativeTest(unittest.TestCase):
    def scene(self, size=160):
        y, x = np.mgrid[:size, :size] * .5
        return x, y, np.full((size, size), 100, dtype=np.float32)

    def scan(self, z, valid=None, affine=None, bounds=None):
        return D.scan_window(z, np.ones_like(z, bool) if valid is None else valid,
            affine or rasterio.transform.from_origin(0, z.shape[0]*.5, .5, .5),
            "EPSG:3763", D.DEFAULTS, bounds or [0, 0, z.shape[1]*.5, z.shape[0]*.5])

    def test_two_close_boulders_survive_independent_watershed(self):
        x, y, z = self.scene()
        z += 3*np.exp(-((x-22)**2+(y-25)**2)/2) + 4*np.exp(-((x-27)**2+(y-25)**2)/2)
        objects = [c for c in self.scan(z) if c["kind"] == "BOULDER"]
        self.assertEqual(len(objects), 2)
        self.assertTrue(all(c["metrics"]["areaSquareMetres"] > 5 for c in objects))
        for candidate, expected in zip(objects, (3., 4.)):
            self.assertAlmostEqual(candidate["metrics"]["heightMetres"], expected, delta=.5)
            self.assertAlmostEqual(candidate["metrics"]["prominenceMetres"], expected, delta=.01)
        self.assertTrue(all(c["sourceFace"] is None for c in objects))

    def test_minor_summits_of_one_block_share_a_physical_footprint(self):
        x, y, z = self.scene()
        z += 3*((x >= 30) & (x <= 42) & (y >= 28) & (y <= 40))
        z += .6*np.exp(-((x-34)**2+(y-34)**2)/2) + .5*np.exp(-((x-39)**2+(y-34)**2)/2)
        objects = [c for c in self.scan(z) if c["kind"] == "BOULDER"]
        self.assertEqual(len(objects), 1)
        self.assertGreater(objects[0]["metrics"]["areaSquareMetres"], 140)
        self.assertIn("SADDLE_BASED_OBJECT_GROUPING", objects[0]["reasonCodes"])

    def test_flat_beach_and_smooth_mound_are_not_exposed_boulder_faces(self):
        x, y, flat = self.scene()
        mound = flat + 3*np.exp(-((x-30)**2+(y-30)**2)/72)
        for elevation in (flat, mound):
            self.assertFalse(any(c["kind"] == "BOULDER" for c in self.scan(elevation)))

    def test_flank_requires_connected_physical_support_not_isolated_samples(self):
        mask = np.ones((8, 8), bool)
        slopes = np.zeros((8, 8), np.float32)
        slopes[::2, ::2] = 60
        self.assertFalse(D.supported_object_flank(mask, slopes, .5, 45))
        slopes[2:4, 2:4] = 60
        self.assertTrue(D.supported_object_flank(mask, slopes, .5, 45))
        self.assertFalse(D.supported_object_flank(mask, slopes, .1, 45))
        self.assertFalse(D.supported_object_flank(np.ones((1, 1), bool), np.array([[60]], np.float32), 2., 45))

    def test_unresolved_high_spike_and_resolved_oversized_block_are_not_candidates(self):
        x, y, z = self.scene()
        z += 12*((x >= 25) & (x <= 25.5) & (y >= 25) & (y <= 26))
        z[(x == 25) & (y == 25)] += 20
        self.assertFalse(any(c["kind"] == "BOULDER" for c in self.scan(z)))
        _, _, z = self.scene()
        z += 12*((x >= 25) & (x <= 32) & (y >= 25) & (y <= 32))
        objects = [c for c in self.scan(z) if c["kind"] == "BOULDER"]
        self.assertEqual(objects, [])

    def test_boulders_include_two_and_ten_metres_but_not_above_ten(self):
        for height in (1.5, 2., 3., 5., 6., 10., 10.01, 12.):
            with self.subTest(height=height):
                x, y, z = self.scene()
                z += height*((x >= 25) & (x <= 32) & (y >= 25) & (y <= 32))
                objects = [c for c in self.scan(z) if c["kind"] == "BOULDER"]
                self.assertEqual(bool(objects), 2 <= height <= 10)
                if objects:
                    self.assertAlmostEqual(objects[0]["metrics"]["heightMetres"], height, places=4)

    def test_maximum_applies_to_exposed_height_not_local_prominence(self):
        for base_slope, expected_height in ((.25, 10.), (.3, 10.2)):
            x, y, z = self.scene()
            # Local morphological prominence is9m in both cases. The summit
            # relative to the surrounding base is10m or10.2m respectively.
            z += base_slope*x + 9*((x >= 25) & (x <= 33) & (y >= 25) & (y <= 33))
            valid = np.ones_like(z, bool)
            _, slope, _, _ = D.terrain_arrays(z, valid, .5)
            rejected = []
            objects, support = D.boulders(z, valid, slope, rasterio.transform.from_origin(0,80,.5,.5),
                "EPSG:3763", D.DEFAULTS, rejected)
            self.assertTrue(support.any())
            if expected_height <= 10:
                self.assertEqual(len(objects), 1)
                self.assertEqual(objects[0]["metrics"]["heightMetres"], 10.)
                self.assertEqual(objects[0]["metrics"]["prominenceMetres"], 9.)
                self.assertEqual(rejected, [])
            else:
                self.assertEqual(objects, [])
                self.assertEqual(len(rejected), 1)
                self.assertAlmostEqual(rejected[0][2], expected_height, places=3)

    def test_oversized_terraced_block_cannot_relabel_its_faces_but_adjacent_cliff_remains(self):
        x, y, z = self.scene()
        z += 4*((x >= 30) & (x <= 42) & (y >= 28) & (y <= 40))
        z += 3*((x >= 33) & (x <= 39) & (y >= 31) & (y <= 37))
        # The lower4m terrace belongs to one7m boulder, not a separate short cliff.
        block = self.scan(z)
        self.assertTrue(any(c["kind"] == "BOULDER" for c in block))
        self.assertFalse(any("ACTUAL_CREST_TO_TOE_2_TO_10M" in c["reasonCodes"] for c in block))
        z += 3*np.clip((x-52)/.5, 0, 1)
        candidates = self.scan(z)
        self.assertTrue(any(c["kind"] == "BOULDER" for c in candidates))
        faces = [c for c in candidates if "ACTUAL_CREST_TO_TOE_2_TO_10M" in c["reasonCodes"]]
        self.assertGreater(len(faces), 0)
        self.assertTrue(all(transform_geom("EPSG:4326", "EPSG:3763", c["location"])["coordinates"][0] > 50 for c in faces))

    def test_boulder_height_configuration_is_bounded_and_ordered(self):
        self.assertEqual(D.configuration({})["maximumBoulderHeightMetres"], 10.)
        for maximum in (1.5, 10.01, float("nan"), True):
            with self.subTest(maximum=maximum), self.assertRaises(ValueError):
                D.configuration({"maximumBoulderHeightMetres": maximum})

    def test_diagonal_fragment_cannot_lend_support_to_an_unresolved_summit(self):
        mask = np.array([[1, 1, 0, 0], [1, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 0]], bool)
        component = D.peak_component(mask, 2, 2)
        self.assertEqual(int(component.sum()), 1)
        self.assertTrue(component[2, 2])
        self.assertFalse(D.supported_object_summit(mask, np.full((4, 4), 30.), 2, 2, .5, 2.))

    def test_one_block_does_not_publish_its_flanks_as_short_cliffs(self):
        x, y, z = self.scene()
        z += 3*((x >= 30) & (x <= 42) & (y >= 28) & (y <= 40))
        candidates = self.scan(z)
        self.assertEqual(sum(c["kind"] == "BOULDER" for c in candidates), 1)
        self.assertEqual(sum("ACTUAL_CREST_TO_TOE_2_TO_10M" in c["reasonCodes"] for c in candidates), 0)
        self.assertIn("RESOLVED_STEEP_OBJECT_FLANK", candidates[0]["reasonCodes"])

    def test_distinct_nearby_short_cliff_and_boulders_remain(self):
        x, y, z = self.scene()
        z += 3*((x >= 30) & (x <= 36) & (y >= 28) & (y <= 34))
        z += 3*np.exp(-((x-40)**2+(y-31)**2)/2)
        z += 3*np.clip((x-46)/.5, 0, 1)
        candidates = self.scan(z)
        objects = [c for c in candidates if c["kind"] == "BOULDER" and "ACTUAL_CREST_TO_TOE_2_TO_10M" not in c["reasonCodes"]]
        faces = [c for c in candidates if "ACTUAL_CREST_TO_TOE_2_TO_10M" in c["reasonCodes"]]
        self.assertEqual(len(objects), 2)
        self.assertGreater(len(faces), 0)
        self.assertTrue(all(transform_geom("EPSG:4326", "EPSG:3763", c["location"])["coordinates"][0] > 44 for c in faces))

    def test_touching_basins_with_a_deep_saddle_remain_distinct(self):
        labels = np.array([[2, 2, 2, 3, 3, 3]], dtype=np.int32)
        z = np.array([[2, 4, 1, 1, 3, 2]], dtype=np.float32)
        actual, seeds = D.merge_shallow_saddles(labels, {2: (0, 1), 3: (0, 4)}, z)
        self.assertEqual(set(seeds), {2, 3})
        self.assertTrue(np.array_equal(actual, labels))

    def test_two_to_ten_metre_faces_and_tall_face_rejection(self):
        for height in (1.5, 2., 3., 5., 5.5, 10., 10.5, 12.):
            x, y, z = self.scene()
            z += height*np.clip((x-40)/.5, 0, 1)
            faces = [c for c in self.scan(z) if "ACTUAL_CREST_TO_TOE_2_TO_10M" in c["reasonCodes"]]
            self.assertEqual(bool(faces), 2 <= height <= 10, height)
            for candidate in faces:
                self.assertEqual(candidate["kind"],"BOULDER")
                self.assertLessEqual(candidate["metrics"]["baseMeanSlopeDegrees"], 10)
                self.assertIsNotNone(candidate["base"])
                self.assertIsNotNone(candidate["sourceFace"])
                self.assertAlmostEqual(shape(transform_geom("EPSG:4326", "EPSG:3763", candidate["base"])).area, 9., delta=.02)

    def test_nodata_cannot_create_cliffs_or_boulders(self):
        _, _, z = self.scene()
        valid = np.ones_like(z, bool)
        valid[:, 70:90] = False
        z[:, 70:90] = -9999
        self.assertEqual(self.scan(z, valid), [])

    def test_winding_tall_cliff_rim_is_not_fragmented_into_tiny_boulders(self):
        x, y, z = self.scene()
        z += 30/(1+np.exp(-(x-40+4*np.sin(y/3))/1.5))
        self.assertFalse(any(c["kind"] == "BOULDER" for c in self.scan(z)))

    def test_steep_or_obstructed_base_does_not_qualify(self):
        for obstruction in (False, True):
            x, y, z = self.scene()
            z += 3*np.clip((x-40)/.5, 0, 1)
            if obstruction:
                z += np.where((x >= 37.5) & (x <= 39.5), 1.2, 0)
            else:
                z += .5*x
            faces = [c for c in self.scan(z) if "ACTUAL_CREST_TO_TOE_2_TO_10M" in c["reasonCodes"]]
            self.assertEqual(faces, [])

    def test_missing_crest_cannot_be_a_short_cliff(self):
        x, y, z = self.scene()
        z += np.maximum(x-40, 0)*2
        self.assertFalse(any("ACTUAL_CREST_TO_TOE_2_TO_10M" in c["reasonCodes"] for c in self.scan(z)))

    def test_apron_branch_uses_physical_neighborhoods_at_native_resolution(self):
        x, y, z = self.scene(200)
        z += 30*np.clip((35-x)/2, 0, 1)-.25*x+.1*np.sin(x*.8)*np.cos(y*.8)
        valid = np.ones_like(z, bool)
        _, slope, _, _ = D.terrain_arrays(z, valid, .5)
        candidates = D.aprons(z, valid, slope, rasterio.transform.from_origin(0,100,.5,.5), "EPSG:3763", D.DEFAULTS, [0,0,100,100])
        self.assertGreater(len(candidates), 0)
        self.assertTrue(all(c["kind"] == "CLIFF_TO_APRON" and c["sourceFace"] and c["base"] for c in candidates))
        self.assertTrue(all(c["metrics"]["heightMetres"] > 20 for c in candidates))

    def test_smooth_base_below_tall_cliff_is_an_opportunity(self):
        x, y, z = self.scene()
        z += 21*np.clip((35-x)/.5, 0, 1)
        candidates = [c for c in self.scan(z) if c["kind"] == "CLIFF_TO_APRON"]
        self.assertGreater(len(candidates), 0)
        for candidate in candidates:
            self.assertAlmostEqual(candidate["metrics"]["heightMetres"], 21)
            self.assertAlmostEqual(candidate["metrics"]["baseMeanSlopeDegrees"], 0)
            self.assertIn("GROUND_ROUGHNESS_RANKING_ONLY", candidate["reasonCodes"])
            base = shape(transform_geom("EPSG:4326", "EPSG:3763", candidate["base"]))
            self.assertGreaterEqual(base.bounds[0], 35.49)
            self.assertAlmostEqual(base.area, candidate["metrics"]["areaSquareMetres"], delta=.02)

    def test_rockfall_source_height_is_strictly_above_twenty_metres(self):
        for height in (3., 5., 10., 20., 20.01, 24.):
            with self.subTest(height=height):
                x, y, z = self.scene()
                z += height*np.clip((35-x)/.5, 0, 1)
                candidates = [c for c in self.scan(z) if c["kind"] == "CLIFF_TO_APRON"]
                self.assertEqual(bool(candidates), height > 20)
                self.assertTrue(all(abs(c["metrics"]["heightMetres"]-height) < .01 for c in candidates))

    def test_downhill_runout_does_not_inflate_a_short_cliff_source(self):
        x, y, z = self.scene()
        z += 4*np.clip((35-x)/.5, 0, 1)-.1*x
        self.assertFalse(any(c["kind"] == "CLIFF_TO_APRON" for c in self.scan(z)))

    def test_tall_boulder_is_not_an_adjacent_cliff_source(self):
        x, y, z = self.scene()
        z += 12*((x >= 25) & (x <= 33) & (y >= 25) & (y <= 33))
        self.assertFalse(any(c["kind"] == "CLIFF_TO_APRON" for c in self.scan(z)))

    def test_distant_block_cannot_supply_a_rockfall_source_outside_object_halo(self):
        x, y, z = self.scene(768)
        z += np.maximum(260-x, 0)*.35
        z[(x >= 150) & (x <= 162) & (y >= 176) & (y <= 188)] = 148
        candidates = self.scan(z, bounds=[256,256,384,384])
        self.assertFalse(any(c["kind"] == "CLIFF_TO_APRON" for c in candidates))

    def test_connected_apron_base_does_not_borrow_disconnected_flat_ground(self):
        _, _, z = self.scene(80)
        valid = np.ones_like(z, bool)
        slope = np.full_like(z, 50.)
        # Tiny landing next to a large gentle patch, separated by steep ground.
        slope[39:42, 39:42] = 3.
        slope[20:60, 45:65] = 3.
        affine = rasterio.transform.from_origin(0,40,.5,.5)
        self.assertIsNone(D.connected_apron_base(z, valid, slope, affine, 40,40))
        # A one-cell drainage strip still cannot establish a usable ground patch.
        slope[40, 20:60] = 3.
        slope[:, 45:65] = 50.
        self.assertIsNone(D.connected_apron_base(z, valid, slope, affine, 40,40))

    def test_connected_apron_base_stops_at_missing_data(self):
        _, _, z = self.scene(80)
        valid = np.ones_like(z, bool)
        slope = np.zeros_like(z)
        valid[:, 41:44] = False
        valid[:39, :41] = False
        valid[42:, :41] = False
        valid[:, :39] = False
        self.assertIsNone(D.connected_apron_base(z, valid, slope,
            rasterio.transform.from_origin(0,40,.5,.5), 40,40))

    def test_base_roughness_ranks_but_does_not_veto_smooth_opportunities(self):
        x, y, flat = self.scene(80)
        affine = rasterio.transform.from_origin(0,40,.5,.5)
        valid = np.ones_like(flat, bool)
        rough = flat + .1*np.sin(x)*np.cos(y)
        flat_base = D.connected_apron_base(flat, valid, np.zeros_like(flat), affine, 40,40)
        _, slope, _, _ = D.terrain_arrays(rough, valid, .5)
        rough_base = D.connected_apron_base(rough, valid, slope, affine, 40,40)
        self.assertIsNotNone(flat_base)
        self.assertIsNotNone(rough_base)
        self.assertAlmostEqual(flat_base[-1], 0)
        self.assertGreater(rough_base[-1], flat_base[-1])

    def test_half_open_core_ownership_preserves_adjacent_objects(self):
        x, y, z = self.scene()
        z += 3*np.exp(-((x-39)**2+(y-35)**2)/2) + 4*np.exp(-((x-44)**2+(y-35)**2)/2)
        whole = self.scan(z)
        split = self.scan(z, bounds=[0, 0, 40, 80]) + self.scan(z, bounds=[40, 0, 80, 80])
        self.assertGreater(len(whole), 0)
        self.assertEqual({c["stableKey"] for c in whole}, {c["stableKey"] for c in split})
        self.assertEqual(len(split), len(whole))

    def test_current_entrypoint_native_receipt_and_digest_binding(self):
        x, y, z = self.scene()
        z += 3*np.exp(-((x-25)**2+(y-25)**2)/2)
        z += 12*((x >= 45) & (x <= 52) & (y >= 45) & (y <= 52))
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)/"analysis.tif"
            with rasterio.open(path, "w", driver="GTiff", width=160, height=160, count=1, dtype="float32",
                crs="EPSG:3763", transform=rasterio.transform.from_origin(0, 80, .5, .5), nodata=-9999) as output:
                output.write(z, 1)
                output.update_tags(source_manifest_sha256="a"*64)
            request = {"schemaVersion": 1, "contract": "topomare.rockdev.discovery-native-request.v1", "analysisPath": str(path),
                "sourceId": "f"*200, "sourceSha256": "a"*64}
            result = D.run(request)
            self.assertEqual(result["sourceEvidence"]["resolutionMetres"], .5)
            self.assertEqual(result["modality"], "LIDAR")
            self.assertEqual(result["engine"], "GEOMETRY")
            self.assertGreater(len(result["candidates"]), 0)
            self.assertEqual(result["statistics"]["maximumBoulderHeightMetres"], 10.)
            self.assertEqual(result["statistics"]["apronPolicy"], "connected-gentle-base-v1")
            self.assertEqual(result["statistics"]["apronMinimumSourceHeightExclusiveMetres"], 20.)
            self.assertEqual(result["statistics"]["bouldersRejectedByExposedHeight"], 1)
            self.assertEqual(result["statistics"]["maximumRejectedBoulderHeightMetres"], 12.)
            self.assertTrue(all(c["metrics"]["heightMetres"] <= 10 for c in result["candidates"] if c["kind"] == "BOULDER"))
            request["sourceId"] = "f"*201
            with self.assertRaisesRegex(ValueError, "source"):
                D.run(request)
            request["sourceId"] = "f"*200
            request["sourceSha256"] = "b"*64
            with self.assertRaisesRegex(ValueError, "source evidence"):
                D.run(request)


if __name__ == "__main__":
    unittest.main()
