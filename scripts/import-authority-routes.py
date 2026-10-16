#!/usr/bin/env python3
"""Explicit, bounded authority-route acquisition. A receipt is written only after every input and tile archive verifies."""
import argparse, datetime, hashlib, json, math, os, pathlib, re, subprocess, time, urllib.parse, urllib.request, xml.etree.ElementTree as ET, zipfile
from html.parser import HTMLParser
from pyproj import Transformer

ICNF='https://sigservices.icnf.pt/server/rest/services/BDG/percursos_pedestres/FeatureServer/0'
MIRANDELA='https://dados.gov.pt/api/1/datasets/percursos-pedestres-homologados/'
CANTANHEDE='https://www.cm-cantanhede.pt/mcsite/pagina/976/percursos-pedestres'
POLICY='https://geocatalogo.icnf.pt/catalogo.html'
AUTHORITIES={'icnf':'ICNF','mirandela':'Município de Mirandela','cantanhede':'Município de Cantanhede'}
EVIDENCE={'icnf':ICNF,'mirandela':'https://dados.gov.pt/pt/datasets/percursos-pedestres-homologados','cantanhede':CANTANHEDE}
TERMS={'icnf':'ICNF open geographic data; attribution to ICNF, dataset, download URL and date. Source-specific restrictions must be retained.',
 'mirandela':'Creative Commons Attribution 4.0 (CC BY 4.0), as published by Município de Mirandela on dados.gov.pt.',
 'cantanhede':'Municipal route coordinates published as GPX downloads for public use. No standard licence stated on the source page; retain municipal attribution and source link.'}
ALLOWED={'sigservices.icnf.pt','geocatalogo.icnf.pt','dados.gov.pt','www.cm-cantanhede.pt','cm-cantanhede.pt'}
MAX_RESPONSE=32*1024**2
MAX_TOTAL=256*1024**2
MAX_COORDINATES=1_000_000

