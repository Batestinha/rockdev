#!/usr/bin/env python3
"""Acquire a complete, resumable LNEG inventory for the immutable geology build.

Only this off-host data builder contacts the public OGC API. Raw responses and
checksums are retained; the serving file contains normalized, lossless polygons.
"""
import argparse
import datetime
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import sqlite3
import time
import urllib.parse
import urllib.request
import uuid

COLLECTIONS = [(50000, 'cgp50k-prt-lneg-en-50k-lithology'),
               (200000, 'cgp200k-prt-lneg-en-200k-lithology'),
               (1000000, 'cgp1m-prt-lneg-en-1m-lithology')]
MAX_PAGE = 32 * 1024**2
MAX_FEATURE = 8 * 1024**2

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()

def atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        if path.read_bytes() != data:
            raise ValueError('An immutable acquisition file changed')
        return
    temporary = path.with_suffix(path.suffix + '.partial')
    with temporary.open('wb') as target:
        target.write(data)
        target.flush()
        os.fsync(target.fileno())
    os.replace(temporary, path)

class AllowlistedRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, url):
        checked_url(url)
        return super().redirect_request(request, response, code, message, headers, url)

def checked_url(url):
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme != 'https' or parsed.hostname != 'ogcapi.lneg.pt' or parsed.username or parsed.password:
        raise ValueError('LNEG acquisition left its official origin')

def fetch(url):
    checked_url(url)
    for attempt in range(4):
        try:
            request = urllib.request.Request(url, headers={'Accept': 'application/geo+json, application/json',
                                                          'User-Agent': 'RockDev-geology-release/1'})
            with urllib.request.build_opener(AllowlistedRedirect()).open(request, timeout=45) as response:
                if int(response.headers.get('Content-Length', 0)) > MAX_PAGE:
                    raise ValueError('LNEG acquisition page exceeds 32 MiB')
                data = response.read(MAX_PAGE + 1)
                if len(data) > MAX_PAGE:
                    raise ValueError('LNEG acquisition page exceeds 32 MiB')
                return data
        except (OSError, TimeoutError):
            if attempt == 3:
                raise
            time.sleep(2**attempt)

def polygons(geometry):
    if geometry['type'] == 'Polygon':
        return [geometry['coordinates']]
    if geometry['type'] == 'MultiPolygon':
        return geometry['coordinates']
    raise ValueError('LNEG unit is not polygonal')

def bounded_geometry(geometry):
    parts = polygons(geometry)
    vertices = 0
    for polygon in parts:
        for ring in polygon:
            if len(ring) < 4 or ring[0] != ring[-1]:
                raise ValueError('LNEG polygon has an open ring')
            for coordinate in ring:
                if len(coordinate) != 2 or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in coordinate):
                    raise ValueError('LNEG coordinate is invalid')
                if not -180 <= coordinate[0] <= 180 or not -85 <= coordinate[1] <= 85:
                    raise ValueError('LNEG coordinate is outside CRS84')
            vertices += len(ring)
    if vertices > 2_000_000:
        raise ValueError('LNEG source unit exceeds its vertex bound')
    if len(parts) <= 1000 and all(len(p) <= 1000 and all(len(r) <= 20000 for r in p) for p in parts):
        return geometry
    # Bisect exceptional polygons exactly; simplification would change geology
    # at boundaries and would make online/offline source precedence disagree.
    from shapely.geometry import shape, mapping, box
    from shapely import make_valid
    pending = [make_valid(shape(geometry))]
    result = []
    while pending:
        item = pending.pop()
        if item.is_empty:
            continue
        if item.geom_type != 'Polygon':
            if not hasattr(item, 'geoms'):
                raise ValueError('LNEG geometry normalization produced a non-polygon')
            pending.extend(item.geoms)
            continue
        value = mapping(item)
        if len(value['coordinates']) <= 1000 and all(len(ring) <= 20000 for ring in value['coordinates']):
            result.append(value['coordinates'])
            if len(result) > 1000:
                raise ValueError('LNEG unit exceeds its multipart bound')
            continue
        west, south, east, north = item.bounds
        if east - west >= north - south:
            middle = (west + east) / 2
            halves = [box(west, south, middle, north), box(middle, south, east, north)]
        else:
            middle = (south + north) / 2
            halves = [box(west, south, east, middle), box(west, middle, east, north)]
        if len(result) + len(pending) > 1000:
            raise ValueError('LNEG geometry subdivision budget exceeded')
        pending.extend(item.intersection(half) for half in halves)
    if not result:
        raise ValueError('LNEG geometry is empty')
    return {'type': 'MultiPolygon', 'coordinates': result}

def property_value(properties, *names):
    for suffix in names:
        for key, value in properties.items():
            if (key == suffix or key.endswith('_' + suffix)) and isinstance(value, str) and value.strip():
                return value.strip()[:4000]
    return None

