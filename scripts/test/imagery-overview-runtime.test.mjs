import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

test('the background worker image carries and probes its immutable overview publisher',async()=>{
  const docker=await readFile(new URL('../../ops/images/Dockerfile.lidar-release',import.meta.url),'utf8');
  assert.match(docker,/COPY --chmod=0555 scripts\/publish-imagery-overviews\.py \/workspace\/scripts\//u);
  assert.match(docker,/for script in [^;]+publish-imagery-overviews\.py; do/u);
  assert.match(docker,/pmtiles\.writer, mercantile, PIL\.Image/u);
  const worker=await readFile(new URL('../../services/terrain-detector-worker/src/worker.ts',import.meta.url),'utf8');
  assert.match(worker,/this\.native\('publish-imagery-overviews\.py'/u);
});
