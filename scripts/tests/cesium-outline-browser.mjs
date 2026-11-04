// Compares ways of drawing a place boundary across a cliff, on owned geometry and real Cesium.
import {mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {cesiumCliffFixture} from './cesium-cliff-fixture.mjs';
const out=resolve(process.argv[2]??'cesium-outline');await mkdir(out,{recursive:true});
const server=await createServer({root:resolve('apps/rockdev-web'),configFile:resolve('apps/rockdev-web/vite.config.ts'),cacheDir:join(out,'vite-cache'),logLevel:'error',
  server:{host:'127.0.0.1',port:0,hmr:false,watch:null}});
await server.listen();const base='http://127.0.0.1:'+server.httpServer.address().port,fixture=cesiumCliffFixture(base);
const browser=await chromium.launch({executablePath:process.env.ROCKDEV_TEST_CHROMIUM??'/home/sidecar/.local/bin/chromium',headless:true,
  args:['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--enable-webgl','--use-gl=angle','--use-angle=swiftshader']});
try{
  const page=await browser.newPage({viewport:{width:1100,height:800}});
  page.on('pageerror',e=>console.log('pageerror',e.message.slice(0,300)));page.on('console',m=>{if(m.type()==='error'||m.text().startsWith('anchors'))console.log('console',m.text().slice(0,260));});
  await page.route('**/fixture/**',route=>{const u=route.request().url();
    if(u.endsWith('tileset.json'))return route.fulfill({json:fixture.tileset});
    if(u.endsWith('.glb'))return route.fulfill({body:fixture.glb,contentType:'model/gltf-binary'});
    return route.fulfill({status:404});});
  await page.goto(base+'/test/browser-cesium-outline.html');
  await page.waitForFunction(()=>window.outline?.ready?.(),null,{timeout:120000,polling:500}).catch(async e=>{console.log('ready timeout',e.message.slice(0,120));});
  await page.evaluate(()=>window.outline.settle(1500));
  console.log(JSON.stringify(await page.evaluate(()=>window.outline.sample())));
  const views={side:[1.2,-.35,1100]};
  for(const [view,[h,p,r]] of Object.entries(views)){
    await page.evaluate(([h,p,r])=>window.outline.look(h,p,r),[h,p,r]);await page.evaluate(()=>window.outline.settle(1500));
    for(const name of ['none','realOverlayChurn','realOverlayStopped','realOverlayRemoved']){
      await page.evaluate(n=>window.outline.variants[n](),name);await page.evaluate(n=>window.outline.settle(n==='realOverlayStopped'?40000:6000),name);
      await page.screenshot({path:join(out,`${view}-${name}.png`)});
      if(name.startsWith('realOverlay'))console.log(name,JSON.stringify(await page.evaluate(()=>window.outline.debug())).slice(0,500));
    }
  }
}finally{await browser.close();await server.close();}
