#!/usr/bin/env python3
"""Build a tiny actual OSM PBF and run both production extraction paths."""
import hashlib
import importlib
import json
from pathlib import Path
import subprocess
import sys
from shapely.geometry import shape, Point

root=Path(__file__).resolve().parent
scripts=root if (root/'extract-outdoor-features.py').exists() else root.parent
sys.path.insert(0,str(root/'pyosmium'))
try:
    import osmium
except ModuleNotFoundError:
    # The retained detector runtime intentionally lacks OSM tooling. Install a
    # verified wheel only in this task's disposable development directory.
    wheel=root/'osmium-4.3.1-cp314-cp314-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl'
    if hashlib.sha256(wheel.read_bytes()).hexdigest()!='ad0caea456c56b058305967f3bb3037517e0e1357aea5106cefa5b2be660d759':
        raise ValueError('OSM fixture dependency differs from its PyPI receipt')
    subprocess.run([sys.executable,'-m','pip','install','--no-index','--no-deps','--no-cache-dir','--target',str(root/'pyosmium'),str(wheel)],check=True,timeout=60,stdout=subprocess.DEVNULL)
    importlib.invalidate_caches()
    import osmium
import os
os.environ['PYTHONPATH']=str(root/'pyosmium')
output=Path(sys.argv[1]);output.mkdir(mode=0o700)
source=output/'labels.osm.pbf'
header=osmium.io.Header();header.set('osmosis_replication_timestamp','2026-10-08T20:21:06Z')
nodes=[];ways=[];relations=[]
def node(x,y,tags=None):
    identity=len(nodes)+1;nodes.append((identity,(-9.42+x*.00001,38.7+y*.00001),tags or {}));return identity
def way(points,tags=None,closed=False):
    refs=[node(*p) for p in points]
    if closed:refs.append(refs[0])
    identity=100+len(ways);ways.append((identity,refs,tags or {}));return identity
outer=way([(0,0),(100,0),(100,100),(0,100)],closed=True)
inner=way([(30,30),(30,70),(70,70),(70,30)],closed=True)
relations.append((500,[('w',outer,'outer'),('w',inner,'inner')],{'type':'multipolygon','natural':'water'}))
way([(110,0),(140,0),(140,30),(110,30)],{'landuse':'reservoir'},True)
way([(150,0),(180,0),(180,30),(150,30)],{'waterway':'riverbank'},True)
way([(200,0),(220,0),(220,30),(200,30)],{'natural':'wetland'},True)
way([(0,-20),(100,-20)],{'waterway':'river','name':'Ribeira da Água'})
way([(-100,0),(-70,0),(-70,30),(-100,30)],{'amenity':'school','building':'school','name':'','name:pt':'Escola Açucena'},True)
node(-85,15,{'amenity':'school','name':'Escola Açucena'})
way([(-100,50),(-70,50),(-70,80),(-100,80)],{'building':'yes','name':'Edifício Azul','addr:housenumber':'18'},True)
node(-45,15,{'amenity':'drinking_water'})
node(-45,45,{'natural':'peak','name':'Cume','ele':'245'})
node(-45,75,{'place':'village','name':'Aldeia'})
way([(-150,0),(-120,0),(-120,40),(-150,40)],{'leisure':'park','name':'Jardim Verde'},True)
way([(0,-50),(100,-50)],{'highway':'residential','name':'Rua da Escola','ref':'M1'})
way([(0,-70),(100,-70)],{'highway':'path','name':'Trilho'})
route=way([(0,-90),(100,-90)])
relations.append((501,[('w',route,'')],{'type':'route','route':'ferry','name':'Travessia','ref':'F1'}))
boundary=way([(0,-110),(100,-110)])
relations.append((502,[('w',boundary,'outer')],{'type':'boundary','boundary':'administrative','admin_level':'8','name':'Fronteira'}))
way([(0,-130),(100,-130)],{'aeroway':'runway','ref':'17/35'})
with osmium.SimpleWriter(str(source),header=header) as writer:
    for identity,location,tags in nodes:writer.add_node(osmium.osm.mutable.Node(id=identity,location=location,tags=tags))
    for identity,refs,tags in ways:writer.add_way(osmium.osm.mutable.Way(id=identity,nodes=refs,tags=tags))
    for identity,members,tags in relations:writer.add_relation(osmium.osm.mutable.Relation(id=identity,members=members,tags=tags))
sha=hashlib.sha256(source.read_bytes()).hexdigest()
for label,script in [('geographic','extract-geographic-search.py'),('outdoor','extract-outdoor-features.py')]:
    subprocess.run([sys.executable,str(scripts/script),'--source',str(source),'--source-url','https://fixture.invalid/labels.osm.pbf',
        '--source-sha256',sha,'--output',str(output/(label+'.geojsonseq')),'--receipt',str(output/(label+'-receipt.json')),
        '--node-index',str(output/(label+'.index'))],check=True,timeout=60,stdout=subprocess.DEVNULL)
geographic=[json.loads(line) for line in (output/'geographic.geojsonseq').read_text().splitlines()]
outdoor=[json.loads(line) for line in (output/'outdoor.geojsonseq').read_text().splitlines()]
lake=next(f for f in geographic if f['id']=='osm:relation:500:area')
checks=[{'name':'unnamed-water-multipolygon-and-island','passed':not shape(lake['geometry']).covers(Point(-9.4195,38.7005))},
    {'name':'exact-water-area-count','passed':json.loads((output/'geographic-receipt.json').read_text())['counts']['waterAreas']==3},
    {'name':'relation-only-route-retained','passed':any(f['properties'].get('name')=='Travessia' for f in outdoor)},
    {'name':'relation-only-boundary-retained','passed':any(f['properties'].get('name')=='Fronteira' for f in outdoor)},
    {'name':'school-name-deduplicated','passed':sum(1 for f in outdoor if f['geometry']['type'] in ['Point','Polygon','MultiPolygon'] and
        (f['properties'].get('name') or f['properties'].get('name:pt'))=='Escola Açucena' and not f['properties'].get('@label_suppressed'))==1}]
(output/'checks.json').write_text(json.dumps({'passed':all(c['passed'] for c in checks),'checks':checks,'sourceSha256':sha,
    'implementations':{s:hashlib.sha256((scripts/s).read_bytes()).hexdigest() for s in ['extract-geographic-search.py','extract-outdoor-features.py']}}))
display=output/'display';display.mkdir(mode=0o700)
subprocess.run(['/opt/geospatial/bin/node',str(root/'scripts/build-outdoor-display.mjs'),str(output/'outdoor.geojsonseq'),
    str(output/'outdoor-receipt.json'),str(display),'/opt/geospatial/bin/tippecanoe'],check=True,timeout=120,stdout=subprocess.DEVNULL)
print((output/'checks.json').read_text())
