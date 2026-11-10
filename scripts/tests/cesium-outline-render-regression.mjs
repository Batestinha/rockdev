// Regression for 3D place boundaries: the real overlay, synced once, must draw its cliff boundary on its own while
// the harness requests no frames (the live map renders on request only). Before 2026-11-10 the first draw was
// debounced on every surface sample, so a boundary whose anchors kept sampling was never drawn. The raw-entity
// cases are informational (a static depth-fail polyline completes after a single requested frame).
// Magenta pixels are counted on a screenshot.
// Usage: node scripts/tests/cesium-outline-render-regression.mjs <out-dir>   (exit 1 when a case fails)
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
import {cesiumCliffFixture} from './cesium-cliff-fixture.mjs';
const out=resolve(process.argv[2]??'cesium-outline-render');await mkdir(out,{recursive:true});
const server=await createServer({root:resolve('apps/rockdev-web'),configFile:resolve('apps/rockdev-web/vite.config.ts'),cacheDir:join(out,'vite-cache'),logLevel:'error',
  server:{host:'127.0.0.1',port:0,hmr:false,watch:null}});
await server.listen();const base='http://127.0.0.1:'+server.httpServer.address().port,fixture=cesiumCliffFixture(base);
const browser=await chromium.launch({executablePath:process.env.ROCKDEV_TEST_CHROMIUM??'/home/sidecar/.local/bin/chromium',headless:true,
  args:['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--enable-webgl','--use-gl=angle','--use-angle=swiftshader']});
const results={};let failed=false;
try{
  const page=await browser.newPage({viewport:{width:1100,height:800}});
  page.on('pageerror',e=>console.log('pageerror',e.message.slice(0,300)));
  await page.route('**/fixture/**',route=>{const u=route.request().url();
    if(u.endsWith('tileset.json'))return route.fulfill({json:fixture.tileset});
    if(u.endsWith('.glb'))return route.fulfill({body:fixture.glb,contentType:'model/gltf-binary'});
    return route.fulfill({status:404});});
  await page.goto(base+'/test/browser-cesium-outline.html');
  await page.waitForFunction(()=>window.outline?.ready?.(),null,{timeout:180000,polling:500});
  await page.evaluate(()=>window.outline.look(1.2,-.35,1100));await page.evaluate(()=>window.outline.settle(3000));
  const magenta=async name=>{const png=await page.screenshot({path:join(out,name+'.png')});
    return page.evaluate(async b64=>{const img=await createImageBitmap(await (await fetch('data:image/png;base64,'+b64)).blob());
      const c=new OffscreenCanvas(img.width,img.height),x=c.getContext('2d');x.drawImage(img,0,0);const d=x.getImageData(0,0,img.width,img.height).data;let n=0;
      for(let i=0;i<d.length;i+=4)if(d[i]>200&&d[i+1]<90&&d[i+2]>200)n++;return n;},png.toString('base64'));};
  const quiet=ms=>new Promise(r=>setTimeout(r,ms));
  const cases=[
    // Mechanism, raw entity: positions set, then one requested frame and nothing more.
    ['raw-single-frame',()=>window.outline.variants.entityDepthFailLateSingle(),false],
    // The same entity while frames keep being requested: the build completes and the line shows.
    ['raw-frames-requested',()=>window.outline.variants.entityDepthFailLate(),true],
    // The real overlay synced once; the harness requests no frames afterwards.
    ['overlay-quiet',()=>window.outline.variants.realOverlayStopped(),'expect'],
  ];
  for(const [name,run,keepRendering] of cases){
    await page.evaluate(()=>{window.outline.variants.none();window.outline.variants.realOverlayRemoved();});await page.evaluate(()=>window.outline.settle(1500));
    const clean=await magenta(name+'-before');
    await page.evaluate(run);
    if(keepRendering===true)await page.evaluate(()=>window.outline.settle(10000));else await quiet(10000);
    const drawn=await magenta(name);results[name]={before:clean,after:drawn};
    console.log(name,JSON.stringify(results[name]));
  }
  const expectOverlay=process.env.EXPECT_OVERLAY??'drawn';
  const ok=results['raw-frames-requested'].after>500&&
    (expectOverlay==='drawn'?results['overlay-quiet'].after>500:results['overlay-quiet'].after<=results['overlay-quiet'].before+50);
  console.log(ok?'PASS':'FAIL','overlay expected',expectOverlay);failed=!ok;
  await writeFile(join(out,'results.json'),JSON.stringify(results,null,2));
}finally{await browser.close();await server.close();}
process.exit(failed?1:0);
