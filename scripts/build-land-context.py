#!/usr/bin/env python3
"""Bounded, lossless GeoPackage -> immutable indexed point-context snapshot.
Only this container worker downloads nationwide data. Serving never downloads it.
"""
import argparse
import datetime
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import struct
import urllib.request
import uuid
import zipfile

SOURCES = {
    'cos2025': ('COS2025v1-S2', 'https://geo2.dgterritorio.gov.pt/cos/S2/COS2025/COS2025v1-S2-gpkg.zip'),
    'ifap-baldios2025': ('2025', 'https://www.ifap.pt/isip/ows/resources/2025/Baldios.gpkg'),
}
SOURCE_LAYERS = {
    'cos2025': ('cos2025v1', 3763, {'cos2025v1', *(f'v_cos2025v1_n{n}' for n in range(1,5))}),
    'ifap-baldios2025': ('Baldios', 4326, {'Baldios', 'osas_baldio', 'parcelas_baldio'}),
}
MAX_DOWNLOAD = 1024**3
MAX_DATABASE = 2*1024**3

def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()

def digest(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for block in iter(lambda: f.read(1024**2), b''): h.update(block)
    return h.hexdigest()

def quote(name):
    if not re.fullmatch(r'[A-Za-z_][A-Za-z0-9_]*', name): raise ValueError('Unexpected GeoPackage identifier')
    return '"'+name+'"'

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args): raise ValueError('Dataset download redirected; edition manifest needs review')

def download(url, target):
    request = urllib.request.Request(url, headers={'User-Agent': 'Rockdev-land-context/1', 'Accept-Encoding': 'identity'})
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=60) as response, target.open('xb') as out:
        expected = int(response.headers.get('Content-Length', 0))
        if expected > MAX_DOWNLOAD: raise ValueError('Source exceeds download bound')
        total = 0
        for chunk in iter(lambda: response.read(1024**2), b''):
            total += len(chunk)
            if total > MAX_DOWNLOAD: raise ValueError('Source exceeds download bound')
            out.write(chunk)
        if expected and total != expected: raise ValueError('Incomplete source download')
        out.flush(); os.fsync(out.fileno())

def gpkg_geometry(blob, expected_srs):
    from shapely import from_wkb, make_valid, is_valid_reason
    if len(blob) < 8 or len(blob) > 64*1024**2 or blob[:2] != b'GP' or blob[2] != 0:
        raise ValueError('Invalid or oversized GeoPackage geometry')
    flags = blob[3]
    if flags & 0x30: raise ValueError('Empty or extended GeoPackage geometry')
    envelope = (flags >> 1) & 7
    sizes = {0:0, 1:32, 2:48, 3:48, 4:64}
    if envelope not in sizes: raise ValueError('Invalid GeoPackage envelope')
    srs = struct.unpack('<i' if flags & 1 else '>i', blob[4:8])[0]
    if srs != expected_srs: raise ValueError('Unexpected source CRS')
    wkb = blob[8+sizes[envelope]:]
    geometry = from_wkb(wkb)
    if geometry.geom_type not in ('Polygon','MultiPolygon') or geometry.is_empty:
        raise ValueError('Source geometry must be non-empty and polygonal')
    repair = None
    if not geometry.is_valid:
        repair = dict(method='GEOS MakeValid linework',source_wkb_sha256=hashlib.sha256(wkb).hexdigest(),reason=is_valid_reason(geometry))
        geometry = make_valid(geometry,method='linework')
        # Never discard collapsed lines or points to make an invalid footprint
        # appear complete. The original download remains immutable evidence.
        if geometry.geom_type not in ('Polygon','MultiPolygon') or geometry.is_empty or not geometry.is_valid:
            raise ValueError('Source geometry cannot be normalized without losing non-area components')
    return geometry,repair

