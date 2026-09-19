"""Native imagery coverage must not confuse NIR/black pixels with alpha."""
import importlib.util
from pathlib import Path
import tempfile
import sys
import unittest

import numpy as np
import rasterio
from rasterio.enums import ColorInterp
from rasterio.warp import transform_geom

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))

SPEC=importlib.util.spec_from_file_location("prepare_discovery_imagery",Path(__file__).resolve().parents[1]/"prepare-discovery-imagery.py")
PREPARE=importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PREPARE)


class ImageryPreparationTests(unittest.TestCase):
    def test_masks_settlement_alpha_before_visual_scanning(self):
        work=self.fixture(3)
        work['settlementMask']=transform_geom('EPSG:3763','EPSG:4326',
            {'type':'Polygon','coordinates':[[[-90000,-140016],[-89992,-140016],[-89992,-140000],[-90000,-140000],[-90000,-140016]]]})
        result=PREPARE.prepare(work,self.root,self.root/'prepared',self.root)
        with rasterio.open(result['analysisPath']) as source:
            self.assertEqual(int(source.read(4)[20,20]),0)
            self.assertEqual(int(source.read(4)[20,48]),255)

    def setUp(self):
        self.temporary=tempfile.TemporaryDirectory(prefix="rockdev-discovery-imagery-")
        self.root=Path(self.temporary.name)
        self.bounds=[-90000,-140016,-89984,-140000]

    def tearDown(self):self.temporary.cleanup()

    def fixture(self,count,nir=False,internal_mask=False):
        values=np.zeros((count,64,64),dtype=np.uint8)
        if count==5:values[4,8:,:]=255
        if count==4 and not nir:values[3,8:,:]=255
        with rasterio.Env(GDAL_TIFF_INTERNAL_MASK=True),rasterio.open(self.root/"image.tif","w",driver="GTiff",width=64,height=64,count=count,dtype="uint8",crs="EPSG:3763",
                           transform=rasterio.transform.from_origin(self.bounds[0],self.bounds[3],.25,.25)) as source:
            source.write(values)
            source.colorinterp=(ColorInterp.red,ColorInterp.green,ColorInterp.blue)+((ColorInterp.nir,ColorInterp.alpha) if count==5 else
                ((ColorInterp.nir if nir else ColorInterp.alpha,) if count==4 else ()))
            if internal_mask:
                mask=np.zeros((64,64),dtype=np.uint8);mask[8:,:]=255;source.write_mask(mask)
        source={"sourceId":"fixture","nativeCrs":"EPSG:3763","resolutionMetres":.25,"analysisAllowed":True,
                "assets":[{"fileName":"image.tif","sha256":"b"*64,"metricBounds":self.bounds},
                          {"fileName":"outside-not-downloaded.tif","sha256":"c"*64,"metricBounds":[0,0,16,16]}]}
        return {"source":source,"cell":{"bounds":self.bounds,"haloMetres":2},"sourceManifestSha256":"a"*64}

    def test_five_band_source_uses_alpha_not_nir(self):
        result=PREPARE.prepare(self.fixture(5),self.root,self.root/"prepared",self.root)
        self.assertEqual(result["coveredCells"],56*64)
        with rasterio.open(result["analysisPath"]) as source:
            self.assertEqual(source.colorinterp,(ColorInterp.red,ColorInterp.green,ColorInterp.blue,ColorInterp.alpha))
            self.assertEqual(int(source.read(4)[20,20]),255)
            self.assertEqual(int(source.read(1)[20,20]),0)
            self.assertEqual(int(source.read(4)[0,0]),0)
            self.assertEqual(source.tags()["source_manifest_sha256"],"a"*64)

    def test_opaque_black_rgb_remains_valid(self):
        result=PREPARE.prepare(self.fixture(3),self.root,self.root/"prepared",self.root)
        self.assertEqual(result["coveredCells"],64*64)
        with rasterio.open(result["analysisPath"]) as source:
            self.assertEqual(int(source.read(4)[20,20]),255)
            self.assertEqual(int(source.read(4)[0,0]),0)

    def test_four_band_nir_is_not_opacity_and_internal_mask_is_preserved(self):
        result=PREPARE.prepare(self.fixture(4,nir=True,internal_mask=True),self.root,self.root/"prepared",self.root)
        self.assertEqual(result["coveredCells"],56*64)
        with rasterio.open(result["analysisPath"]) as source:
            self.assertEqual(int(source.read(4)[20,20]),255)
            self.assertEqual(int(source.read(4)[10,20]),0)

    def test_rgba_uses_explicit_alpha(self):
        result=PREPARE.prepare(self.fixture(4),self.root,self.root/"prepared",self.root)
        self.assertEqual(result["coveredCells"],56*64)

    def test_unknown_extra_band_is_not_assumed_to_be_nir(self):
        work=self.fixture(5)
        with rasterio.open(self.root/"image.tif","r+") as source:
            source.colorinterp=(ColorInterp.red,ColorInterp.green,ColorInterp.blue,ColorInterp.undefined,ColorInterp.alpha)
        with self.assertRaisesRegex(ValueError,"orthophoto bands"):
            PREPARE.prepare(work,self.root,self.root/"prepared",self.root)


if __name__=="__main__":unittest.main()
