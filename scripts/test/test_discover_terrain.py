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

    def test_unresolved_high_spike_is_not_a_boulder_but_tall_resolved_block_is(self):
        x, y, z = self.scene()
        z += 12*((x >= 25) & (x <= 25.5) & (y >= 25) & (y <= 26))
        z[(x == 25) & (y == 25)] += 20
        self.assertFalse(any(c["kind"] == "BOULDER" for c in self.scan(z)))
        _, _, z = self.scene()
        z += 12*((x >= 25) & (x <= 32) & (y >= 25) & (y <= 32))
        objects = [c for c in self.scan(z) if c["kind"] == "BOULDER"]
        self.assertEqual(len(objects), 1)
        self.assertEqual(objects[0]["metrics"]["heightMetres"], 12)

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
        self.assertEqual(sum(c["kind"] == "LOW_CLIFF" for c in candidates), 0)
        self.assertIn("RESOLVED_STEEP_OBJECT_FLANK", candidates[0]["reasonCodes"])

    def test_distinct_nearby_short_cliff_and_boulders_remain(self):
        x, y, z = self.scene()
        z += 3*((x >= 30) & (x <= 36) & (y >= 28) & (y <= 34))
        z += 3*np.exp(-((x-40)**2+(y-31)**2)/2)
        z += 3*np.clip((x-46)/.5, 0, 1)
        candidates = self.scan(z)
        objects = [c for c in candidates if c["kind"] == "BOULDER"]
        faces = [c for c in candidates if c["kind"] == "LOW_CLIFF"]
        self.assertEqual(len(objects), 2)
        self.assertGreater(len(faces), 0)
        self.assertTrue(all(transform_geom("EPSG:4326", "EPSG:3763", c["location"])["coordinates"][0] > 44 for c in faces))

    def test_touching_basins_with_a_deep_saddle_remain_distinct(self):
        labels = np.array([[2, 2, 2, 3, 3, 3]], dtype=np.int32)
        z = np.array([[2, 4, 1, 1, 3, 2]], dtype=np.float32)
        actual, seeds = D.merge_shallow_saddles(labels, {2: (0, 1), 3: (0, 4)}, z)
        self.assertEqual(set(seeds), {2, 3})
        self.assertTrue(np.array_equal(actual, labels))

    def test_two_to_five_metre_faces_and_tall_face_rejection(self):
        for height in (1.5, 2., 3., 5., 5.5, 12.):
            x, y, z = self.scene()
            z += height*np.clip((x-40)/.5, 0, 1)
            faces = [c for c in self.scan(z) if c["kind"] == "LOW_CLIFF"]
            self.assertEqual(bool(faces), 2 <= height <= 5, height)
            for candidate in faces:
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
            faces = [c for c in self.scan(z) if c["kind"] == "LOW_CLIFF"]
            self.assertEqual(faces, [])

    def test_missing_crest_cannot_be_a_short_cliff(self):
        x, y, z = self.scene()
        z += np.maximum(x-40, 0)*2
        self.assertFalse(any(c["kind"] == "LOW_CLIFF" for c in self.scan(z)))

    def test_apron_branch_uses_physical_neighborhoods_at_native_resolution(self):
        x, y, z = self.scene(200)
        z += 20*np.clip((35-x)/2, 0, 1)-.25*x+.1*np.sin(x*.8)*np.cos(y*.8)
        valid = np.ones_like(z, bool)
        _, slope, _, _ = D.terrain_arrays(z, valid, .5)
        candidates = D.aprons(z, valid, slope, rasterio.transform.from_origin(0,100,.5,.5), "EPSG:3763", D.DEFAULTS, [0,0,100,100])
        self.assertGreater(len(candidates), 0)
        self.assertTrue(all(c["kind"] == "CLIFF_TO_APRON" and c["sourceFace"] and c["base"] for c in candidates))
        self.assertTrue(all(c["metrics"]["heightMetres"] >= 4 for c in candidates))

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
            request["sourceId"] = "f"*201
            with self.assertRaisesRegex(ValueError, "source"):
                D.run(request)
            request["sourceId"] = "f"*200
            request["sourceSha256"] = "b"*64
            with self.assertRaisesRegex(ValueError, "source evidence"):
                D.run(request)


if __name__ == "__main__":
    unittest.main()
