import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {validateLiveStart,verifyLiveBuild,remainingStartupMs,validateLiveImageryBinding} from '../tests/live-map-development-session.mjs';

test('startup waits use one absolute 45-second deadline, never a fresh allowance for each phase',()=>{
  assert.equal(remainingStartupMs(1000,2000),44000);
  assert.equal(remainingStartupMs(1000,45999),1);
  assert.throws(()=>remainingStartupMs(1000,46000),/exceeded 45 seconds/u);
  assert.throws(()=>remainingStartupMs(1000,999),/Invalid startup clock/u);
});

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
function catalog(){return {schemaVersion:4,contract:'topomare.rockdev.map-catalog.v4',catalogVersion:'catalog-independent',
  sources:[{sourceId:'ortofotos',kind:'XYZ_RASTER',mosaic:true,sourceVersion:'imagery-independent',
    urlTemplate:'https://rockdev.topomare.de/api/v4/rockdev/map-tiles/ortofotos/imagery-independent/{z}/{x}/{y}.png'}]};}
test('live preflight accepts independent catalogue and imagery revisions but rejects a mismatched tile URL',()=>{
  assert.equal(validateLiveImageryBinding(catalog(),'catalog-independent').matched,true);
  for(const mutate of [c=>{c.sources[0].sourceVersion='new';},c=>{c.sources[0].urlTemplate=c.sources[0].urlTemplate.replace('rockdev.topomare.de','external.example');},
    c=>{c.sources.push(c.sources[0]);},c=>{c.sources[0].mosaic=false;}]){
    const value=catalog();mutate(value);assert.throws(()=>validateLiveImageryBinding(value));
  }
  assert.throws(()=>validateLiveImageryBinding(catalog(),'other'),/Live catalogue changed/);
});
test('a matching deployed JS asset does not hide a broken live imagery publication',async()=>{
  const bytes=Buffer.from('source-bound JS'),value=catalog();value.sources[0].sourceVersion='new';
  const requests=[],context={request:{get:async url=>{requests.push(url);return {status:()=>200,
    text:async()=>'<script src="/assets/index-frozen.js"></script>',body:async()=>bytes,json:async()=>value};}}};
  await assert.rejects(verifyLiveBuild(context,{entry:'/assets/index-frozen.js',sha256:createHash('sha256').update(bytes).digest('hex')}),/orthophoto tile URL/);
  assert.equal(requests.length,3);assert(requests.every(url=>!url.includes('/maps/3d/')));
});
