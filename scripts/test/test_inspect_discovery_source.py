"""The acquisition bridge registers only checksum-verified native source products."""
import hashlib
import importlib.util
from pathlib import Path
import tempfile
import sys
import unittest
import uuid

import numpy as np
import rasterio
from rasterio.enums import ColorInterp

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))

SPEC=importlib.util.spec_from_file_location("inspect_discovery_source",Path(__file__).resolve().parents[1]/"inspect-discovery-source.py")
INSPECT=importlib.util.module_from_spec(SPEC);SPEC.loader.exec_module(INSPECT)


class DiscoverySourceInspectionTests(unittest.TestCase):
    def setUp(self):
        self.temporary=tempfile.TemporaryDirectory(prefix="rockdev-discovery-source-")
        self.root=Path(self.temporary.name)

    def tearDown(self):self.temporary.cleanup()

    def product(self,modality,colors=None,dtype=None,crs="EPSG:3763"):
        path=self.root/(modality+".tif")
        lidar=modality=="LIDAR"
        dtype=dtype or ("float32" if lidar else "uint8")
        with rasterio.open(path,"w",driver="GTiff",width=32,height=32,count=1 if lidar else 5,dtype=dtype,
                           crs=crs,transform=rasterio.transform.from_origin(-90000,-140000,.5 if lidar else .25,.5 if lidar else .25),
                           nodata=-9999 if lidar else None) as source:
            source.write(np.ones((source.count,32,32),dtype=dtype))
            if not lidar:source.colorinterp=colors or (ColorInterp.red,ColorInterp.green,ColorInterp.blue,ColorInterp.nir,ColorInterp.alpha)
        data=path.read_bytes();sha=hashlib.sha256(data).hexdigest();key=f"sha256/{sha[:2]}/{sha}"
        destination=self.root/key;destination.parent.mkdir(parents=True,exist_ok=True);path.rename(destination)
        return {"objectKey":key,"sha256":sha,"byteSize":len(data),"gdalProfile":"DGT_MDT_50CM_GEOTIFF_V1" if lidar else "DGT_ORTOS_2025_GEOTIFF_V1"}

    def work(self,objects):
        return {"cellId":str(uuid.uuid4()),"geography":{"type":"Polygon","coordinates":[[[-9.1,38.4],[-9,38.4],[-9,38.5],[-9.1,38.4]]]},
                "receipt":{"jobId":str(uuid.uuid4()),"receiptSha256":"a"*64,"completedAt":"2026-09-14T18:26:00.000Z","objects":objects}}

    def test_each_product_registers_an_independent_modality(self):
        result=INSPECT.inspect(self.work([self.product("LIDAR"),self.product("VISUAL")]),self.root,"sha256:"+"f"*64)
        self.assertEqual(result["status"],"COMPLETED")
        self.assertEqual([source["modality"] for source in result["sources"]],["LIDAR","VISUAL"])
        self.assertEqual([source["source"]["resolutionMetres"] for source in result["sources"]],[.5,.25])
        self.assertTrue(all(source["source"]["analysisAllowed"] for source in result["sources"]))
        self.assertTrue(all(source["source"]["acquiredAt"] is None for source in result["sources"]))

    def test_changed_acquired_bytes_cannot_be_registered(self):
        item=self.product("LIDAR");path=self.root/item["objectKey"]
        data=bytearray(path.read_bytes());data[-1]^=1;path.write_bytes(data)
        with self.assertRaisesRegex(ValueError,"checksum"):
            INSPECT.inspect(self.work([item]),self.root,"sha256:"+"f"*64)

    def test_native_compound_tm06_border_tile_is_registered(self):
        crs=(Path(__file__).parent/"fixtures/dgt-mdt-compound-crs.wkt").read_text()
        item=self.product("LIDAR",crs=crs)
        result=INSPECT.inspect(self.work([item]),self.root,"sha256:"+"f"*64)
        source=result["sources"][0]["source"]
        self.assertEqual(source["nativeCrs"],"EPSG:3763")
        self.assertEqual(source["assets"][0]["sha256"],item["sha256"])

    def test_other_horizontal_crs_and_vertical_feet_are_rejected(self):
        compound=(Path(__file__).parent/"fixtures/dgt-mdt-compound-crs.wkt").read_text()
        feet=compound.replace('UNIT["metre",1,AUTHORITY["EPSG","9001"]],AXIS["Up",UP]',
            'UNIT["foot",0.3048],AXIS["Up",UP]')
        # GeoTIFF writing normalizes an unnamed vertical datum to metres;
        # check rejection against the original CRS definition directly.
        self.assertFalse(INSPECT.matches_horizontal_crs(rasterio.crs.CRS.from_wkt(feet),"EPSG:3763"))
        for crs in ("EPSG:3857",compound.replace(',AUTHORITY["EPSG","3763"]','').replace('PARAMETER["false_easting",0]','PARAMETER["false_easting",10000]')):
            with self.subTest(crs=crs):
                item=self.product("LIDAR",crs=crs)
                with self.assertRaisesRegex(ValueError,"native metric profile"):
                    INSPECT.inspect(self.work([item]),self.root,"sha256:"+"f"*64)

    def test_undefined_reordered_and_nonbyte_five_band_products_are_rejected(self):
        for colors,dtype in [
            ((ColorInterp.red,ColorInterp.green,ColorInterp.blue,ColorInterp.undefined,ColorInterp.alpha),"uint8"),
            ((ColorInterp.blue,ColorInterp.green,ColorInterp.red,ColorInterp.nir,ColorInterp.alpha),"uint8"),
            ((ColorInterp.red,ColorInterp.green,ColorInterp.blue,ColorInterp.nir,ColorInterp.alpha),"uint16"),
        ]:
            with self.subTest(colors=colors,dtype=dtype):
                item=self.product("VISUAL",colors,dtype)
                with self.assertRaisesRegex(ValueError,"orthophoto bands"):
                    INSPECT.inspect(self.work([item]),self.root,"sha256:"+"f"*64)


if __name__=="__main__":unittest.main()
