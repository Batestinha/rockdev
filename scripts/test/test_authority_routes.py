import importlib.util,json,pathlib,unittest
import subprocess,tempfile
from unittest.mock import patch
p=pathlib.Path(__file__).parents[1]/'import-authority-routes.py';s=importlib.util.spec_from_file_location('routes',p);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)
class Routes(unittest.TestCase):
 def test_projected_multipart_branches(self):
  data={'type':'FeatureCollection','crs':{'properties':{'name':'urn:ogc:def:crs:EPSG::3763'}},'features':[{'properties':{'nome':'PR1'},'geometry':{'type':'MultiLineString','coordinates':[[[0,100000],[100,100100]],[[100,100100],[200,100200]]]}}]}
  g,n=m.geojson(json.dumps(data));self.assertEqual(len(g['coordinates']),2);self.assertLess(g['coordinates'][0][0][0],-7);self.assertEqual(n,['PR1'])
  del data['crs']
  with self.assertRaises(ValueError):m.geojson(json.dumps(data))
 def test_gpx_segments_and_routes_not_waypoints(self):
  g,n=m.gpx(b'<gpx><wpt lat="40" lon="-8"/><trk><name>route</name><trkseg><trkpt lat="40" lon="-8"/><trkpt lat="40.1" lon="-8.1"/></trkseg><trkseg><trkpt lat="40.2" lon="-8.2"/><trkpt lat="40.3" lon="-8.3"/></trkseg></trk><rte><rtept lat="41" lon="-8"/><rtept lat="41.1" lon="-8.1"/></rte></gpx>')
  self.assertEqual(len(g['coordinates']),3);self.assertEqual(n,['route'])
  with self.assertRaises(ValueError):m.gpx(b'<!DOCTYPE gpx [<!ENTITY a "bad">]><gpx/>')
 def test_invalid_geometry_and_safe_downloads(self):
  for lines in [[],[[[0,0],[1,1]]],[[[-8,40],[-8,40]]],[[[-8,40],[float('nan'),41]]]]:
   with self.assertRaises(ValueError):m.geometry(lines)
  for url in ['http://dados.gov.pt/data','https://dados.gov.pt@evil.example/a','https://dados.gov.pt/a#b']:
   with self.assertRaises(ValueError):m.safe_url(url)
 def test_arcgis_strict_filter_and_completeness(self):
  def fetch(url):
   if url==m.POLICY:return b'public policy'
   if url.endswith('?f=json'):return b'{}'
   if 'returnIdsOnly' in url:return b'{"objectIds":[1],"objectIdFieldName":"id"}'
   return json.dumps({'features':[{'attributes':{'id':1,'tipo':'BTT','nome':'Wrong'},'geometry':{'paths':[[[-8,40],[-8.1,40.1]]]}}]}).encode()
  with self.assertRaisesRegex(ValueError,'Wrong route type'):m.acquire('icnf',fetch)
  def missing(url):return b'{"features":[]}' if 'objectIds=' in url else fetch(url)
  with self.assertRaisesRegex(ValueError,'Missing ArcGIS'):m.acquire('icnf',missing)
 def test_municipal_publisher_and_missing_inventory(self):
  with self.assertRaises(ValueError):m.acquire('mirandela',lambda u:b'{"organization":{"name":"OSM"}}')
  with self.assertRaises(ValueError):m.gpx_links(b'<html>Unavailable</html>')
  self.assertEqual(m.gpx_links(b'<a href="/test/pr2cnt.gpx">route</a>'),['https://www.cm-cantanhede.pt/test/pr2cnt.gpx'])
 def test_sparse_archive_header_requires_successful_reverification(self):
  with tempfile.TemporaryDirectory(prefix='rockdev-authority-fixture-') as root:
   archive=pathlib.Path(root)/'routes.pmtiles'
   replies=[subprocess.CompletedProcess([],1,'header MinZoom=0 does not match min tile z 2',''),
    subprocess.CompletedProcess([],0,json.dumps({'minzoom':0,'maxzoom':14,'tile_type':'mvt'}),''),
    subprocess.CompletedProcess([],0),subprocess.CompletedProcess([],0)]
   with patch.object(m.subprocess,'run',side_effect=replies) as run:
    m.verify_archive(archive,'pmtiles')
   self.assertEqual(json.loads((pathlib.Path(root)/'archive-header.json').read_text())['minzoom'],2)
   self.assertEqual(run.call_args_list[-1].args[0],['pmtiles','verify',str(archive)])
   self.assertTrue(run.call_args_list[-1].kwargs['check'])
   for failure in ['invalid directory checksum','header MinZoom=0 does not match min tile z 15']:
    with patch.object(m.subprocess,'run',return_value=subprocess.CompletedProcess([],1,'',failure)) as run,self.assertRaises(ValueError):m.verify_archive(archive,'pmtiles')
    self.assertEqual(run.call_count,1)
if __name__=='__main__':unittest.main()
