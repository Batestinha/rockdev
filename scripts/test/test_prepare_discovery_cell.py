import hashlib
import importlib.util
from pathlib import Path
import tempfile
import sys
import unittest
import numpy as np
import rasterio
from rasterio.warp import transform_geom

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'scripts'))
spec = importlib.util.spec_from_file_location('prepare_discovery', ROOT/'scripts/prepare-national-detector-cell.py')
P = importlib.util.module_from_spec(spec); spec.loader.exec_module(P)

class PrepareDiscoveryTest(unittest.TestCase):
    def test_masks_mapped_settlement_pixels_before_native_scanning(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);work=self.fixture(root)
            work['settlementMask']=transform_geom('EPSG:3763','EPSG:4326',
                {'type':'Polygon','coordinates':[[[0,0],[8,0],[8,16],[0,16],[0,0]]]})
            result=P.prepare(work,root,root/'prepared')
            with rasterio.open(result['analysisPath']) as source:
                self.assertEqual(float(next(source.sample([(5.25,10.75)]))[0]),-9999)
                self.assertEqual(float(next(source.sample([(12.25,10.75)]))[0]),0)

    def test_partial_geology_mask_attests_source_and_policy_pixels(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);work=self.fixture(root)
            work['scanPolicyMask']={'sha256':'b'*64,'geometry':transform_geom('EPSG:3763','EPSG:4326',
                {'type':'Polygon','coordinates':[[[0,0],[12,0],[12,16],[0,16],[0,0]]]})}
            result=P.prepare(work,root,root/'prepared')
            with rasterio.open(result['analysisPath']) as source:
                tags=source.tags()
                self.assertEqual(tags['policy_mask_sha256'],'b'*64)
                self.assertEqual(int(tags['source_valid_core_pixels']),1024)
                self.assertEqual(int(tags['policy_excluded_core_pixels']),768)
                self.assertEqual(int(tags['eligible_valid_core_pixels']),256)
                self.assertEqual(float(next(source.sample([(5.25,10.75)]))[0]),-9999)
                self.assertEqual(float(next(source.sample([(14.25,10.75)]))[0]),0)

    def test_full_mask_reports_policy_absence_even_when_source_was_valid(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);work=self.fixture(root)
            work['scanPolicyMask']={'sha256':'c'*64,'geometry':transform_geom('EPSG:3763','EPSG:4326',
                {'type':'Polygon','coordinates':[[[0,0],[16,0],[16,16],[0,16],[0,0]]]})}
            result=P.prepare(work,root,root/'prepared')
            self.assertEqual(result['validCorePixels'],0)
            self.assertEqual(result['policyCoverage']['sourceValidCorePixels'],1024)
            self.assertEqual(result['policyCoverage']['eligibleValidCorePixels'],0)
            self.assertEqual(result['policyCoverage']['maskSha256'],'c'*64)

    def fixture(self, root, crs='EPSG:3763'):
        path=root/'native.tif'
        z=np.zeros((32,32),dtype='float32');z[10:14,10:14]=3
        with rasterio.open(path,'w',driver='GTiff',width=32,height=32,count=1,dtype='float32',crs=crs,
            transform=rasterio.transform.from_origin(0,16,.5,.5),nodata=-9999) as f:f.write(z,1)
        return {'source':{'sourceId':'fixture','sourceVersion':'fixture-v1','nativeCrs':'EPSG:3763','resolutionMetres':.5,'verticalDatum':'fixture',
            'assets':[{'fileName':'native.tif','sha256':hashlib.sha256(path.read_bytes()).hexdigest(),'byteSize':path.stat().st_size,'metricBounds':[0,0,16,16]}]},
            'cell':{'bounds':[0,0,512,512],'haloMetres':256},'sourceManifestSha256':'f'*64}

    def test_native_amplitude_resolution_nodata_and_manifest_binding(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);work=self.fixture(root)
            result=P.prepare(work,root,root/'prepared')
            self.assertEqual(result['sourceSha256'],'f'*64)
            self.assertEqual(result['resolutionMetres'],.5)
            self.assertEqual(result['coreBounds'],[0,0,512,512])
            self.assertEqual(result['coveredCells'],32*32)
            with rasterio.open(result['analysisPath']) as d:
                self.assertEqual(d.res,(.5,.5))
                self.assertEqual(float(next(d.sample([(5.25,10.75)]))[0]),3)
                self.assertEqual(float(next(d.sample([(100,100)]))[0]),-9999)
                self.assertEqual(d.tags()['source_manifest_sha256'],'f'*64)

    def test_refuses_corrupt_or_unsafe_source_bindings(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);work=self.fixture(root)
            work['source']['assets'][0]['sha256']='0'*64
            with self.assertRaisesRegex(ValueError,'digest'):
                P.prepare(work,root,root/'prepared')
            work['source']['assets'][0]['fileName']='../native.tif'
            with self.assertRaisesRegex(ValueError,'unsafe'):
                P.prepare(work,root,root/'prepared')

    def test_empty_core_is_terminal_even_when_halo_contains_data(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);work=self.fixture(root)
            work['cell']['bounds']=[16,0,528,512]
            result=P.prepare(work,root,root/'prepared')
            self.assertEqual(result['contract'],'topomare.rockdev.discovery-empty-cell.v1')
            self.assertEqual(result['validCorePixels'],0)
            self.assertEqual(result['sourceSha256s'],[work['source']['assets'][0]['sha256']])
            self.assertFalse((root/'prepared/analysis.tif').exists())
            self.assertTrue((root/'prepared/preparation.json').exists())

    def test_compound_tm06_preserves_heights_and_grid(self):
        crs=(Path(__file__).parent/'fixtures/dgt-mdt-compound-crs.wkt').read_text()
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);work=self.fixture(root,crs=crs)
            result=P.prepare(work,root,root/'prepared')
            self.assertEqual(result['coveredCells'],32*32)
            with rasterio.open(result['analysisPath']) as d:
                self.assertEqual(str(d.crs),'EPSG:3763')
                self.assertEqual(float(next(d.sample([(5.25,10.75)]))[0]),3)
                self.assertEqual(float(next(d.sample([(100,100)]))[0]),-9999)
    def test_does_not_accept_misaligned_or_unbounded_cores(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);work=self.fixture(root)
            for bounds in ([.1,0,512.1,512],[0,0,2001,512],[0,0,1,512]):
                work['cell']['bounds']=bounds
                with self.assertRaisesRegex(ValueError,'scheduling core'):
                    P.prepare(work,root,root/'prepared')
            work['cell']['bounds']=[0,0,512,512]
            work['profile']={'algorithm':'CLIFF_TOE_APRON_GRID_V2'}
            with self.assertRaisesRegex(ValueError,'retired detector profiles'):
                P.prepare(work,root,root/'prepared')

if __name__=='__main__':unittest.main()
