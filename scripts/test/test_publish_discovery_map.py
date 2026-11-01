import importlib.util
import io
from pathlib import Path
import tempfile
import unittest

import numpy as np
from PIL import Image
import rasterio
from rasterio.transform import from_origin

spec=importlib.util.spec_from_file_location('publisher',Path(__file__).parents[1]/'publish-discovery-map.py')
publisher=importlib.util.module_from_spec(spec)
spec.loader.exec_module(publisher)
# Shared CI runners keep less than the production 20% free (production default).
publisher.RESERVE_FRACTION=0

class MapPublicationTests(unittest.TestCase):
    def test_numeric_values_and_holes_are_independent_of_style(self):
        values=np.array([[0,-12.5],[100,42.25]],dtype='float32')
        valid=np.array([[True,True],[False,True]])
        rgba=np.array(Image.open(io.BytesIO(publisher.numeric(values,valid))))
        packed=rgba[:,:,:3].astype('uint32')
        decoded=(packed[:,:,0]*65536+packed[:,:,1]*256+packed[:,:,2])/256-32768
        np.testing.assert_allclose(decoded[valid],values[valid]);self.assertEqual(rgba[1,0,3],0)
        slope=np.array(Image.open(io.BytesIO(publisher.numeric(values.clip(0,90),valid,True))))
        self.assertEqual(slope[0,0,3],255)

    def test_native_slope_uses_halo_and_keeps_nodata(self):
        heights=np.indices((7,7))[1].astype('float32')*2
        valid=np.ones_like(heights,dtype=bool)
        slope,shade=publisher.derivatives(heights,valid,2)
        np.testing.assert_allclose(slope,45);self.assertTrue(np.isfinite(shade).all())
        valid[3,3]=False;slope,_=publisher.derivatives(heights,valid,2)
        self.assertEqual(np.isnan(slope).sum(),9)

    def test_checkpoint_resume_preserves_evidence_and_owned_area(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);source=root/'source.tif';directory=root/'work'
            data=np.zeros((130,130),dtype='float32');data[20:30,20:30]=np.nan
            with rasterio.open(source,'w',driver='GTiff',width=130,height=130,count=1,dtype='float32',
                crs='EPSG:3763',transform=from_origin(-4,516,4,4),nodata=np.nan) as raster:raster.write(data,1)
            artifact=publisher.retain(root,source,'image/tiff')
            work={'scanJobId':'10000000-0000-4000-8000-000000000001','modality':'LIDAR','derivation':publisher.DERIVATION,
                'preparation':{'sourceManifestSha256':'a'*64,'source':{'resolutionMetres':4,'nativeCrs':'EPSG:3763'},
                    'cell':{'bounds':[0,0,512,512]}},'raster':artifact}
            partial=publisher.publish(work,root,directory,'sha256:'+'b'*64,maximum_seconds=0)
            self.assertEqual(partial['status'],'CHECKPOINT');checkpoint=partial['checkpoint']
            self.assertEqual(partial['totalCorePixels'],128**2);self.assertEqual(partial['validCorePixels'],128**2-100)
            complete=publisher.publish(work,root,directory,'sha256:'+'b'*64)
            self.assertEqual(complete['status'],'COMPLETED')
            self.assertEqual(complete['terrainStatistics']['meanSlopeDegrees'],0)
            self.assertEqual(complete['terrainStatistics']['roughnessMetres'],0)
            self.assertGreater(complete['terrainStatistics']['validPixels'],0)
            self.assertEqual({p['kind'] for p in complete['products']},{'ELEVATION','SLOPE','HILLSHADE','COVERAGE'})
            self.assertEqual(publisher.sha(root/checkpoint['key']),checkpoint['sha256'])
            repeat=publisher.publish(work,root,directory,'sha256:'+'b'*64)
            self.assertEqual(complete['products'],repeat['products'])
            self.assertEqual(publisher.sha(root/artifact['key']),artifact['sha256'])

if __name__=='__main__':unittest.main()