def normalized(feature, collection, scale):
    identity = str(feature['id'])
    if not 0 < len(identity) <= 200:
        raise ValueError('Invalid LNEG feature identity')
    geometry = bounded_geometry(feature['geometry'])
    properties = feature['properties']
    unit = {'collectionId': collection, 'featureId': identity, 'scale': scale,
            'name': property_value(properties, 'featurename', 'featureName', 'unitName') or identity,
            'lithology': property_value(properties, 'representativelithology_label', 'representativelit_2',
                                        'representativelit', 'representativeLithology_label'),
            'age': property_value(properties, 'age', 'stage', 'series', 'system', 'representativeAge_label')}
    west = south = float('inf')
    east = north = float('-inf')
    for polygon in polygons(geometry):
        for ring in polygon:
            for lon, lat in ring:
                west, south, east, north = min(west, lon), min(south, lat), max(east, lon), max(north, lat)
    value = canonical({'unit': unit, 'geometry': geometry, 'bounds': [west, south, east, north]})
    if len(value) > MAX_FEATURE:
        raise ValueError('Normalized LNEG unit exceeds 8 MiB')
    return identity, [west, south, east, north], gzip.compress(value, mtime=0)

def verify_source(directory):
    """Bind every archived source page to the durable acquisition receipts."""
    with sqlite3.connect(f'file:{directory / "geology.staging.sqlite"}?mode=ro', uri=True) as db:
        metadata = lambda key: json.loads(db.execute('SELECT value FROM metadata WHERE key=?', (key,)).fetchone()[0])
        if metadata('source_complete') is not True:
            raise ValueError('Source acquisition is incomplete')
        receipts = list(db.execute('SELECT collection_id,offset,sha256,byte_size,feature_count,total_count FROM receipts ORDER BY collection_id,offset'))
        if hashlib.sha256(canonical(receipts)).hexdigest() != metadata('source_digest'):
            raise ValueError('Acquisition receipt inventory changed')
        for collection in metadata('collections'):
            scale, identity = collection['scale'], collection['collectionId']
            path = directory / 'source' / str(scale) / 'collection.json'
            if path.is_symlink() or path.stat().st_size > MAX_PAGE or hashlib.sha256(path.read_bytes()).hexdigest() != collection['metadataSha256']:
                raise ValueError('Retained collection metadata changed')
            pages = sorted((row for row in receipts if row[0] == identity), key=lambda row: row[1])
            expected_offset = 0
            for _, offset, digest, byte_size, count, total in pages:
                path = directory / 'source' / str(scale) / f'{offset:08d}.json'
                if offset != expected_offset or total != collection['unitCount'] or not 0 < count <= 250:
                    raise ValueError('Source receipt pages are incomplete')
                if path.is_symlink() or path.stat().st_size != byte_size or byte_size > MAX_PAGE or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
                    raise ValueError('Retained source page checksum changed')
                expected_offset += count
            actual = db.execute('SELECT count(*) FROM units WHERE collection_id=? AND scale=?', (identity, scale)).fetchone()[0]
            if expected_offset != collection['unitCount'] or actual != expected_offset:
                raise ValueError('Source inventory count changed')
        return {'sourceVerified': True, 'pages': len(receipts), 'sourceDigest': metadata('source_digest')}

