import copy
import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
import urllib.parse
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('cadastre',Path(__file__).parents[1]/'build-cadastral-context.py')
cadastre=importlib.util.module_from_spec(spec);spec.loader.exec_module(cadastre)

def feature(ref,x=0):
    return dict(type='Feature',id=ref,properties=dict(nationalcadastralreference=ref,label=ref),
        geometry=dict(type='Polygon',coordinates=[[[x,0],[x+1,0],[x+1,1],[x,1],[x,0]]]))

class Fixture:
    def __init__(self,features): self.features=features; self.requests=[]; self.pass_number=0; self.mutate=None
    def __call__(self,url):
        q=urllib.parse.parse_qs(urllib.parse.urlparse(url).query);offset=int(q['offset'][0]);limit=min(2,int(q['limit'][0]))
        if offset==0:self.pass_number+=1
        self.requests.append(q);features=copy.deepcopy(self.features[offset:offset+limit]);links=[]
        if offset+len(features)<len(self.features):
            links=[dict(rel='next',href=cadastre.SOURCE+'/items?offset='+str(offset+len(features)))]
        if q.get('skipGeometry')==['true']:
            for f in features:f['geometry']=None
        page=dict(type='FeatureCollection',numberMatched=len(self.features),numberReturned=len(features),features=features,links=links)
        if self.mutate:self.mutate(page,self.pass_number,offset)
        return page

