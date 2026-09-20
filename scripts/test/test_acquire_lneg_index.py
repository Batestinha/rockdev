import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('carta_index', Path(__file__).parents[1]/'acquire-lneg-index.py')
module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)


class CompleteIndex(unittest.TestCase):
    def response(self, root, parameters, refresh=False):
        receipt = {'url': 'https://example.invalid/index', 'sha256': 'a'*64,
            'byteSize': 100, 'acquiredAt': '2026-09-20T00:00:00Z'}
        if 'returnCountOnly' in parameters:
            return {'count': 51}, receipt
        if 'returnIdsOnly' in parameters:
            return {'objectIdFieldName': 'OBJECTID', 'objectIds': list(range(1,52))}, receipt
        rows = [{'type': 'Feature', 'properties': {'OBJECTID': int(i), 'Codigo': '38-B'},
            'geometry': {'type': 'Polygon', 'coordinates': [[[0,0],[1,0],[1,1],[0,0]]]}}
            for i in parameters['objectIds'].split(',')]
        return {'type': 'FeatureCollection', 'features': rows}, receipt

    def test_full_inventory_spans_pages_and_retains_provenance(self):
        with tempfile.TemporaryDirectory() as temporary, patch.object(module, 'query', side_effect=self.response) as query:
            result = module.acquire(Path(temporary))
            receipt = json.loads(Path(result['receipt']).read_bytes())
            self.assertEqual(result['features'], 51)
            self.assertEqual(receipt['expectedFeatures'], receipt['importedFeatures'])
            self.assertEqual(len(receipt['pages']), 4)
            self.assertEqual(receipt['qualification'], 'SHEET_INDEX_ONLY')
            self.assertTrue(query.call_args.kwargs['refresh'])

    def test_missing_page_identifier_never_publishes_complete_snapshot(self):
        def incomplete(root, parameters, refresh=False):
            packet, receipt = self.response(root, parameters, refresh)
            if 'features' in packet:
                packet['features'].pop()
            return packet, receipt
        with tempfile.TemporaryDirectory() as temporary, patch.object(module, 'query', side_effect=incomplete):
            root = Path(temporary)
            with self.assertRaisesRegex(ValueError, 'identifiers differ'):
                module.acquire(root)
            self.assertEqual(list(root.glob('*.geojson')), [])

    def test_changed_inventory_and_duplicate_identifiers_are_rejected(self):
        def changed(root, parameters, refresh=False):
            packet, receipt = self.response(root, parameters, refresh)
            if refresh:
                packet['objectIds'][-1] = 100
            return packet, receipt
        with tempfile.TemporaryDirectory() as temporary, patch.object(module, 'query', side_effect=changed):
            with self.assertRaisesRegex(ValueError, 'changed during acquisition'):
                module.acquire(Path(temporary))
            self.assertEqual(list(Path(temporary).glob('*.geojson')), [])
        with self.assertRaisesRegex(ValueError, 'disagree'):
            module.validate_inventory([1, 1], 2)


if __name__ == '__main__': unittest.main()
