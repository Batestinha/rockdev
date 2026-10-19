import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';

const docker=await readFile(new URL('../../ops/images/Dockerfile.unified-maps',import.meta.url),'utf8');
const stage=name=>docker.split(`FROM retained AS ${name}\n`)[1]?.split('\nFROM ')[0];
test('incremental unified map images replace every changed runtime package without installing dependencies',()=>{
  for(const target of ['api','map-pack-worker','operator']){
    assert.match(stage(target),/\/contracts\/ /u);assert.match(stage(target),/\/map-delivery\/ /u);
  }
  assert.match(stage('api'),/\/api\/ /u);
  assert.match(stage('map-pack-worker'),/\/map-pack-worker\/ /u);
  assert.match(stage('terrain-detector-worker'),/\/terrain-detector-worker\/ /u);
  assert.match(stage('terrain-detector-worker'),/COPY --chmod=0555 scripts\/publish-imagery-overviews\.py \/workspace\/scripts\//u);
  assert.match(stage('operator'),/^COPY db\/migrations\/ \/src\/db\/migrations\/$/mu);
  assert.match(stage('operator'),/^COPY services\/api\/src\/ \/src\/services\/api\/src\/$/mu);
  assert.match(stage('operator'),/^COPY packages\/contracts\/src\/ \/src\/packages\/contracts\/src\/$/mu);
  assert.doesNotMatch(docker,/\b(?:npm\s+(?:ci|install)|pip\s+install|apt-get|apk\s+add)\b/u);
  assert.doesNotMatch(docker,/^\s*RUN\s/mu); // The retained native runtime is qualified separately.
});
test('new digest-qualified acquisitions remain reachable through the retained nginx path rewriting',async()=>{
  const nginx=await readFile(new URL('../../ops/images/map-acquisition-nginx.conf',import.meta.url),'utf8');
  assert(nginx.includes('root /usr/share/nginx/html;')&&nginx.includes(' /$1 last;'));
  const lines=stage('map-acquisition').split('\n').filter(line=>line.startsWith('COPY '));assert.equal(lines.length,2);
  for(const line of lines)assert.match(line,/^COPY --link --from=terrain --chown=0:0 \/(?:terrain|contours)\.pmtiles \/usr\/share\/nginx\/html\/mainland-(?:terrain|contours)-[a-f0-9]{64}\.pmtiles$/u);
});
