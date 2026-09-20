import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import zipfile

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


if __name__=='__main__':unittest.main()
