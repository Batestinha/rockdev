import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {createServer} from 'vite';
import react from '@vitejs/plugin-react';
import {checkSearchAreaOverlays} from './search-area-overlay-checks.mjs';
import {checkOpportunityClusters} from './opportunity-cluster-checks.mjs';
import {geographyFixture} from './geography-fixture.mjs';

const scratch=await mkdtemp(join(tmpdir(),'rockdev-area-overlays-'));
console.log(JSON.stringify({ownedScratch:scratch,removalCondition:'runner finally'}));
let server,browser,page;
try{
  server=await createServer({root:resolve('apps/rockdev-web'),configFile:false,plugins:[react({exclude:/node_modules|vite-cache/})],cacheDir:join(scratch,'vite-cache'),
    server:{host:'127.0.0.1',port:0},resolve:{alias:{'@topomare/rockdev-contracts':resolve('packages/contracts/src/index.ts')}}});
  await server.listen();const base=`http://127.0.0.1:${server.httpServer.address().port}`;
  browser=await chromium.launch({headless:true,executablePath:process.env.ROCKDEV_TEST_CHROMIUM,
    args:['--no-sandbox','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']});
  page=await browser.newPage({viewport:{width:1440,height:940}});const errors=[],external=[];
  page.on('pageerror',error=>errors.push(String(error)));let starts=0;
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.pathname==='/api/v1/rockdev/geography')return route.fulfill({json:await geographyFixture()});
    if(url.pathname==='/api/v1/rockdev/maps/google-3d/configuration')return route.fulfill({json:{selectionRevision:1,available:true,allowance:{allowed:true}}});
    if(url.pathname==='/api/v2/rockdev/maps/3d/starts'){
      const input=request.postDataJSON();assert.equal(input.provider,'google-maps');starts++;
      return route.fulfill({json:{schemaVersion:2,provider:input.provider,requestId:input.requestId,
        accountId:'00000000-0000-4000-8000-000000000001',credentialVersion:1,label:'Local fixture',apiKey:'synthetic-browser-fixture-key-only'}});
    }
    if(url.pathname==='/api/v2/rockdev/maps/3d/observations')return route.fulfill({status:204});
    if(url.origin===base)return route.continue();
    external.push(request.url());return route.abort('blockedbyclient');
  });
  const evaluate=expression=>page.evaluate(expression);
  const eventually=async check=>{
    const deadline=Date.now()+30000;let last;
    while(Date.now()<deadline){assert.deepEqual(errors,[]);try{const value=await check();if(value)return value;}catch(error){last=error;}
      await new Promise(done=>setTimeout(done,100));}
    throw last??new Error('Area overlay browser condition timed out');
  };
  await page.goto(base+'/test/browser-map-views.html');
  await eventually(()=>evaluate('!!window.viewFixture?.flat?.isStyleLoaded()'));
  await eventually(()=>evaluate('viewFixture.unavailableReason===undefined'));
  await evaluate(`viewFixture.setMode('GOOGLE_3D')`);
  await eventually(()=>evaluate('viewFixture.sdkLoads===1'));await evaluate('viewFixture.resolveSdk()');
  await eventually(()=>evaluate('viewFixture.creations===1&&!viewFixture.loading'));
  const checks=await checkSearchAreaOverlays({evaluate,eventually});
  checks.push(...await checkOpportunityClusters({page,evaluate,eventually,screenshot:process.env.ROCKDEV_LEGEND_SCREENSHOT}));
  assert.equal(starts,1,'View handoffs reuse the admitted map');assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
  console.log(JSON.stringify({passed:true,checks,googleStarts:starts,externalRequests:0}));
}catch(error){
  console.error(JSON.stringify({failure:String(error.stack),state:await page?.evaluate(`(async()=>({mode:viewFixture.mode,
    failure:viewFixture.failure,loading:viewFixture.loading,sdkLoads:viewFixture.sdkLoads,creations:viewFixture.creations,
    selected:viewFixture.selected,selectedCandidate:viewFixture.selectedCandidate,
    polygons:[...document.querySelectorAll('test-google-polygon[aria-label]')].map(p=>({name:p.getAttribute('aria-label'),path:p.path})),
    flat:{center:viewFixture.flat.getCenter(),zoom:viewFixture.flat.getZoom(),size:[viewFixture.flat.getCanvas().clientWidth,viewFixture.flat.getCanvas().clientHeight],
      data:await viewFixture.flat.getSource('rockdev-selected-footprint')?.getData(),
      rendered:viewFixture.flat.queryRenderedFeatures({layers:['rockdev-selected-footprint-fill']}).map(f=>f.properties)},
    text:document.body.innerText.slice(0,1200)}))()`).catch(()=>undefined)}));throw error;
}finally{
  await browser?.close();await server?.close();await rm(scratch,{recursive:true,force:true});
  console.log(JSON.stringify({removedScratch:scratch}));
}
