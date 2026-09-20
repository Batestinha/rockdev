import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile
import urllib.parse

spec=importlib.util.spec_from_file_location('complete_lneg',Path(__file__).parents[1]/'complete-lneg-downloads.py')
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)


class CompleteCartas(unittest.TestCase):
    def test_ordinary_form_preserves_token_and_requires_supplied_choices_and_acceptance(self):
        form=module.Form();form.feed('<form action="/register"><input type="hidden" name="token" value="fixture"><select name="Place"><option value="Portugal">Portugal</option></select><select name="County"><option value="Setúbal">Setúbal</option></select><select name="Objective"><option value="Research">Research</option></select></form>')
        profile={'Name':'Fixture operator','Place':'Portugal','County':'Setúbal','Objective':'Research','AcceptConditions':True}
        fields=dict(module.profile_fields(profile,form))
        self.assertEqual(fields['token'],'fixture');self.assertEqual(fields['Name'],'Fixture operator')
        for edits in [{'AcceptConditions':False},{'County':''},{'Objective':'Invented'},{'Name':''}]:
            with self.assertRaises(ValueError):module.profile_fields(profile|edits,form)

    def test_redirects_stay_on_official_download_origins(self):
        self.assertEqual(module.official('https://geoportal.lneg.pt/file.zip'),'https://geoportal.lneg.pt/file.zip')
        for url in ['http://geoportal.lneg.pt/file','https://geoportal.lneg.pt.evil.test/file','https://someone@geoportal.lneg.pt/file']:
            with self.assertRaises(ValueError):module.official(url)

    def test_full_form_flow_keeps_the_map_and_explanatory_notes_distinct(self):
        origin='https://geoportal.lneg.pt'
        requests={kind:origin+'/RequestDownload?filename=38-B'+suffix for kind,suffix in
            [('PDF','map.pdf'),('ZIP','.zip'),('NOTES','news.pdf')]}
        packed=io.BytesIO()
        with zipfile.ZipFile(packed,'w') as archive:
            archive.writestr('38-B.jpg',b'\xff\xd8fixture image')
            archive.writestr('38-B.jgw','1\n0\n0\n-1\n0\n100\n')
        form='<form action="/register"><input type="hidden" name="token" value="retained"><select name="Place"><option value="Portugal"></option></select><select name="County"><option value="SETÚBAL"></option></select><select name="Objective"><option value="Outro uso"></option></select></form>'
        bodies={origin+'/sheet':b'\xef\xbb\xbf<div id="modal-registerUser" data-url="/form"></div>',
            origin+'/form':form.encode('utf-8-sig'),origin+'/register':b'<input type="hidden" name="IsValid" value="True">',
            requests['ZIP']:json.dumps({'url':'/umbraco/surface/downloadsurface/Files?file=fixture+zip/='}).encode(),
            requests['NOTES']:json.dumps({'url':'/umbraco/surface/downloadsurface/Files?file=fixture+notes/='}).encode(),
            origin+'/umbraco/surface/downloadsurface/Files?file=fixture+zip/=&isDownloadList=true':json.dumps({'url':'/original.zip'}).encode(),
            origin+'/umbraco/surface/downloadsurface/Files?file=fixture+notes/=&isDownloadList=true':json.dumps({'url':'/notes.pdf'}).encode(),
            origin+'/original.zip':packed.getvalue(),origin+'/notes.pdf':b'%PDF-explanatory notes'}
        posted=[]
        class Response(io.BytesIO):
            def __init__(self,url,body):
                super().__init__(body);self.url=url;self.headers={'Content-Length':str(len(body)),'Content-Type':'application/octet-stream'}
        class Opener:
            def open(self,request,timeout):
                if request.data:posted.append(urllib.parse.parse_qs(request.data.decode()))
                return Response(request.full_url,bodies[request.full_url])
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);directory=root/'38-B';directory.mkdir()
            original=b'%PDF-existing map';(directory/'map.pdf').write_bytes(original)
            source={'code':'38-B','status':'DOCUMENTS','sourcePage':origin+'/sheet',
                'originals':[{'kind':'PDF','file':'map.pdf','sha256':hashlib.sha256(original).hexdigest()}],
                'downloadRequests':list(requests.values())}
            path=directory/'acquisition.json';path.write_text(json.dumps(source))
            profile={'Name':'Fixture operator','Place':'Portugal','County':'SETÚBAL','Objective':'Outro uso','AcceptConditions':True}
            with patch.object(module.urllib.request,'build_opener',return_value=Opener()):module.complete(root,profile,{'38-B'})
            result=json.loads(path.read_bytes())
            self.assertEqual(result['spatialStatus'],'RETAINED_AWAITING_ALIGNMENT_REVIEW')
            self.assertEqual(sorted(o['kind'] for o in result['originals']),['JGW','JPG','NOTES','PDF','TERMS','ZIP'])
            self.assertEqual((directory/'map.pdf').read_bytes(),original)
            self.assertEqual((directory/'explanatory-notes.pdf').read_bytes(),b'%PDF-explanatory notes')
            self.assertEqual(next(o['url'] for o in result['originals'] if o['kind']=='ZIP'),origin+'/original.zip')
            self.assertEqual(posted[0]['County'],['SETÚBAL']);self.assertEqual(posted[0]['token'],['retained'])
            self.assertEqual(posted[0]['AcceptConditions'],['true'])
        self.assertIsNone(module.requested_kind(origin+'/RequestDownload?filename=38-Bunknown.pdf','38-B'))

    def test_streams_and_resumes_zip_extraction_without_reading_whole_members(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory=Path(temporary);path=directory/'original.zip';jpg=b'\xff\xd8'+b'x'*(3*1024**2)
            with zipfile.ZipFile(path,'w') as archive:
                archive.writestr('map/sheet.jpg',jpg);archive.writestr('map/sheet.jgw','1\n0\n0\n-1\n0\n100\n')
                archive.writestr('notes.pdf',b'%PDF-fixture')
            receipt={'url':'https://geoportal.lneg.pt/original.zip','sha256':hashlib.sha256(path.read_bytes()).hexdigest()}
            with patch.object(zipfile.ZipFile,'read',side_effect=AssertionError('Unbounded ZIP read')):
                first=module.unpack_originals(path,directory,receipt);second=module.unpack_originals(path,directory,receipt)
            self.assertEqual(first,second);self.assertEqual({o['kind'] for o in first},{'JPG','JGW','NOTES'})
            self.assertEqual(next(o for o in first if o['kind']=='JPG')['sha256'],hashlib.sha256(jpg).hexdigest())
            self.assertEqual(list(directory.glob('.carta-member-*')),[])
            (directory/first[0]['file']).write_bytes(b'changed')
            with self.assertRaisesRegex(ValueError,'changed'):module.unpack_originals(path,directory,receipt)

    def test_rejects_unsafe_or_incomplete_archives(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory=Path(temporary);receipt={'url':'https://geoportal.lneg.pt/f.zip','sha256':'a'*64}
            for name in ['../escape.jpg','/escape.jpg','map.jpg']:
                path=directory/'bad.zip'
                with zipfile.ZipFile(path,'w') as archive:archive.writestr(name,b'fixture')
                with self.assertRaises(ValueError):module.unpack_originals(path,directory,receipt)

    def test_retains_arcgis_approximate_world_files_without_treating_them_as_affine(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory=Path(temporary);path=directory/'original.zip'
            with zipfile.ZipFile(path,'w') as archive:
                archive.writestr('09-B.jpg',b'\xff\xd8fixture')
                archive.writestr('09-B.jgwx','1\n0\n0\n-1\n0\n100\n')
                archive.writestr('09-B.jpg.aux.xml','<PAMDataset><Metadata>Retained transformation</Metadata></PAMDataset>')
            originals=module.unpack_originals(path,directory,{'url':'https://geoportal.lneg.pt/09-B.zip','sha256':hashlib.sha256(path.read_bytes()).hexdigest()})
            self.assertEqual(sorted(o['kind'] for o in originals),['JPG','METADATA','METADATA'])
            self.assertTrue(any(o['file'].endswith('.jgwx') and o['mediaType']=='text/plain' for o in originals))
            self.assertTrue(any(o['file'].endswith('.xml') and o['mediaType']=='application/xml' for o in originals))


if __name__=='__main__':unittest.main()
