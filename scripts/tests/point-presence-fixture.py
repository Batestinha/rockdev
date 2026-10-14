"""Point-presence regressions invoked by the real-browser acceptance route.

Synthetic mechanics are identified as synthetic. Field recall is evaluated
separately against retained, independently located objects and actual sources.
"""
import importlib.util
import json
import math
from pathlib import Path
import sys
from collections import Counter
scripts=Path(__file__).resolve().parents[1];sys.path.insert(0,str(scripts))
spec=importlib.util.spec_from_file_location('native',scripts/'discover-point-cloud.py')
n=importlib.util.module_from_spec(spec);spec.loader.exec_module(n)
from shapely.geometry import box, shape
from shapely.ops import transform
geo=n.Transformer.from_crs('EPSG:3763','EPSG:4326');native=n.Transformer.from_crs('EPSG:4326','EPSG:3763')
checks=[];diagnostics={}
def check(name,value,**detail):
 checks.append({'name':name,'passed':bool(value),**detail})
def scene(rocks=((32.,32.,3.,4.5),),slope=0.,rough=False):
 rows=[]
 for x in n.np.arange(4,124,.4):
  for y in n.np.arange(4,60,.4):
   ground=slope*(x-32)+(math.sin(x*.7)*math.cos(y*.5)*.4 if rough else 0)
   rock=next(((cx,cy,r,h) for cx,cy,r,h in rocks if (x-cx)**2+(y-cy)**2<r*r),None)
   if rock:
    cx,cy,r,h=rock;z=ground+h*math.sqrt(max(0,1-((x-cx)**2+(y-cy)**2)/(r*r)))
   else:z=ground
   rows.append((x,y,z,2,1,1))
 return n.np.array(rows,dtype=n.POINT)
def detect(points,owner=(0,0,64,64),excluded=None):
 counts=Counter();value=n.detect(points,owner,{},excluded,geo,counts);diagnostics[str(len(diagnostics))]=dict(counts);return [c for c,_ in value]
def matches(results,x,y):
 return [c for c in results if c['kind']=='BOULDER' and transform(native.transform,shape(c['footprint'])).distance(n.Point(x,y))<1]
flat=scene();rounds=detect(flat)
check('visible-round-rock-without-vertical-toe-profiles',bool(matches(rounds,32,32)))
sloped=detect(scene(slope=.4,rough=True));check('sloped-and-uneven-base-does-not-reject-rock',bool(matches(sloped,32,32)))
check('base-measurements-are-explicitly-optional',bool(sloped) and all(c['measurementStatus']['base'] in ['MEASURED','UNRESOLVED'] for c in sloped))
points=scene(((30,32,2,3.2),(36,32,2,4.2)))
adjacent=detect(points);left=matches(adjacent,30,32);right=matches(adjacent,36,32)
check('adjacent-boulders-keep-separate-identities',len(left)==1 and len(right)==1 and left[0]['stableKey']!=right[0]['stableKey'])
boundary=scene(((64,32,3,4.5),));a=detect(boundary,(0,0,64,64));b=detect(boundary,(64,0,128,64))
check('window-boundary-object-emitted-once',len(matches(a+b,64,32))==1)
check('deterministic-point-graph',rounds==detect(flat))
water=box(0,0,64,64).difference(box(28,28,36,36));island=detect(flat,excluded=water)
check('water-island-preserves-eligible-rock',bool(matches(island,32,32)))
check('water-holes-and-footprints-do-not-overlap-exclusions',all(transform(native.transform,shape(c['footprint'])).intersection(water).area<1e-5 for c in island))
check('fully-excluded-water-does-not-produce-rocks',not detect(flat,excluded=box(0,0,128,64)))
for classification,label in [(5,'vegetation'),(6,'buildings')]:
 points=flat.copy();points['classification']=classification;check(label+'-cannot-provide-rock-support',not detect(points))
points=scene((),slope=.3,rough=True);check('rough-sloping-ground-does-not-become-boulders',not detect(points))
rows=[]
for x in n.np.arange(-32,160,.4):
 for z in n.np.arange(0,60,.3):rows.append((x,20+z/6,z,2,1,1))
cliff=n.np.array(rows,dtype=n.POINT);sources=detect(cliff)+detect(cliff,(64,0,128,64))
check('large-cliff-crossing-context-edges-is-retained',sum(c['kind']=='CLIFF_TO_APRON' for c in sources)>=2)
check('cliff-without-apron-remains-visible-with-warning',any(c['kind']=='CLIFF_TO_APRON' and c['base'] is None and 'APRON_UNRESOLVED' in c['reviewFlags'] for c in sources))
check('cliff-height-is-an-observed-lower-bound',all(c['measurementStatus']['height']=='LOWER_BOUND' and c['metrics']['heightMetres']>20 for c in sources))
check('cliff-patch-identities-do-not-repeat',len({c['stableKey'] for c in sources})==len(sources))
rows=[]
for x in n.np.arange(8,56,.3):
 for z in n.np.arange(0,5,.2):rows.append((x,30+z/8,z,2,1,1))
low=detect(n.np.array(rows,dtype=n.POINT))
check('attached-low-cliff-does-not-require-base',any(c['kind']=='LOW_CLIFF' and c['base'] is None for c in low))
print(json.dumps({'passed':all(c['passed'] for c in checks),'synthetic':True,'checks':checks,'diagnostics':diagnostics}))
