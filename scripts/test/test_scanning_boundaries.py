import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location('boundaries',Path(__file__).resolve().parents[1]/'acquire-scanning-boundaries.py')
B=importlib.util.module_from_spec(spec);spec.loader.exec_module(B)
POLYGON={'type':'Polygon','coordinates':[[[-9,38],[-8.9,38],[-8.9,38.1],[-9,38.1],[-9,38]]]}

class BoundaryAcquisitionTests(unittest.TestCase):
    def test_missing_mapserver_geometry_is_not_a_complete_feature(self):
        with self.assertRaisesRegex(ValueError,'no geometry'):
            B.normalize_feature({'id':1,'properties':{'OBJECTID':1},'geometry':None})

    def test_featureserver_polygons_and_geometry_collection_members(self):
        collection={'type':'GeometryCollection','geometries':[POLYGON,{'type':'GeometryCollection','geometries':[{'type':'Point','coordinates':[-9,38]}]}]}
        feature=B.normalize_feature({'id':'REN.12','properties':{},'geometry':collection})
        self.assertEqual(feature['geometry']['type'],'MultiPolygon')
        self.assertEqual(json.loads(json.dumps(feature['geometry']['coordinates'])),[POLYGON['coordinates']])
        self.assertEqual(feature['id'],'REN.12')

    def test_stable_identifiers_override_query_generated_arcgis_rows(self):
        feature=B.normalize_feature({'id':8,'properties':{'id':1,'ESRI_OID':8},'geometry':POLYGON},'id')
        self.assertEqual(feature['id'],'1')

    def test_large_ren_collection_retains_all_polygons(self):
        # More than a thousand members, including non-area data, reproduces the
        # shape of the large REN response without depending on its live service.
        geometry={'type':'GeometryCollection','geometries':[
            {'type':'Polygon','coordinates':[[[-9+x*.00002,38],[-8.99999+x*.00002,38],[-8.99999+x*.00002,38.00001],[-9+x*.00002,38.00001],[-9+x*.00002,38]]]}
            for x in range(1200)]}
        feature=B.normalize_feature({'id':'REN.large','properties':{},'geometry':geometry})
        self.assertEqual(len(feature['geometry']['coordinates']),1200)

    def test_interrupted_pagination_never_writes_a_complete_manifest(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary)
            def fetch(url,path,maximum=B.MAX_PAGE):
                if path.name=='identifiers.json':data={'objectIdFieldName':'OBJECTID','objectIds':list(range(1,52))}
                elif 'offset-0' in path.name:data={'features':[{'id':i,'properties':{'OBJECTID':i},'geometry':POLYGON} for i in range(1,51)]}
                else:raise TimeoutError('interrupted official page')
                path.write_text(json.dumps(data));return {'url':url,'sha256':'a'*64,'byteSize':path.stat().st_size,'acquiredAt':'2026-09-20T00:00:00Z'}
            with patch.object(B,'fetch',side_effect=fetch):
                with self.assertRaisesRegex(TimeoutError,'interrupted'):B.acquire('REFLOA-RF',root)
            self.assertFalse((root/'REFLOA-RF/manifest.json').exists())
            progress=json.loads((root/'REFLOA-RF/progress.json').read_bytes())
            self.assertEqual(progress['status'],'FAILED');self.assertTrue(progress['required']);self.assertEqual(progress['features'],50)

if __name__=='__main__':unittest.main()
