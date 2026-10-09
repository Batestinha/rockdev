import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {validateLiveStart,verifyLiveBuild} from '../tests/live-map-development-session.mjs';

test('only the exact provider and audited one-start browser binding can make a live start',()=>{
  const binding={sessionId:randomUUID(),developmentSessionId:randomUUID()};
  const input={provider:'cesium-ion',requestId:randomUUID(),...binding};
  const expected={provider:'cesium-ion',binding,previousStarts:0};
  assert.equal(validateLiveStart(input,expected).provider,'cesium-ion');
  for(const mutation of [{provider:'google-maps'},{sessionId:randomUUID()},{developmentSessionId:randomUUID()},{requestId:'invalid'}])
    assert.throws(()=>validateLiveStart({...input,...mutation},expected));
  assert.throws(()=>validateLiveStart(input,{...expected,previousStarts:1}));
});
test('live source proof fails closed before any provider start if the build differs',async()=>{
  const expected={entry:'/assets/index-frozen.js',sha256:'a'.repeat(64)};
  await assert.rejects(verifyLiveBuild({request:{get:async()=>({status:()=>200,text:async()=>'<script src="/assets/index-other.js"></script>'})}},expected),/served build changed/u);
  await assert.rejects(verifyLiveBuild({request:{get:async()=>({status:()=>200,text:async()=>'<script src="/assets/index-frozen.js"></script>',body:async()=>Buffer.from('different code')})}},expected),/Live asset differs/u);
  await assert.rejects(verifyLiveBuild({},{}),/Exact expected compiled source/u);
});
