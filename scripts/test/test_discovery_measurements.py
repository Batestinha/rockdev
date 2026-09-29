import importlib.util
import tempfile
import unittest
from pathlib import Path
import numpy as np
import rasterio
from rasterio.transform import from_origin


def module(name):
    specification=importlib.util.spec_from_file_location(name.replace('-','_'),Path(__file__).resolve().parents[1]/(name+'.py'))
    value=importlib.util.module_from_spec(specification);specification.loader.exec_module(value);return value

class NativeMeasurements(unittest.TestCase):
    def test_matches_retired_publisher_without_producing_display_files(self):
        measurement=module('measure-discovery-cell');publisher=module('publish-discovery-map')
        from discovery_ml import retain_artifact
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);path=root/'analysis.tif';shape=(1152,1152)
            rows,columns=np.indices(shape,dtype='float32');data=rows*.07+columns*.15
            data[200:220,230:247]=-9999
            with rasterio.open(path,'w',driver='GTiff',count=1,width=shape[1],height=shape[0],dtype='float32',
                crs='EPSG:3763',transform=from_origin(0,576,.5,.5),nodata=-9999) as out:
                out.write(data,1);out.update_tags(source_manifest_sha256='a'*64)
            artifact=retain_artifact(root,path,'image/tiff');core=[32,32,544,544]
            request={'raster':artifact,'sourceId':'fixture','sourceSha256':'a'*64,'crs':'EPSG:3763',
                'resolutionMetres':.5,'coreBounds':core}
            actual=measurement.measure(request,root)
            self.assertEqual(actual['totalCorePixels'],1024**2)
            self.assertEqual(actual['validCorePixels'],1024**2-20*17)
            self.assertEqual(list(root.glob('*.pmtiles')),[])
            comparison=root/'legacy-comparison';comparison.mkdir()
            with rasterio.open(path) as source:
                slopes,_=publisher.native_derivatives(source,comparison)
                with rasterio.open(slopes) as slope:
                    expected=publisher.terrain_statistics(source,slope,core)
            self.assertEqual(actual['terrainStatistics'],expected)
            self.assertEqual(actual['rasterSha256'],artifact['sha256'])
            with self.assertRaisesRegex(ValueError,'differs'):
                measurement.measure({**request,'sourceSha256':'b'*64},root)
            scenes=module('prepare-discovery-scenes').prepare({**request,'modality':'LIDAR','regularGrid':True},root,root/'scenes')
            self.assertGreater(len(scenes['scenes']),1)
            from discovery_ml import resolve_artifact
            with rasterio.open(path) as source:
                for registration in scenes['scenes']:
                    with rasterio.open(resolve_artifact(root,registration['scene']['raster'])) as crop:
                        column=int(crop.tags()['original_window_column']);row=int(crop.tags()['original_window_row'])
                        self.assertGreater(column,0);self.assertGreater(row,0)
                        self.assertEqual(registration['scene']['window']['column'],0)
                        self.assertEqual(crop.transform,source.window_transform(rasterio.windows.Window(column,row,crop.width,crop.height)))
                        expected=source.read(1,window=rasterio.windows.Window(column,row,crop.width,crop.height),masked=True)
                        np.testing.assert_array_equal(crop.read(1,masked=True).mask,np.ma.getmaskarray(expected))
                        np.testing.assert_array_equal(crop.read(1),expected.filled(-9999))
                        self.assertEqual(list(root.rglob('*.msk')),[])
