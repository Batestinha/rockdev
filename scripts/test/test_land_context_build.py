import importlib.util
import json
from pathlib import Path
import sqlite3
import struct
import tempfile
import unittest
from shapely.geometry import Polygon, MultiPolygon
from shapely import to_wkb, from_geojson
from shapely.ops import unary_union
import gzip

spec=importlib.util.spec_from_file_location('land',Path(__file__).parents[1]/'build-land-context.py')
land=importlib.util.module_from_spec(spec);spec.loader.exec_module(land)

def package(path, records):
    db=sqlite3.connect(path)
    db.executescript('CREATE TABLE gpkg_geometry_columns(table_name TEXT,column_name TEXT,srs_id INTEGER,geometry_type_name TEXT); INSERT INTO gpkg_geometry_columns VALUES(\'Baldios\',\'geom\',3763,\'MULTIPOLYGON\'); CREATE TABLE Baldios(fid INTEGER PRIMARY KEY,geom BLOB,BAL_ID INTEGER,BAL_NUM TEXT);')
    for i,(identity,shape) in enumerate(records):
        blob=b'GP'+bytes([0,1])+struct.pack('<i',3763)+to_wkb(shape)
        db.execute('INSERT INTO Baldios VALUES(?,?,?,?)',(i,blob,identity,'BAL-'+str(identity)))
    db.commit();db.close()

class LandBuildTests(unittest.TestCase):
    def test_inventory_original_attributes_and_holes(self):
        with tempfile.TemporaryDirectory(prefix='rockdev-land-fixture-') as root:
            root=Path(root);source=root/'source.gpkg';out=root/'context.sqlite'
            shape=MultiPolygon([Polygon([(0,0),(100,0),(100,100),(0,100)],holes=[[(20,20),(40,20),(40,40),(20,40)]]),Polygon([(200,0),(210,0),(210,10),(200,10)])])
            package(source,[(7,shape)])
            count,parts=land.build(source,out,'ifap-baldios2025','fixture','a'*64,'2026-10-12T00:00:00Z','b'*64)
            self.assertEqual((count,parts),(1,2))
            db=sqlite3.connect(out)
            self.assertEqual(json.loads(db.execute('SELECT properties FROM features').fetchone()[0])['BAL_NUM'],'BAL-7')
            shapes=[from_geojson(gzip.decompress(r[0])) for r in db.execute('SELECT geometry FROM parts')]
            self.assertEqual(sum(len(s.interiors) for s in shapes),1)
            self.assertEqual(json.loads(db.execute("SELECT value FROM metadata WHERE key='source_complete'").fetchone()[0]),True)
            db.close()
    def test_duplicate_identity_or_invalid_polygon_never_seals(self):
        for records in [[(7,Polygon([(0,0),(10,0),(10,10),(0,10)]))]*2,[(7,Polygon([(0,0),(10,10),(0,10),(10,0)]))]]:
            with tempfile.TemporaryDirectory(prefix='rockdev-land-fixture-') as root:
                root=Path(root);source=root/'source.gpkg';out=root/'context.sqlite';package(source,records)
                with self.assertRaises((ValueError,sqlite3.IntegrityError)):
                    land.build(source,out,'ifap-baldios2025','fixture','a'*64,'2026-10-12T00:00:00Z','b'*64)
                db=sqlite3.connect(out);self.assertEqual(db.execute("SELECT count(*) FROM metadata WHERE key='source_complete'").fetchone()[0],0);db.close()
    def test_lossless_subdivision_of_large_geometry(self):
        import math
        shape=Polygon([(math.cos(i/18000*math.tau),math.sin(i/18000*math.tau)) for i in range(18000)])
        pieces=[from_geojson(gzip.decompress(packet)) for _,packet in land.parts(shape)]
        self.assertGreater(len(pieces),1)
        self.assertLess(shape.symmetric_difference(unary_union(pieces)).area,1e-12)
        self.assertTrue(all(len(land.canonical(s.__geo_interface__))<=512*1024 for s in pieces))
if __name__=='__main__':unittest.main()
