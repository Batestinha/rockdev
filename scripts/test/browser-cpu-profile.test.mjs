import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeCpuProfile} from '../tests/browser-cpu-profile.mjs';
test('CPU diagnostics keep aggregate stacks and remove origin/query/fragment',()=>{
  const profile={nodes:[{id:1,callFrame:{functionName:'root',url:'',lineNumber:-1},children:[2]},
    {id:2,callFrame:{functionName:'render',url:'https://private.invalid/assets/scene.js?token=secret#private',lineNumber:4}}],
    samples:[2,1],timeDeltas:[2000,1000]};
  const result=summarizeCpuProfile(profile);assert(result.diagnosticOnly);assert.equal(result.totalMs,3);
  assert.equal(result.self[0].source,'scene.js');assert.equal(result.self[0].selfMs,2);assert.equal(result.inclusive[0].inclusiveMs,3);
  assert(!JSON.stringify(result).includes('secret'));assert(!JSON.stringify(result).includes('private'));
});
