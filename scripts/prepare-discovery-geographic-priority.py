"""Prepare a reviewed geographic schedule offline from hashed official snapshots.
Development dependency: shapely 2, numpy, pyproj. Input directory contains mainland.json,
verified-boundaries/* + receipts, ren.txt and refloa1_meta.txt. No production I/O.
"""
import argparse,json,math,hashlib,time
from pathlib import Path
import numpy as np,shapely
from shapely.geometry import shape
from shapely.ops import transform
from pyproj import Transformer
parser=argparse.ArgumentParser();parser.add_argument('snapshot_directory',type=Path);root=parser.parse_args().snapshot_directory.resolve();to_native=Transformer.from_crs(4326,3763,always_xy=True).transform
boundary=json.loads((root/'mainland.json').read_bytes());land=shapely.make_valid(transform(to_native,shape(boundary['geometry'])))
minx,miny,maxx,maxy=land.bounds
xs,ys=np.meshgrid(np.arange(math.floor(minx/512),math.ceil(maxx/512)),np.arange(math.floor(miny/512),math.ceil(maxy/512)))
xs=xs.ravel();ys=ys.ravel();grid=shapely.box(xs*512,ys*512,(xs+1)*512,(ys+1)*512)
shapely.prepare(land);keep=shapely.intersects(land,grid);xs=xs[keep];ys=ys[keep];grid=grid[keep]
inside=shapely.contains_properly(land,grid);border=np.flatnonzero(~inside);inside[border]=shapely.area(shapely.intersection(land,grid[border]))>0.001;xs=xs[inside];ys=ys[inside];grid=grid[inside]
print('mainland grid',len(grid),flush=True)
regions=[];metadata=[];park=[]
for group in ['snac','refloa-rf']:
 files=sorted(p for p in (root/'verified-boundaries').glob(group+'-*.json') if p.stem[-5:].isdigit())
 for p in files:
  assert hashlib.sha256(p.read_bytes()).hexdigest()==json.loads(p.with_suffix('.receipt.json').read_bytes())['sha256'],p
 features=[f for p in files for f in json.loads(p.read_bytes())['features']]
 ids=[f.get('properties',f.get('attributes')).get('id' if group=='snac' else 'OBJECTID') for f in features]
 assert None not in ids and len(ids)==len(set(ids)),('Duplicate/missing official identifiers',group)
 assert len(ids)==(236 if group=='snac' else 211),('Reviewed feature count changed',group)
 geometries=[]
 for f in features:
  raw=f['geometry']
  if raw is None:raise ValueError('Missing official geometry: '+str(f.get('properties',f.get('attributes'))))
  geom=shapely.make_valid(transform(to_native,shape(raw) if 'type' in raw else shapely.build_area(shapely.MultiLineString(raw['rings']))));geometries.append(geom)
  if group=='snac' and f.get('properties',f.get('attributes'))['codigo_ac']=='PNA' and f.get('properties',f.get('attributes'))['tipo']=='RNAP':park.append(geom)
 # Index the simple cells so GEOS prepares each complex official polygon once.
 tree=shapely.STRtree(grid);pairs=tree.query(geometries,predicate='intersects')[::-1];match=np.zeros(len(grid),dtype=bool)
 # Require area overlap; sharing a boundary does not promote a neighbouring cell.
 shapely.prepare(geometries)
 for offset in range(0,len(pairs[0]),20000):
  a=pairs[0,offset:offset+20000];b=pairs[1,offset:offset+20000]
  gs=np.asarray(geometries,dtype=object)[b];inside=shapely.contains_properly(gs,grid[a]);edge=np.flatnonzero(~inside);inside[edge]=shapely.area(shapely.intersection(gs[edge],grid[a[edge]]))>0.001;match[a[inside]]=True
 regions.append(match)
 receipts=[json.loads(p.with_suffix('.receipt.json').read_bytes()) for p in files]
 metadata.append({'name':group.upper(),'url':'https://sigservices.icnf.pt/server/rest/services/'+('Areas_classificadas/MapServer/2' if group=='snac' else 'BDG/refloa_p/MapServer'),'sha256':hashlib.sha256(json.dumps(receipts,sort_keys=True).encode()).hexdigest(),'features':len(features),'status':'COMPLETE'})
 print(group,len(features),'features',int(match.sum()),'cells',flush=True)
park=shapely.union_all(park);assert park.area>120e6 and park.bounds[0]<-70000
shapely.prepare(park);park_matches=shapely.intersects(park,grid);idx=np.flatnonzero(park_matches);park_matches[idx]=shapely.area(shapely.intersection(park,grid[idx]))>0.001
ren=np.zeros(len(grid),dtype=bool)
metadata.append({'name':'REN','url':'https://servicos.dgterritorio.pt/SDISNITWFSSRUP_REN_PT1/WFService.aspx?service=WFS&request=GetCapabilities','sha256':hashlib.sha256((root/'ren.txt').read_bytes()).hexdigest(),'features':0,'status':'UNAVAILABLE'})
metadata.append({'name':'REFLOA-AICNF','url':'https://sigservices.icnf.pt/server/rest/services/BDG/refloa_p/MapServer/1','sha256':hashlib.sha256((root/'refloa1_meta.txt').read_bytes()).hexdigest(),'features':0,'status':'UNAVAILABLE'})
phase=np.where(park_matches,0,np.where(regions[0]|regions[1]|ren,1,2))
distance=shapely.distance(park,grid);bands=np.where(phase==2,np.floor(distance/8000).astype(int),0)
cells=[[int(x),int(y),int(p),int(b),([*(['ARRABIDA'] if park_matches[i] else []),*(['SNAC'] if regions[0][i] else []),*(['REFLOA'] if regions[1][i] else []),*(['REN'] if ren[i] else [])])] for i,(x,y,p,b) in enumerate(zip(xs,ys,phase,bands))]
cells.sort(key=lambda v:(v[0],v[1]))
phases=[{'phase':i,'name':n,'cells':int((phase==i).sum())} for i,n in enumerate(['Parque Natural da Arrábida, including Sesimbra','SNAC, REN and REFLOA','Outward expansion from Arrábida'])]
packet={'metadata':{'title':'Arrábida → SNAC / REN / REFLOA → outward expansion','acquiredAt':time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime()),'mainlandBoundaryId':boundary['id'],'bandMetres':8000,'sources':metadata,'phases':phases},'cells':cells}
data=json.dumps(packet,ensure_ascii=False,separators=(',',':')).encode();(root/'geographic-priority.json').write_bytes(data)
print({'cells':len(cells),'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest(),'phases':phases,'parkBoundsNative':park.bounds},flush=True)
(root/'park-wgs84.geojson').write_text(shapely.to_geojson(transform(Transformer.from_crs(3763,4326,always_xy=True).transform,park)))
