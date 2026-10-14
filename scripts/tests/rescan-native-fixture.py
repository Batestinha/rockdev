#!/usr/bin/env python3
"""Synthetic LAZ mechanics checks, invoked by the real-browser acceptance route.

This is deliberately not a precision/recall receipt or human ground truth.
It exercises the installed PDAL codec and detector, including source integrity,
water holes and geometry rejection. All scratch belongs to one TemporaryDirectory.
"""
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parent
if (root / 'discover-point-cloud.py').exists():
    scripts = root
else:
    scripts = root.parent
sys.path.insert(0, str(scripts))
spec = importlib.util.spec_from_file_location('native', scripts / 'discover-point-cloud.py')
native = importlib.util.module_from_spec(spec)
spec.loader.exec_module(native)
from shapely.geometry import box, mapping, shape
from shapely.ops import transform
from discovery_crs import PointTransformer

checks = []
def check(name, passed, **details):
    checks.append({'name': name, 'passed': bool(passed), **details})

with tempfile.TemporaryDirectory(prefix='point-native-fixture-', dir=Path('/scratch')) as temporary:
    directory = Path(temporary)
    rows = []
    # A dense gentle ground patch with a curved, rough rock surface. Separate
    # vegetation points have the same geometry but must not supply rock support.
    for i in range(100):
        for j in range(100):
            x, y = 12+i*.4, 12+j*.4
            if (x-32)**2+(y-32)**2 > 3**2:
                rows.append((x, y, 0, 2, 1, 1))
    for k in range(100):
        angle = 2*math.pi*k/100
        for h in range(24):
            z = .15+h*.18
            radius = 3+.08*math.sin(3*angle)+.035*math.sin(h*.8)
            rows.append((32+radius*math.cos(angle), 32+radius*math.sin(angle), z, 1, 1, 1))
    for i in range(-15, 16):
        for j in range(-15, 16):
            x, y = i*.2, j*.2
            if x*x+y*y<9:
                rows.append((32+x, 32+y, 4.45+.2*math.sin(x)*math.cos(y), 1, 1, 1))
    text = directory / 'points.csv'
    text.write_text('X,Y,Z,Classification,ReturnNumber,NumberOfReturns\n' + ''.join(','.join(map(str,r))+'\n' for r in rows))
    laz = directory / 'points.laz'
    pipeline = directory / 'encode.json'
    pipeline.write_text(json.dumps([{'type':'readers.text','filename':str(text),'override_srs':'EPSG:3763'},
        {'type':'writers.las','filename':str(laz),'minor_version':4,'dataformat_id':8,'compression':'laszip',
         'scale_x':.001,'scale_y':.001,'scale_z':.001,'a_srs':'EPSG:3763'}]))
    subprocess.run(['pdal','pipeline',str(pipeline),'--stream'],check=True,timeout=60,stdout=subprocess.DEVNULL)
    digest = hashlib.sha256(laz.read_bytes()).hexdigest()
    asset={'fileName':laz.name,'byteSize':laz.stat().st_size,'sha256':digest,'metricBounds':[12,12,52,52]}
    work={'configuration':{'engine':'POINT_CLOUD_V1','coverageVersion':'native-point-coverage-v1','resultGeneration':1},'models':{},'terrain':{
        'cell':{'bounds':[0,0,64,64],'haloMetres':32},'sourceManifestSha256':'a'*64,
        'source':{'sourceId':'synthetic-native-fixture','format':'LAS_LAZ','pointCloud':True,'nativeCrs':'EPSG:3763',
            'resolutionMetres':.4,'assets':[asset]},
        'scanPolicyMask':{'version':'mandatory-exclusion-v2','waterSnapshotId':'synthetic-water','sha256':'b'*64,'geometry':None}}}
    result=native.run(work,directory,directory,directory/'run','pdal',120)
    check('raw-laz-decoded',result['status']=='COMPLETED' and result['measurement']['totalCorePoints']==len(rows),points=len(rows))
    check('supported-rock-detected',any(c['kind']=='BOULDER' for c in result['run']['candidates']),candidates=len(result['run']['candidates']))
    repeated=native.run(work,directory,directory,directory/'repeat','pdal',120)
    check('deterministic-candidates',result['run']==repeated['run'])
    geo=PointTransformer.from_crs('EPSG:3763','EPSG:4326')
    # Water excludes its own footprint. Missing base support on an island
    # must not impose a flat-base eligibility requirement.
    mask=box(0,0,64,64).difference(box(29,29,35,35))
    work['terrain']['scanPolicyMask']['geometry']=mapping(transform(geo.transform,mask))
    masked=native.run(work,directory,directory,directory/'masked','pdal',120)
    check('water-mask-keeps-island-points',0<masked['measurement']['excludedCorePoints']<masked['measurement']['totalCorePoints'])
    back=PointTransformer.from_crs('EPSG:4326','EPSG:3763')
    check('island-candidates-do-not-overlap-water',all(transform(back.transform,shape(c['footprint'])).intersection(mask).area<1e-5 for c in masked['run']['candidates']))
    work['terrain']['scanPolicyMask']['geometry']=None
    points=native.np.array(rows,dtype=native.POINT)
    points['classification']=5
    check('vegetation-cannot-provide-rock-support',not native.detect(points,[0,0,64,64],{},None,geo))
    points['classification']=6
    check('building-cannot-provide-rock-support',not native.detect(points,[0,0,64,64],{},None,geo))
    points['classification']=2
    points['z']=0
    check('flat-ground-rejected',not native.detect(points,[0,0,64,64],{},None,geo))
    coverage=result['measurement']['coverage']
    check('native-point-support-receipt',coverage['contract']=='topomare.rockdev.point-coverage.v1' and coverage['assessedSquareMetres']>0)
    check('coverage-deterministic',coverage==repeated['measurement']['coverage'])
    check('policy-hole-is-not-filled',native.shape(masked['measurement']['coverage']['assessed']).area==0 if masked['measurement']['coverage']['assessed'] else True)
    ground=native.np.array([(x/2,y/2,0,2,1,1) for x in range(81) for y in range(81)],dtype=native.POINT)
    support=native.assessed_coverage(ground,[0,0,40,40],None)
    check('empty-detection-can-have-assessed-coverage',support.area>900 and not native.detect(ground,[0,0,40,40],{},None,geo))
    sparse=ground[::20]
    check('sparse-points-cannot-prove-absence',native.assessed_coverage(sparse,[0,0,40,40],None) is None)
    gap=ground[(ground['x']<15)|(ground['x']>25)]
    support=native.assessed_coverage(gap,[0,0,40,40],None)
    check('source-gaps-are-not-bridged',support is not None and not support.intersects(box(15,5,25,35)))
    vegetation=ground.copy();vegetation['classification']=5
    check('vegetation-is-not-assessed-land',native.assessed_coverage(vegetation,[0,0,40,40],None) is None)
    empty=ground[:0]
    check('no-points-no-assessed-land',native.assessed_coverage(empty,[0,0,40,40],None) is None)
    island_mask=box(0,0,40,40).difference(box(10,10,30,30))
    support=native.assessed_coverage(ground,[0,0,40,40],island_mask)
    check('island-and-open-water-preserved',support is not None and support.area>80 and not support.intersects(island_mask))
    work['terrain']['cell']['bounds']=[0,0,128,64]
    original_detect=native.detect;original_clock=native.time.monotonic;offset=[0]
    def delayed(*args):
        value=original_detect(*args);offset[0]=100;return value
    native.detect=delayed;native.time.monotonic=lambda:original_clock()+offset[0]
    try:checkpoint=native.run(work,directory,directory,directory/'resumable','pdal',120)
    finally:native.detect=original_detect;native.time.monotonic=original_clock
    check('scan-checkpoints-spatial-coverage',checkpoint['status']=='CHECKPOINT' and bool(json.loads((directory/'resumable/checkpoint.json').read_text())['coverage']))
    resumed=native.run(work,directory,directory,directory/'resumable','pdal',120)
    uninterrupted=native.run(work,directory,directory,directory/'uninterrupted','pdal',120)
    check('resumed-coverage-equals-uninterrupted',json.dumps(resumed['measurement'],sort_keys=True)==json.dumps(uninterrupted['measurement'],sort_keys=True) and json.dumps(resumed['run'],sort_keys=True)==json.dumps(uninterrupted['run'],sort_keys=True))
    versioned=json.loads(json.dumps(work));versioned['workSha256']='d'*64;versioned['workerImageDigest']='sha256:'+'e'*64
    offset[0]=0;native.detect=delayed;native.time.monotonic=lambda:original_clock()+offset[0]
    try:old_image=native.run(versioned,directory,directory,directory/'image-change','pdal',120)
    finally:native.detect=original_detect;native.time.monotonic=original_clock
    check('old-image-checkpoint-created',old_image['status']=='CHECKPOINT')
    previous=(directory/'image-change/checkpoint.json').read_bytes()
    foreign={**versioned,'workSha256':'f'*64}
    try:
        native.run(foreign,directory,directory,directory/'image-change','pdal',120)
        rejected=False
    except ValueError:
        rejected=True
    check('foreign-work-checkpoint-rejected',rejected and (directory/'image-change/checkpoint.json').read_bytes()==previous)
    versioned['workerImageDigest']='sha256:'+'f'*64;visited=[]
    def counted(points,owner,*args):
        visited.append(owner);return original_detect(points,owner,*args)
    native.detect=counted
    try:upgraded=native.run(versioned,directory,directory,directory/'image-change','pdal',120)
    finally:native.detect=original_detect
    check('new-image-restarts-unfinished-geometry',upgraded['status']=='COMPLETED' and len(visited)==2)
    check('new-image-coverage-equals-clean-scan',json.dumps(upgraded['measurement'],sort_keys=True)==json.dumps(uninterrupted['measurement'],sort_keys=True))
    asset['sha256']='c'*64
    try:
        native.source_path(directory,directory,asset)
        rejected=False
    except ValueError:
        rejected=True
    check('changed-source-bytes-rejected',rejected)
    work['terrain']['source']['format']='GEOTIFF'
    try:
        native.run(work,directory,directory,directory/'raster','pdal',120)
        rejected=False
    except ValueError:
        rejected=True
    check('raster-input-rejected',rejected)
    request=directory/'invalid-work.json';output=directory/'invalid-result.json';request.write_text(json.dumps(work))
    invalid=subprocess.run([sys.executable,str(scripts/'discover-point-cloud.py'),'--input',str(request),'--output',str(output),
        '--source-root',str(directory),'--acquisition-root',str(directory)],timeout=30,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    check('native-policy-failure-is-actionable',invalid.returncode!=0 and json.loads(output.read_text())=={'status':'FAILED','code':'POINT_CLOUD_SOURCE_REQUIRED'})
print(json.dumps({'passed':all(c['passed'] for c in checks),'checks':checks,'synthetic':True,
    'nativeRun':result['run'],'pointMeasurement':result['measurement'],
    'sourceSha256':digest,'implementationSha256':hashlib.sha256((scripts/'discover-point-cloud.py').read_bytes()).hexdigest()}))
