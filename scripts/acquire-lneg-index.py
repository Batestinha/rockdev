#!/usr/bin/env python3
"""Retain the complete official carta index for local sheet discovery only."""
import argparse
import datetime
import hashlib
import json
import os
from pathlib import Path
import time
import urllib.parse
import urllib.request

ENDPOINT = 'https://sig.lneg.pt/server/rest/services/geoPortal/CartografiaOficial/MapServer/2/query'
MAXIMUM = 4 * 1024**2


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()


def query(root, parameters, refresh=False):
    url = ENDPOINT + '?' + urllib.parse.urlencode(parameters)
    key = hashlib.sha256(url.encode()).hexdigest()
    path, receipt_path = root / (key + '.json'), root / (key + '.receipt.json')
    if path.exists() and receipt_path.exists() and not refresh:
        body, receipt = path.read_bytes(), json.loads(receipt_path.read_bytes())
        if len(body) > MAXIMUM or receipt['url'] != url or hashlib.sha256(body).hexdigest() != receipt['sha256']:
            raise ValueError('Retained index page changed')
        return json.loads(body), receipt
    started = time.monotonic()
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'RockDev-local-cartas/1'}), timeout=45) as response:
        target = urllib.parse.urlsplit(response.url)
        if target.scheme != 'https' or target.hostname != 'sig.lneg.pt':
            raise ValueError('Index redirected outside its official origin')
        chunks, size = [], 0
        while chunk := response.read(65536):
            size += len(chunk)
            if size > MAXIMUM or time.monotonic() - started > 120:
                raise ValueError('Index response exceeded its byte/time bound')
            chunks.append(chunk)
    body = b''.join(chunks)
    packet = json.loads(body)
    if 'error' in packet:
        raise ValueError('Official index returned an error')
    receipt = {'url': url, 'sha256': hashlib.sha256(body).hexdigest(), 'byteSize': len(body),
               'acquiredAt': datetime.datetime.now(datetime.timezone.utc).isoformat()}
    # Refresh checks do not overwrite the evidence captured at the start.
    if refresh:
        return packet, receipt
    temporary = path.with_suffix('.partial')
    temporary.write_bytes(body)
    os.replace(temporary, path)
    receipt_path.write_bytes(canonical(receipt))
    return packet, receipt


def validate_inventory(ids, count):
    if not isinstance(ids, list) or not ids or len(ids) > 500 or any(type(i) is not int for i in ids):
        raise ValueError('Official index IDs exceed the expected collection bound')
    if len(set(ids)) != len(ids) or len(ids) != count:
        raise ValueError('Official index count and identifiers disagree')
    return sorted(ids)


def acquire(root):
    root.mkdir(parents=True, exist_ok=True)
    pages = root / 'pages'
    pages.mkdir(exist_ok=True)
    counts, count_receipt = query(pages, {'f': 'json', 'where': '1=1', 'returnCountOnly': 'true'})
    inventory, id_receipt = query(pages, {'f': 'json', 'where': '1=1', 'returnIdsOnly': 'true'})
    ids = validate_inventory(inventory.get('objectIds'), counts.get('count'))
    field = inventory.get('objectIdFieldName')
    if not isinstance(field, str) or not field.replace('_', '').isalnum():
        raise ValueError('Official index has no stable object identifier field')
    features, receipts = [], [count_receipt, id_receipt]
    for start in range(0, len(ids), 50):
        selected = ids[start:start + 50]
        packet, receipt = query(pages, {'f': 'geojson', 'objectIds': ','.join(map(str, selected)),
            'outFields': '*', 'returnGeometry': 'true', 'outSR': 4326})
        if packet.get('type') != 'FeatureCollection' or packet.get('exceededTransferLimit'):
            raise ValueError('Official index page is incomplete')
        rows = packet.get('features', [])
        returned = [r.get('properties', {}).get(field, r.get('id')) for r in rows]
        if sorted(returned) != selected:
            raise ValueError('Official index page identifiers differ from the requested batch')
        for row in rows:
            if row.get('geometry', {}).get('type') not in ('Polygon', 'MultiPolygon') or not row['properties'].get('Codigo'):
                raise ValueError('Official index feature lacks its carta code or polygon')
        features.extend(rows)
        receipts.append(receipt)
    after, _ = query(pages, {'f': 'json', 'where': '1=1', 'returnIdsOnly': 'true'}, refresh=True)
    if validate_inventory(after.get('objectIds'), len(ids)) != ids:
        raise ValueError('Official index changed during acquisition; start a new snapshot directory')
    body = canonical({'type': 'FeatureCollection', 'features': features})
    digest = hashlib.sha256(body).hexdigest()
    output = root / (digest + '.geojson')
    if output.exists() and output.read_bytes() != body:
        raise ValueError('Immutable index snapshot changed')
    output.write_bytes(body)
    receipt = {'url': ENDPOINT, 'sha256': digest, 'byteSize': len(body), 'acquiredAt': max(r['acquiredAt'] for r in receipts),
        'attribution': 'LNEG — Laboratório Nacional de Energia e Geologia, I.P.',
        'expectedFeatures': len(ids), 'importedFeatures': len(features), 'pages': receipts,
        'qualification': 'SHEET_INDEX_ONLY'}
    output.with_suffix('.receipt.json').write_bytes(canonical(receipt))
    return {'index': str(output), 'receipt': str(output.with_suffix('.receipt.json')), 'features': len(features), 'sha256': digest}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, required=True)
    print(json.dumps(acquire(parser.parse_args().output)))
