import importlib.util
import math
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).parents[1] / "build-lneg-geology-raster.py"
SPEC = importlib.util.spec_from_file_location("build_lneg_geology_raster", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class LnegGeologyRasterTests(unittest.TestCase):
    def test_request_requires_an_exact_land_aoi_binding(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary).resolve()
            tools = {}
            for key in ("gdalinfo", "gdalwarp", "gdalTranslate", "gdalAddo", "pmtiles"):
                executable = root / key
                executable.write_text("#!/bin/sh\n", encoding="utf-8")
                executable.chmod(0o700)
                tools[key] = str(executable)
            request = {
                "schemaVersion": 1,
                "contract": "topomare.rockdev.lneg-geology-raster-build-request.v1",
                "sourceReviewPath": str(root / "review.json"),
                "rasterPath": str(root / "38-B.jpg"),
                "worldFilePath": str(root / "38-B.jgw"),
                "landAoiPath": str(root / "land.geojson"),
                "landAoiSha256": "a" * 64,
                "landAoiByteSize": 1,
                "outputPath": str(root / "geology.pmtiles"),
                "receiptPath": str(root / "geology.receipt.json"),
                "temporaryDirectory": str(root),
                "minimumZoom": 12,
                "builderImageDigest": f"sha256:{'b' * 64}",
                "tools": tools,
            }
            self.assertEqual(MODULE.validate_request(request), request)
            request["landAoiByteSize"] = 0
            with self.assertRaisesRegex(MODULE.GeologyBuildError, "AOI binding"):
                MODULE.validate_request(request)

    def test_selects_first_zoom_at_least_as_fine_as_native_pixel(self) -> None:
        self.assertEqual(MODULE.select_maximum_zoom(10.0), 14)
        self.assertEqual(MODULE.select_maximum_zoom(5.0), 15)
        self.assertEqual(MODULE.select_maximum_zoom(2.5), 16)
        self.assertEqual(MODULE.select_maximum_zoom(1.25), 17)
        with self.assertRaisesRegex(MODULE.GeologyBuildError, "finer"):
            MODULE.select_maximum_zoom(0.5)

    def test_world_file_requires_six_finite_square_pixel_values(self) -> None:
        parsed = MODULE.parse_world_file(b"2\n0\n0\n-2\n123\n456\n")
        self.assertEqual(parsed["nativePixelMetres"], 2.0)
        with self.assertRaisesRegex(MODULE.GeologyBuildError, "six finite"):
            MODULE.parse_world_file(b"2\n0\nnan\n-2\n123\n456\n")
        with self.assertRaisesRegex(MODULE.GeologyBuildError, "square"):
            MODULE.parse_world_file(b"2\n0\n0\n-4\n123\n456\n")

    def test_command_plan_clips_to_land_and_uses_png_tiles(self) -> None:
        request = {
            "minimumZoom": 12,
            "landAoiPath": "/input/land.geojson",
            "rasterPath": "/input/38-B.jpg",
            "tools": {
                "gdalwarp": "/bin/gdalwarp", "gdalTranslate": "/bin/gdal_translate",
                "gdalAddo": "/bin/gdaladdo", "gdalinfo": "/bin/gdalinfo",
                "pmtiles": "/bin/pmtiles",
            },
        }
        plan = MODULE.command_plan(request, 15, MODULE.WEB_MERCATOR_PIXEL_ZOOM_ZERO / 2**15,
                                   Path("/tmp/out.tif"), Path("/tmp/out.mbtiles"))
        self.assertIn("-cutline", plan[0])
        self.assertIn("-dstalpha", plan[0])
        self.assertIn("TILE_FORMAT=PNG", plan[1])
        self.assertEqual(plan[2][-3:], ["2", "4", "8"])


if __name__ == "__main__":
    unittest.main()
