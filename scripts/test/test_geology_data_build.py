import contextlib
import gzip
import importlib.util
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import urlparse, parse_qs


def module(name, filename):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).parents[1] / filename)
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


source = module('geology_source', 'build-lneg-geology-source.py')
coverage = module('geology_coverage', 'prepare-lneg-geology-coverage.py')


def feature(identity, west=-9.43, south=38.77):
    east, north = west + .002, south + .002
    return {'type': 'Feature', 'id': identity,
            'properties': {'unit_featurename': 'Granito', 'representativelithology_label': 'granite'},
            'geometry': {'type': 'Polygon', 'coordinates': [[[west, south], [east, south],
                [east, north], [west, north], [west, south]]]}}


def provider(url):
    parsed = urlparse(url)
    collection = parsed.path.split('/')[2]
    if not parsed.path.endswith('/items'):
        return source.canonical({'id': collection})
    query = parse_qs(parsed.query)
    offset = int(query.get('offset', ['0'])[0])
    items = [feature('1'), feature('2', -31.26, 39.49)]
    selected = items[:1] if 'offset' not in query else items[offset:offset + 1]
    return source.canonical({'type': 'FeatureCollection', 'features': selected,
        'numberMatched': 2, 'numberReturned': len(selected), 'timeStamp': '2026-09-29T00:00:00Z'})


class GeologyBuildTests(unittest.TestCase):
    def test_restart_keeps_receipted_source_and_all_island_units(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            calls = []
            def interrupted(url):
                calls.append(url)
                if 'offset=1' in url:
                    raise OSError('simulated interruption')
                return provider(url)
            with patch.object(source, 'fetch', interrupted), contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaises(OSError):
                    source.acquire(directory)
            def resumed(url):
                self.assertNotIn(source.COLLECTIONS[0][1] + '/items?f=json&offset=0', url,
                                 'completed source pages must not be fetched again')
                return provider(url)
            with patch.object(source, 'fetch', resumed), contextlib.redirect_stdout(io.StringIO()):
                source.acquire(directory)
            with sqlite3.connect(directory / 'geology.staging.sqlite') as db:
                self.assertEqual(db.execute('SELECT count(*) FROM units').fetchone()[0], 6)
                self.assertEqual(db.execute('SELECT count(*) FROM receipts').fetchone()[0], 6)
                bounds = json.loads(db.execute("SELECT value FROM metadata WHERE key='bounds'").fetchone()[0])
                self.assertLess(bounds[0], -31)
            with (patch.object(source, 'fetch', side_effect=AssertionError('completed acquisition must be offline')),
                  contextlib.redirect_stdout(io.StringIO())):
                source.acquire(directory)
            page = next((directory / 'source' / '50000').glob('0*.json'))
            page.write_bytes(b'changed source')
            with self.assertRaisesRegex(ValueError, 'checksum changed'):
                source.verify_source(directory)

    def test_changing_inventory_is_rejected_and_not_marked_complete(self):
        with tempfile.TemporaryDirectory() as temporary:
            def changing(url):
                value = json.loads(provider(url))
                if 'offset=1' in url:
                    value['numberMatched'] = 3
                return source.canonical(value)
            with patch.object(source, 'fetch', changing), contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaisesRegex(ValueError, 'inventory changed'):
                    source.acquire(Path(temporary))
            with sqlite3.connect(Path(temporary) / 'geology.staging.sqlite') as db:
                self.assertIsNone(db.execute("SELECT value FROM metadata WHERE key='source_complete'").fetchone())

    def test_sparse_cover_retains_islands_without_covering_the_atlantic(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            with patch.object(source, 'fetch', provider), contextlib.redirect_stdout(io.StringIO()):
                source.acquire(directory)
                coverage.prepare(directory / 'geology.staging.sqlite')
                coverage.prepare(directory / 'geology.staging.sqlite')
            with sqlite3.connect(directory / 'geology.staging.sqlite') as db:
                cells = set(db.execute('SELECT x,y FROM source_coverage'))
                self.assertIn((coverage.tile_x(-9.429), coverage.tile_y(38.771)), cells)
                self.assertIn((coverage.tile_x(-31.259), coverage.tile_y(39.491)), cells)
                self.assertNotIn((coverage.tile_x(-20), coverage.tile_y(39)), cells)
                self.assertLess(len(cells), 8)

    def test_coordinates_holes_and_original_unit_identity_are_preserved(self):
        value = feature('original-id')
        hole = [[-9.4295,38.7705],[-9.4285,38.7705],[-9.4285,38.7715],[-9.4295,38.7715],[-9.4295,38.7705]]
        value['geometry']['coordinates'].append(hole)
        identity, bounds, packet = source.normalized(value, source.COLLECTIONS[0][1], 50000)
        decoded = json.loads(gzip.decompress(packet))
        self.assertEqual(identity, 'original-id')
        self.assertEqual(decoded['geometry'], value['geometry'])
        self.assertEqual(decoded['unit']['lithology'], 'granite')
        self.assertEqual(decoded['bounds'], bounds)
        value['geometry']['coordinates'][0][-1] = [-9,38]
        with self.assertRaisesRegex(ValueError, 'open ring'):
            source.normalized(value, source.COLLECTIONS[0][1], 50000)


if __name__ == '__main__':
    unittest.main()
