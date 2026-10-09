import assert from 'node:assert/strict';
import test from 'node:test';
import {waitForStablePixels,nativeRestorationDifference,assertNativeRestoration} from '../tests/browser-map-pixels.mjs';

const frame=(red=20,overrides={})=>({pixels:Array.from({length:64},()=>[red,40,60,255]).flat(),state:{
  width:800,height:600,position:[1,2,3],direction:[0,0,-1],up:[0,1,0],selected:[1],
  tilesLoaded:true,pending:0,processing:0,resolutionScale:1,moving:false,imageryLayers:0,...overrides,
}});
test('stable baseline waits for refinement and changing native pixels after resolution restores',async()=>{
  let time=0;
  const result=await waitForStablePixels(async()=>time<300?frame(20,{tilesLoaded:false,pending:1}):
    time<600?frame(40,{selected:[2]}):frame(80,{selected:[3]}),
    {now:()=>time,sleep:async ms=>{time+=ms;},quietMs:500,timeoutMs:2000});
  assert.equal(time,1100);assert.equal(result.pixels[0],80);assert.deepEqual(result.state.selected,[3]);
  assert.equal(result.stability.quietMs,500);
});
test('an unsettled view fails with bounded metadata rather than pretending it is restored',async()=>{
  let time=0;
  await assert.rejects(waitForStablePixels(async()=>frame(20,{tilesLoaded:false,pending:1}),{
    now:()=>time,sleep:async ms=>{time+=ms;},quietMs:500,timeoutMs:1000,
  }),error=>{assert.equal(error.detail.elapsedMs,1000);assert.equal(error.detail.state.pending,1);return true;});
});
test('restoration retains the original pixel limit and rejects changed camera, size, or residual overlay',()=>{
  const baseline=frame();assert.doesNotThrow(()=>assertNativeRestoration(nativeRestorationDifference(baseline,frame())));
  for(const after of [frame(50),frame(20,{position:[1,2,3.01]}),frame(20,{height:599}),frame(20,{imageryLayers:1})])
    assert.throws(()=>assertNativeRestoration(nativeRestorationDifference(baseline,after)));
});
