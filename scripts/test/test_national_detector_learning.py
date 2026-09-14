import hashlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

try:
    import numpy as np
    import rasterio
    from rasterio.warp import transform, transform_geom
except ImportError:
    np = None
ROOT=Path(__file__).resolve().parents[2]

@unittest.skipIf(np is None, 'native geospatial dependencies are required')
class NationalLearningTest(unittest.TestCase):
    def test_manual_channels_in_every_native_crs_and_nodata(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            for crs in (3763,5014,5015,5016):
                y,x=np.mgrid[0:64,0:64]
                z=(150+x*.3+y*.2+np.sin(x)*.8).astype('float32')
                z[:20,:20]=-9999
                path=root/'analysis.tif'
                with rasterio.open(path,'w',driver='GTiff',width=64,height=64,count=1,dtype='float32',
                  crs=f'EPSG:{crs}',transform=rasterio.transform.from_origin(0,128,2,2),nodata=-9999) as ds:ds.write(z,1)
                for point,eligible in [((64,64),'INCLUDED'),((16,112),'OUTSIDE_COVERAGE')]:
                    lon,lat=transform(f'EPSG:{crs}','EPSG:4326',[point[0]],[point[1]])
                    (root/'input.json').write_text(json.dumps({'work':{'cell':{'crs':f'EPSG:{crs}'}},'location':{'type':'Point','coordinates':[lon[0],lat[0]]}}))
                    subprocess.run([sys.executable,str(ROOT/'scripts/national-detector-learning.py'),'manual','--input',str(root/'input.json'),
                      '--output',str(root/'out.json'),'--analysis',str(path)],check=True,capture_output=True)
                    result=json.loads((root/'out.json').read_bytes());self.assertEqual(result['eligibility'],eligible)
                    if eligible=='INCLUDED':
                        self.assertEqual(set(result['channels']),{'slope','roughness','localRelief','curvature'})
                        self.assertTrue(all(len(values)==256 and all(np.isfinite(values)) for values in result['channels'].values()))

    def test_acquired_objects_remain_native_and_content_bound(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);native=root/'tile.tif';dgt=root/'dgt';osm=root/'osm';osm.mkdir();out=root/'out';out.mkdir()
            with rasterio.open(native,'w',driver='GTiff',width=100,height=100,count=1,dtype='float32',crs='EPSG:3763',
              transform=rasterio.transform.from_origin(0,50,.5,.5),nodata=-9999) as ds:ds.write(np.ones((100,100),dtype='float32')*73,1)
            checksum=hashlib.sha256(native.read_bytes()).hexdigest();key=f'sha256/{checksum[:2]}/{checksum}'
            obj=dgt/'objects'/key;obj.parent.mkdir(parents=True);os.link(native,obj)
            spec=importlib.util.spec_from_file_location('national_acquired',ROOT/'scripts/prepare-national-acquired-source.py');module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
            polygon={'type':'Polygon','coordinates':[[[0,0],[50,0],[50,50],[0,50],[0,0]]]}
            coverage=transform_geom('EPSG:3763','EPSG:4326',polygon)
            (osm/'receipt.json').write_text(json.dumps({'shards':[],'sourceSnapshot':'2026-09-12T20:21:58Z'}))
            work={'coverage':coverage,'receipt':{'objects':[{'gdalProfile':'DGT_MDT_50CM_GEOTIFF_V1','sha256':checksum,'objectKey':key,'byteSize':native.stat().st_size}]}}
            inventory=module.prepare(work,out,osm,dgt)
            self.assertEqual(inventory['assets'][0]['metricBounds'],[0,0,50,50]);self.assertEqual(inventory['assets'][0]['acquisitionObjectKey'],key)
            with obj.open('r+b') as f:f.seek(-1,2);f.write(b'X')
            with self.assertRaisesRegex(ValueError,'differ from the DGT receipt'):module.prepare(work,out,osm,dgt)

    def test_native_trainer_metrics_match_independent_typescript_reader(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);items=[]
            for index in range(360):
                truth=index%4!=0
                channels={k:[.9 if truth else .05]*256 for k in ['slope','roughness','localRelief','curvature']}
                items.append({'truth':truth,'channels':channels,'partition':'HOLDOUT' if index%3==0 else 'TRAIN'})
            work={'snapshotSha256':'abcd0123'+'0'*56,'snapshot':{'items':items}}
            (root/'work.json').write_text(json.dumps(work))
            command=[sys.executable,str(ROOT/'scripts/national-detector-learning.py'),'training','--input',str(root/'work.json'),'--output',str(root/'out.json')]
            subprocess.run(command,check=True,capture_output=True,timeout=180)
            script="""import {readFileSync} from 'node:fs';
import {RockdevCompactCnnModelSchema} from '@topomare/rockdev-contracts';
import {nationalModelMetrics} from './services/api/src/rockdev/national-training-service.ts';
import assert from 'node:assert/strict';
const input=JSON.parse(readFileSync(process.argv[1]));const result=JSON.parse(readFileSync(process.argv[2]));
assert.deepEqual(nationalModelMetrics(RockdevCompactCnnModelSchema.parse(result.model),input.snapshot.items),result.holdout);
assert.equal(result.seed,parseInt(input.snapshotSha256.slice(0,8),16));
assert.ok(result.holdout.truePositive>0);assert.equal(result.holdout.falsePositive,0);
"""
            subprocess.run(['node','--import','tsx','--input-type=module','-e',script,str(root/'work.json'),str(root/'out.json')],cwd=ROOT,check=True,capture_output=True,timeout=30)

if __name__=='__main__':unittest.main()
