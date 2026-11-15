import assert from 'node:assert/strict';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {resolve,extname} from 'node:path';
import {readFile,mkdir} from 'node:fs/promises';
import {cesiumFixture} from '../../../scripts/tests/cesium-fixture.mjs';
const evidence=process.env.PARITY_EVIDENCE??'/tmp/line-cesium';await mkdir(evidence,{recursive:true});
const server=await createServer({root:resolve('apps/rockdev-web'),configFile:false,cacheDir:process.env.VITE_CACHE_DIR??'/tmp/line-cesium-vite',
 define:{CESIUM_BASE_URL:JSON.stringify('/cesium/')},server:{host:'127.0.0.1',port:0,fs:{allow:[resolve('.'),resolve('../rockexplorer')]}}});
let browser;
try{
 await server.listen();const base=server.resolvedUrls.local[0],fixture=cesiumFixture(base.replace(/\/$/,''),{color:[.65,.65,.58,1]});
 browser=await chromium.launch({headless:true,args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
 const page=await browser.newPage({viewport:{width:1100,height:900}}),errors=[];page.setDefaultTimeout(60000);page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url());
  if(url.pathname.startsWith('/cesium/')){const name=url.pathname.slice(8);if(name.includes('..'))return route.abort();
   try{return route.fulfill({body:await readFile(resolve('node_modules/cesium/Build/Cesium',name)),contentType:extname(name)==='.js'?'application/javascript':extname(name)==='.json'?'application/json':extname(name)==='.png'?'image/png':'application/octet-stream'});}catch{return route.fulfill({status:404});}}
  if(url.pathname==='/fixture/tileset.json')return route.fulfill({json:fixture.tileset});
  if(url.pathname==='/fixture/surface.glb')return route.fulfill({body:fixture.glb,contentType:'model/gltf-binary'});
  if(url.pathname==='/fixture/facade.png')return route.fulfill({body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg==','base64'),contentType:'image/png'});
  if(url.origin!==new URL(base).origin)return route.abort();return route.continue();
 });
 await page.goto(base+'test/line-clarity-cesium.html');await page.waitForFunction(()=>window.nativeLines?.ready,{},{timeout:60000});
 for(const mode of ['terrain','mesh']){
  if(mode==='mesh'){await page.evaluate(()=>window.nativeLines.mesh());await page.waitForFunction(()=>window.nativeLines.meshLoaded()||window.nativeLines.errors.length>0);}
  await page.waitForTimeout(4000);
  const result=await page.evaluate(()=>{
   const f=window.nativeLines,canvas=f.viewer.canvas,ctx=canvas.getContext('webgl2'),pixels=new Uint8Array(canvas.width*canvas.height*4);ctx.readPixels(0,0,canvas.width,canvas.height,ctx.RGBA,ctx.UNSIGNED_BYTE,pixels);
   const counts={};for(const hex of ['#387c32','#d44138','#ed7b1a','#c02672','#218dcc','#7c3aed','#e58b00']){
    const rgb=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));let count=0;for(let p=0;p<pixels.length;p+=4)if(rgb.every((v,i)=>Math.abs(pixels[p+i]-v)<20))count++;counts[hex]=count;
   }return {counts,errors:f.errors,classification:f.classification(),entities:f.count()};
  });
  await page.screenshot({path:evidence+'/'+mode+'.png'});
  assert.deepEqual(result.errors,[]);assert.equal(result.classification,true);assert.ok(result.entities>40);
  for(const [color,count] of Object.entries(result.counts))assert.ok(count>8,`${mode} missing ${color}: ${JSON.stringify(result)}`);
  console.log(JSON.stringify({mode,...result}));
 }
 assert.deepEqual(errors,[]);
}finally{await browser?.close();await server.close();}
