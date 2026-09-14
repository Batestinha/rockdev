import importlib.util
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).parents[1] / "build-visualization-terrain.py"
SPEC = importlib.util.spec_from_file_location("build_visualization_terrain", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)
NUMPY_AVAILABLE = importlib.util.find_spec("numpy") is not None
PIL_AVAILABLE = importlib.util.find_spec("PIL") is not None


class VisualizationTerrainTests(unittest.TestCase):
    def test_valid_request_reads_the_nested_source_path(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            for executable_name in ("gdalwarp", "pmtiles"):
                executable = root / executable_name
                executable.write_text("#!/bin/sh\n", encoding="utf-8")
                executable.chmod(0o700)
            request = {
                "schemaVersion": 2,
                "contract": "topomare.rockdev.visualization-terrain-build.v2",
                "source": {
                    "releaseId": "source-release",
                    "path": str(root / "source.tif"),
                    "sha256": "a" * 64,
                    "byteSize": 1,
                },
                "fallbackSource": None,
                "landMask": {"path": str(root / "land.geojson"), "sha256": "d" * 64, "byteSize": 1},
                "coverage": str(root / "coverage.geojson"),
                "coverageSha256": "c" * 64,
                "coverageByteSize": 1,
                "output": str(root / "terrain.pmtiles"),
                "receipt": str(root / "terrain.receipt.json"),
                "temporaryDirectory": str(root),
                "builderImageDigest": f"sha256:{'b' * 64}",
                "gdalwarp": str(root / "gdalwarp"),
                "pmtiles": str(root / "pmtiles"),
            }

            self.assertEqual(MODULE.validate_request(request), request)
            request["coverageSha256"] = "not-a-digest"
            with self.assertRaisesRegex(ValueError, "coverage binding"):
                MODULE.validate_request(request)

    def test_gaussian_kernel_is_normalized_and_symmetric(self) -> None:
        kernel = MODULE.gaussian_kernel_values()
        self.assertEqual((len(kernel), len(kernel[0])), (7, 7))
        self.assertAlmostEqual(sum(map(sum, kernel)), 1.0, places=14)
        self.assertEqual(kernel, tuple(tuple(reversed(row)) for row in reversed(kernel)))

    def test_halos_cross_tile_boundaries_and_clamp_only_at_archive_edges(self) -> None:
        left = MODULE.archive_halo_indices(0, 256, 512)
        right = MODULE.archive_halo_indices(256, 256, 512)
        self.assertEqual(left[:4], (0, 0, 0, 0))
        self.assertEqual(left[-3:], (256, 257, 258))
        self.assertEqual(right[:3], (253, 254, 255))
        self.assertEqual(right[-4:], (511, 511, 511, 511))

    def test_archive_bounds_span_every_tile_row_and_column(self) -> None:
        zoom = 16
        minimum_x, minimum_y = 31_100, 25_140
        maximum_x, maximum_y = 31_103, 25_142
        west, south, east, north = MODULE.tile_archive_bounds(
            minimum_x, minimum_y, maximum_x, maximum_y, zoom)
        tile_span = MODULE.WEB_MERCATOR_HALF_WORLD * 2 / (1 << zoom)

        self.assertAlmostEqual(east - west, 4 * tile_span)
        self.assertAlmostEqual(north - south, 3 * tile_span)
        self.assertEqual(west, MODULE.tile_bounds(minimum_x, maximum_y, zoom)[0])
        self.assertEqual(south, MODULE.tile_bounds(minimum_x, maximum_y, zoom)[1])
        self.assertEqual(east, MODULE.tile_bounds(maximum_x, minimum_y, zoom)[2])
        self.assertEqual(north, MODULE.tile_bounds(maximum_x, minimum_y, zoom)[3])

        with self.assertRaisesRegex(ValueError, "inverted"):
            MODULE.tile_archive_bounds(maximum_x, minimum_y, minimum_x, maximum_y, zoom)

    def test_parent_grid_has_all_children_without_padding(self) -> None:
        left, top, right, bottom = MODULE.parent_aligned_range(-9.098, 38.439, -9.088, 38.443)
        self.assertEqual((left % 2, top % 2, right % 2, bottom % 2), (0, 0, 1, 1))
        self.assertGreater(right, left)
        self.assertGreater(bottom, top)

    def test_z15_is_averaged_as_elevation_before_encoding(self) -> None:
        self.assertEqual(MODULE.average_finite((0.0, 4.0, 8.0, 12.0)), 6.0)
        self.assertEqual(MODULE.average_finite((0.0, float("nan"), 0.0, float("nan"))), 0.0)
        self.assertNotEqual(MODULE.average_finite((float("nan"),) * 4),
                            MODULE.average_finite((float("nan"),) * 4))

    def test_terrarium_scalar_round_trip_keeps_valid_zero(self) -> None:
        for value in (0.0, 123.456, -12.25):
            decoded = MODULE.elevation_from_terrarium_integer(MODULE.terrarium_integer(value))
            self.assertLessEqual(abs(decoded - value), 1 / 512)

    @unittest.skipUnless(NUMPY_AVAILABLE and PIL_AVAILABLE,
                         "builder-runtime NumPy and Pillow are unavailable")
    def test_smoothing_preserves_nodata_and_encodes_finite_pixels_deterministically(self) -> None:
        import numpy as np

        extent = MODULE.TILE_SIZE + MODULE.RADIUS * 2
        values = np.full((extent, extent), 37.25, dtype=np.float64)
        valid = np.ones(values.shape, dtype=bool)
        missing = (MODULE.RADIUS + 71, MODULE.RADIUS + 83)
        values[missing] = np.nan
        valid[missing] = False

        smoothed = MODULE.smooth_halo(values, valid)
        self.assertTrue(np.isnan(smoothed[71, 83]))
        self.assertTrue(np.isfinite(smoothed[np.isfinite(smoothed)]).all())
        self.assertAlmostEqual(float(smoothed[71, 82]), 37.25, places=12)

        with self.assertRaisesRegex(ValueError, "unresolved nodata"):
            MODULE.encode_terrarium(smoothed)
        smoothed[71, 83] = 37.25
        first = MODULE.encode_terrarium(smoothed)
        second = MODULE.encode_terrarium(smoothed.copy())
        self.assertEqual(first, second)
        decoded = MODULE.decode_terrarium(first)
        self.assertEqual(decoded[71, 83], 37.25)
        self.assertTrue(np.isfinite(decoded[np.isfinite(decoded)]).all())

    @unittest.skipUnless(NUMPY_AVAILABLE, "builder-runtime NumPy is unavailable")
    def test_adjacent_tiles_match_one_cross_boundary_bilateral_surface(self) -> None:
        import numpy as np

        rows = np.arange(MODULE.TILE_SIZE, dtype=np.float64)[:, None]
        columns = np.arange(MODULE.TILE_SIZE * 2, dtype=np.float64)[None, :]
        values = 80.0 + np.sin(columns / 17.0) * 4.0 + np.cos(rows / 23.0) * 3.0
        valid = np.ones(values.shape, dtype=bool)
        valid[101:109, 252:260] = False
        values[~valid] = np.nan
        row_indices = np.asarray(MODULE.archive_halo_indices(
            0, MODULE.TILE_SIZE, MODULE.TILE_SIZE), dtype=np.int64)

        outputs = []
        for start in (0, MODULE.TILE_SIZE):
            column_indices = np.asarray(MODULE.archive_halo_indices(
                start, MODULE.TILE_SIZE, MODULE.TILE_SIZE * 2), dtype=np.int64)
            outputs.append(MODULE.smooth_halo(
                values[np.ix_(row_indices, column_indices)],
                valid[np.ix_(row_indices, column_indices)],
            ))
        seam = np.concatenate((outputs[0][:, -6:], outputs[1][:, :6]), axis=1)

        kernel = np.asarray(MODULE.gaussian_kernel_values(), dtype=np.float64)
        expected = np.full(seam.shape, np.nan, dtype=np.float64)
        for row in range(MODULE.TILE_SIZE):
            source_rows = np.clip(
                np.arange(row - MODULE.RADIUS, row + MODULE.RADIUS + 1),
                0,
                MODULE.TILE_SIZE - 1,
            )
            for local_column, column in enumerate(range(250, 262)):
                if not valid[row, column]:
                    continue
                source_columns = np.arange(
                    column - MODULE.RADIUS,
                    column + MODULE.RADIUS + 1,
                )
                mask = valid[np.ix_(source_rows, source_columns)]
                neighbours = values[np.ix_(source_rows, source_columns)]
                difference = np.where(mask, neighbours - values[row, column], 0)
                weights = np.where(mask, kernel * np.exp(-difference**2 / (2 * MODULE.RANGE_SIGMA_METRES**2)), 0)
                expected[row, local_column] = np.sum(np.where(mask, neighbours, 0) * weights) / np.sum(weights)

        np.testing.assert_allclose(seam, expected, rtol=0, atol=1e-12, equal_nan=True)

    @unittest.skipUnless(NUMPY_AVAILABLE, "builder-runtime NumPy is unavailable")
    def test_cliff_edges_and_verified_sea_remain_separate(self) -> None:
        import numpy as np
        extent = MODULE.TILE_SIZE + MODULE.RADIUS * 2
        values = np.zeros((extent, extent))
        values[:, extent // 2:] = 40
        actual = MODULE.smooth_halo(values, np.ones(values.shape, dtype=bool))
        self.assertEqual(float(actual.min()), 0)
        self.assertAlmostEqual(float(actual.max()), 40, places=10)
        self.assertTrue(np.all((actual < .001) | (actual > 39.999)))

    @unittest.skipUnless(NUMPY_AVAILABLE and PIL_AVAILABLE, "builder runtime unavailable")
    def test_missing_land_requires_raw_fallback_but_verified_sea_is_zero(self) -> None:
        import numpy as np
        native = np.array([[12., np.nan], [np.nan, 0.]])
        land = np.array([[True, True], [False, True]])
        with self.assertRaisesRegex(ValueError, "land nodata"):
            MODULE.fill_display_missing(native, None, land)
        fallback = np.array([[99., 14.], [np.nan, 100.]])
        actual = MODULE.fill_display_missing(native, fallback, land)
        np.testing.assert_array_equal(actual, [[12., 14.], [0., 0.]])
        coastal = MODULE.fill_display_missing(np.array([[4.]]), None, np.array([[False]]))
        self.assertEqual(float(coastal[0, 0]), 4.)
        decoded = MODULE.decode_terrarium(MODULE.encode_terrarium(actual))
        np.testing.assert_array_equal(decoded, actual)

    def test_receipt_digest_is_canonical_and_stable(self) -> None:
        basis = {
            "zooms": [15, 16],
            "output": {"sha256": "a" * 64, "byteSize": 123},
            "algorithm": "BILATERAL_SIGMA1_RANGE1_5_RADIUS3_TERRARIUM_V2",
        }
        reordered = {
            "algorithm": basis["algorithm"],
            "output": {"byteSize": 123, "sha256": "a" * 64},
            "zooms": [15, 16],
        }
        first = MODULE.finalize_receipt(basis)
        second = MODULE.finalize_receipt(reordered)
        self.assertEqual(first, second)
        self.assertEqual(len(first["receiptSha256"]), 64)
        with self.assertRaisesRegex(ValueError, "already finalized"):
            MODULE.finalize_receipt(first)


if __name__ == "__main__":
    unittest.main()
