#!/usr/bin/env python3
"""Copy bounded, byte-identical vector tiles for the mainland visual test.

No reprojection, build publication, or mutable service state. All paths are
explicit; the vector archive and existing verifier report are read-only inputs.
"""
import argparse
import hashlib
import json
from pathlib import Path
import stat
import tempfile


def digest(path):
    value = hashlib.sha256()
    with path.open('rb') as stream:
        while chunk := stream.read(8 * 1024 ** 2):
            value.update(chunk)
    return value.hexdigest()


def sample(archive, catalog_path, verification_path, output):
    import mercantile
    from pmtiles.reader import Reader
    from pmtiles.tile import TileType, zxy_to_tileid
    from pmtiles.writer import Writer

    for path in (archive, catalog_path, verification_path, output):
        assert path.is_absolute() and path.resolve() == path and str(path) != '/'
    assert not output.exists()
    for path in (catalog_path, verification_path):
        assert stat.S_ISREG(path.lstat().st_mode) and 0 < path.stat().st_size < 1024 ** 2
    catalog = json.loads(catalog_path.read_text())
    verification = json.loads(verification_path.read_text())
    assert verification['passed'] and verification['diagnosticSubsetsOnly']
    sources = [s for s in catalog['sources'] if s['role'] == 'VECTOR_BASEMAP' and s['kind'] == 'VECTOR_PMTILES']
    assert len(sources) == 1
    source = sources[0]
    assert source['rights']['offlineAllowed'] and source['rights']['redistributionAllowed']
    before = archive.lstat()
    assert stat.S_ISREG(before.st_mode) and before.st_size == source['archiveByteSize'] < 2 * 1024 ** 3
    assert digest(archive) == source['archiveSha256']
    output.mkdir(mode=0o700)
    tempfile.tempdir = str(output)
    copied, tiles, total = {}, [], 0
    with archive.open('rb') as stream:
        def read(offset, length):
            assert 0 <= offset < before.st_size and 0 < length <= 8 * 1024 ** 2 and offset + length <= before.st_size
            stream.seek(offset)
            data = stream.read(length)
            assert len(data) == length
            return data
        reader = Reader(read)
        header = reader.header()
        assert header['tile_type'] == TileType.MVT
        assert 0 < len(verification['views']) <= 10
        for name, longitude, latitude in verification['views']:
            for zoom in range(8, 16):
                center = mercantile.tile(longitude, latitude, zoom)
                for dy in range(-2, 3):
                    for dx in range(-2, 3):
                        x, y = center.x + dx, center.y + dy
                        identifier = zxy_to_tileid(zoom, x, y)
                        if identifier in copied:
                            continue
                        payload = reader.get(zoom, x, y)
                        if payload is None:
                            continue
                        copied[identifier] = payload
                        tiles.append({'xyz': [zoom, x, y], 'sha256': hashlib.sha256(payload).hexdigest(), 'byteSize': len(payload)})
                        total += len(payload)
                        assert total < 192 * 1024 ** 2
        assert copied
        archive_output = output / 'vector.pmtiles'
        with archive_output.open('xb') as destination:
            writer = Writer(destination)
            for identifier, payload in sorted(copied.items()):
                writer.write_tile(identifier, payload)
            writer.finalize({key: header[key] for key in ['tile_type', 'tile_compression', 'min_lon_e7', 'min_lat_e7',
                            'max_lon_e7', 'max_lat_e7', 'center_zoom', 'center_lon_e7', 'center_lat_e7']},
                            {**reader.metadata(), 'rockdev_diagnostic_subset': True, 'source_sha256': source['archiveSha256']})
    after = archive.stat()
    assert (before.st_ino, before.st_size, before.st_mtime_ns) == (after.st_ino, after.st_size, after.st_mtime_ns)
    report = {'contract': 'rockdev.topographic-vector-sample.v1', 'passed': True, 'diagnosticSubsetsOnly': True,
              'source': source, 'sourceCatalogSha256': digest(catalog_path), 'sourceVerificationSha256': digest(verification_path),
              'artifact': {'fileName': 'vector.pmtiles', 'sha256': digest(archive_output), 'byteSize': archive_output.stat().st_size, 'tiles': tiles}}
    with (output / 'verification.json').open('x') as stream:
        json.dump(report, stream, separators=(',', ':'), allow_nan=False)
        stream.write('\n')
    print(json.dumps({'passed': True, 'sampleBytes': total, 'tiles': len(tiles), 'output': str(output)}), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    for name in ('archive', 'catalog', 'verification', 'output'):
        parser.add_argument('--' + name, required=True, type=Path)
    args = parser.parse_args()
    sample(args.archive, args.catalog, args.verification, args.output)
