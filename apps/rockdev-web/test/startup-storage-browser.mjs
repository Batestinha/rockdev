// Real compiled application with synthetic HTTP responses and no live accounts.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium,firefox,webkit} from 'playwright-core';

const root=resolve(process.env.ROCKDEV_PRODUCTION_BUILD??'apps/rockdev-web/dist');
const engine=process.env.ROCKDEV_TEST_BROWSER??'chromium';
assert(['chromium','firefox','webkit'].includes(engine));
const headers={'Cache-Control':'no-store','Cross-Origin-Opener-Policy':'same-origin',
  'Cross-Origin-Embedder-Policy':'require-corp','Cross-Origin-Resource-Policy':'same-origin'};
const mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json',
  '.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.wasm':'application/wasm'};
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  const json=(value,status=200)=>{res.writeHead(status,{...headers,'Content-Type':'application/json'});res.end(JSON.stringify(value));};
  if(url.pathname==='/platform-api/v1/auth/session')return json({authenticated:true,
    user:{id:'11111111-1111-4111-8111-111111111111',displayName:'Startup fixture'}});
  if(url.pathname==='/api/health/live')return json({status:'ok'});
  if(url.pathname==='/api/v5/rockdev/workspace-bootstrap')return json({schemaVersion:5,
    contract:'topomare.rockdev.bootstrap.v5',epochs:{hierarchy:2,activeClients:2},
    formats:{workspace:9,sync:6,mapCatalog:4,mapPack:5},
    capabilities:Object.fromEntries(['canCreate','canTransition','canCurate','canAdmin','canAddBoulder',
      'canAddPhoto','canDeleteOwnUnfrozenPhoto','canDrawTopo','canEditAccess'].map(key=>[key,false]))});
  if(url.pathname.endsWith('/map-catalog'))return json({error:'fixture_map_unavailable'},502);
  if(url.pathname.startsWith('/api/')||url.pathname.startsWith('/platform-api/'))return json({error:'fixture_unavailable'},503);
  try{
    const file=resolve(root,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)));
    assert(file.startsWith(root+'/'));
    res.writeHead(200,{...headers,'Content-Type':mime[extname(file)]??'application/octet-stream'});
    res.end(await readFile(file));
  }catch{res.writeHead(404,headers);res.end();}
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const base='http://127.0.0.1:'+server.address().port;
let browser;
try{
  browser=await {chromium,firefox,webkit}[engine].launch({headless:true,
    ...(process.env.ROCKDEV_BROWSER_EXECUTABLE?{executablePath:process.env.ROCKDEV_BROWSER_EXECUTABLE}:{})});
  for(const mode of ['available','property-denied','methods-denied']){
    const context=await browser.newContext({serviceWorkers:'block'});
    try{
      await context.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
      await context.addInitScript(mode=>{
        if(mode==='available')localStorage.setItem('startup-retained-preference','preserve');
        if(mode==='property-denied')for(const name of ['localStorage','sessionStorage'])
          Object.defineProperty(window,name,{get(){throw new DOMException('The operation is insecure.','SecurityError');}});
        if(mode==='methods-denied')for(const name of ['getItem','setItem'])
          Storage.prototype[name]=()=>{throw new DOMException('Storage is unavailable.','SecurityError');};
      },mode);
      const page=await context.newPage(),errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      // Polling continues while the catalog is unavailable. Wait for the
      // bootstrap responses themselves before tearing down the document.
      async function loadWorkspace(navigate){
        const [bootstrap,catalog]=await Promise.all([
          page.waitForResponse('**/workspace-bootstrap'),
          page.waitForResponse('**/map-catalog'),
          navigate()
        ]);
        assert.equal(bootstrap.status(),200);
        assert.equal(catalog.status(),502);
        await Promise.all([bootstrap.finished(),catalog.finished()]);
      }
      await loadWorkspace(()=>page.goto(base+'/?view=map&tab=overview',{waitUntil:'domcontentloaded'}));
      await page.getByText('Startup fixture',{exact:true}).waitFor();
      await page.getByText('map data request failed (502)',{exact:true}).waitFor();
      await page.locator('[data-explorer-toolbar]').waitFor();
      assert.deepEqual(errors,[],engine+' '+mode+' initial load');
      await loadWorkspace(()=>page.reload({waitUntil:'domcontentloaded'}));
      await page.getByText('map data request failed (502)',{exact:true}).waitFor();
      if(mode==='available')assert.equal(await page.evaluate(()=>localStorage.getItem('startup-retained-preference')),'preserve');
      assert.deepEqual(errors,[],engine+' '+mode);
      console.log(JSON.stringify({browser:engine,mode,passed:true,checks:['workspace rendered','reload rendered','no page errors']}));
    }finally{await context.close();}
  }
}finally{await browser?.close();await new Promise(done=>server.close(done));}
