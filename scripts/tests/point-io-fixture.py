#!/usr/bin/env python3
"""Run through the headed-browser fixture in the installed worker image."""
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import point_io as module
import numpy as np
checks=[]
def check(name,condition):
    assert condition,name
    checks.append({'name':name,'passed':True})
with tempfile.TemporaryDirectory(prefix='point-io-') as tmp:
    root=Path(tmp);source=root/'raw.laz'
    # Include crop boundaries and sub-millimetre precision, excluded classes,
    # withheld flags, valid return dimensions, and negative native coordinates.
    csv_path=root/'fixture.csv'
    rows=[(-.0005+i*.03125, -.0005+(i%70)*.03125, .0005+i*.0025, [1,2,5,7,18][i%5], 1,1,int(i%11==0)) for i in range(1800)]
    csv_path.write_text('X,Y,Z,Classification,ReturnNumber,NumberOfReturns,Withheld\n'+''.join(','.join(map(str,r))+'\n' for r in rows))
    pipe=[{'type':'readers.text','filename':str(csv_path),'override_srs':'EPSG:3763'},
          {'type':'writers.las','filename':str(source),'minor_version':4,'dataformat_id':8,'compression':'laszip','a_srs':'EPSG:3763','scale_x':.00001,'scale_y':.00001,'scale_z':.00001}]
    subprocess.run(['pdal','pipeline','--stdin','--stream'],input=json.dumps(pipe).encode(),check=True,stdout=subprocess.DEVNULL)
    asset={'fileName':'raw.laz','sha256':hashlib.sha256(source.read_bytes()).hexdigest(),'byteSize':source.stat().st_size,'metricBounds':[-1,-1,60,3]}
    preparation={'source':{'assets':[asset]},'cell':{'bounds':[0,0,50,2],'haloMetres':0}}
    module.SOURCE_BATCH=257
    baseline=subprocess.run(['pdal','pipeline','--stdin','--stream'],input=json.dumps([
        {'type':'readers.las','filename':str(source)}, {'type':'filters.crop','bounds':'([0,50],[0,2])'},
        {'type':'filters.expression','expression':'Withheld == 0 && Classification != 7 && Classification != 18'},
        {'type':'writers.text','filename':'STDOUT','order':'X,Y,Z,Classification,ReturnNumber,NumberOfReturns','keep_unspecified':False,'precision':3}]),text=True,capture_output=True,check=True)
    reader=csv.reader(io.StringIO(baseline.stdout));next(reader)
    expected=np.array([tuple(float(v) for v in row[:3])+tuple(int(float(v)) for v in row[3:]) for row in reader],dtype=module.POINT)
    directory=root/'job';directory.mkdir();cache=root/'cache'
    decode=module.decode;starts=[]
    def interrupted(*args):
        if len(starts)==2:raise module.PreparationYield()
        starts.append(args[2]);return decode(*args)
    module.decode=interrupted
    try:
        module.partition_sources(preparation,root,root,directory,'pdal',time.monotonic()+60,cache_root=cache)
        raise AssertionError('expected yield')
    except module.PreparationYield:pass
    check('preparation checkpoint commits decoded input offsets',starts==[0,257] and len(json.loads((directory/'preparation-v2.json').read_text())['completed'])==2)
    resumed=[]
    def tracked(*args):
        resumed.append(args[2]);return decode(*args)
    module.decode=tracked
    partitions,_=module.partition_sources(preparation,root,root,directory,'pdal',time.monotonic()+60,cache_root=cache)
    actual=np.concatenate([np.fromfile(directory/f'partition-{x}-{y}.bin',dtype=module.POINT) for x,y in sorted(partitions)])
    check('resume starts after committed source points',resumed[0]==514 and 0 not in resumed)
    if actual.tobytes()!=expected.tobytes():
        mismatches=[{'at':i,'actual':list(map(float,a)),'expected':list(map(float,b))} for i,(a,b) in enumerate(zip(actual,expected)) if a.tobytes()!=b.tobytes()]
        raise AssertionError(json.dumps({'actualCount':len(actual),'expectedCount':len(expected),'mismatches':mismatches[:12]}))
    check('streaming crop and rounding equal original PDAL output',True)
    resumed.clear();second=root/'second';second.mkdir()
    module.partition_sources(preparation,root,root,second,'pdal',time.monotonic()+60,cache_root=cache)
    check('another cell reuses decoded sources',not resumed)
    cache_key=hashlib.sha256((asset['sha256']+module.DECODER).encode()).hexdigest()
    (cache/cache_key/'0.bin').write_bytes(b'corrupt')
    third=root/'third';third.mkdir()
    module.partition_sources(preparation,root,root,third,'pdal',time.monotonic()+60,cache_root=cache)
    check('corrupt derived chunk alone is rebuilt',resumed==[0])
    control=root/'control.json';os.environ['ROCKDEV_PIPELINE_CONTROL']=str(control)
    check('missing pressure telemetry fails closed',module.should_yield(time.monotonic()+60))
    control.write_text(json.dumps({'expiresAtMs':time.time()*1000+10000,'bulkAllowed':True}))
    check('fresh admitted pressure telemetry permits work',not module.should_yield(time.monotonic()+60))
    control.write_text(json.dumps({'expiresAtMs':time.time()*1000-1,'bulkAllowed':True}))
    check('stale pressure telemetry fails closed',module.should_yield(time.monotonic()+60))
print(json.dumps({'passed':True,'checks':checks}))