class CadastralBuildTests(unittest.TestCase):
    def build(self,fixture,root,target=1024**3):
        work=Path(root)/'work';work.mkdir();store=Path(root)/'store';store.mkdir()
        return cadastre.Acquisition(work,store,fixture,target).build()
    def test_complete_inventory_shards_holes_and_source_evidence(self):
        features=[feature('AAA%03d'%i,i*2) for i in range(5)]
        features[0]['geometry']['coordinates'].append([[.2,.2],[.2,.4],[.4,.4],[.4,.2],[.2,.2]])
        with tempfile.TemporaryDirectory(prefix='rockdev-cadastral-fixture-') as root:
            fixture=Fixture(features);manifest=self.build(fixture,root,target=1)
            self.assertEqual(manifest['featureCount'],5);self.assertEqual(len(manifest['shards']),5)
            self.assertEqual(fixture.pass_number,3);self.assertEqual(manifest['acquiredAt'],manifest['acquisitionCompletedAt'])
            import gzip
            from shapely import from_geojson
            for i,shard in enumerate(manifest['shards']):
                db=sqlite3.connect(Path(root)/'store'/shard['artifact']['key'])
                self.assertEqual(db.execute('SELECT count(*) FROM features').fetchone()[0],1)
                geometry=from_geojson(gzip.decompress(db.execute('SELECT geometry FROM parts').fetchone()[0]))
                if i==0:self.assertEqual(len(geometry.interiors),1)
                db.close()
            self.assertTrue(manifest['sourceEvidence'])
    def test_duplicate_truncated_count_and_pagination_fail_without_release(self):
        mutations=[lambda p,n,o:p['features'].__setitem__(1,copy.deepcopy(p['features'][0])),
            lambda p,n,o:p.update(numberReturned=10),lambda p,n,o:p.update(numberMatched=5+n),
            lambda p,n,o:p.update(links=[])]
        for mutation in mutations:
            with self.subTest(mutation=mutation),tempfile.TemporaryDirectory(prefix='rockdev-cadastral-fixture-') as root:
                f=Fixture([feature('AAA%03d'%i,i) for i in range(6)]);f.mutate=mutation
                with self.assertRaises(ValueError):self.build(f,root)
                self.assertFalse((Path(root)/'work'/'release.json').exists())
    def test_changed_properties_between_passes_rejects_replacement(self):
        for changed_pass in (2,3):
            with tempfile.TemporaryDirectory(prefix='rockdev-cadastral-fixture-') as root:
                f=Fixture([feature('AAA001'),feature('AAA002',2)])
                def mutate(page,n,offset):
                    if n==changed_pass:page['features'][0]['properties']['label']='changed'
                f.mutate=mutate
                with self.assertRaisesRegex(ValueError,'changed'):self.build(f,root)
                self.assertFalse((Path(root)/'work'/'release.json').exists())
    def test_repair_retains_provenance_and_unrepairable_rejected(self):
        for collapsed in (False,True):
            with tempfile.TemporaryDirectory(prefix='rockdev-cadastral-fixture-') as root:
                f=feature('AAA001');f['geometry']['coordinates']=[[[0,0],[1,0],[2,0],[0,0]] if collapsed else [[0,0],[1,1],[0,1],[1,0],[0,0]]]
                if collapsed:
                    with self.assertRaises(ValueError):self.build(Fixture([f]),root)
                else:
                    manifest=self.build(Fixture([f]),root)
                    db=sqlite3.connect(Path(root)/'store'/manifest['shards'][0]['artifact']['key'])
                    props=json.loads(db.execute('SELECT properties FROM features').fetchone()[0]);db.close()
                    self.assertEqual(props['rockdev_geometry_repair']['method'],'GEOS MakeValid linework')
    def test_oversized_page_reduces_limit_and_deadline_interrupts(self):
        with tempfile.TemporaryDirectory(prefix='rockdev-cadastral-fixture-') as root:
            work=Path(root)/'work';work.mkdir();store=Path(root)/'store';store.mkdir();f=Fixture([feature('AAA001')])
            limits=[]
            def read(url):
                limit=int(urllib.parse.parse_qs(urllib.parse.urlparse(url).query)['limit'][0]);limits.append(limit)
                if limit>125:raise cadastre.OversizedPage('fixture')
                return f(url)
            a=cadastre.Acquisition(work,store,read);self.assertEqual(a.inventory()[0],1);self.assertEqual(limits,[1000,500,250,125])
            a.deadline=0
            with self.assertRaisesRegex(ValueError,'deadline'):a.inventory()
            a.close_evidence()
    def test_transient_provider_failure_retries_exact_page_without_duplicate_evidence(self):
        with tempfile.TemporaryDirectory(prefix='rockdev-cadastral-fixture-') as root:
            fixture=Fixture([feature('AAA001')]);requests=[]
            def read(url):
                requests.append(url)
                if len(requests)<=2:raise cadastre.urllib.error.HTTPError(url,502,'Proxy Error',{},None)
                return fixture(url)
            with patch.object(cadastre.time,'sleep') as sleep:
                manifest=self.build(read,root)
            self.assertEqual(requests[0],requests[1]);self.assertEqual(requests[1],requests[2])
            self.assertEqual(sleep.call_args_list,[unittest.mock.call(1),unittest.mock.call(2)])
            self.assertEqual(manifest['featureCount'],1);self.assertEqual(fixture.pass_number,3)
    def test_large_outlier_does_not_leave_later_small_pages_permanently_reduced(self):
        with tempfile.TemporaryDirectory(prefix='rockdev-cadastral-fixture-') as root:
            work=Path(root)/'work';work.mkdir();store=Path(root)/'store';store.mkdir()
            features=[feature('AAA%03d'%i,i*2) for i in range(12)]
            fixture=Fixture(features);requests=[]
            def read(url):
                query=urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
                offset,limit=int(query['offset'][0]),int(query['limit'][0]);requests.append((offset,limit))
                if offset==0 and limit>125:raise cadastre.OversizedPage('large geometry outlier')
                return fixture(url)
            acquisition=cadastre.Acquisition(work,store,read)
            actual=list(acquisition.pages());acquisition.close_evidence()
            self.assertEqual([f['id'] for f in actual],[f['id'] for f in features])
            self.assertTrue(all(offset==0 for offset,_ in requests[:4]))
            self.assertEqual(requests[3][1],125)
            self.assertEqual(requests[-1][1],1000)
            self.assertTrue(all(limit<=1000 for _,limit in requests))
    def test_permanent_and_exhausted_provider_failures_do_not_publish(self):
        for status,expected in [(403,1),(502,6)]:
            with self.subTest(status=status),tempfile.TemporaryDirectory(prefix='rockdev-cadastral-fixture-') as root:
                calls=[]
                def read(url):
                    calls.append(url);raise cadastre.urllib.error.HTTPError(url,status,'fixture',{},None)
                with patch.object(cadastre.time,'sleep'),self.assertRaises(cadastre.urllib.error.HTTPError):self.build(read,root)
                self.assertEqual(len(calls),expected);self.assertFalse((Path(root)/'work'/'release.json').exists())
    def test_truncated_transfers_retry_same_page_and_count_rejected_bytes(self):
        packet=json.dumps(Fixture([feature('AAA001')])(cadastre.SOURCE+'/items?offset=0&limit=1000')).encode()
        class Response:
            def __init__(self,kind):
                self.kind=kind;self.headers={} if kind=='json' else {'Content-Length':str(len(packet))}
            def __enter__(self):return self
            def __exit__(self,*args):pass
            def read(self,maximum):
                assert maximum==cadastre.MAX_PAGE+1
                if self.kind=='exception':raise cadastre.http.client.IncompleteRead(packet[:20],len(packet)-20)
                return packet if self.kind=='complete' else packet[:20]
        for failure in ['length','exception','json']:
            with self.subTest(failure=failure),tempfile.TemporaryDirectory(prefix='rockdev-cadastral-fixture-') as root:
                work=Path(root)/'work';work.mkdir();store=Path(root)/'store';store.mkdir()
                acquisition=cadastre.Acquisition(work,store);requests=[]
                def open_response(request,timeout):
                    requests.append(request.full_url)
                    return Response(failure if len(requests)==1 else 'complete')
                with patch.object(cadastre.urllib.request,'build_opener') as opener,patch.object(cadastre.time,'sleep'):
                    opener.return_value.open.side_effect=open_response
                    self.assertEqual(acquisition.inventory()[0],1)
                acquisition.close_evidence()
                self.assertEqual(requests,[requests[0],requests[0]])
                self.assertEqual(acquisition.input_bytes,20+len(packet))
                import gzip
                evidence=store/acquisition.evidence[0]['key']
                self.assertEqual(len(gzip.decompress(evidence.read_bytes()).splitlines()),1)
    def test_repeated_truncated_json_is_bounded_and_never_published(self):
        with tempfile.TemporaryDirectory(prefix='rockdev-cadastral-fixture-') as root:
            calls=[]
            def read(url):calls.append(url);return b'{"type":'
            with patch.object(cadastre.time,'sleep'),self.assertRaises(cadastre.IncompletePage):self.build(read,root)
            self.assertEqual(len(calls),6);self.assertEqual(len(set(calls)),1)
            self.assertFalse((Path(root)/'work'/'release.json').exists())
if __name__=='__main__':unittest.main()
