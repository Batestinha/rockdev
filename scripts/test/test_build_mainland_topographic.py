import importlib.util
import json
import math
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("mainland_topographic", Path(__file__).parents[1] / "build-mainland-topographic.py")
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


class MainlandDisplayBuildTests(unittest.TestCase):
    def test_numeric_terrain_roundtrip_keeps_sea_level_and_nodata_distinct(self):
        import io
        import numpy as np
        from PIL import Image
        heights = np.array([[0, -1.25, 42.125, 1993.0, np.nan]], dtype='float32')
        rgba = np.asarray(Image.open(io.BytesIO(builder.encode_terrain(heights))), dtype='float32')
        decoded = rgba[..., 0] * 256 + rgba[..., 1] + rgba[..., 2] / 256 - 32768
        np.testing.assert_allclose(decoded[0, :4], heights[0, :4], atol=1 / 256)
        self.assertEqual(decoded[0, 4], 0)
        self.assertEqual(list(rgba[0, :, 3]), [255, 255, 255, 255, 0])
        with self.assertRaises(ValueError):
            builder.encode_terrain(np.array([[-9999]], dtype='float32'))

    def test_parent_terrain_averages_heights_not_encoded_colours_or_nodata(self):
        import io
        import numpy as np
        from PIL import Image
        heights = np.full((256, 256), np.nan, dtype='float32')
        heights[:2, :2] = [[255, 257], [np.nan, 258]]
        rgba = np.asarray(Image.open(io.BytesIO(builder.parent_terrain({(1, 0): builder.encode_terrain(heights)}))), dtype='float32')
        decoded = rgba[..., 0] * 256 + rgba[..., 1] + rgba[..., 2] / 256 - 32768
        self.assertAlmostEqual(decoded[0, 128], (255 + 257 + 258) / 3, delta=1 / 256)
        self.assertEqual(rgba[0, 128, 3], 255)
        self.assertEqual(rgba[0, 127, 3], 0)
        self.assertEqual(rgba[0, 129, 3], 0)
        self.assertEqual(decoded[0, 127], 0)

    def test_source_outliers_and_halo_become_nodata_without_clamping_or_coast_erosion(self):
        import numpy as np
        values = np.full((30, 30), 68.32, dtype='float32')
        values[:, :2] = -9999
        # Observed original-source corruption at native row 46626/column 11198.
        values[15, 15], values[15, 16], values[14, 15] = -33270.082, 2848.8769, 1964.6216
        original = values.copy()
        clean, seeds, masked = builder.sanitize_display_window(values)
        np.testing.assert_array_equal(values, original)
        self.assertEqual(int(seeds.sum()), 2)
        self.assertEqual(int(masked.sum()), 11 * 12)
        self.assertTrue((clean[10:21, 10:22] == -9999).all())
        self.assertTrue((clean[:, 2] == values[:, 2]).all())
        np.testing.assert_array_equal(clean[~masked], values[~masked])
        # A processing-block edge has the same mask when read with its halo.
        partial, _, _ = builder.sanitize_display_window(values[:, 11:])
        np.testing.assert_array_equal(partial[:, 5:], clean[:, 16:])

    def test_source_quality_mask_is_small_measured_and_fail_closed(self):
        quality = {"policy": builder.QUALITY_POLICY, "sourcePixels": 15000000,
                   "validSourcePixels": 10000000, "outlierPixels": 5, "maskedPixels": 144}
        self.assertEqual(builder.validate_source_quality(quality), quality)
        for change in ({"maskedPixels": 100001}, {"validSourcePixels": 10000},
                       {"outlierPixels": 145}, {"sourcePixels": 1}, {"maskedPixels": -1}):
            with self.assertRaises(ValueError): builder.validate_source_quality({**quality, **change})

    def request(self):
        return {"schemaVersion": 1, "contract": "topomare.rockdev.mainland-topographic-build.v1",
                "source": {"path": "/task/source/mdt.tif", "sha256": builder.SOURCE_SHA256, "byteSize": builder.SOURCE_BYTES},
                "outputRoot": "/task/output", "builderImageDigest": "sha256:" + "a" * 64,"builderScriptSha256":"b" * 64,
                "retainedArtifacts": [{"identity": "/task/source/mdt.tif", "byteSize": builder.SOURCE_BYTES,
                                       "owner": "topographic-build", "reason": "reviewed source"}],
                "expectedPeakGrowthBytes": 32 * builder.GIB, "leaseDirectory": "/run/topomare/storage-leases"}

    def test_source_pin_and_inventory_are_mandatory(self):
        request = self.request()
        self.assertEqual(builder.validate_request(request), request)
        for change in (lambda r: r["source"].update(sha256="b" * 64),
                       lambda r: r.update(retainedArtifacts=[]),
                       lambda r: r.update(outputRoot="/"),
                       lambda r: r.update(builderImageDigest="latest"),
                       lambda r: r.update(expectedPeakGrowthBytes=33 * builder.GIB),
                       lambda r: r.update(extra="unreviewed")):
            request = self.request(); change(request)
            with self.assertRaises(ValueError): builder.validate_request(request)

    def test_capacity_counts_source_rollback_peak_and_leases(self):
        gib = builder.GIB
        result = builder.capacity_check(200 * gib, 90 * gib, 10 * gib, 5 * gib, 32 * gib, 5 * gib)
        self.assertEqual(result["reserveBytes"], 40 * gib)
        with self.assertRaisesRegex(RuntimeError, "100 GB"):
            builder.capacity_check(1000 * gib, 900 * gib, 70 * gib, 5 * gib, 32 * gib, 0)
        with self.assertRaisesRegex(RuntimeError, "reserve"):
            builder.capacity_check(200 * gib, 76 * gib, 10 * gib, 5 * gib, 32 * gib, 5 * gib)
        self.assertEqual(builder.capacity_check(100 * gib, 50 * gib, 1, 0, 1, 0)["reserveBytes"], 30 * gib)

    def test_terrain_windows_are_global_xyz_aligned(self):
        grid = builder.terrain_grid(builder.EXTENT, 14)
        r, _, left, _, negative_r, top = grid["transform"]
        self.assertEqual(r, -negative_r)
        self.assertEqual(grid["width"], (grid["x1"] - grid["x0"] + 1) * 256)
        self.assertEqual(grid["height"], (grid["y1"] - grid["y0"] + 1) * 256)
        span = 2 * math.pi * 6378137
        self.assertAlmostEqual(left, -span / 2 + grid["x0"] * span / 2 ** 14)
        self.assertAlmostEqual(top, span / 2 - grid["y0"] * span / 2 ** 14)
        # Half-open extents produce exactly one tile, not an extra boundary row.
        one = builder.terrain_grid((-180, 0, 0, math.degrees(math.atan(math.sinh(math.pi)))) , 1)
        self.assertEqual((one["x0"], one["x1"], one["y0"], one["y1"]), (0, 0, 0, 0))

    def test_contour_detail_is_progressive_and_display_only(self):
        for height, zoom in ((0, 8), (100, 8), (1950, 11), (1990, 13), (-10, 13)):
            self.assertEqual(builder.contour_minimum_zoom(height), zoom)
        for height in (float("nan"), float("inf"), 12.3):
            with self.assertRaises(ValueError): builder.contour_minimum_zoom(height)
        self.assertIn("DISPLAY", builder.ALGORITHM)

    def test_contour_sorting_uses_the_admitted_disk_not_the_small_container_tmp(self):
        root = Path('/task/display-output')
        command = builder.contour_tile_command(root)
        self.assertEqual(command[command.index('--temporary-directory') + 1], str(root))
        self.assertIn('--no-progress-indicator', command)
        self.assertIn('--maximum-zoom=14', command)
        self.assertFalse(any('drop' in value or 'coalesce' in value for value in command))

    def test_phase_resume_never_accepts_partial_or_mutated_output(self):
        with tempfile.TemporaryDirectory(prefix="rockdev-topo-unit-") as directory:
            root = Path(directory)
            self.assertFalse(builder.phase_ready(root, "terrain.pmtiles"))
            partial = root / "terrain.pmtiles.partial"; partial.write_bytes(b"verified fixture")
            with self.assertRaisesRegex(RuntimeError, "Incomplete"):
                builder.phase_ready(root, "terrain.pmtiles")
            builder.finish_phase(root, "terrain.pmtiles")
            self.assertTrue(builder.phase_ready(root, "terrain.pmtiles"))
            (root / "terrain.pmtiles").write_bytes(b"mutated")
            with self.assertRaises(ValueError): builder.phase_ready(root, "terrain.pmtiles")

    def test_unknown_lease_cannot_be_silently_ignored(self):
        with tempfile.TemporaryDirectory(prefix="rockdev-topo-lease-unit-") as directory:
            root = Path(directory)
            (root / "other-task.json").write_text(json.dumps({"expectedGrowthGiB": 12}))
            self.assertEqual(builder.lease_bytes(root), 12 * builder.GIB)
            (root / "unrecognized.json").write_text("{}")
            with self.assertRaises(RuntimeError): builder.lease_bytes(root)


if __name__ == "__main__":
    unittest.main()
