#!/usr/bin/env python3
"""Acquire only the already-reviewed mainland display MDT archive, checksum-bound."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import time
import urllib.request
import zipfile

ARCHIVE_NAME = 'MDT10m2024_PTcontinente.zip'
TIFF_NAME = 'MDT10m2024_PTcontinente.tif'
ARCHIVE_BYTES = 3545398706
ARCHIVE_SHA = '355149142dae80c8fd7a6ce78ca94b97981a5bf3c1f2cdfeccd535c024d44c4d'
TIFF_BYTES = 3722518665
TIFF_SHA = 'c33bf1071e88aa91094ad0aa796503e88179adfd13fb951bed63be9c16cb848b'
URL = 'https://www.dgterritorio.gov.pt/sites/default/files/ficheiros-cartografia/' + ARCHIVE_NAME


def reserve(root, lease_directory, remaining):
    disk = shutil.disk_usage(root)
    leases = 0
    for index, path in enumerate(lease_directory.iterdir()):
        if index >= 512 or path.is_symlink() or not path.is_file() or path.suffix != '.json' or path.stat().st_size > 65536:
            raise ValueError('Unknown storage lease; stop for review')
        growth = json.loads(path.read_text()).get('expectedGrowthGiB')
        if not isinstance(growth, (int, float)) or not math.isfinite(growth) or not 0 <= growth <= 1024:
            raise ValueError('Unknown storage lease accounting')
        leases += math.ceil(growth * 1024**3)
    if disk.free - remaining - leases < max(30 * 1024**3, math.ceil(disk.total * .2)):
        raise ValueError('Source acquisition would violate storage reserve or leases')


def verified(path, size, sha):
    if not path.exists():
        return False
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        raise ValueError('Retained source file differs from its reviewed size')
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(8 * 1024**2), b''):
            digest.update(chunk)
    if digest.hexdigest() != sha:
        raise ValueError('Retained source differs from its reviewed checksum')
    return True


def transfer(stream, target, size, sha, check):
    partial = target.with_suffix(target.suffix + '.partial')
    if partial.exists() or partial.is_symlink():
        raise ValueError('Interrupted task-owned source needs explicit partial-file recovery')
    total, digest, started = 0, hashlib.sha256(), time.monotonic()
    with partial.open('xb') as output:
        while chunk := stream.read(1024**2):
            total += len(chunk)
            if total > size or time.monotonic() - started > 1800:
                raise ValueError('Source exceeded reviewed bytes or acquisition deadline')
            digest.update(chunk)
            output.write(chunk)
            if total % (128 * 1024**2) == 0:
                check(size - total)
                print(json.dumps({'phase': target.suffix, 'bytes': total, 'total': size}), flush=True)
        if total != size or digest.hexdigest() != sha:
            raise ValueError('Source bytes differ from the reviewed digest')
        output.flush()
        os.fsync(output.fileno())
    os.rename(partial, target)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        raise ValueError('Reviewed source must not redirect to a different origin')


def acquire(root, leases):
    if not root.is_absolute() or root.resolve() != root or not root.is_dir() or root.stat().st_mode & 0o077:
        raise ValueError('Use an existing owner-private source staging directory')
    names = {ARCHIVE_NAME, TIFF_NAME, ARCHIVE_NAME + '.partial', TIFF_NAME + '.partial', 'source-receipt.json'}
    if any(p.name not in names for p in root.iterdir()):
        raise ValueError('Source staging contains resources belonging to other work')
    archive, tiff = root / ARCHIVE_NAME, root / TIFF_NAME
    reserve(root, leases, ARCHIVE_BYTES + TIFF_BYTES)
    if not verified(archive, ARCHIVE_BYTES, ARCHIVE_SHA):
        with urllib.request.build_opener(NoRedirect()).open(URL, timeout=60) as response:
            if response.status != 200 or int(response.headers['Content-Length']) != ARCHIVE_BYTES:
                raise ValueError('Archive differs from the reviewed response')
            transfer(response, archive, ARCHIVE_BYTES, ARCHIVE_SHA, lambda left: reserve(root, leases, left + TIFF_BYTES))
    if not verified(tiff, TIFF_BYTES, TIFF_SHA):
        with zipfile.ZipFile(archive) as bundle:
            entries = bundle.infolist()
            if len(entries) != 1 or entries[0].filename != TIFF_NAME or entries[0].file_size != TIFF_BYTES or entries[0].flag_bits & 1:
                raise ValueError('Archive member inventory differs from review')
            with bundle.open(entries[0]) as stream:
                transfer(stream, tiff, TIFF_BYTES, TIFF_SHA, lambda left: reserve(root, leases, left))
    receipt = {'contract': 'topomare.rockdev.mainland-topographic-source.v1', 'url': URL,
               'files': [{'path': str(archive), 'sha256': ARCHIVE_SHA, 'byteSize': ARCHIVE_BYTES},
                         {'path': str(tiff), 'sha256': TIFF_SHA, 'byteSize': TIFF_BYTES}]}
    target = root / 'source-receipt.json'
    if target.exists():
        if target.is_symlink() or target.stat().st_size > 8192 or json.loads(target.read_text()) != receipt:
            raise ValueError('Source receipt changed')
    else:
        with target.open('x') as output:
            json.dump(receipt, output, sort_keys=True)
            output.flush()
            os.fsync(output.fileno())
    print(json.dumps({'phase': 'verified', 'receipt': str(target)}), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', required=True, type=Path)
    parser.add_argument('--lease-directory', required=True, type=Path)
    args = parser.parse_args()
    acquire(args.root, args.lease_directory)