def parts(geometry, depth=0):
    from shapely.geometry import box, mapping
    if geometry.is_empty: return
    if geometry.geom_type in ('MultiPolygon','GeometryCollection'):
        for part in geometry.geoms:
            if part.geom_type in ('Polygon','MultiPolygon','GeometryCollection'): yield from parts(part, depth)
        return
    if geometry.geom_type != 'Polygon': return
    packet = canonical(mapping(geometry))
    if len(packet) <= 512*1024:
        yield geometry.bounds, gzip.compress(packet, compresslevel=6, mtime=0)
        return
    if depth > 30: raise ValueError('Geometry cannot be subdivided within its bound')
    w,s,e,n = geometry.bounds
    boxes = [box(w,s,(w+e)/2,n),box((w+e)/2,s,e,n)] if e-w > n-s else [box(w,s,e,(s+n)/2),box(w,(s+n)/2,e,n)]
    for clip in boxes: yield from parts(geometry.intersection(clip), depth+1)

def build(gpkg, output, key, release_id, source_sha, acquired_at, compiler_sha, descriptor=None):
    from pyproj import Transformer
    from shapely import transform
    expected_table, source_srs, allowed_layers = SOURCE_LAYERS[key]
    cos_prefix = 'cos25v1'
    if descriptor and key == 'cos2025':
        edition = re.fullmatch(r'COS(20\d{2})v([1-9]\d?)-S2',descriptor['edition'])
        if not edition: raise ValueError('Unsupported COS edition')
        expected_table = 'cos'+edition[1]+'v'+edition[2]
        allowed_layers = {expected_table, *(f'v_{expected_table}_n{n}' for n in range(1,5))}
        cos_prefix = 'cos'+edition[1][2:]+'v'+edition[2]
    transformer = Transformer.from_crs(source_srs,4326,always_xy=True,allow_ballpark=False)
    source = sqlite3.connect('file:'+str(gpkg)+'?mode=ro', uri=True)
    source.execute('PRAGMA query_only=ON'); source.execute('PRAGMA trusted_schema=OFF')
    rows = source.execute("SELECT table_name,column_name,srs_id,geometry_type_name FROM gpkg_geometry_columns").fetchall()
    selected = [row for row in rows if row[0] == expected_table]
    if len(selected) != 1 or len(rows) > len(allowed_layers) or any(
            row[0] not in allowed_layers or row[2] != source_srs or row[3].upper() not in ('POLYGON','MULTIPOLYGON') for row in rows):
        raise ValueError('Source layer inventory or CRS changed')
    table,geom,_,_ = selected[0]
    if source.execute('SELECT type FROM sqlite_master WHERE name=?',(table,)).fetchone() != ('table',):
        raise ValueError('Authoritative source layer is not a stored table')
    if source.execute('SELECT organization,organization_coordsys_id FROM gpkg_spatial_ref_sys WHERE srs_id=?',(source_srs,)).fetchone() != ('EPSG',source_srs):
        raise ValueError('Source CRS definition changed')
    columns = [row[1] for row in source.execute('PRAGMA table_info('+quote(table)+')')]
    identity = 'ID' if key == 'cos2025' else 'BAL_ID'
    if identity not in columns: raise ValueError('Stable source identity missing')
    if key == 'cos2025' and any(cos_prefix+'_n'+str(n)+'_'+suffix not in columns for n in range(1,5) for suffix in ['c','l']):
        raise ValueError('Official COS hierarchy fields missing')
    expected = source.execute('SELECT count(*) FROM '+quote(table)).fetchone()[0]
    if not 0 < expected <= 5000000: raise ValueError('Unexpected source inventory size')
    target = sqlite3.connect(output)
    target.executescript('''PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
      CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE features(feature_id TEXT PRIMARY KEY,properties TEXT NOT NULL);
      CREATE TABLE parts(id INTEGER PRIMARY KEY,feature_id TEXT NOT NULL REFERENCES features(feature_id),geometry BLOB NOT NULL);
      CREATE VIRTUAL TABLE part_bounds USING rtree(id,west,east,south,north);''')
    count = 0; part_count = 0; repaired_count = 0
    try:
        # Stream storage order. Sorting a nationwide table by a non-indexed
        # provider ID would spool its entire geometry inventory to temporary disk.
        for row in source.execute('SELECT '+','.join(map(quote,columns))+' FROM '+quote(table)):
            values = dict(zip(columns,row)); blob = values.pop(geom)
            feature_id = values[identity]
            if feature_id is None or not str(feature_id).strip(): raise ValueError('Empty feature identity')
            if key == 'cos2025':
                codes = [str(values.get(cos_prefix+'_n'+str(n)+'_c','')) for n in range(1,5)]
                labels = [values.get(cos_prefix+'_n'+str(n)+'_l') for n in range(1,5)]
                for n in range(1,5):
                    values[f'rockdev_cos_n{n}_c'] = codes[n-1]
                    values[f'rockdev_cos_n{n}_l'] = labels[n-1]
                # Recognition is tied to official source fields and their complete
                # hierarchy, never a guess from the appearance of the land.
                values['rockdev_cos_code_verified'] = bool(re.fullmatch(r'[1-9](\.[1-9]){3}',codes[3]) and
                    all(codes[3].startswith(code+'.') for code in codes[:3]) and all(isinstance(v,str) and v.strip() for v in labels))
            source_geometry,repair = gpkg_geometry(blob,source_srs)
            if repair:
                if 'rockdev_geometry_repair' in values: raise ValueError('Reserved geometry provenance field already exists')
                values['rockdev_geometry_repair'] = repair; repaired_count += 1
            properties = canonical(values)
            if len(properties) > 128*1024: raise ValueError('Feature attributes exceed bound')
            target.execute('INSERT INTO features VALUES(?,?)',(str(feature_id),properties.decode()))
            geometry = transform(source_geometry,transformer.transform,interleaved=False)
            w,s,e,n = geometry.bounds
            if not (-180 <= w <= e <= 180 and -90 <= s <= n <= 90) or not geometry.is_valid:
                raise ValueError('Coordinate transformation is invalid')
            before = part_count
            for bounds,packet in parts(geometry):
                part_count += 1; w,s,e,n = bounds
                target.execute('INSERT INTO parts VALUES(?,?,?)',(part_count,str(feature_id),packet))
                target.execute('INSERT INTO part_bounds VALUES(?,?,?,?,?)',(part_count,w,e,s,n))
            if part_count == before: raise ValueError('Feature lost its geometry')
            count += 1
            if count % 2000 == 0:
                target.commit()
                if output.stat().st_size > MAX_DATABASE: raise ValueError('Indexed artifact exceeds bound')
                print(json.dumps({'features':count,'expected':expected}),flush=True)
        if count != expected: raise ValueError('Incomplete source inventory')
        metadata = dict(source_complete=True,id=release_id,source_key=key,source_sha256=source_sha,
                        acquired_at=acquired_at,compiler_sha256=compiler_sha,feature_count=count,part_count=part_count,repaired_feature_count=repaired_count)
        target.executemany('INSERT INTO metadata VALUES(?,?)',[(k,canonical(v).decode()) for k,v in metadata.items()])
        target.commit()
        if target.execute('PRAGMA integrity_check').fetchone()[0] != 'ok': raise ValueError('Corrupt indexed artifact')
        if target.execute('SELECT count(*) FROM part_bounds').fetchone()[0] != part_count: raise ValueError('Incomplete spatial index')
    finally: target.close(); source.close()
    print(json.dumps({'source':key,'complete_features':count,'repaired_features':repaired_count}),flush=True)
    return count,part_count

