import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {installGoogleRenderFrameProbe} from '../lib/google-render-frame-probe.mjs';

function fixture(){
  const microtasks=[];let nativeDraws=0;
  class WebGL2RenderingContext{TRIANGLES=4;TRIANGLE_STRIP=5;TRIANGLE_FAN=6;drawElements(){nativeDraws++;return 42;}}
  class FixtureEventTarget extends EventTarget{}
  const original=WebGL2RenderingContext.prototype.drawElements;
  const world={EventTarget:FixtureEventTarget,WebGL2RenderingContext,queueMicrotask:callback=>microtasks.push(callback),performance:{timeOrigin:1000000,now:()=>20}};
  runInNewContext('('+installGoogleRenderFrameProbe.toString()+')()',world);
  const map={tagName:'GMP-MAP-3D',isConnected:true,center:{lat:38,lng:-9,altitude:10},cameraPosition:{lat:38,lng:-9,altitude:500},range:500,heading:0,tilt:45,contains:()=>false};
  const gl=new WebGL2RenderingContext();gl.canvas={isConnected:true,getRootNode:()=>({host:map})};
  const flush=()=>{while(microtasks.length)microtasks.shift()();};
  return {world,map,gl,flush,original,nativeDraws:()=>nativeDraws};
}
test('requires real draw calls and a changed native camera; callbacks alone do not count',()=>{
  const f=fixture(),probe=f.world.__rockdevGoogleDrawProbe;probe.start(f.map);
  f.map.cameraPosition.lng+=.001;f.flush();assert.equal(probe.stop().frames.length,0);
  probe.start(f.map);assert.equal(f.gl.drawElements(4,3),42);f.flush();assert.equal(probe.stop().frames.length,0);
  probe.start(f.map);f.map.cameraPosition.lng+=.001;f.gl.drawElements(4,3);f.gl.drawElements(4,3);f.flush();
  const result=probe.stop();assert.equal(result.draws,2);assert.equal(result.frames.length,1);
  assert.equal(result.frames[0].pose[0],f.map.cameraPosition.lng);assert.equal(f.nativeDraws(),3);
  probe.dispose();assert.equal(f.world.WebGL2RenderingContext.prototype.drawElements,f.original);
});
test('a terrain target adjustment without physical camera movement is not a navigation frame',()=>{
  const f=fixture(),probe=f.world.__rockdevGoogleDrawProbe;probe.start(f.map);
  f.map.center.lng+=.001;f.map.range=400;f.gl.drawElements(4,3);f.flush();assert.equal(probe.stop().frames.length,0);
});
test('unrelated animated canvases, disconnected maps and unobservable worker draws cannot qualify',()=>{
  const f=fixture(),probe=f.world.__rockdevGoogleDrawProbe;probe.start(f.map);f.map.heading=30;
  f.gl.canvas={getRootNode:()=>({host:{}})};f.gl.drawElements(4,3);f.flush();assert.equal(probe.stop().frames.length,0);
  f.map.isConnected=false;assert.throws(()=>probe.start(f.map),/connected native Google map/);
});
test('empty calls and point or line overlays cannot count as map triangle frames',()=>{
  const f=fixture(),probe=f.world.__rockdevGoogleDrawProbe;probe.start(f.map);f.map.cameraPosition.lng+=.001;
  for(const args of [[4,0],[0,300],[1,300]])f.gl.drawElements(...args);
  f.flush();const result=probe.stop();assert.equal(result.frames.length,0);assert.equal(result.draws,0);
});