def acquire(directory):
    directory.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(directory / 'geology.staging.sqlite')
    db.executescript('''PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS units(id INTEGER PRIMARY KEY,collection_id TEXT NOT NULL,feature_id TEXT NOT NULL,
        scale INTEGER NOT NULL,west REAL NOT NULL,south REAL NOT NULL,east REAL NOT NULL,north REAL NOT NULL,
        packet BLOB NOT NULL,UNIQUE(collection_id,feature_id));
      CREATE VIRTUAL TABLE IF NOT EXISTS unit_bounds USING rtree(id,west,east,south,north);
      CREATE TABLE IF NOT EXISTS receipts(collection_id TEXT,offset INTEGER,url TEXT,sha256 TEXT,byte_size INTEGER,
        feature_count INTEGER,total_count INTEGER,observed_at TEXT,PRIMARY KEY(collection_id,offset));
      CREATE TABLE IF NOT EXISTS tiles(z INTEGER,x INTEGER,y INTEGER,packet BLOB,
        PRIMARY KEY(z,x,y),CHECK(z BETWEEN 8 AND 15 AND x>=0 AND y>=0 AND x<pow(2,z) AND y<pow(2,z))) WITHOUT ROWID;
    ''')
    def metadata(key, value):
        db.execute('INSERT OR REPLACE INTO metadata VALUES(?,?)', (key, json.dumps(value)))
        db.commit()
    if db.execute("SELECT 1 FROM metadata WHERE key='source_complete'").fetchone():
        db.close()
        verify_source(directory)
        print(json.dumps({'sourceComplete': True, 'resumed': True}), flush=True)
        return
    if not db.execute("SELECT 1 FROM metadata WHERE key='id'").fetchone():
        metadata('id', str(uuid.uuid4()))
        metadata('acquisition_started_at', datetime.datetime.now(datetime.timezone.utc).isoformat())
    inventory = []
    for scale, collection in COLLECTIONS:
        meta_path = directory / 'source' / str(scale) / 'collection.json'
        if not meta_path.exists():
            atomic(meta_path, fetch(f'https://ogcapi.lneg.pt/collections/{collection}?f=json'))
        collection_meta = json.loads(meta_path.read_bytes())
        if collection_meta.get('id') != collection:
            raise ValueError('LNEG collection identity changed')
        offset = 0
        expected = None
        while True:
            receipt = db.execute('SELECT feature_count,total_count FROM receipts WHERE collection_id=? AND offset=?',
                                 (collection, offset)).fetchone()
            if receipt:
                count, total = receipt
                if expected is not None and expected != total:
                    raise ValueError('LNEG inventory changed during acquisition')
                expected = total
                offset += count
                if offset == expected:
                    break
                continue
            url = f'https://ogcapi.lneg.pt/collections/{collection}/items?f=json&offset={offset}&limit=250'
            path = directory / 'source' / str(scale) / f'{offset:08d}.json'
            data = path.read_bytes() if path.exists() else fetch(url)
            page = json.loads(data)
            total = page.get('numberMatched')
            features = page.get('features')
            if page.get('type') != 'FeatureCollection' or not isinstance(total, int) or not 0 < total <= 200000 or \
                    not isinstance(features, list) or not 0 < len(features) <= 250 or page.get('numberReturned') != len(features):
                raise ValueError('LNEG inventory page is incomplete')
            if expected is not None and total != expected:
                raise ValueError('LNEG inventory changed during acquisition')
            expected = total
            atomic(path, data)
            with db:
                for feature in features:
                    identity, bounds, packet = normalized(feature, collection, scale)
                    cursor = db.execute('INSERT INTO units(collection_id,feature_id,scale,west,south,east,north,packet) VALUES(?,?,?,?,?,?,?,?)',
                                        (collection, identity, scale, *bounds, packet))
                    db.execute('INSERT INTO unit_bounds VALUES(?,?,?,?,?)', (cursor.lastrowid, bounds[0], bounds[2], bounds[1], bounds[3]))
                db.execute('INSERT INTO receipts VALUES(?,?,?,?,?,?,?,?)', (collection, offset, url, hashlib.sha256(data).hexdigest(),
                           len(data), len(features), total, page['timeStamp']))
            offset += len(features)
            print(json.dumps({'scale': scale, 'acquired': offset, 'expected': expected}), flush=True)
            if offset >= expected:
                if offset != expected:
                    raise ValueError('LNEG inventory count exceeded its source')
                break
        actual = db.execute('SELECT count(*) FROM units WHERE collection_id=?', (collection,)).fetchone()[0]
        if actual != expected:
            raise ValueError('LNEG acquisition omitted or duplicated source units')
        # Reject an inventory changing across the acquisition window.
        check = json.loads(fetch(f'https://ogcapi.lneg.pt/collections/{collection}/items?f=json&limit=1'))
        if check.get('numberMatched') != expected:
            raise ValueError('LNEG inventory changed before completion')
        inventory.append({'collectionId': collection, 'scale': scale, 'unitCount': actual,
                          'metadataSha256': hashlib.sha256(meta_path.read_bytes()).hexdigest()})
    receipts = list(db.execute('SELECT collection_id,offset,sha256,byte_size,feature_count,total_count FROM receipts ORDER BY collection_id,offset'))
    metadata('source_digest', hashlib.sha256(canonical(receipts)).hexdigest())
    metadata('collections', inventory)
    metadata('observed_at', datetime.datetime.now(datetime.timezone.utc).isoformat())
    metadata('bounds', list(db.execute('SELECT min(west),min(south),max(east),max(north) FROM units').fetchone()))
    metadata('source_complete', True)
    db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
    db.close()
    print(json.dumps({'sourceComplete': True, 'units': sum(item['unitCount'] for item in inventory)}), flush=True)

def normalized_fingerprint(directory):
    verify_source(directory)
    db = sqlite3.connect('file:'+str(directory/'geology.staging.sqlite')+'?mode=ro',uri=True)
    digest = hashlib.sha256(); count = 0
    try:
        for (packet,) in db.execute('SELECT packet FROM units ORDER BY collection_id,feature_id'):
            raw = gzip.decompress(packet)
            if len(raw)>MAX_FEATURE: raise ValueError('Geology feature exceeds fingerprint bound')
            digest.update(raw); digest.update(b'\n'); count += 1
    finally: db.close()
    result = dict(fingerprint=digest.hexdigest(),sourcePublishedAt=None,evidence=dict(collections=COLLECTIONS,features=count))
    atomic(directory/'check.json',canonical(result)); return result

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('directory', type=Path)
    parser.add_argument('--verify', action='store_true')
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    if not args.directory.is_absolute():
        parser.error('Use an absolute build directory')
    if args.verify:
        print(json.dumps(verify_source(args.directory)), flush=True)
    else:
        acquire(args.directory)
        if args.check: print(json.dumps(normalized_fingerprint(args.directory)),flush=True)
