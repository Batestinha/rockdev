import importlib.util
import json
from pathlib import Path
import tempfile
import unittest

spec=importlib.util.spec_from_file_location('digest_cartas',Path(__file__).parents[1]/'digest-lneg-cartas.py')
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)


class CanonicalCartaDigest(unittest.TestCase):
    def test_shared_contract_numbers_and_unicode_have_one_representation(self):
        # Expected bytes follow packages/contracts/src/canonical-json.ts.
        value={'z':140.0,'a':[True,None,-0.0,1e-7,1e21,1.25e-5,9007199254740991],
               '\U0001f600':'Aluviões','\ue000':'line\n"quoted"'}
        expected='{"a":[true,null,0,0.0000001,1000000000000000000000,0.0000125,9007199254740991],"z":140,"\ue000":"line\\n\\"quoted\\"","\U0001f600":"Aluviões"}'
        self.assertEqual(module.canonical(value),expected.encode())
        spatial={'geometry':{'coordinates':[[[-9.04,38.47],[-9.04,38.4700001]]]},'uncertaintyMetres':140.0}
        self.assertEqual(module.canonical(json.loads(module.canonical(spatial))),module.canonical(spatial))
        self.assertEqual(module.canonical({'uncertaintyMetres':140}),module.canonical({'uncertaintyMetres':140.0}))

    def test_unrepresentable_numbers_and_keys_are_rejected(self):
        for value in [float('nan'),float('inf'),float('-inf'),2**53+1]:
            with self.assertRaises(ValueError):module.canonical({'value':value})
        with self.assertRaises(TypeError):module.canonical({1:'invalid'})
        with self.assertRaises(UnicodeEncodeError):module.canonical('\ud800')