def retain(path, root, media_type):
    size = path.stat().st_size
    if not 0 < size <= MAX_DATABASE: raise ValueError('Artifact exceeds bound')
    sha = digest(path); key = 'discovery/artifacts/sha256/'+sha[:2]+'/'+sha
    destination = root/key; destination.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
    created = True
    try: os.link(path,destination)
    except FileExistsError:
        created = False
        if destination.stat().st_size != size or digest(destination) != sha: raise ValueError('Immutable artifact changed')
    os.chmod(destination,0o600)
    artifact = dict(key=key,sha256=sha,byteSize=size,mediaType=media_type)
    print(json.dumps({'event':'land-artifact-retained','artifact':artifact,'path':str(destination),'created':created,
                      'owner':'Rockdev land data','retention':'Retained source/release evidence; remove only when unreferenced and recovery holds clear'}),flush=True)
    return artifact

def main():
    parser = argparse.ArgumentParser(); parser.add_argument('source',choices=SOURCES); parser.add_argument('work',type=Path); parser.add_argument('store',type=Path)
    parser.add_argument('--descriptor',type=Path); parser.add_argument('--input',type=Path); parser.add_argument('--sha256')
    args = parser.parse_args(); args.work.mkdir(mode=0o700,parents=True,exist_ok=False)
    descriptor = None
    edition,url = SOURCES[args.source]
    if args.descriptor:
        if args.descriptor.stat().st_size > 16384: raise ValueError('Oversized source descriptor')
        descriptor = json.loads(args.descriptor.read_bytes()); edition,url = descriptor['edition'],descriptor['url']
        if descriptor.get('schemaVersion') != 1 or descriptor.get('storageKey') != args.source: raise ValueError('Source descriptor identity changed')
        cos = re.fullmatch(r'COS(20\d{2})v([1-9]\d?)-S2',edition)
        expected = f'https://geo2.dgterritorio.gov.pt/cos/S2/COS{cos[1]}/{edition}-gpkg.zip' if cos else None
        if args.source == 'cos2025':
            if descriptor.get('datasetKey') != 'cos' or descriptor.get('crs') != 'EPSG:3763' or url != expected: raise ValueError('Unapproved COS edition URL')
        elif descriptor.get('datasetKey') != 'ifap-baldios' or descriptor.get('crs') != 'EPSG:4326' or not re.fullmatch(r'20\d{2}',edition) or url != f'https://www.ifap.pt/isip/ows/resources/{edition}/Baldios.gpkg':
            raise ValueError('Unapproved IFAP edition URL')
    original = args.work/'original'
    if args.input:
        if not descriptor or not re.fullmatch(r'[a-f0-9]{64}',args.sha256 or '') or args.input.is_symlink() or not 0 < args.input.stat().st_size <= MAX_DOWNLOAD or digest(args.input) != args.sha256:
            raise ValueError('Checked original download changed')
        os.link(args.input,original)
    else: download(url,original)
    source_sha = digest(original); acquired_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    gpkg = original
    if args.source == 'cos2025':
        gpkg = args.work/'source.gpkg'
        with zipfile.ZipFile(original) as archive:
            entries = archive.infolist()
            if len(entries) > 20: raise ValueError('Unexpected archive inventory')
            candidates = [e for e in entries if e.filename.endswith('.gpkg')]
            if len(candidates) != 1 or candidates[0].file_size > MAX_DATABASE: raise ValueError('GeoPackage archive inventory exceeds bound')
            with archive.open(candidates[0]) as src, gpkg.open('xb') as out:
                total = 0
                for chunk in iter(lambda:src.read(1024**2),b''):
                    total += len(chunk)
                    if total > MAX_DATABASE: raise ValueError('Extracted GeoPackage exceeds bound')
                    out.write(chunk)
                if total != candidates[0].file_size: raise ValueError('Incomplete GeoPackage extraction')
    release_id = str(uuid.uuid4()); compiler_sha = digest(__file__); output = args.work/'land.sqlite'
    count,part_count = build(gpkg,output,args.source,release_id,source_sha,acquired_at,compiler_sha,descriptor)
    manifest = dict(schemaVersion=1,id=release_id,sourceKey=args.source,edition=edition,sourceUrl=url,sourceCrs='EPSG:'+str(SOURCE_LAYERS[args.source][1]),
                    acquiredAt=acquired_at,compilerSha256=compiler_sha,featureCount=count,partCount=part_count,
                    artifact=retain(output,args.store,'application/vnd.sqlite3'),
                    sourceEvidence=retain(original,args.store,'application/zip' if args.source=='cos2025' else 'application/geopackage+sqlite3'))
    if descriptor: manifest.update(schemaVersion=3,datasetKey=descriptor['datasetKey'],sourceDescriptor=descriptor)
    (args.work/'release.json').write_bytes(canonical(manifest))
    print(json.dumps({'complete':True,'features':count,'parts':part_count}),flush=True)

if __name__ == '__main__': main()
