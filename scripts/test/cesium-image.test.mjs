import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
test('Cesium additive migration targets the retained operator working tree',()=>{
  const source=readFileSync(new URL('../../ops/images/Dockerfile.cesium-ion',import.meta.url),'utf8');
  assert.match(source,/\/src\/db\/migrations\/272_cesium_3d_runtime_accounts\.sql/u);
  assert.doesNotMatch(source,/\/app\/db\/migrations/u);
});
