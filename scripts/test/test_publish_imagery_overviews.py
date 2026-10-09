import importlib.util
import io
import json
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from PIL import Image
from pmtiles.reader import Reader, MemorySource
from pmtiles.tile import Compression, TileType, zxy_to_tileid
from pmtiles.writer import Writer

spec = importlib.util.spec_from_file_location('overviews', Path(__file__).parents[1] / 'publish-imagery-overviews.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class OverviewTests(unittest.TestCase):
    def test_alpha_and_child_position(self):
        tile = Image.new('RGBA', (256, 256), (0, 0, 255, 0))
        tile.paste((255, 0, 0, 255), (0, 0, 127, 256))
        result = module.rgba(module.reduce_children([(1, 0, module.png(tile))]))
        self.assertEqual(result.getpixel((127, 20)), (0, 0, 0, 0))
        self.assertEqual(result.getpixel((128, 20)), (255, 0, 0, 255))
        self.assertEqual(result.getpixel((191, 20)), (255, 0, 0, 128))
        self.assertEqual(result.getpixel((192, 20)), (0, 0, 0, 0))
        self.assertEqual(result.getpixel((128, 128)), (0, 0, 0, 0))

    def test_wrong_dimensions_and_unbounded_world_cell(self):
        with self.assertRaises(ValueError):
            module.rgba(module.png(Image.new('RGBA', (512, 256))))
        with self.assertRaises(ValueError):
            module.tile_range(dict(min_lon_e7=-1800000000, min_lat_e7=-850000000, max_lon_e7=1800000000, max_lat_e7=850000000), 13)

    def test_roundtrip_resume_and_immutable_input(self):
        with tempfile.TemporaryDirectory(prefix='rockdev-overview-test-') as name:
            root = Path(name).resolve()
            directory = root / 'discovery/jobs/test/image'
            directory.mkdir(parents=True)
            source = root / 'published.pmtiles'
            with source.open('wb') as output:
                writer = Writer(output)
                for z, x, y in ((2, 1, 1), (3, 2, 2)):
                    writer.write_tile(zxy_to_tileid(z, x, y), module.png(Image.new('RGBA', (256, 256), (255, 30, 50, 255))))
                writer.finalize(dict(tile_type=TileType.PNG, tile_compression=Compression.NONE,
                    min_lon_e7=-900000000, min_lat_e7=0, max_lon_e7=0, max_lat_e7=665132604,
                    center_lon_e7=-450000000, center_lat_e7=330000000, center_zoom=2), {})
            artifact = module.retain(root, source)
            before = source.read_bytes()
            payload = dict(derivation=module.DERIVATION, publicationRevision='3', sourceSha256='a' * 64,
                           input=artifact, minimumSourceZoom=2, maximumSourceZoom=3)
            with patch.object(module, 'admit'):
                receipt = module.publish(payload, root, directory, 'sha256:' + 'b' * 64)
                repeated = module.publish(payload, root, directory, 'sha256:' + 'b' * 64)
            self.assertEqual(receipt['display'], repeated['display'])
            self.assertEqual(source.read_bytes(), before)
            data = (root / receipt['display']['key']).read_bytes()
            reader = Reader(MemorySource(data))
            self.assertEqual((reader.header()['min_zoom'], reader.header()['max_zoom']), (0, 1))
            self.assertEqual(reader.metadata()['input'], payload)
            self.assertEqual(reader.header()['addressed_tiles_count'], receipt['tileCount'])
            for key in ('root_offset', 'metadata_offset'):
                self.assertEqual(data[reader.header()[key] + 4:reader.header()[key] + 8], bytes(4))
            self.assertEqual(module.rgba(reader.get(1, 0, 0)).getpixel((150, 150)), (255, 30, 50, 255))
            self.assertEqual(module.rgba(reader.get(1, 0, 0)).getpixel((0, 0))[3], 0)
            self.assertIsNotNone(reader.get(0, 0, 0))
            verified = subprocess.run(['node', '--import', 'tsx', 'scripts/tests/verify-published-imagery-overview.ts', str(root)],
                                      cwd=Path(__file__).resolve().parents[2], input=json.dumps(receipt), text=True,
                                      stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60)
            self.assertEqual(verified.returncode, 0, verified.stderr)
            self.assertIn('immutable source binding verified', verified.stdout)
            with self.assertRaises(ValueError):
                module.artifact_path(root, dict(artifact, mediaType='image/tiff'))
            with self.assertRaises(ValueError):
                module.artifact_path(root, dict(artifact, byteSize=artifact['byteSize'] + 1))

    def test_reserve_blocks_before_output(self):
        with tempfile.TemporaryDirectory(prefix='rockdev-overview-reserve-') as name:
            with patch.object(module.os, 'statvfs') as disk:
                disk.return_value.f_bavail = 0
                disk.return_value.f_frsize = 4096
                disk.return_value.f_blocks = 100000
                with self.assertRaisesRegex(ValueError, 'reserve'):
                    module.admit(Path(name), Path(name), module.time.monotonic())


if __name__ == '__main__':
    unittest.main()
