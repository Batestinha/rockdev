// Invoked by the real-browser acceptance fixture inside the qualified agent
// image. The production source store is mounted read-only and network is off.
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {dirname, isAbsolute, join} from 'node:path';
import {tmpdir} from 'node:os';
import {validateGeoTiff, validateLazDocument, DgtStorageError} from '../../services/dgt-acquisition-agent/dist/storage.js';

const [gdalinfo, source] = process.argv.slice(2);
assert(gdalinfo && source && isAbsolute(gdalinfo) && isAbsolute(source));
assert(source.endsWith('.part'));
const checks = [], record = name => checks.push({name, passed: true});
const before = await stat(source);
assert(before.isFile() && before.size > 0);
const fingerprint = await validateGeoTiff(gdalinfo, source, 'DGT_LAZ_14_V1');
assert.match(fingerprint, /^[a-f0-9]{64}$/u);
record('real downloaded LAZ validates under its original .part filename');

const pdal = join(dirname(gdalinfo), 'pdal');
const metadata = spawnSync(pdal, ['info', '--driver', 'readers.las', '--metadata', source], {
  encoding: 'utf8', timeout: 120000, maxBuffer: 2 * 1024 ** 2,
});
assert.equal(metadata.status, 0);
const document = JSON.parse(metadata.stdout);
assert.equal(validateLazDocument(document), fingerprint);
record('production evidence matches the native PDAL metadata');

for (const [name, change] of [
  ['uncompressed input remains rejected', m => { m.compressed = false; }],
  ['older LAS version remains rejected', m => { m.minor_version = 2; }],
  ['unreviewed point format remains rejected', m => { m.dataformat_id = 6; }],
  ['point-count bound remains enforced', m => { m.count = 50000001; }],
  ['coarse coordinate precision remains rejected', m => { m.scale_x = .1; }],
  ['wrong coordinate system remains rejected', m => { m.srs.wkt = 'EPSG:4326'; }],
  ['spatial extent bound remains enforced', m => { m.maxx = m.minx + 100000; }],
]) {
  const invalid = structuredClone(document);
  change(invalid.metadata);
  assert.throws(() => validateLazDocument(invalid), error => error instanceof DgtStorageError && error.code === 'pdal_rejected');
  record(name);
}

const scratch = await mkdtemp(join(tmpdir(), 'rockdev-laz-reader-'));
try {
  const invalid = join(scratch, '0.part');
  await writeFile(invalid, 'This is not LAS or LAZ.\n', {mode: 0o600});
  await assert.rejects(validateGeoTiff(gdalinfo, invalid, 'DGT_LAZ_14_V1'),
    error => error instanceof DgtStorageError && error.code === 'pdal_rejected');
  assert.equal(await readFile(invalid, 'utf8'), 'This is not LAS or LAZ.\n');
  record('native reader rejects malformed bytes without modifying them');
} finally {
  await rm(scratch, {recursive: true});
}
const after = await stat(source);
assert.equal(after.size, before.size);
assert.equal(after.mtimeMs, before.mtimeMs);
assert.equal(after.ino, before.ino);
record('downloaded source remains unchanged');
console.log(JSON.stringify({passed: true, fingerprint, bytes: before.size, points: document.metadata.count, checks}));