def canonical(value): return json.dumps(value,ensure_ascii=False,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def sha(value): return hashlib.sha256(value).hexdigest()
def iso(value): return datetime.datetime.fromisoformat(value.replace('Z','+00:00')).astimezone(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
def safe_url(url):
 p=urllib.parse.urlsplit(url)
 if p.scheme!='https' or p.hostname not in ALLOWED or p.username or p.password or p.fragment or p.port not in (None,443): raise ValueError('Unapproved authority URL')
 return url
class Redirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self,req,fp,code,msg,headers,newurl):
  safe_url(newurl)
  if urllib.parse.urlsplit(req.full_url).hostname!=urllib.parse.urlsplit(newurl).hostname: raise ValueError('Cross-host authority redirect')
  return super().redirect_request(req,fp,code,msg,headers,newurl)
class Fetch:
 def __init__(self,root): self.root=root; self.inventory=[]; self.total=0; self.deadline=time.monotonic()+1800
 def __call__(self,url):
  safe_url(url)
  if time.monotonic()>self.deadline: raise ValueError('Authority acquisition deadline exceeded')
  with urllib.request.build_opener(Redirect).open(urllib.request.Request(url,headers={'User-Agent':'Rockdev-authority-routes/1','Accept-Encoding':'identity'}),timeout=45) as response:
   size=response.headers.get('Content-Length')
   if size is not None and (not size.isdecimal() or int(size)>MAX_RESPONSE): raise ValueError('Oversized response')
   raw=response.read(MAX_RESPONSE+1)
   if len(raw)>MAX_RESPONSE or size is not None and len(raw)!=int(size): raise ValueError('Oversized or truncated response')
  self.total+=len(raw)
  if self.total>MAX_TOTAL: raise ValueError('Authority input budget exceeded')
  name=f'input-{len(self.inventory):04}.bin';(self.root/name).write_bytes(raw)
  self.inventory.append({'url':url,'fileName':name,'sha256':sha(raw),'byteSize':len(raw)})
  return raw

def geometry(lines,project=None):
 if not isinstance(lines,list) or not 1<=len(lines)<=20000: raise ValueError('Missing route branches')
 out=[];count=0
 for line in lines:
  if not isinstance(line,list) or not 2<=len(line)<=MAX_COORDINATES: raise ValueError('Invalid route segment')
  points=[]
  for point in line:
   if not isinstance(point,(list,tuple)) or len(point)<2 or any(isinstance(v,bool) or not isinstance(v,(int,float)) or not math.isfinite(v) for v in point[:2]): raise ValueError('Invalid coordinate')
   x,y=point[:2]
   if project: x,y=project.transform(x,y)
   if not -31.7<=x<=-5.8 or not 29<=y<=42.5: raise ValueError('Route coordinate outside Portugal')
   p=[round(x,8),round(y,8)]
   if not points or p!=points[-1]: points.append(p)
  if len(points)<2: raise ValueError('Collapsed route segment')
  out.append(points);count+=len(points)
  if count>MAX_COORDINATES: raise ValueError('Route coordinate budget exceeded')
 return {'type':'MultiLineString','coordinates':out}

def geojson(raw,crs=3763):
 data=json.loads(raw)
 name=data.get('crs',{}).get('properties',{}).get('name','')
 if crs==3763 and not re.search(r'EPSG(?:::|:|/)(3763)$',name): raise ValueError('Mirandela projected CRS must be explicit EPSG:3763')
 features=data.get('features')
 if data.get('type')!='FeatureCollection' or not isinstance(features,list) or not 1<=len(features)<=5000: raise ValueError('Invalid GeoJSON collection')
 lines=[];names=[]
 for f in features:
  g=f.get('geometry') or {};c=g.get('coordinates')
  if g.get('type')=='LineString': lines.append(c)
  elif g.get('type')=='MultiLineString': lines.extend(c)
  else: raise ValueError('Authority routes require line geometry')
  name=(f.get('properties') or {}).get('nome') or (f.get('properties') or {}).get('name')
  if name and name not in names: names.append(str(name))
 return geometry(lines,Transformer.from_crs(crs,4326,always_xy=True) if crs!=4326 else None),names

def gpx(raw):
 if len(raw)>MAX_RESPONSE or re.search(br'<!\s*(DOCTYPE|ENTITY)',raw,re.I): raise ValueError('GPX declarations are forbidden')
 root=ET.fromstring(raw)
 local=lambda node:node.tag.rsplit('}',1)[-1]
 if local(root)!='gpx': raise ValueError('Expected GPX')
 lines=[];names=[]
 for parent in root:
  if local(parent) not in ('trk','rte'): continue
  for node in parent:
   if local(node)=='name' and node.text: names.append(node.text.strip())
  segments=[n for n in parent if local(n)=='trkseg'] if local(parent)=='trk' else [parent]
  for segment in segments:
   points=[[float(n.attrib['lon']),float(n.attrib['lat'])] for n in segment if local(n) in ('trkpt','rtept')]
   if points: lines.append(points)
 return geometry(lines),names

class Links(HTMLParser):
 def __init__(self): super().__init__();self.urls=[]
 def handle_starttag(self,tag,attrs):
  href=dict(attrs).get('href','')
  if tag=='a' and urllib.parse.urlsplit(href).path.lower().endswith('.gpx'): self.urls.append(urllib.parse.urljoin(CANTANHEDE,href))
def gpx_links(raw):
 parser=Links();parser.feed(raw.decode('utf-8',errors='strict'));urls=sorted(set(parser.urls))
 if not 1<=len(urls)<=100: raise ValueError('Missing municipal GPX inventory')
 return urls

def acquire(key,fetch):
 routes=[];published=None
 if key=='icnf':
  fetch(POLICY);meta=json.loads(fetch(ICNF+'?f=json'));published=meta.get('editingInfo',{}).get('lastEditDate')
  if published: published=datetime.datetime.fromtimestamp(published/1000,datetime.timezone.utc).isoformat()
  def query(**args):
   value=json.loads(fetch(ICNF+'/query?'+urllib.parse.urlencode({'f':'json','where':"tipo='Pedestres'",**args})))
   if 'error' in value or value.get('exceededTransferLimit'): raise ValueError('Incomplete ArcGIS response')
   return value
  inventory=query(returnIdsOnly='true');ids=inventory.get('objectIds',[]);field=inventory.get('objectIdFieldName')
  if not field or not 1<=len(ids)<=5000 or len(set(ids))!=len(ids): raise ValueError('Invalid ArcGIS inventory')
  seen=set()
  for start in range(0,len(ids),100):
   group=ids[start:start+100];page=query(objectIds=','.join(map(str,group)),outFields='*',returnGeometry='true',outSR=4326)
   if len(page.get('features',[]))!=len(group): raise ValueError('Missing ArcGIS routes')
   for f in page['features']:
    p=f['attributes'];ident=p.get(field)
    if p.get('tipo')!='Pedestres' or ident not in group or ident in seen: raise ValueError('Wrong route type or duplicate identity')
    seen.add(ident);routes.append((str(ident),str(p.get('nome') or ident),None,geometry(f['geometry']['paths']),None))
  if seen!=set(ids) or sorted(query(returnIdsOnly='true')['objectIds'])!=sorted(ids): raise ValueError('ArcGIS inventory changed')
 elif key=='mirandela':
  data=json.loads(fetch(MIRANDELA))
  if data.get('organization',{}).get('name')!=AUTHORITIES[key] or data.get('license') not in ('cc-by','cc-by-4.0'): raise ValueError('Municipal publisher or reuse terms changed')
  published=data.get('last_modified')
  def resources(d):
   result=sorted([(r['url'],r.get('last_modified')) for r in d['resources'] if r.get('format','').lower()=='geojson'])
   if not 1<=len(result)<=100 or len({u for u,_ in result})!=len(result): raise ValueError('Invalid GeoJSON inventory')
   return result
  before=resources(data)
  for url,_ in before:
   match=re.fullmatch(r'(pr\d+mdl)\.geojson',pathlib.PurePosixPath(urllib.parse.urlsplit(url).path).name,re.I)
   if not match: raise ValueError('Unrecognized municipal route identity')
   geom,names=geojson(fetch(url));reference=match[1].upper()
   routes.append((reference,' / '.join(names) or reference,reference,geom,{'reportedBy':AUTHORITIES[key],'evidenceUrl':EVIDENCE[key]}))
  if resources(json.loads(fetch(MIRANDELA)))!=before: raise ValueError('Municipal resource inventory changed')
 else:
  page=fetch(CANTANHEDE);before=gpx_links(page)
  updated=re.search(r'Conte[uú]do atualizado a\s*(\d{2})\.(\d{2})\.(\d{4})',page.decode('utf-8'))
  if updated: published=f'{updated[3]}-{updated[2]}-{updated[1]}T00:00:00Z'
  for url in before:
   match=re.search(r'pr(\d+)cnt',url,re.I)
   if not match: raise ValueError('Unrecognized municipal GPX identity')
   reference=f'PR{match[1]} CNT';geom,names=gpx(fetch(url));routes.append((reference,' / '.join(names) or reference,reference,geom,None))
  if gpx_links(fetch(CANTANHEDE))!=before: raise ValueError('Municipal GPX inventory changed')
 if len({r[0] for r in routes})!=len(routes): raise ValueError('Duplicate authority route identity')
 if sum(len(line) for r in routes for line in r[3]['coordinates'])>MAX_COORDINATES: raise ValueError('Snapshot coordinate budget exceeded')
 return routes,iso(published) if published else None

def verify_archive(archive,pmtiles):
 # Small municipal routes can collapse below a tile pixel at the lowest zooms.
 # Tippecanoe still writes the requested minzoom into the header. Correct only
 # that documented discrepancy, then require a fresh, complete verification.
 result=subprocess.run([pmtiles,'verify',str(archive)],capture_output=True,text=True,timeout=120)
 if result.returncode==0: return
 diagnostic=result.stdout+'\n'+result.stderr
 mismatch=re.search(r'header MinZoom=0 does not match min tile z (\d+)\b',diagnostic)
 if not mismatch or not 0<int(mismatch[1])<=14:
  raise ValueError('Authority archive verification failed: '+diagnostic[-2000:])
 header_result=subprocess.run([pmtiles,'show',str(archive),'--header-json'],capture_output=True,text=True,check=True,timeout=30)
 if len(header_result.stdout)>65536: raise ValueError('Oversized PMTiles header')
 header=json.loads(header_result.stdout)
 if header.get('minzoom')!=0 or header.get('tile_type')!='mvt' or header.get('maxzoom')!=14: raise ValueError('Unexpected PMTiles header')
 header['minzoom']=int(mismatch[1]);path=archive.with_name('archive-header.json');path.write_bytes(canonical(header))
 subprocess.run([pmtiles,'edit',str(archive),'--header-json',str(path)],check=True,timeout=120)
 subprocess.run([pmtiles,'verify',str(archive)],check=True,timeout=120)

def check(key,root):
 root=pathlib.Path(root);root.mkdir(parents=True,exist_ok=False);fetch=Fetch(root)
 routes,published=acquire(key,fetch)
 normalized=canonical({'sourceKey':key,'routes':sorted(routes),'publishedAt':published,'reuseTerms':TERMS[key]})
 (root/'normalized-routes.json').write_bytes(normalized)
 result={'fingerprint':sha(normalized),'sourcePublishedAt':published,'evidence':{'sourceKey':key,'inputs':fetch.inventory,'featureCount':len(routes)}}
 (root/'check.json').write_bytes(canonical(result));return result

def build(key,root,origin,tippecanoe='tippecanoe',pmtiles='pmtiles',from_check=False):
 root=pathlib.Path(root)
 if from_check:
  if (root/'check.json').stat().st_size>1024**2 or (root/'normalized-routes.json').stat().st_size>MAX_TOTAL: raise ValueError('Checked routes exceed bound')
  result=json.loads((root/'check.json').read_bytes());normalized=(root/'normalized-routes.json').read_bytes()
  if sha(normalized)!=result['fingerprint']: raise ValueError('Checked routes changed')
  retained=json.loads(normalized)
  if retained['sourceKey']!=key or retained['reuseTerms']!=TERMS[key]: raise ValueError('Checked source differs')
  routes,published=retained['routes'],retained['publishedAt'];fetch=Fetch(root);fetch.inventory=result['evidence']['inputs']
  for entry in fetch.inventory:
   if not re.fullmatch(r'input-\d{4}\.bin',entry['fileName']): raise ValueError('Unsafe checked input name')
   raw=(root/entry['fileName']).read_bytes()
   if len(raw)>MAX_RESPONSE or sha(raw)!=entry['sha256']: raise ValueError('Checked source evidence changed')
 else:
  root.mkdir(parents=True,exist_ok=False);fetch=Fetch(root);routes,published=acquire(key,fetch)
 checked=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds').replace('+00:00','Z')
 source_sha=sha(canonical(fetch.inventory));source_id='authority-routes-'+key
 attribution=f'{AUTHORITIES[key]} · {EVIDENCE[key]} · {checked[:10]}'
 features=[]
 for ident,name,reference,geom,homologation in sorted(routes):
  properties={'routeId':key+':'+ident,'sourceId':source_id,'authority':AUTHORITIES[key],'name':name,'reference':reference,'evidenceUrl':EVIDENCE[key],
   'checkedAt':checked,'publishedAt':published,'homologation':homologation,'attribution':attribution,'reuseTerms':TERMS[key],'snapshotSha256':source_sha}
  # MVT supports scalar properties. Keep one canonical, schema-checked provenance object.
  features.append({'type':'Feature','geometry':geom,'properties':{'routeId':properties['routeId'],'name':name,'reference':reference or '', 'authorityRoute':canonical(properties).decode()},'tippecanoe':{'minzoom':0,'maxzoom':14}})
 data=root/'routes.geojsonl';data.write_bytes(b'\n'.join(canonical(f) for f in features)+b'\n')
 archive=root/'routes.pmtiles'
 subprocess.run([tippecanoe,'-o',str(archive),'-l','authority_routes','-Z0','-z14','-B0','--no-feature-limit','--no-tile-size-limit','--no-simplification-of-shared-nodes','--simplify-only-low-zooms',str(data)],check=True,timeout=1800,env={**os.environ,'TIPPECANOE_MAX_THREADS':'1'})
 verify_archive(archive,pmtiles)
 (root/'inventory.json').write_bytes(canonical({'sourceKey':key,'checkedAt':checked,'publishedAt':published,'inputs':fetch.inventory,'snapshotSha256':source_sha,'reuseTerms':TERMS[key]}))
 evidence=root/'evidence.zip'
 with zipfile.ZipFile(evidence,'x',compression=zipfile.ZIP_DEFLATED,compresslevel=6) as z:
  for name in ['inventory.json',*[entry['fileName'] for entry in fetch.inventory]]: z.write(root/name,name)
 if archive.stat().st_size>256*1024**2 or evidence.stat().st_size>MAX_TOTAL: raise ValueError('Output archive budget exceeded')
 def artifact(path,suffix):
  digest=sha(path.read_bytes());name=f'authority-routes-{digest}.{suffix}';path.rename(root/name)
  return {'fileName':name,'sha256':digest,'byteSize':(root/name).stat().st_size}
 tile=artifact(archive,'pmtiles');proof=artifact(evidence,'zip')
 snapshot={'contract':'topomare.rockdev.authority-routes.v1','sourceKey':key,'authority':AUTHORITIES[key],'evidenceUrl':EVIDENCE[key],
  'checkedAt':checked,'publishedAt':published,'featureCount':len(routes),'snapshotSha256':source_sha,'reuseTerms':TERMS[key],
  'evidence':{'url':origin+'/maps/'+proof['fileName'],'sha256':proof['sha256'],'byteSize':proof['byteSize']}}
 points=[p for route in routes for line in route[3]['coordinates'] for p in line];xs,ys=zip(*points)
 receipt={'schemaVersion':1,'contract':'topomare.rockdev.authority-route-import.v1','snapshot':snapshot,'archive':tile,'evidence':proof,
  'bounds':{'west':min(xs),'south':min(ys),'east':max(xs),'north':max(ys)},'attribution':attribution,
  'licenseUrl':POLICY if key=='icnf' else 'https://creativecommons.org/licenses/by/4.0/' if key=='mirandela' else CANTANHEDE,
  'implementationSha256':sha(pathlib.Path(__file__).read_bytes()),'featureDropping':False}
 (root/'receipt.json').write_bytes(canonical(receipt))
 # Successful evidence lives in the ZIP. Remove exact, task-owned intermediate inputs.
 for name in ['inventory.json','routes.geojsonl',*[entry['fileName'] for entry in fetch.inventory]]: (root/name).unlink()
 return receipt
if __name__=='__main__':
 parser=argparse.ArgumentParser();parser.add_argument('--source',required=True,choices=list(AUTHORITIES));parser.add_argument('--output',required=True);parser.add_argument('--public-origin',required=True)
 parser.add_argument('--tippecanoe',default='tippecanoe');parser.add_argument('--pmtiles',default='pmtiles')
 mode=parser.add_mutually_exclusive_group();mode.add_argument('--check-only',action='store_true');mode.add_argument('--from-check',action='store_true');args=parser.parse_args()
 origin=urllib.parse.urlsplit(args.public_origin)
 if origin.scheme!='https' or origin.username or origin.password or origin.query or origin.fragment or origin.path not in ('','/'): raise ValueError('HTTPS public origin required')
 print(json.dumps(check(args.source,args.output) if args.check_only else build(args.source,args.output,args.public_origin.rstrip('/'),args.tippecanoe,args.pmtiles,args.from_check),ensure_ascii=False))
