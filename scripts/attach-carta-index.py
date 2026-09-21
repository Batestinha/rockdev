#!/usr/bin/env python3
"""Attach a retained official index to a new document release, without georeferencing PDFs."""
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import re
import uuid


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--release',type=Path,required=True)
    parser.add_argument('--index',type=Path,required=True)
    parser.add_argument('--receipt',type=Path,required=True)
    parser.add_argument('--store',type=Path,required=True)
    parser.add_argument('--output',type=Path,required=True)
    args=parser.parse_args()
    if args.index.stat().st_size>4*1024**2 or args.release.stat().st_size>128*1024**2:raise ValueError('retained JSON exceeds its byte bound')
    spec=importlib.util.spec_from_file_location('digest',Path(__file__).with_name('digest-lneg-cartas.py'))
    digest=importlib.util.module_from_spec(spec);spec.loader.exec_module(digest)
    from shapely.geometry import shape,mapping
    from shapely.ops import unary_union
    packet=json.loads(args.release.read_bytes());index=json.loads(args.index.read_bytes());receipt=json.loads(args.receipt.read_bytes())
    if digest.file_sha(args.index)!=receipt['sha256'] or args.index.stat().st_size!=receipt['byteSize']:raise ValueError('official index changed')
    if index.get('exceededTransferLimit') or not index.get('features'):raise ValueError('official carta index is incomplete')
    artifact=digest.retain(args.index,args.store,'application/geo+json')
    by_code={}
    for feature in index['features']:
        code=feature['properties']['Codigo'].strip()
        by_code.setdefault(code,[]).append(shape(feature['geometry']))
    for sheet in packet['sheets']:
        codes=[sheet['code']]
        combined=re.fullmatch(r'([0-9]{2})-([A-D]{2})_([0-9]{2})-([A-D])',sheet['code'])
        # Prefer the exact current publication code. Older index snapshots used
        # separate component codes, so expand the compound name only as a
        # compatibility fallback when the exact footprint is absent.
        if combined and sheet['code'] not in by_code:
            codes=[combined[1]+'-'+c for c in combined[2]]+[combined[3]+'-'+combined[4]]
        pieces=[p for code in codes for p in by_code.get(code,[])]
        if not pieces:
            sheet['diagnostics'].append('No matching retained official sheet-index footprint; document remains available by code')
            continue
        geometry=unary_union(pieces)
        if not geometry.is_valid or geometry.geom_type not in ('Polygon','MultiPolygon'):raise ValueError('invalid official sheet-index footprint')
        sheet['indexFootprint']=mapping(geometry)
        sheet['originals'].append({'kind':'INDEX','artifact':artifact,'url':receipt['url'],'acquiredAt':receipt['acquiredAt'],'attribution':receipt['attribution']})
    packet.pop('id');packet.pop('manifestSha256');packet['createdAt']=max(packet['createdAt'],receipt['acquiredAt'])
    sha=hashlib.sha256(digest.canonical(packet)).hexdigest();packet.update(id=str(uuid.uuid5(uuid.NAMESPACE_URL,'lneg-carta:'+sha)),manifestSha256=sha)
    args.output.mkdir(parents=True,exist_ok=True);path=args.output/(sha+'.json')
    if path.exists() and path.read_bytes()!=digest.canonical(packet):raise ValueError('immutable release path changed')
    path.write_bytes(digest.canonical(packet));print(json.dumps({'manifestSha256':sha,'release':str(path)}))


if __name__=='__main__':main()
