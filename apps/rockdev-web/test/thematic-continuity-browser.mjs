import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import Pbf from 'pbf';
import {LAND_OVERLAYS} from '@topomare/rockdev-contracts';

// Exercise the real hook, decoder and MapLibre renderer with synthetic tiles.
// Authentication is replaced; unused Vite raster workers are guarded. No
// provider/account is used.
const root=await mkdtemp(join(tmpdir(),'rockdev-thematic-continuity-'));
console.log(JSON.stringify({owner:'rockdev-thematic-continuity-test',path:root,removalCondition:'finally'}));
const snapshotId='20000000-0000-4000-8000-000000000001';
const layer=({id,key,title},group)=>({id,key,title,group,color:'#16856f',snapshotId,status:'READY',failure:null,displayReleaseId:snapshotId,sourceBindings:[],geologyRevision:null,
  selectable:false,sourceUrl:null,metadataUrl:null,attribution:'Synthetic fixture',license:'Fixture',acquiredAt:null,
  sourceDate:null,featureCount:1,tiles:`/v1/rockdev/fixture/${id}/{z}/{x}/{y}.mvt`});
const classification=layer(LAND_OVERLAYS.classification,'PLANNING'),ownership=layer(LAND_OVERLAYS.ownership,'FORESTRY');
const icnf=layer({id:'10000000-0000-4000-8000-000000000001',key:'icnf.composite',title:'ICNF'},'CONSERVATION');
const layers=[icnf,classification,ownership],errors=[],requests=[],pending=[];
let held=false,failLayer,emptyLayer,server,browser;
function tile(category){
  const p=new Pbf();p.writeMessage(3,(_,l)=>{
    l.writeStringField(1,'objects');l.writeVarintField(5,4096);l.writeVarintField(15,2);
    l.writeStringField(3,'category');l.writeStringField(3,'kind');
    for(const value of [category,'fill'])l.writeMessage(4,(_,v)=>v.writeStringField(1,value),null);
    l.writeMessage(2,(_,f)=>{f.writeVarintField(1,1);f.writePackedVarint(2,[0,0,1,1]);f.writeVarintField(3,3);
      f.writePackedVarint(4,[9,0,0,26,8192,0,0,8192,8191,0,15]);},null);
  },null);return p.finish();
}
const release=id=>{for(const item of pending)if(!item.done&&(!id||item.id===id)){item.done=true;item.resolve();}};
try{
  const bundle=await build({stdin:{contents:`
    import React,{useEffect,useRef,useState} from 'react';import {createRoot} from 'react-dom/client';
    import maplibregl from 'maplibre-gl';import {useThematicLayers} from '../src/use-thematic-layers.js';
    import {updateThematicLayers} from '../src/map-thematic-layers.js';
    const initial={west:-9.091,east:-9.089,south:38.439,north:38.441,zoom:13};
    window.observations=[];window.blankFrames=0;window.observedFrames=0;
    function App(){const host=useRef(null),map=useRef(),[view,setView]=useState(initial),[ready,setReady]=useState(false);
      const model=useThematicLayers(true,true,view);
      useEffect(()=>{const instance=new maplibregl.Map({container:host.current,center:[-9.09,38.44],zoom:13,attributionControl:false,
        canvasContextAttributes:{preserveDrawingBuffer:true},style:{version:8,sources:{},layers:[{id:'base',type:'background',paint:{'background-color':'#101010'}}]}});
        map.current=instance;instance.on('load',()=>setReady(true));
        instance.on('render',()=>{if(!window.monitor)return;const canvas=instance.getCanvas(),gl=canvas.getContext('webgl2');
          if(!gl)return;const pixel=new Uint8Array(4);gl.readPixels(Math.floor(canvas.width/2),Math.floor(canvas.height/2),1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);
          window.observedFrames++;if(pixel[0]===16&&pixel[1]===16&&pixel[2]===16)window.blankFrames++;});
        return()=>instance.remove();},[]);
      useEffect(()=>{window.model=model;window.zoom=zoom=>{setView(current=>({...current,zoom}));map.current.jumpTo({zoom});};},[model]);
      useEffect(()=>{if(ready){updateThematicLayers(map.current,model.features);window.observations.push(model.features.map(f=>({key:f.key,layerId:f.layerId,opacity:f.opacity})));}},[ready,model.features]);
      return <><div ref={host} style={{width:400,height:300}}/><output>{JSON.stringify({count:model.features.length,statuses:model.statuses,error:model.error})}</output></>;
    }createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:dirname(fileURLToPath(import.meta.url)),loader:'tsx'},
    bundle:true,write:false,platform:'browser',format:'esm',jsx:'automatic',target:'es2022',define:{'process.env.NODE_ENV':'"production"'},
    plugins:[{name:'fixture-api',setup(b){b.onResolve({filter:/^@topomare\/rockdev-web-ui$/},()=>({path:'api',namespace:'fixture'}));
      b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const apiRequest=(path,options)=>fetch("/api"+path,options);',loader:'js'}));
      b.onResolve({filter:/\?worker&inline$/},args=>({path:args.path,namespace:'unused-raster-worker'}));
      b.onLoad({filter:/.*/,namespace:'unused-raster-worker'},()=>({contents:'export default class {constructor(){throw Error("Unexpected raster worker in thematic fixture");}}',loader:'js'}));}}]});
  server=createServer(async(req,res)=>{
    try{
      const url=new URL(req.url,'http://localhost'),path=url.pathname;res.setHeader('cache-control','no-store');
      if(path==='/app.js'){res.setHeader('content-type','text/javascript');res.end(bundle.outputFiles[0].contents);return;}
      if(path==='/api/v2/rockdev/overlays'){res.setHeader('content-type','application/json');res.end(JSON.stringify({schemaVersion:2,layers}));return;}
      if(path==='/api/v1/rockdev/icnf-overlay'){res.setHeader('content-type','application/json');res.end(JSON.stringify({schemaVersion:1,processingVersion:2,layer:icnf,sources:[],expectedSources:0}));return;}
      const match=path.match(/^\/api\/v1\/rockdev\/fixture\/([^/]+)\/(\d+)\/(\d+)\/(\d+)\.mvt$/);
      if(match){const [,id,z]=match;requests.push({id,z:Number(z)});
        if(held)await new Promise(resolve=>pending.push({id,resolve,done:false}));
        if(res.destroyed)return;
        if(id===failLayer){res.statusCode=503;res.end();return;}
        res.setHeader('content-type','application/vnd.mapbox-vector-tile');
        res.end(id===emptyLayer?undefined:tile(id===classification.id?'1':id===ownership.id?'STATE':''));return;
      }
      res.setHeader('content-type','text/html');res.end('<!doctype html><html><div id="root"></div><script type="module" src="/app.js"></script></html>');
    }catch(error){errors.push(String(error));res.statusCode=500;res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  browser=await chromium.launchPersistentContext(root,{executablePath:process.env.ROCKDEV_CHROMIUM_EXECUTABLE??'/home/sidecar/.local/bin/chromium',
    headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0),args:['--no-sandbox','--disable-dev-shm-usage','--use-angle=swiftshader','--enable-unsafe-swiftshader'],viewport:{width:500,height:450}});
  await browser.addInitScript(states=>localStorage.setItem('rockdev.thematic-layers.v1',JSON.stringify(states)),layers.map(l=>({id:l.id,visible:true,opacity:.45})));
  const page=browser.pages()[0];page.on('pageerror',error=>errors.push(String(error)));page.setDefaultTimeout(15000);
  await page.goto(`http://127.0.0.1:${server.address().port}`,{waitUntil:'networkidle'});
  const ready=()=>page.waitForFunction(ids=>ids.every(id=>window.model?.statuses[id]==='READY'),layers.map(l=>l.id));
  await ready();await page.waitForTimeout(250);
  await page.evaluate(()=>{window.observations=[];window.monitor=true;});
  const initial=await page.evaluate(()=>window.model.features.map(f=>f.key));held=true;
  await page.evaluate(()=>window.zoom(14));await page.waitForTimeout(600);
  assert(requests.some(r=>r.z===14));assert.deepEqual(await page.evaluate(()=>window.model.features.map(f=>f.key)),initial);
  release(icnf.id);await page.waitForFunction(id=>window.model.statuses[id]==='READY',icnf.id);
  assert(await page.evaluate(id=>window.model.features.some(f=>f.layerId===id&&f.key.includes(':13:')),ownership.id));
  held=false;release();await ready();
  assert(await page.evaluate(()=>window.model.features.every(f=>f.key.includes(':14:'))));
  assert((await page.evaluate(()=>window.observations)).every(frame=>layers.every(l=>frame.some(f=>f.layerId===l.id))));
  // Presentation changes do not refetch geometry or clear the other layers.
  const beforeOpacity=requests.length;
  await page.evaluate(id=>window.model.change({id,visible:true,opacity:.2}),classification.id);await page.waitForTimeout(350);
  assert.equal(requests.length,beforeOpacity);assert(await page.evaluate(id=>window.model.features.filter(f=>f.layerId===id).every(f=>f.opacity===.2),classification.id));
  // A failed replacement preserves that layer while successful siblings advance.
  failLayer=classification.id;await page.evaluate(()=>window.zoom(15));
  await page.waitForFunction(id=>window.model.statuses[id]==='ERROR',classification.id);
  assert(await page.evaluate(id=>window.model.features.some(f=>f.layerId===id&&f.key.includes(':14:')),classification.id));
  assert(await page.evaluate(id=>window.model.features.some(f=>f.layerId===id&&f.key.includes(':15:')),ownership.id));
  failLayer=undefined;await page.evaluate(()=>window.model.retry());await ready();
  // Rapid zooms cancel obsolete requests without inserting an empty frame.
  held=true;await page.evaluate(()=>window.zoom(14));await page.waitForTimeout(350);await page.evaluate(()=>window.zoom(13));
  await page.waitForTimeout(350);held=false;release();await ready();
  assert(await page.evaluate(()=>window.model.features.every(f=>f.key.includes(':13:'))));
  assert.equal(await page.evaluate(()=>window.blankFrames),0);assert((await page.evaluate(()=>window.observedFrames))>0);
  await page.evaluate(()=>window.monitor=false);
  // Legend categories take effect immediately and late tiles cannot resurrect them.
  held=true;await page.evaluate(()=>window.zoom(14));await page.waitForTimeout(350);
  const beforeFilter=requests.length;
  await page.evaluate(id=>window.model.setCategories(window.model.layers.find(l=>l.id===id),[]),classification.id);
  await page.waitForFunction(id=>window.model.features.every(f=>f.layerId!==id),classification.id);
  assert.equal(requests.length,beforeFilter);held=false;release();await ready();
  assert(await page.evaluate(id=>window.model.features.every(f=>f.layerId!==id),classification.id));
  await page.evaluate(id=>window.model.setCategories(window.model.layers.find(l=>l.id===id),['1']),classification.id);
  await page.waitForFunction(id=>window.model.features.some(f=>f.layerId===id),classification.id);
  // Toggle-off is immediate, including while a replacement request is held.
  held=true;await page.evaluate(()=>window.zoom(14));await page.waitForTimeout(350);
  await page.evaluate(id=>window.model.change({id,visible:false,opacity:.45}),ownership.id);
  await page.waitForFunction(id=>window.model.features.every(f=>f.layerId!==id),ownership.id);
  held=false;release();await page.waitForTimeout(500);
  assert(await page.evaluate(id=>window.model.features.every(f=>f.layerId!==id),ownership.id));
  // A complete empty response clears; coarse zooms remain renderable.
  emptyLayer=classification.id;await page.evaluate(()=>window.model.retry());
  await page.waitForFunction(id=>window.model.statuses[id]==='EMPTY',classification.id);
  assert(await page.evaluate(id=>window.model.features.every(f=>f.layerId!==id),classification.id));
  emptyLayer=undefined;await page.evaluate(()=>window.zoom(0));await page.waitForFunction(id=>window.model.statuses[id]==='READY',classification.id);
  assert(await page.evaluate(id=>window.model.features.some(f=>f.layerId===id),classification.id));
  assert.deepEqual(errors,[]);
  console.log('Thematic continuity passed: real MapLibre pixels, held tile responses, per-layer replacement, opacity without refetch, failure retention, rapid zoom cancellation, toggle-off, empty coverage and all-zoom rendering.');
}finally{
  held=false;release();await browser?.close();server?.closeAllConnections();
  if(server)await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});
}
