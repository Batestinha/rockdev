#!/usr/bin/env python3
"""Prove a sparse geographic tile cover from the acquired polygon inventory."""
import argparse
import gzip
import hashlib
import json
import math
from pathlib import Path
import sqlite3
from shapely.geometry import box, shape
from shapely import make_valid

ZOOM = 11
SIZE = 2**ZOOM

def tile_x(lon):
    return max(0, min(SIZE - 1, math.floor((lon + 180) / 360 * SIZE)))

def tile_y(lat):
    return max(0, min(SIZE - 1, math.floor((1 - math.asinh(math.tan(lat * math.pi / 180)) / math.pi) / 2 * SIZE)))

def tile_box(x, y):
    latitude = lambda row: math.atan(math.sinh(math.pi * (1 - 2 * row / SIZE))) * 180 / math.pi
    return box(x / SIZE * 360 - 180, latitude(y + 1), (x + 1) / SIZE * 360 - 180, latitude(y))

def prepare(path):
    db = sqlite3.connect(path)
    db.execute('PRAGMA busy_timeout=30000')
    meta = lambda key: json.loads(db.execute('SELECT value FROM metadata WHERE key=?', (key,)).fetchone()[0])
    if not meta('source_complete'):
        raise ValueError('Complete source acquisition is required')
    db.execute('CREATE TABLE IF NOT EXISTS source_coverage(x INTEGER,y INTEGER,PRIMARY KEY(x,y)) WITHOUT ROWID')
    db.commit()
    count = 0
    for (packet,) in db.execute('SELECT packet FROM units ORDER BY id'):
        feature = json.loads(gzip.decompress(packet))
        geometry = make_valid(shape(feature['geometry']))
        west, south, east, north = feature['bounds']
        cells = []
        for x in range(tile_x(west), tile_x(east) + 1):
            for y in range(tile_y(north), tile_y(south) + 1):
                if geometry.intersects(tile_box(x, y)):
                    cells.append((x, y))
        if not cells:
            raise ValueError('A retained polygon has no tile coverage')
        db.executemany('INSERT OR IGNORE INTO source_coverage VALUES(?,?)', cells)
        count += 1
        if count % 1000 == 0:
            db.commit()
            print(json.dumps({'coverageUnits': count}), flush=True)
    if count != sum(c['unitCount'] for c in meta('collections')):
        raise ValueError('The coverage proof omitted a unit')
    cells = list(db.execute('SELECT x,y FROM source_coverage ORDER BY x,y'))
    digest = hashlib.sha256(json.dumps(cells, separators=(',', ':')).encode()).hexdigest()
    for key, value in [('coverage_digest', digest), ('coverage_complete', True)]:
        db.execute('INSERT OR REPLACE INTO metadata VALUES(?,?)', (key, json.dumps(value)))
    db.commit()
    db.execute('PRAGMA wal_checkpoint(TRUNCATE)')
    db.close()
    print(json.dumps({'coveredUnits': count, 'coverageCells': len(cells), 'coverageDigest': digest}), flush=True)

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    args = parser.parse_args()
    if not args.source.is_absolute():
        parser.error('Use an absolute staging dataset path')
    prepare(args.source)
