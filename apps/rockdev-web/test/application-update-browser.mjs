import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {resolve,extname} from 'node:path';
import {chromium,firefox,webkit} from 'playwright-core';

// Real compiled UI, worker installation and activation; only owned, synthetic
// account/data fixtures. A failed catalog must never hide manual app recovery.
const root=resolve(process.env.ROCKDEV_PRODUCTION_BUILD??'apps/rockdev-web/dist');
const output=resolve(process.env.ROCKDEV_UPDATE_TEST_OUTPUT??'apps/rockdev-web/update-test-results');
const browserName=process.env.ROCKDEV_TEST_BROWSER??'chromium';
const serveOnly=process.env.ROCKDEV_UPDATE_SERVE_ONLY==='1';
const actor='10000000-0000-4000-8000-000000000099';
const headers={'Cache-Control':'no-store','Cross-Origin-Opener-Policy':'same-origin',
  'Cross-Origin-Embedder-Policy':'require-corp','Cross-Origin-Resource-Policy':'same-origin'};
const types={'.js':'application/javascript','.css':'text/css','.html':'text/html','.wasm':'application/wasm',
  '.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.svg':'image/svg+xml'};
let revision=Number(process.env.ROCKDEV_UPDATE_FIXTURE_REVISION??1);
const server=createServer(async(req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/sw.js')console.log('worker fetch',Date.now());
  const json=(value,status=200)=>{res.writeHead(status,{...headers,'Content-Type':'application/json'});res.end(JSON.stringify(value));};
  if(url.pathname==='/__fixture/update'&&req.method==='POST'){revision++;return json({revision});}
  if(url.pathname==='/platform-api/v1/auth/session')return json({authenticated:true,user:{id:actor,displayName:'Update test'}});
  if(url.pathname==='/api/health/live')return json({status:'ok'});
  if(url.pathname==='/api/v5/rockdev/workspace-bootstrap')return json({schemaVersion:5,contract:'topomare.rockdev.bootstrap.v5',
    epochs:{hierarchy:2,activeClients:2},formats:{workspace:9,sync:6,mapCatalog:4,mapPack:5},
    capabilities:Object.fromEntries(['canCreate','canTransition','canCurate','canAdmin','canAddBoulder','canAddPhoto',
      'canDeleteOwnUnfrozenPhoto','canDrawTopo','canEditAccess'].map(key=>[key,false]))});
  if(url.pathname.endsWith('/map-catalog'))return json({error:'provider_invalid'},502);
  if(url.pathname.startsWith('/api/')||url.pathname.startsWith('/platform-api/'))return json({error:'fixture_unavailable'},404);
  try{
    const file=resolve(root,'.'+(url.pathname==='/'?'/index.html':decodeURIComponent(url.pathname)));assert(file.startsWith(root+'/'));
    let bytes=await readFile(file);
    if(url.pathname==='/sw.js')bytes=Buffer.concat([bytes,Buffer.from('\n// update fixture revision '+revision+'\n')]);
    res.writeHead(200,{...headers,'Content-Type':types[extname(file)]??'application/octet-stream'});res.end(bytes);
  }catch{console.log('missing fixture asset:',url.pathname);res.writeHead(404,headers);res.end();}
});
await new Promise(done=>server.listen(Number(process.env.ROCKDEV_UPDATE_TEST_PORT??0),'127.0.0.1',done));
const base='http://127.0.0.1:'+server.address().port;
if(serveOnly){console.log(JSON.stringify({base,synthetic:true,pid:process.pid}));}
else {
  await mkdir(output,{recursive:true});
  const profile=resolve(output,browserName+'-profile');await mkdir(profile);
  console.log(JSON.stringify({ownedBrowserProfile:profile,removalCondition:'runner finally'}));
  const context=await {chromium,firefox,webkit}[browserName].launchPersistentContext(profile,{headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0),
    viewport:{width:390,height:844},serviceWorkers:'allow',
    ...(browserName==='chromium'?{...(process.env.CHROMIUM_BINARY?{executablePath:process.env.CHROMIUM_BINARY}:{}),args:['--no-sandbox']}: {})});
  try{
    const page=await context.newPage(),errors=[];
    await context.tracing.start({screenshots:true,snapshots:true});
    page.on('framenavigated',frame=>{if(frame===page.mainFrame())console.log('main navigation',Date.now(),frame.url());});
    page.on('domcontentloaded',()=>console.log('main DOM ready',Date.now()));
    page.on('load',()=>console.log('main load',Date.now()));
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',message=>{if(message.type()==='error')console.log('browser console:',message.text());});
    page.on('requestfailed',request=>console.log('request failed:',request.url(),request.failure()));
    await page.goto(base);
    await page.getByText('map data request failed (502)',{exact:true}).waitFor();
    await page.waitForFunction(()=>navigator.serviceWorker.controller!==null,{},{timeout:90_000}).catch(async error=>{
      console.log(await page.evaluate(async()=>({secure:isSecureContext,controller:navigator.serviceWorker.controller?.scriptURL,
        workers:(await navigator.serviceWorker.getRegistrations()).map(r=>({scope:r.scope,active:r.active?.state,installing:r.installing?.state,waiting:r.waiting?.state})),
        register:await navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'}).then(r=>({active:r.active?.state,installing:r.installing?.state,waiting:r.waiting?.state})).catch(e=>String(e))})));
      throw error;
    });
    await page.evaluate(async()=>{
      localStorage.setItem('update-retained-preference','preserve');
      const db=await new Promise((resolve,reject)=>{const request=indexedDB.open('rockdev-update-regression',1);
        request.onupgradeneeded=()=>request.result.createObjectStore('drafts');request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
      await new Promise((resolve,reject)=>{const tx=db.transaction('drafts','readwrite');tx.objectStore('drafts').put('retained field draft','draft');tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();
      await (await caches.open('rockdev-update-retained-pack')).put('/owned-pack',new Response('retained map bytes'));
    });
    const open=async()=>{await page.locator('.app-shell-account-trigger').click();
      await page.locator('.app-shell-utilities').getByRole('button',{name:'Atualizar RockDev',exact:true}).click();
      return page.getByRole('dialog',{name:'Atualizar RockDev',exact:true});};
    let dialog=await open();await dialog.waitFor();
    await page.screenshot({path:resolve(output,browserName+'-mobile-update.png'),animations:'disabled'});
    await dialog.getByRole('button',{name:'Cancelar',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
    const retained=async()=>page.evaluate(async()=>{
      const db=await new Promise(resolve=>{const req=indexedDB.open('rockdev-update-regression');req.onsuccess=()=>resolve(req.result);});
      const draft=await new Promise(resolve=>{const req=db.transaction('drafts').objectStore('drafts').get('draft');req.onsuccess=()=>resolve(req.result);});db.close();
      return {draft,pack:await (await (await caches.open('rockdev-update-retained-pack')).match('/owned-pack')).text(),preference:localStorage.getItem('update-retained-preference')};
    });
    const expected={draft:'retained field draft',pack:'retained map bytes',preference:'preserve'};
    assert.deepEqual(await retained(),expected);
    // First, explicit refresh when already current: no automatic banner needed.
    dialog=await open();
    await Promise.all([page.waitForEvent('load'),dialog.getByRole('button',{name:'Atualizar RockDev',exact:true}).click()]).catch(async error=>{
      console.log('update failure',await page.evaluate(async()=>{const r=await navigator.serviceWorker.getRegistration();return {
        online:navigator.onLine,text:document.querySelector('[data-ui=modal]')?.textContent,
        active:r?.active?.state,waiting:r?.waiting?.state,installing:r?.installing?.state,
        controlled:navigator.serviceWorker.controller?.state,same:r?.active===navigator.serviceWorker.controller};}));
      await page.screenshot({path:resolve(output,browserName+'-failure.png'),animations:'disabled'});throw error;
    });
    assert.deepEqual(await retained(),expected);
    // Then activate an actual waiting replacement, preserving the same data.
    revision++;
    await page.evaluate(async()=>{await (await navigator.serviceWorker.getRegistration()).update();});
    await page.waitForFunction(async()=>Boolean((await navigator.serviceWorker.getRegistration())?.waiting),{},{timeout:90_000});
    dialog=await open();
    await Promise.all([page.waitForEvent('load'),dialog.getByRole('button',{name:'Atualizar RockDev',exact:true}).click()]);
    assert.deepEqual(await retained(),expected);
    assert.equal(await page.evaluate(async()=>Boolean((await navigator.serviceWorker.getRegistration())?.waiting)),false);
    assert.deepEqual(errors,[]);
    const receipt={passed:true,browser:browserName,viewport:'390x844',serviceWorker:'real',
      checks:['manual update with catalog 502','cancel without reload','refresh already-current app','activate waiting update','retain IndexedDB draft, map cache and preferences']};
    await writeFile(resolve(output,browserName+'-update.json'),JSON.stringify(receipt,null,2)+'\n');console.log(JSON.stringify(receipt));
  }finally{await context.tracing.stop({path:resolve(output,browserName+'-trace.zip')});await context.close();await rm(profile,{recursive:true});await new Promise(done=>server.close(done));}
}
