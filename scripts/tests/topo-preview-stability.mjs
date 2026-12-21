// Browser regression for delayed and failed protected preview refreshes.
// Uses the real component with a local HTTP fixture; no live accounts required.
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import {build} from 'esbuild';
import {chromium,firefox} from 'playwright-core';
import sharp from 'sharp';

const root=resolve(import.meta.dirname,'../..'),temporary=await mkdtemp(join(tmpdir(),'rockdev-preview-'));
const photo='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const bundle=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';
import {TopoPreview} from './apps/rockdev-web/src/TopoPreview.tsx';
function Harness(){const [state,set]=React.useState({photoId:'${photo}',revisionId:'1'});
window.showPreview=(photoId,revisionId)=>set({photoId,revisionId});
return React.createElement(TopoPreview,{...state,alt:'Protected topo',updating:false,lineMissing:false});}
createRoot(document.getElementById('root')).render(React.createElement(Harness));`,resolveDir:root,loader:'tsx'},
 bundle:true,write:false,platform:'browser',format:'iife',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}});
const png=await sharp({create:{width:240,height:320,channels:3,background:'#779977'}}).png().toBuffer();
let count=0,fail=false,delay=0;
const server=createServer(async(request,response)=>{
 if(request.url==='/app.js'){response.setHeader('content-type','application/javascript');response.end(bundle.outputFiles[0].contents);return;}
 if(request.url?.includes('preview-authorization')){
  const id=request.url.split('/')[5];
  if(fail){response.writeHead(503,{'content-type':'application/json'});response.end('{"error":"preview_unavailable"}');return;}
  const url=`http://127.0.0.1:${server.address().port}/image/${++count}`;
  response.setHeader('content-type','application/json');response.end(JSON.stringify({photoId:id,previewKind:'COMPOSITE',
   sha256:'a'.repeat(64),url,expiresAt:new Date(Date.now()+60000).toISOString()}));return;
 }
 if(request.url?.startsWith('/image/')){
  if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
  response.setHeader('content-type','image/png');response.end(png);return;
 }
 response.setHeader('content-type','text/html');response.end('<div id="root"></div><script src="/app.js"></script>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
try{
 for(const [name,engine,mobile] of [['chromium',chromium,false],['firefox',firefox,false],['mobile',chromium,true]]){
  const browser=await engine.launch({headless:true,...(engine===chromium?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage']}:{} )});
  try{
   const context=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:900},...(mobile?{isMobile:true,hasTouch:true}:{})});
   const page=await context.newPage();page.setDefaultTimeout(10000);fail=false;delay=0;
   await page.goto(`http://127.0.0.1:${server.address().port}`);
   const image=page.getByRole('img',{name:'Protected topo',exact:true});
   await image.evaluate(image=>image.decode());
   const previous=await image.getAttribute('src');
   // Sample actual displayed pixels while the next revision downloads slowly.
   await page.evaluate(()=>{window.blanks=0;window.samples=0;window.timer=setInterval(()=>{
    window.samples++;const image=document.querySelector('img.boulder-photo');
    if(!image||!image.complete||!image.naturalWidth)window.blanks++;
   },10);});
   delay=750;
   await page.evaluate(({photo})=>window.showPreview(photo,'2'),{photo});
   await page.waitForTimeout(250);
   assert.equal(await image.getAttribute('src'),previous);
   assert.equal(await page.locator('[data-ui=skeleton]').count(),0);
   await page.waitForFunction(previous=>document.querySelector('img.boulder-photo')?.getAttribute('src')!==previous,previous);
   await image.evaluate(image=>image.decode());
   const next=await image.getAttribute('src');
   fail=true;
   await page.evaluate(({photo})=>window.showPreview(photo,'3'),{photo});
   await page.getByText('Preview unavailable',{exact:true}).waitFor();
   assert.equal(await image.getAttribute('src'),next);
   fail=false;delay=100;
   await page.getByRole('button',{name:'Retry preview',exact:true}).click();
   await page.waitForFunction(next=>document.querySelector('img.boulder-photo')?.getAttribute('src')!==next,next);
   for(let revision=4;revision<9;revision++){
    const before=await image.getAttribute('src');
    await page.evaluate(({photo,revision})=>window.showPreview(photo,String(revision)),{photo,revision});
    await page.waitForFunction(before=>document.querySelector('img.boulder-photo')?.getAttribute('src')!==before,before);
   }
   const stability=await page.evaluate(()=>{clearInterval(window.timer);return {samples:window.samples,blanks:window.blanks};});
   assert.ok(stability.samples>40);assert.equal(stability.blanks,0);
   // Changing photos must never display the previous photo under the new scope.
   delay=750;
   await page.evaluate(({other})=>window.showPreview(other,'1'),{other});
   await page.locator('[data-ui=skeleton]').waitFor();assert.equal(await image.count(),0);
   await image.evaluate(image=>image.decode());
   console.log(JSON.stringify({browser:name,delayedRefresh:true,retry:true,scopeIsolation:true,...stability}));
   await context.close();
  }finally{await browser.close();}
 }
}finally{await new Promise(resolve=>server.close(resolve));await rm(temporary,{recursive:true,force:true});}
