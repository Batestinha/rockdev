#!/usr/bin/env python3
"""Acquire a complete DGT publication with bounded pages and immutable SQLite shards.
The three ordered property inventories detect changes; they are not a claim of
transactional consistency at the upstream API. Raw responses remain evidence.
"""
import datetime
import gzip
import hashlib
import http.client
import importlib.util
import json
import math
import os
from pathlib import Path
import sqlite3
import time
import urllib.parse
import urllib.request
import urllib.error
import uuid

_spec = importlib.util.spec_from_file_location('land_builder', Path(__file__).with_name('build-land-context.py'))
land = importlib.util.module_from_spec(_spec); _spec.loader.exec_module(land)
SOURCE = 'https://ogcapi.dgterritorio.gov.pt/collections/cadastro'
MAX_PAGE = 8*1024**2
MAX_INPUT = 32*1024**3
MAX_GROWTH = 48*1024**3
SHARD_TARGET = 1024**3
EVIDENCE_TARGET = 512*1024**2

class OversizedPage(ValueError): pass
class IncompletePage(ValueError): pass

class Acquisition:
    def __init__(self, work, store, read=None, target=SHARD_TARGET):
        self.work, self.store, self.read, self.target = Path(work), Path(store), read, target
        self.deadline = time.monotonic()+6*60*60
        self.input_bytes = 0
        self.evidence = []; self.shards = []; self.evidence_file = None; self.evidence_path = None
        self.phase = 'inventory'
        self.release_id = str(uuid.uuid4())
        self.compiler_sha = hashlib.sha256(Path(__file__).read_bytes()+Path(land.__file__).read_bytes()).hexdigest()

    def check(self):
        if time.monotonic() >= self.deadline: raise ValueError('Cadastral acquisition deadline exceeded')
        if self.input_bytes > MAX_INPUT: raise ValueError('Cadastral input exceeds 32 GiB')
        # Only enumerate this attempt's explicitly owned, flat staging directory.
        if sum(p.stat().st_size for p in self.work.iterdir() if p.is_file()) > MAX_GROWTH:
            raise ValueError('Cadastral staging exceeds 48 GiB')

    def fetch(self, url):
        # A national acquisition uses thousands of requests. Retry only
        # transient transport/provider failures, without accepting an incomplete
        # page or weakening the acquisition deadline and byte limits.
        for attempt in range(6):
            self.check()
            try: return self.fetch_once(url)
            except (urllib.error.URLError, TimeoutError, ConnectionError, IncompletePage, http.client.RemoteDisconnected) as error:
                delay = min(30, 2**attempt)
                if isinstance(error, urllib.error.HTTPError):
                    status = error.code
                    retry_after = error.headers.get('Retry-After', '') if error.headers else ''
                    error.close()
                    if status not in (429, 500, 502, 503, 504): raise
                    if retry_after.isdecimal(): delay = min(60, max(delay, int(retry_after)))
                else: status = 'incomplete-response' if isinstance(error, IncompletePage) else 'transport'
                if attempt == 5: raise
                print(json.dumps(dict(event='cadastral-page-retry',phase=self.phase,attempt=attempt+1,status=status,delaySeconds=delay)),flush=True)
                if time.monotonic()+delay >= self.deadline: raise ValueError('Cadastral acquisition deadline exceeded') from error
                time.sleep(delay)

    def fetch_once(self, url):
        self.check()
        if self.read:
            packet = self.read(url)
            if isinstance(packet, dict): packet = land.canonical(packet)
            self.input_bytes += len(packet)
        else:
            request = urllib.request.Request(url, headers={'Accept':'application/geo+json','Accept-Encoding':'identity','User-Agent':'Rockdev-cadastral/1'})
            with urllib.request.build_opener(land.NoRedirect()).open(request, timeout=60) as response:
                expected = int(response.headers.get('Content-Length', 0))
                if expected > MAX_PAGE: raise OversizedPage('Cadastral page exceeds bound')
                try: packet = response.read(MAX_PAGE+1)
                except http.client.IncompleteRead as error:
                    self.input_bytes += len(error.partial); self.check()
                    raise IncompletePage('Truncated cadastral response') from error
                self.input_bytes += len(packet)
                if len(packet) > MAX_PAGE: raise OversizedPage('Cadastral page exceeds bound')
                if expected and len(packet) != expected: raise IncompletePage('Truncated cadastral response')
        if len(packet) > MAX_PAGE: raise OversizedPage('Cadastral page exceeds bound')
        self.check()
        try: result = json.loads(packet)
        except (json.JSONDecodeError, UnicodeDecodeError) as error:
            # A disconnected chunked response may lack Content-Length. Only a
            # complete replacement can enter the evidence or feature inventory.
            raise IncompletePage('Invalid or truncated cadastral JSON') from error
        self.retain_response(url, packet)
        self.last_page_bytes = len(packet)
        return result

    def retain_response(self, url, packet):
        if self.evidence_file is None:
            self.evidence_path = self.work/('evidence-%03d.jsonl.gz'%len(self.evidence))
            self.evidence_file = gzip.GzipFile(filename=str(self.evidence_path),mode='xb',mtime=0)
        self.evidence_file.write(land.canonical({'url':url,'response':json.loads(packet)})+b'\n')
        if self.evidence_file.tell() >= EVIDENCE_TARGET: self.close_evidence()

    def close_evidence(self):
        if self.evidence_file:
            self.evidence_file.close(); self.evidence_file = None
            self.evidence.append(land.retain(self.evidence_path,self.store,'application/gzip'))

    def pages(self, inventory=False):
        offset, limit, expected, previous = 0, 1000, None, None
        while True:
            query = dict(f='json',limit=str(limit),offset=str(offset),sortby='nationalcadastralreference')
            if inventory: query['skipGeometry']='true'
            url = SOURCE+'/items?'+urllib.parse.urlencode(query)
            try: page = self.fetch(url)
            except OversizedPage:
                if limit == 1: raise
                limit = max(1,limit//2); continue
            if page.get('type') != 'FeatureCollection' or not isinstance(page.get('features'),list): raise ValueError('Invalid cadastral page')
            features = page['features']; matched = page.get('numberMatched')
            if type(matched) is not int or not 0 < matched <= 5000000: raise ValueError('Invalid cadastral inventory count')
            if expected is None: expected = matched
            if matched != expected or page.get('numberReturned') != len(features): raise ValueError('Cadastral count changed or page truncated')
            if not features or len(features)>limit or offset+len(features)>expected: raise ValueError('Cadastral pagination is incomplete')
            next_links = [l for l in page.get('links',[]) if l.get('rel')=='next']
            more = offset+len(features)<expected
            if bool(next_links)!=more or len(next_links)>1: raise ValueError('Cadastral pagination links disagree with inventory')
            if more:
                parsed = urllib.parse.urlparse(next_links[0]['href']); params = urllib.parse.parse_qs(parsed.query)
                if parsed.scheme!='https' or parsed.netloc!='ogcapi.dgterritorio.gov.pt' or parsed.path!='/collections/cadastro/items' or params.get('offset')!=[str(offset+len(features))]:
                    raise ValueError('Cadastral next page identity changed')
            for feature in features:
                properties = feature.get('properties')
                if feature.get('type')!='Feature' or not isinstance(properties,dict): raise ValueError('Invalid cadastral feature')
                reference = properties.get('nationalcadastralreference')
                if not isinstance(reference,str) or not reference.strip() or len(reference)>500 or str(feature.get('id'))!=reference:
                    raise ValueError('Invalid cadastral reference')
                if previous is not None and reference <= previous: raise ValueError('Duplicate or unordered cadastral reference')
                if len(land.canonical(properties))>128*1024: raise ValueError('Cadastral properties exceed bound')
                previous = reference
                yield feature
            offset += len(features)
            if offset == len(features) or offset % 25000 == 0 or not more:
                print(json.dumps(dict(event='cadastral-page-progress',phase=self.phase,features=offset,expected=expected,pageLimit=limit)),flush=True)
            if not more: break
            # An unusually large geometry must not permanently shrink all
            # subsequent requests. Recover gradually when ample room remains;
            # any oversized replacement still retries the same ordered offset.
            if self.last_page_bytes <= MAX_PAGE//4:
                limit = min(1000,limit*2)

    def inventory(self):
        inventory = hashlib.sha256(); count = 0
        for f in self.pages(inventory=True):
            inventory.update(land.canonical([f['id'],f['properties']])+b'\n'); count += 1
        return count, inventory.hexdigest()

    def open_shard(self):
        path = self.work/('cadastre-%03d.sqlite'%len(self.shards))
        db = sqlite3.connect(path)
        db.executescript('''PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA cache_size=-4096;
          CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
          CREATE TABLE features(feature_id TEXT PRIMARY KEY,properties TEXT NOT NULL);
          CREATE TABLE parts(id INTEGER PRIMARY KEY,feature_id TEXT NOT NULL REFERENCES features(feature_id),geometry BLOB NOT NULL);
          CREATE INDEX parts_feature ON parts(feature_id);
          CREATE VIRTUAL TABLE part_bounds USING rtree(id,west,east,south,north);''')
        return db,path

    def close_shard(self, db, path, count, part_count, bounds, inventory_sha):
        metadata = dict(source_complete=True,id=self.release_id,source_key='dgt-cadastro',inventory_sha256=inventory_sha,
            compiler_sha256=self.compiler_sha,feature_count=count,part_count=part_count)
        db.executemany('INSERT INTO metadata VALUES(?,?)',[(k,land.canonical(v).decode()) for k,v in metadata.items()]); db.commit()
        if db.execute('PRAGMA integrity_check').fetchone()[0]!='ok' or db.execute('SELECT count(*) FROM part_bounds').fetchone()[0]!=part_count:
            raise ValueError('Cadastral shard or spatial index is incomplete')
        if db.execute("SELECT rtreecheck('part_bounds')").fetchone()[0]!='ok': raise ValueError('Corrupt cadastral spatial index')
        from shapely.geometry import shape
        verified=0
        for raw,w,e,s,n in db.execute('SELECT p.geometry,b.west,b.east,b.south,b.north FROM parts p JOIN part_bounds b ON b.id=p.id'):
            self.check(); geometry=shape(json.loads(gzip.decompress(raw)));gw,gs,ge,gn=geometry.bounds
            if not geometry.is_valid or geometry.is_empty or geometry.geom_type not in ('Polygon','MultiPolygon') or not (w<=gw<=ge<=e and s<=gs<=gn<=n):
                raise ValueError('Cadastral geometry differs from its spatial index')
            if not (bounds[0]<=gw<=ge<=bounds[2] and bounds[1]<=gs<=gn<=bounds[3]): raise ValueError('Geometry outside declared shard bounds')
            verified+=1
        if verified!=part_count or db.execute('SELECT count(*) FROM features f WHERE NOT EXISTS(SELECT 1 FROM parts p WHERE p.feature_id=f.feature_id)').fetchone()[0]:
            raise ValueError('Missing cadastral geometry')
        db.close()
        if path.stat().st_size>=land.MAX_DATABASE: raise ValueError('Cadastral shard exceeds 2 GiB')
        self.shards.append(dict(artifact=land.retain(path,self.store,'application/vnd.sqlite3'),bounds=bounds,featureCount=count,partCount=part_count))
        self.check()

    def build(self):
        try: return self._build()
        finally:
            if self.evidence_file: self.evidence_file.close(); self.evidence_file = None

    def _build(self):
        from shapely.geometry import shape
        from shapely import make_valid, is_valid_reason
        started = datetime.datetime.now(datetime.timezone.utc).isoformat()
        self.phase = 'inventory-before'
        before_count,before_sha = self.inventory()
        self.phase = 'geometry'
        inventory = hashlib.sha256(); total_count = total_parts = count = part_count = 0
        db,path = self.open_shard(); bounds = [180,90,-180,-90]
        try:
            for f in self.pages():
                inventory.update(land.canonical([f['id'],f['properties']])+b'\n')
                g = shape(f['geometry']); properties = dict(f['properties'])
                if g.is_empty or g.geom_type not in ('Polygon','MultiPolygon'): raise ValueError('Cadastral feature is not a polygon')
                if not g.is_valid:
                    if 'rockdev_geometry_repair' in properties: raise ValueError('Reserved repair provenance already exists')
                    properties['rockdev_geometry_repair']=dict(method='GEOS MakeValid linework',source_geometry_sha256=hashlib.sha256(land.canonical(f['geometry'])).hexdigest(),reason=is_valid_reason(g))
                    g=make_valid(g,method='linework')
                if g.is_empty or not g.is_valid or g.geom_type not in ('Polygon','MultiPolygon'): raise ValueError('Cadastral geometry cannot be repaired without loss')
                w,s,e,n = g.bounds
                if not all(math.isfinite(v) for v in g.bounds) or not (-180<=w<=e<=180 and -90<=s<=n<=90): raise ValueError('Invalid cadastral WGS84 bounds')
                db.execute('INSERT INTO features VALUES(?,?)',(f['id'],land.canonical(properties).decode()))
                old_count = part_count
                for box,packet in land.parts(g):
                    part_count += 1; pw,ps,pe,pn=box
                    db.execute('INSERT INTO parts VALUES(?,?,?)',(part_count,f['id'],packet))
                    db.execute('INSERT INTO part_bounds VALUES(?,?,?,?,?)',(part_count,pw,pe,ps,pn))
                if old_count==part_count: raise ValueError('Cadastral feature lost its geometry')
                bounds=[min(bounds[0],w),min(bounds[1],s),max(bounds[2],e),max(bounds[3],n)]
                count+=1; total_count+=1; total_parts+=part_count-old_count
                if total_count%500==0:
                    db.commit(); self.check()
                    print(json.dumps(dict(event='cadastral-progress',features=total_count,expected=before_count)),flush=True)
                if db.execute('PRAGMA page_count').fetchone()[0]*db.execute('PRAGMA page_size').fetchone()[0]>=self.target:
                    self.close_shard(db,path,count,part_count,bounds,before_sha); db,path=self.open_shard(); count=part_count=0; bounds=[180,90,-180,-90]
            if count: self.close_shard(db,path,count,part_count,bounds,before_sha)
            else: db.close(); path.unlink()
            if (total_count,inventory.hexdigest())!=(before_count,before_sha): raise ValueError('Cadastral properties changed during acquisition')
            self.phase = 'inventory-after'
            after=self.inventory()
            if after!=(before_count,before_sha): raise ValueError('Cadastral reference/property inventories changed')
            self.close_evidence()
            completed=datetime.datetime.now(datetime.timezone.utc).isoformat()
            manifest=dict(schemaVersion=2,kind='CADASTRAL',id=self.release_id,sourceKey='dgt-cadastro',edition='cadastro',sourceUrl=SOURCE,sourceCrs='EPSG:4326',
                acquiredAt=completed,acquisitionStartedAt=started,acquisitionCompletedAt=completed,compilerSha256=self.compiler_sha,inventorySha256=before_sha,
                featureCount=total_count,partCount=total_parts,shards=self.shards,sourceEvidence=self.evidence)
            (self.work/'release.json').write_bytes(land.canonical(manifest))
            return manifest
        finally:
            db.close()
            if self.evidence_file: self.evidence_file.close()

if __name__=='__main__':
    import argparse
    parser=argparse.ArgumentParser(); parser.add_argument('work',type=Path); parser.add_argument('store',type=Path); args=parser.parse_args()
    args.work.mkdir(mode=0o700,parents=True,exist_ok=False)
    Acquisition(args.work,args.store).build()
