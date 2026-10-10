import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {installGoogleLiveObserver} from '../lib/google-live-observer.mjs';

function fixture(){
  class Element{attachShadow(options){return {mode:options.mode,children:[]};}}
  class WebGL2RenderingContext{
    TRIANGLES=4;TRIANGLE_STRIP=5;TRIANGLE_FAN=6;drawingBufferWidth=800;drawingBufferHeight=600;
    drawArrays(){return 42;}texImage2D(){}texSubImage2D(){}compressedTexImage2D(){}
    getExtension(){return null;}getParameter(){return 'Owned fake GL for unit test';}
  }
  const listeners={},map={tagName:'GMP-MAP-3D',isConnected:true,contains:()=>false,addEventListener:(name,listener)=>{listeners[name]=listener;}};
  const original=Element.prototype.attachShadow;
  const world={Element,WebGL2RenderingContext,MutationObserver:class{observe(){}disconnect(){}},
    document:{querySelector:()=>map},performance:{timeOrigin:1000,now:()=>50}};world.window=world;
  runInNewContext('('+installGoogleLiveObserver.toString()+')()',world);
  const gl=new WebGL2RenderingContext();gl.canvas={getRootNode:()=>({host:map})};
  return {world,map,gl,listeners,original,probe:world.__rockdevGoogleLive};
}
test('does not change shadow mode or native method results and counts only native-map triangles',()=>{
  const f=fixture(),element=new f.world.Element();assert.equal(element.attachShadow({mode:'closed'}).mode,'closed');
  assert.equal(f.gl.drawArrays(4,0,3),42);assert.equal(f.probe.snapshot().draws,1);
  f.gl.drawArrays(1,0,300);assert.equal(f.probe.snapshot().draws,1);
  f.gl.canvas={getRootNode:()=>({host:{}})};f.gl.drawArrays(4,0,300);assert.equal(f.probe.snapshot().draws,1);
  f.probe.dispose();assert.equal(f.world.Element.prototype.attachShadow,f.original);
});
test('recognizes each native texture signature and excludes tiny logos',()=>{
  const f=fixture();f.gl.texImage2D(0,0,6408,6408,5121,{width:16,height:16});assert.equal(f.probe.snapshot().textures,0);
  f.gl.texImage2D(0,0,6408,6408,5121,{width:256,height:256});
  f.gl.texImage2D(0,0,6408,256,256,0,6408,5121,null);
  f.gl.texSubImage2D(0,0,0,0,256,256,6408,5121,null);
  f.gl.texSubImage2D(0,0,0,0,6408,5121,{width:256,height:256});
  f.gl.compressedTexImage2D(0,0,123,256,256,0,new Uint8Array());assert.equal(f.probe.snapshot().textures,5);
  f.probe.suspendCounters();f.gl.texImage2D(0,0,6408,256,256,0,6408,5121,null);assert.equal(f.probe.snapshot().textures,5);
});
test('records native readiness/errors without treating a steady event as rendered mesh',()=>{
  const f=fixture();f.listeners['gmp-steadychange']({isSteady:true});
  assert.equal(f.probe.snapshot().firstSteadyEpochMs,1050);assert.equal(f.probe.snapshot().draws,0);
  f.listeners['gmp-error']({});assert.equal(f.probe.snapshot().errorCount,1);
  f.listeners['gmp-steadychange']({isSteady:false});assert.equal(f.probe.snapshot().steady,false);
});
