import importlib.util
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).parents[1] / "build-visualization-terrain.py"
SPEC = importlib.util.spec_from_file_location("build_visualization_terrain", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class VisualizationTerrainTests(unittest.TestCase):
    def test_valid_request_reads_the_nested_source_path(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            for executable_name in ("gdalwarp", "pmtiles"):
                executable = root / executable_name
                executable.write_text("#!/bin/sh\n", encoding="utf-8")
                executable.chmod(0o700)
            request = {
                "schemaVersion": 1,
                "contract": "topomare.rockdev.visualization-terrain-build.v1",
                "source": {
                    "releaseId": "source-release",
                    "path": str(root / "source.tif"),
                    "sha256": "a" * 64,
                    "byteSize": 1,
                },
                "coverage": str(root / "coverage.geojson"),
                "output": str(root / "terrain.pmtiles"),
                "receipt": str(root / "terrain.receipt.json"),
                "temporaryDirectory": str(root),
                "builderImageDigest": f"sha256:{'b' * 64}",
                "gdalwarp": str(root / "gdalwarp"),
                "pmtiles": str(root / "pmtiles"),
            }

            self.assertEqual(MODULE.validate_request(request), request)

    def test_gaussian_kernel_is_normalized_and_symmetric(self) -> None:
        kernel = MODULE.gaussian_kernel_values()
        self.assertEqual((len(kernel), len(kernel[0])), (13, 13))
        self.assertAlmostEqual(sum(map(sum, kernel)), 1.0, places=14)
        self.assertEqual(kernel, tuple(tuple(reversed(row)) for row in reversed(kernel)))

    def test_halos_cross_tile_boundaries_and_clamp_only_at_archive_edges(self) -> None:
        left = MODULE.archive_halo_indices(0, 256, 512)
        right = MODULE.archive_halo_indices(256, 256, 512)
        self.assertEqual(left[:7], (0, 0, 0, 0, 0, 0, 0))
        self.assertEqual(left[-6:], (256, 257, 258, 259, 260, 261))
        self.assertEqual(right[:6], (250, 251, 252, 253, 254, 255))
        self.assertEqual(right[-7:], (511, 511, 511, 511, 511, 511, 511))

    def test_z15_is_averaged_as_elevation_before_encoding(self) -> None:
        self.assertEqual(MODULE.average_finite((0.0, 4.0, 8.0, 12.0)), 6.0)
        self.assertEqual(MODULE.average_finite((0.0, float("nan"), 0.0, float("nan"))), 0.0)
        self.assertNotEqual(MODULE.average_finite((float("nan"),) * 4),
                            MODULE.average_finite((float("nan"),) * 4))

    def test_terrarium_scalar_round_trip_keeps_valid_zero(self) -> None:
        for value in (0.0, 123.456, -12.25):
            decoded = MODULE.elevation_from_terrarium_integer(MODULE.terrarium_integer(value))
            self.assertLessEqual(abs(decoded - value), 1 / 512)


if __name__ == "__main__":
    unittest.main()