class SpatialCartaDigest(unittest.TestCase):
    def test_large_unknown_region_is_subdivided_without_dropping_its_holes(self):
        from shapely.geometry import shape,mapping,box,Polygon
        from shapely.ops import unary_union
        frame=box(-9,38,-8.9,38.1)
        holes=[box(-8.999+(i%50)*.0015,38.001+(i//50)*.003,
                   -8.9985+(i%50)*.0015,38.0015+(i//50)*.003).exterior.coords for i in range(1050)]
        background=Polygon(frame.exterior.coords,holes)
        regions=module.complete_geographic_regions(
            [{'id':'background','confidence':'UNKNOWN','symbolId':None,'geometry':mapping(background)}],
            mapping(frame),{'id':'unmapped','confidence':'UNKNOWN','symbolId':None})
        self.assertGreater(len(regions),2)
        retained=[]
        for region in regions:
            geometry=shape(region['geometry']);self.assertTrue(geometry.is_valid)
            members=[geometry] if geometry.geom_type=='Polygon' else list(geometry.geoms)
            self.assertLessEqual(len(members),1000)
            self.assertTrue(all(len(p.interiors)<1000 and all(len(r.coords)<=20000 for r in [p.exterior,*p.interiors]) for p in members))
            self.assertEqual((region['confidence'],region['symbolId']),('UNKNOWN',None))
            if region['id'].startswith('background'):retained.append(geometry)
        self.assertLess(background.symmetric_difference(unary_union(retained)).area,1e-12)
        self.assertLess(frame.symmetric_difference(unary_union([shape(r['geometry']) for r in regions])).area,1e-12)

    def test_published_frame_repairs_projection_slivers_without_classifying_the_gaps(self):
        from shapely.geometry import shape,mapping,box,Polygon
        from shapely.ops import unary_union
        frame=box(-9.235,38.404,-8.865,38.586)
        # A thin native remainder can cross itself when projected and rounded.
        broken=Polygon([(-9.234824012,38.582172257),(-8.867616396,38.58505477),
            (-8.865787921,38.404901142),(-8.867615154,38.584932917),
            (-9.134815331,38.58295097),(-9.234822178,38.582052263),(-9.234824012,38.582172257)])
        self.assertFalse(broken.is_valid)
        original=[{'id':'broken','confidence':'UNKNOWN','symbolId':None,'geometry':mapping(broken)},
            {'id':'unit','confidence':'PROVISIONAL','symbolId':'a','geometry':mapping(box(-9.24,38.40,-9.20,38.50))}]
        regions=module.complete_geographic_regions(original,mapping(frame),
            {'id':'unmapped','confidence':'UNKNOWN','symbolId':None})
        self.assertTrue(all(shape(r['geometry']).is_valid for r in regions))
        coverage=unary_union([shape(r['geometry']) for r in regions])
        self.assertLess(frame.symmetric_difference(coverage).area,1e-15)
        self.assertEqual([(r['id'],r['confidence'],r['symbolId']) for r in regions if r['id']=='unmapped'],
            [('unmapped','UNKNOWN',None)])
        self.assertEqual(next(r for r in regions if r['id']=='unit')['confidence'],'PROVISIONAL')

    def fixture(self,directory):
        import numpy as np
        from PIL import Image
        rgb=np.full((64,64,3),255,dtype=np.uint8);rgb[:32,:32]=[220,20,30];rgb[:32,32:]=[20,40,220]
        rgb[10,10]=255  # Small unclassified gap must remain explicit.
        image=directory/'map.jpg';Image.fromarray(rgb).save(image,quality=100,subsampling=0)
        world=directory/'map.jgw';world.write_text('2\n0\n0\n-2\n1\n127\n')
        source={'originals':[{'kind':'JPG','file':image.name,'sha256':module.file_sha(image)},
            {'kind':'JGW','file':world.name,'sha256':module.file_sha(world)}]}
        boundary={'type':'Polygon','coordinates':[[[0,0],[128,0],[128,128],[0,128],[0,0]]]}
        sheet={'code':'38-B','diagnostics':[],'legend':[{'symbolId':i,'originalPt':i} for i in ['a','b','c']]}
        profile={'georeference':{'crs':'EPSG:3763','sourceJgwSha256':module.file_sha(world),'evidence':'Synthetic known alignment fixture',
            'alignmentErrorMetres':2,'mapBoundary3763':boundary},'classification':{'sourceJpgSha256':module.file_sha(image),'symbols':[
            {'symbolId':'a','rgb':[220,20,30],'colourTolerance':5},{'symbolId':'b','rgb':[220,20,30],'colourTolerance':5},
            {'symbolId':'c','rgb':[20,40,220],'colourTolerance':5}]}}
        return sheet,source,profile

    def test_real_raster_to_pmtiles_retains_conflicts_unknowns_and_complete_frame(self):
        from rasterio.warp import transform_geom
        from shapely.geometry import shape
        from shapely.ops import unary_union
        with tempfile.TemporaryDirectory() as temporary:
            directory=Path(temporary);store=directory/'store';work=directory/'work';work.mkdir()
            sheet,source,profile=self.fixture(directory)
            result,regions=module.spatial_digest(sheet,source,directory,store,work,profile)
            self.assertEqual(result['status'],'PROVISIONAL')
            self.assertEqual({r['confidence'] for r in regions},{'PROVISIONAL','UNKNOWN','CONFLICT'})
            self.assertTrue(all(r['uncertaintyMetres']>=29 for r in regions))
            geometry=unary_union([shape(transform_geom('EPSG:4326','EPSG:3763',r['geometry'])) for r in regions])
            self.assertLess(shape(profile['georeference']['mapBoundary3763']).difference(geometry).area,1)
            self.assertEqual((store/result['tiles']['artifact']['key']).read_bytes()[:7],b'PMTiles')
            again,other=module.spatial_digest(sheet,source,directory,store,work,profile)
            self.assertEqual(result['tiles'],again['tiles']);self.assertEqual(regions,other)

    def test_raster_only_profile_retains_one_explicit_unknown_frame(self):
        from rasterio.warp import transform_geom
        from shapely.geometry import shape
        from shapely.ops import unary_union
        with tempfile.TemporaryDirectory() as temporary:
            directory=Path(temporary);store=directory/'store';work=directory/'work';work.mkdir()
            sheet,source,profile=self.fixture(directory)
            profile['classification']['symbols']=[]
            result,regions=module.spatial_digest(sheet,source,directory,store,work,profile)
            self.assertEqual(result['status'],'PROVISIONAL')
            self.assertEqual({(r['confidence'],r['symbolId']) for r in regions},{('UNKNOWN',None)})
            geometry=unary_union([shape(transform_geom('EPSG:4326','EPSG:3763',r['geometry'])) for r in regions])
            self.assertLess(shape(profile['georeference']['mapBoundary3763']).symmetric_difference(geometry).area,1)
            self.assertIn('Raster-only local sheet',result['diagnostics'][-1])

    def test_declared_frame_cannot_escape_the_retained_world_file(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory=Path(temporary);sheet,source,profile=self.fixture(directory)
            profile['georeference']['mapBoundary3763']['coordinates'][0][1][0]=1000
            with self.assertRaisesRegex(ValueError,'does not cover'):
                module.spatial_digest(sheet,source,directory,directory/'store',directory,profile)

    def test_bounded_classification_resolution_preserves_raster_tiles_and_increases_uncertainty(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as temporary:
            directory=Path(temporary);store=directory/'store';work=directory/'work';work.mkdir()
            sheet,source,profile=self.fixture(directory)
            with Image.open(directory/'map.jpg') as image:larger=image.resize((1024,1024),Image.Resampling.NEAREST)
            larger.save(directory/'map.jpg',quality=100,subsampling=0)
            (directory/'map.jgw').write_text('0.125\n0\n0\n-0.125\n0.0625\n127.9375\n')
            for item in source['originals']:item['sha256']=module.file_sha(directory/item['file'])
            profile['classification']['sourceJpgSha256']=source['originals'][0]['sha256']
            profile['georeference']['sourceJgwSha256']=source['originals'][1]['sha256']
            full,full_regions=module.spatial_digest(sheet,source,directory,store,work,profile)
            full_tiles_sha256=full['tiles']['artifact']['sha256']
            profile['classification']['maximumAnalysisDimension']=512
            coarse,coarse_regions=module.spatial_digest(sheet,source,directory,store,work,profile)
            self.assertEqual(full_tiles_sha256,coarse['tiles']['artifact']['sha256'])
            self.assertEqual({r['confidence'] for r in coarse_regions},{'PROVISIONAL','UNKNOWN','CONFLICT'})
            self.assertGreater(min(r['uncertaintyMetres'] for r in coarse_regions),min(r['uncertaintyMetres'] for r in full_regions))
            for invalid in [0,4097,True,512.5]:
                profile['classification']['maximumAnalysisDimension']=invalid
                with self.assertRaisesRegex(ValueError,'analysis dimension'):
                    module.spatial_digest(sheet,source,directory,store,work,profile)


class PrintedLegendDigest(unittest.TestCase):
    def fixture(self, directory):
        from PIL import Image
        original = Image.new('RGB', (80, 60), 'white')
        original.paste((210, 25, 40), (10, 10, 30, 30))
        pdf = directory / 'original.pdf'
        original.save(pdf, resolution=72, quality=100, subsampling=0)
        receipt = {'kind': 'PDF', 'file': pdf.name, 'sha256': module.file_sha(pdf),
            'byteSize': pdf.stat().st_size, 'mediaType': 'application/pdf',
            'url': 'https://example.invalid/retained.pdf', 'acquiredAt': '2026-09-20T00:00:00Z',
            'attribution': 'Synthetic printed legend fixture'}
        (directory / 'acquisition.json').write_text(json.dumps({'code': '38-B', 'title': 'Fixture',
            'year': 2026, 'sourcePage': 'https://example.invalid/carta', 'status': 'DOCUMENTS',
            'originals': [receipt]}))
        return {'sourcePdfSha256': receipt['sha256'], 'legendCrop': [0, 0, 80, 60],
            'printedEntries': [{'symbolId': 'Qa', 'category': 'UNIT',
                'originalPt': 'Aluviões', 'english': 'Alluvium', 'sourceBox': [35, 10, 40, 20],
                'swatchBox': [12, 12, 16, 16]}]}

    def test_real_pdf_preserves_original_swatch_and_separate_unqualified_translation(self):
        from PIL import Image
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary); profile = self.fixture(root)
            sheet, regions = module.digest_sheet(root, root/'store', root/'derived', profile, ocr=False)
            entry = sheet['legend'][0]
            self.assertEqual((entry['originalPt'], entry['english'], entry['status']),
                ('Aluviões', 'Alluvium', 'OCR'))
            self.assertEqual(sheet['status'], 'DOCUMENTS'); self.assertEqual(regions, [])
            self.assertTrue(any(item['kind'] == 'LEGEND_IMAGE' for item in sheet['originals']))
            with Image.open(root/'store'/entry['swatch']['key']) as swatch:
                self.assertEqual(swatch.size, (16, 16))
                self.assertTrue(all(abs(a-b) <= 3 for a,b in zip(swatch.getpixel((8,8)), (210,25,40))))
            repeated, _ = module.digest_sheet(root, root/'store', root/'derived', profile, ocr=False)
            self.assertEqual(repeated['legend'], sheet['legend'])

    def test_runtime_release_retains_protected_archive_containers_and_their_inventory(self):
        with tempfile.TemporaryDirectory() as temporary:
            root=Path(temporary);profile=self.fixture(root);manifest=root/'acquisition.json'
            source=json.loads(manifest.read_text())
            for kind,name,media in [('ZIP','georeferenced.zip','application/zip'),('NOTES','notes.pdf','application/pdf')]:
                path=root/name;path.write_bytes((kind+' retained evidence').encode())
                source['originals'].append({'kind':kind,'file':name,'sha256':module.file_sha(path),
                    'byteSize':path.stat().st_size,'mediaType':media,'url':'https://example.invalid/'+name,
                    'acquiredAt':'2026-09-20T00:00:00Z','attribution':'Synthetic protected original'})
            manifest.write_text(json.dumps(source))
            sheet,_=module.digest_sheet(root,root/'store',root/'derived',profile,ocr=False)
            kinds=[item['kind'] for item in sheet['originals']]
            self.assertIn('ZIP',kinds);self.assertIn('NOTES',kinds)
            inventory=next(item for item in sheet['originals'] if item['artifact']['sha256']==module.file_sha(manifest))
            self.assertEqual(inventory['kind'],'METADATA')
            self.assertTrue(any('hash-bound acquisition inventory' in item for item in sheet['diagnostics']))

    def test_wrong_original_and_out_of_frame_crop_are_rejected_without_ocr(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary); profile = self.fixture(root)
            with self.assertRaisesRegex(ValueError, 'another original'):
                module.digest_sheet(root, root/'store', root/'derived', profile | {'sourcePdfSha256': '0'*64}, ocr=False)
            profile['printedEntries'][0]['swatchBox'] = [70, 10, 20, 20]
            with self.assertRaisesRegex(ValueError, 'outside its original'):
                module.digest_sheet(root, root/'store', root/'derived', profile, ocr=False)


if __name__=='__main__':unittest.main()
