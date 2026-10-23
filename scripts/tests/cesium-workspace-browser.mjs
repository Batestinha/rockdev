import {runLazyMapRetentionChecks} from './lazy-map-retention-checks.mjs';
import {authoredTrailsFixture,runAuthoredTrailsChecks} from './authored-trails-browser-checks.mjs';
// Diagnostic full production UI with owned geometry and synthetic API data.
// Every external request is intercepted; no account, token or paid admission.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join,extname} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {chromium,firefox} from 'playwright-core';
import {cesiumCityFixture} from './cesium-city-fixture.mjs';
import {bootstrap,catalog,zeroStatus,candidatePage,coverage,coverageStatus} from './workspace-discovery-fixtures.mjs';
import {rasterMapLayers,emptyScanCoverage} from './map-layer-fixture.ts';
import {browserLaunchOptions,inspectBrowserRendering,requireHardwareAcceptance} from './browser-rendering-profile.mjs';
import {unusedLoopbackPort} from './firefox-graphics-probe.mjs';
import {registerFirefoxPointer} from './firefox-pointer-actions.mjs';
import {measureMapPan,measureMapRotation,setMapPitch,preserveMapView,assertNavigationBudget} from './browser-map-pan.mjs';
import {installNavigationProfile} from './browser-navigation-profile.mjs';
import {startFirefoxCpuProfile} from './firefox-cpu-profile.mjs';
import {installGoogleSdkFixture} from './google-sdk-fixture.mjs';
import {assertWorkspaceCredits,runMapRetentionChecks,runCreditLayoutDiagnostic} from './map-retention-browser-checks.mjs';
import {runMapProviderChecks} from './map-provider-browser-checks.mjs';
import {osmRoadArchiveFixture} from './osm-road-archive-fixture.mjs';
import {longOrthophotoCredit,longProviderCredits} from './long-map-credit-fixture.mjs';
import {DEFAULT_CONTAINER_BOUNDARY_COLORS,RockdevMapAppearanceUpdateV1Schema} from '@topomare/rockdev-contracts';
import {runWorkspaceNavigationChecks} from './workspace-navigation-browser-checks.mjs';
import {navigationPortugalFixture} from './navigation-portugal-fixture.mjs';
import {runOutdoorLegendChecks} from './outdoor-legend-browser-checks.mjs';
import {installLocationFixture,runWorkspaceLocationChecks} from './workspace-location-browser-checks.mjs';
import {machineCredential,loginMachine} from './live-map-development-session.mjs';
const startAddBoulder=async page=>{
  // Add opens a menu when several intents are permitted, or starts directly when only one is.
  await page.getByRole('button',{name:/^(Add|Add boulder)$/}).first().click();
  const item=page.getByRole('menuitem',{name:'Add boulder',exact:true});
  if(await item.waitFor({timeout:3000}).then(()=>true,()=>false))await item.click();
  await page.getByRole('heading',{name:'Add boulder',exact:true}).waitFor();
};
const resumeFromMyWork=async page=>{
  if(await page.locator('.workspace-menu-toggle').isVisible())await page.locator('.workspace-menu-toggle').click();
  await page.locator('.workspace-task-rail').getByRole('button',{name:/^My work/}).click();
  await page.getByRole('region',{name:'My work',exact:true}).getByRole('button',{name:'Resume',exact:true}).first().click();
};
const choosePositionSource=async(page,label)=>page.locator('.create-location-card .ant-segmented').getByText(label,{exact:true}).click();


process.umask(0o077);
const requestedOutput=process.argv[2];assert(!requestedOutput||requestedOutput===resolve(requestedOutput));
// Allow an isolated, freshly compiled release candidate without replacing a
// developer's existing dist/ tree. This is an explicit local fixture input.
const requestedRoot=process.env.ROCKDEV_TEST_WEB_ROOT;
assert(!requestedRoot||requestedRoot===resolve(requestedRoot),'ROCKDEV_TEST_WEB_ROOT must be absolute');
const root=requestedRoot??resolve('apps/rockdev-web/dist'),browserName=process.env.ROCKDEV_TEST_BROWSER??'firefox';
const retention=process.env.ROCKDEV_TEST_RETENTION==='1';
const headed=process.env.ROCKDEV_TEST_HEADED==='1'||!retention;
const software=retention&&process.env.ROCKDEV_TEST_HARDWARE!=='1';
const navigationTesting=retention&&process.env.ROCKDEV_TEST_NAVIGATION==='1';
const navigationRoute=navigationTesting?await navigationPortugalFixture():undefined;
const trailTesting=retention&&process.env.ROCKDEV_TEST_AUTHORED_TRAILS==='1',trailFixture=trailTesting?authoredTrailsFixture():undefined;
const legendTesting=retention&&process.env.ROCKDEV_TEST_OUTDOOR_LEGEND==='1';
const locationTesting=retention&&process.env.ROCKDEV_TEST_LOCATION==='1';
const lazyRetention=retention&&process.env.ROCKDEV_TEST_LAZY_RETENTION==='1';
const providerTesting=retention&&(process.env.ROCKDEV_TEST_PROVIDER_SELECTION==='1'||lazyRetention);
const refiningTerrain=providerTesting&&process.env.ROCKDEV_TEST_REFINING_TERRAIN==='1';
let fixtureAdmin=retention;
assert(['firefox','chromium'].includes(browserName));
const html=await readFile(join(root,'index.html'),'utf8'),entry=html.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1];
assert(entry,'Build the production frontend before running the full-workspace fixture');
const compiled={entry,sha256:createHash('sha256').update(await readFile(join(root,entry))).digest('hex')};
const raster=await readFile('scripts/tests/workspace-grid-background.png');
const output=requestedOutput??await mkdtemp(join(tmpdir(),'rockdev-cesium-workspace-'));
if(requestedOutput)await mkdir(output,{mode:0o700});
else console.log(JSON.stringify({ownedScratch:output,removalCondition:'runner finally'}));
const mime={'.html':'text/html','.js':'application/javascript','.json':'application/json','.wasm':'application/wasm',
  '.css':'text/css','.png':'image/png','.svg':'image/svg+xml','.jpg':'image/jpeg','.pbf':'application/octet-stream'};
const headers={'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp',
  'Cross-Origin-Resource-Policy':'cross-origin','Access-Control-Allow-Origin':'*','Cache-Control':'no-store'};
const server=createServer(async(req,res)=>{
  try{const url=new URL(req.url,'http://127.0.0.1'),path=resolve(root,'.'+(url.pathname==='/'?'/index.html':url.pathname));
    assert(path.startsWith(root+'/'));const bytes=await readFile(path);
    res.writeHead(200,{...headers,'content-type':mime[extname(path)]??'application/octet-stream'});res.end(bytes);
  }catch{res.writeHead(404,headers);res.end();}
});
const requests={},unknown=[],errors=[],checks=[],visualChecks=[],functional=[],startCounts={'cesium-ion':0,'google-maps':0};
let sharedAppearance={schemaVersion:1,revision:1,containerColors:{...DEFAULT_CONTAINER_BOUNDARY_COLORS},updatedAt:'2026-10-10T12:00:00.000Z',updatedBy:null};
const binding={sessionId:randomUUID(),developmentSessionId:randomUUID()},accountId='00000000-0000-4000-8000-000000000001';
let browser,page,starts=0,rootHttpRequests=0,finishProfile,failed=false,failure,graphics,budgetZero=false,navigationFailure;
let machineLoggedIn=!process.env.ROCKDEV_MACHINE_CREDENTIALS;
const counts={total:0,queued:0,running:0,completed:0,retrying:0,skipped:0,unavailable:0};
const progress=()=>({schemaVersion:5,contract:'topomare.rockdev.discovery-progress.v5',generatedAt:new Date().toISOString(),
  paused:false,automaticScanning:true,manualCells:[],priority:0,scans:counts,lidar:counts,imagery:counts,
  acquisition:{total:0,awaiting:0,downloading:0,validating:0,preparing:0,registered:0,unavailable:0,retrying:0,needsAttention:0},
  lastProgressAt:null,resultsRevision:'fixture-1',active:[],recent:[],problems:[],plans:[],
  downloads:{status:'WAITING_FOR_PROCESSING',queuedAreas:0,processingBacklog:0,backlogLimit:25,lastActivityAt:null,recent:[]}});
try{
  await new Promise((done,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',done);});
  const base='http://127.0.0.1:'+server.address().port,fixture=cesiumCityFixture(base,{refinementRise:refiningTerrain?40:0});
  let releaseFine;const fineReady=new Promise(resolve=>{releaseFine=resolve;});
  const roads=osmRoadArchiveFixture().bytes;
  const port=browserName==='firefox'?await unusedLoopbackPort():undefined;
  browser=await {chromium,firefox}[browserName].launch(browserLaunchOptions(browserName,{headed,software,firefoxPort:port}));
  graphics=await inspectBrowserRendering(browser,browserName,{headed,software,firefoxPort:port});if(!retention)requireHardwareAcceptance(graphics);
  console.log(JSON.stringify({graphics,diagnosticOnly:true}));
  const context=await browser.newContext({viewport:navigationTesting?{width:390,height:844}:{width:1440,height:1000},serviceWorkers:'block',
    ...(navigationTesting?{permissions:['geolocation'],geolocation:{longitude:navigationRoute.waypoints[0].location[0],latitude:navigationRoute.waypoints[0].location[1],accuracy:1200}}:{})});page=await context.newPage();
  if(process.env.ROCKDEV_MACHINE_CREDENTIALS){
    await loginMachine(page,await machineCredential(process.env.ROCKDEV_MACHINE_CREDENTIALS,'admin'));
    machineLoggedIn=true;
    await page.goto('about:blank');
  }
  registerFirefoxPointer(page,port);page.on('pageerror',e=>errors.push(e.message.slice(0,500)));
  await page.addInitScript(()=>{localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,language:'en',theme:'dark'}));});
  if(locationTesting)await page.addInitScript(installLocationFixture);
  if(trailTesting)await page.addInitScript(()=>{Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>localStorage.getItem('trail-test-offline')!=='true'});navigator.storage.persist=async()=>true;navigator.storage.persisted=async()=>true;});
  if(retention&&!providerTesting)await page.addInitScript(binding=>sessionStorage.setItem('rockdev-map-development-session',JSON.stringify(binding)),binding);
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname;
    const json=value=>route.fulfill({json:value,headers});
    const bytes=(body,type='image/png')=>route.fulfill({body,contentType:type,headers});
    if(retention&&url.hostname==='maps.googleapis.com'&&path==='/maps/api/js'){
      assert.equal(url.searchParams.get('v'),'quarterly');return bytes('('+installGoogleSdkFixture.toString()+')()','application/javascript');
    }
    if(url.hostname==='tile.googleapis.com'){
      if(path==='/v1/3dtiles/root.json')rootHttpRequests++;
      unknown.push(url.origin+path);return route.abort();
    }
    if(url.hostname==='browser-fixture.invalid'&&path.startsWith('/tiles/'))return bytes(raster);
    if(retention&&url.hostname==='browser-fixture.invalid'&&path==='/roads.pmtiles'){
      const rangeHeaders={...headers,'access-control-expose-headers':'Content-Range,Content-Length,ETag',
        'access-control-allow-headers':'Range,If-Match','access-control-allow-methods':'GET,OPTIONS'};
      if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:rangeHeaders});
      const range=/^bytes=(\d+)-(\d+)$/.exec(req.headers().range??'');assert(range);
      const from=Number(range[1]),to=Math.min(Number(range[2]),roads.length-1);assert(from<=to);
      return route.fulfill({status:206,body:roads.subarray(from,to+1),contentType:'application/octet-stream',headers:{...rangeHeaders,
        'content-range':`bytes ${from}-${to}/${roads.length}`,'content-length':String(to-from+1),'etag':'"owned-roads-v1"'}});
    }
    if(url.origin!==base){unknown.push(url.origin+path);return route.abort();}
    if(path==='/fixture/facade.png')return bytes(raster);
    if(fixture.assets.has(path)){
      if(refiningTerrain&&path.endsWith('-fine.glb'))await fineReady;
      return bytes(fixture.assets.get(path),'model/gltf-binary');
    }
    if(!path.startsWith('/api/')&&!path.startsWith('/platform-api/'))return route.continue();
    requests[path]=(requests[path]??0)+1;
    if(trailFixture&&await trailFixture.route(route,headers))return;
    if(!trailTesting&&path==='/api/v1/rockdev/trails')return json({records:[],nextCursor:null});
    if(path==='/platform-api/v1/auth/session')return json({authenticated:true,user:{id:'10000000-0000-4000-8000-000000000099',displayName:'Synthetic full workspace'}});
    if(path==='/api/health/live')return json({ok:true});
    if(path==='/api/v5/rockdev/workspace-bootstrap')return json({...bootstrap,capabilities:{...bootstrap.capabilities,canAdmin:fixtureAdmin,canCurate:trailTesting,canEditAccess:trailTesting,canCreate:true,canAddBoulder:true,canTransition:true,canAddPhoto:true,canDrawTopo:true}});
    if(path==='/api/v6/rockdev/map-catalog')return route.fulfill({status:404,headers});
    if(path==='/api/v5/rockdev/map-catalog'&&legendTesting)return json({...catalog,schemaVersion:5,contract:'topomare.rockdev.map-catalog.v5',
      sources:[...catalog.sources.filter(s=>s.sourceId==='ortofotos'),{...catalog.sources.find(s=>s.kind==='VECTOR_PMTILES'),
        sourceId:'owned-outdoor',title:'Owned outdoor fixture',vectorSchema:'ROCKDEV_OUTDOOR_V1',outdoorContract:'topomare.rockdev.outdoor-vector.v1',
        osmTimestamp:'2026-10-08T00:00:00.000Z',minimumZoom:6,maximumZoom:16,archiveUrl:'https://browser-fixture.invalid/roads.pmtiles',archiveByteSize:roads.length}]});
    if(path==='/api/v5/rockdev/map-catalog')return navigationTesting
      ?json({...catalog,schemaVersion:5,contract:'topomare.rockdev.map-catalog.v5',trailRoutingGraph:undefined,navigationEnabled:true,navigationDatasets:[],sources:catalog.sources.filter(s=>s.sourceId==='ortofotos')})
      :route.fulfill({status:404,headers}); // Explicit legacy-catalog compatibility fixture.
    if(navigationTesting&&path==='/api/v4/rockdev/navigation/route'){
      assert.equal(req.method(),'POST');
      assert.equal(req.headers()['content-type']?.split(';')[0],'application/json','Navigation must send JSON to the real API parser');
      assert(['walking','cycling','car'].includes(req.postDataJSON().mode));
      if(navigationFailure)return route.fulfill({status:navigationFailure,json:{error:'navigation_fixture_failure'},headers});
      return json(navigationRoute);
    }
    if(navigationTesting&&path==='/api/v5/rockdev/geology/context')return route.fulfill({status:503,json:{error:'fixture_geology_unavailable'},headers});
    if(path==='/api/v4/rockdev/map-catalog')return json({...catalog,sources:[...catalog.sources.filter(s=>s.sourceId==='ortofotos')
      .map(source=>retention?{...source,attribution:longOrthophotoCredit}:source),
      ...(retention?[{...catalog.sources.find(source=>source.kind==='VECTOR_PMTILES'),sourceId:'owned-roads',title:'Owned OSM road fixture',
        archiveUrl:'https://browser-fixture.invalid/roads.pmtiles',minimumZoom:6,archiveByteSize:roads.length},
        {...catalog.sources.find(source=>source.kind==='VECTOR_TRAILS_PMTILES'),sourceId:'owned-trails',title:'Owned OSM trail fixture',
          archiveUrl:'https://browser-fixture.invalid/roads.pmtiles',archiveByteSize:roads.length}]:[])]});
    if(path==='/api/v4/rockdev/map-preferences')return json({schemaVersion:1,actorId:'10000000-0000-4000-8000-000000000099',categories:['OUTDOORS']});
    if(path==='/api/v1/rockdev/overlays')return json({schemaVersion:1,layers:[]});
    if(path==='/api/v2/rockdev/overlays')return json({schemaVersion:2,layers:[]});
    if(path==='/api/v2/rockdev/scanning/datasets')return json({schemaVersion:1,layers:[]});
    if(path==='/api/v1/rockdev/icnf-overlay')return route.fulfill({status:503,json:{error:'fixture_icnf_unavailable'},headers});
    if(path==='/api/v4/rockdev/map-layers')return json({...rasterMapLayers,generatedAt:new Date().toISOString()});
    if(path.startsWith('/api/v4/rockdev/map-layer-tiles/'))return bytes(raster);
    if(path==='/api/v2/rockdev/maps/3d/configuration')return json({schemaVersion:2,
      ...(retention&&!providerTesting?{development:{active:true,remainingStarts:20-starts}}:{}),providers:['cesium-ion','google-maps'].map(provider=>({
      provider,selectionRevision:1,available:retention||provider==='cesium-ion',accounts:[{accountId,credentialVersion:1,enabled:true}],budget:{provider,verified:true,allowed:!budgetZero&&(!retention||providerTesting),
        monthlyLimit:1000,monthlyUsed:budgetZero?1000:startCounts[provider],monthlyRemaining:budgetZero?0:1000-startCounts[provider],todayRelease:32,carriedBalance:0,
        availableToday:(retention&&!providerTesting)||budgetZero?0:32-startCounts[provider],developmentUsed:retention&&!providerTesting?startCounts[provider]:0}}))});
    if(path==='/api/v2/rockdev/maps/3d/starts'){
      const input=req.postDataJSON();assert(['cesium-ion','google-maps'].includes(input.provider));
      if(retention&&!providerTesting){assert.equal(input.sessionId,binding.sessionId);assert.equal(input.developmentSessionId,binding.developmentSessionId);}
      if(providerTesting)assert.equal(input.developmentSessionId,undefined,'Provider testing alone must not bypass daily budgets');
      assert(!budgetZero,'Zero budget may not trigger a new start');starts++;startCounts[input.provider]++;
      const common={schemaVersion:2,provider:input.provider,requestId:input.requestId,accountId,credentialVersion:1,label:'Synthetic fixture only'};
      if(input.provider==='google-maps'){assert(retention);return json({...common,apiKey:'synthetic-browser-fixture-key-only'});}
      return json({...common,root:fixture.tileset,
        endpoint:{url:'https://tile.googleapis.com/v1/3dtiles/root.json?key=synthetic-test-key',attributions:retention?longProviderCredits:[{html:'Synthetic Google attribution',showOnScreen:true}]}});
    }
    if(retention&&path.startsWith('/platform-api/v1/applications/rockdev/provider-accounts/')){
      const provider=path.split('/').at(-1);return json({provider,revision:1,selectionRevision:1,preferredAccountId:null,accounts:[]});
    }
    if(path==='/api/v2/rockdev/maps/3d/observations'){
      return route.fulfill({status:204,headers});
    }
    if(path==='/api/v1/rockdev/notifications')return json({items:[],unread:0,highWater:0,nextBefore:null});
    // Workspace surfaces that always load; empty responses keep unrelated work out of this run.
    if(path==='/api/v1/rockdev/work-feed')return json({contract:'rockdev.work-feed.v1',generatedAt:new Date().toISOString(),items:[],limited:false});
    if(path==='/api/v3/rockdev/trails')return json({records:[],nextCursor:null});
    if(path==='/api/v2/rockdev/scanning/selections'&&req.method()==='GET')return json({schemaVersion:2,queueGeneration:0,queuePaused:false,items:[],nextCursor:null});
    if(path==='/api/v1/rockdev/map-appearance'){
      if(req.method()==='POST'){
        assert(retention);const input=RockdevMapAppearanceUpdateV1Schema.parse(req.postDataJSON());assert.equal(input.expectedRevision,sharedAppearance.revision);
        sharedAppearance={...sharedAppearance,revision:sharedAppearance.revision+1,containerColors:input.containerColors};
      }
      return json(sharedAppearance);
    }
    if(path==='/api/v1/rockdev/grouping-policy')return json({schemaVersion:1,revision:1,distances:{sectorMetres:50,areaMetres:500,regionMetres:5000},updatedAt:'2026-09-28T00:00:00.000Z',updatedBy:null});
    if(path==='/api/v1/rockdev/map-nodes/viewport')return json({schemaVersion:1,contract:'topomare.rockdev.map-nodes.v1',places:[],nodes:[],truncated:false});
    if(path==='/api/v6/rockdev/places/children')return json({schemaVersion:1,contract:'topomare.rockdev.map-children.v1',parentPlaceId:url.searchParams.get('parentPlaceId'),places:[],nextCursor:null});
    if(path==='/api/v4/rockdev/places/parent-candidates')return json({schemaVersion:2,contract:'topomare.rockdev.parent-candidates.v2',
      childKind:url.searchParams.get('kind'),location:{type:'Point',coordinates:[Number(url.searchParams.get('longitude')),Number(url.searchParams.get('latitude'))]},candidates:[]});
    if(path==='/api/v7/rockdev/detector/coverage')return json({...emptyScanCoverage,generatedAt:new Date().toISOString()});
    if(path==='/api/v5/rockdev/detector/progress')return json(progress());
    if(path==='/api/v5/rockdev/detector/status')return json(zeroStatus);
    if(path==='/api/v1/rockdev/scanning-plan')return json({schemaVersion:1,executionId:null,revision:0,paused:false,pauseGeneration:0,
      preview:null,stages:[],diagnostics:[],manualBatches:[]});
    if(path==='/api/v6/rockdev/detector/candidates/map')return json({...candidatePage,candidates:[]});
    if(path==='/api/v5/rockdev/geology/legends')return json({schemaVersion:5,contract:'topomare.rockdev.geology-legends.v5',observedAt:new Date().toISOString(),page:1,pageSize:20,total:0,maps:[]});
    if(path==='/api/v4/rockdev/coverage')return json(coverage);
    if(path==='/api/v4/rockdev/coverage/status')return json(coverageStatus);
    if(path==='/api/v7/rockdev/browse'||path==='/api/v7/rockdev/search')return json({schemaVersion:2,contract:'topomare.rockdev.browse-page.v2',mode:url.searchParams.get('mode')??'TREE',filterCatalogVersion:1,nextCursor:null,nodes:[]});
    unknown.push(req.method()+' '+path);return route.fulfill({status:500,json:{error:'Unrecognized fixture request'},headers});
  });
  await page.goto(base+'/?view=map&map=-9.15,38.75,17,0');
  const summary=page.locator('.rockdev-map-legend > summary');await summary.waitFor({timeout:60000});
  if(!await summary.evaluate(el=>el.parentElement.open))await summary.click();
  if(retention){
    if(trailTesting){
      await runAuthoredTrailsChecks(page,{functional,output,fixture:trailFixture});
    }else if(locationTesting){
      await runWorkspaceLocationChecks(page,{functional,output,counts:()=>({...startCounts})});
    }else if(legendTesting){
      await runOutdoorLegendChecks(page,{functional,visualChecks,output});
    }else if(navigationTesting){
      await runWorkspaceNavigationChecks(page,{functional,output,setNavigationFailure:status=>{navigationFailure=status;},
        setGeolocation:position=>context.setGeolocation(position)});
    }else if(lazyRetention){
      await runLazyMapRetentionChecks(page,{functional,checks,counts:()=>({...startCounts})});
    }else if(providerTesting){
      await runMapProviderChecks(page,{functional,checks,counts:()=>({...startCounts}),setBudgetZero:()=>{budgetZero=true;},
        ...(refiningTerrain?{refineTerrain:async()=>{
          releaseFine();
          await page.waitForFunction(()=>{
            const scene=window.__retentionNative?.['cesium-ion']?.scene;
            const tiles=scene&&Array.from({length:scene.primitives.length},(_,i)=>scene.primitives.get(i)).find(p=>p._root&&typeof p.getHeight==='function');
            return tiles?.tilesLoaded===true;
          },undefined,{timeout:30000});
          await page.waitForTimeout(1000);
        }}:{}),
        restoreBudget:()=>{budgetZero=false;},setAdmin:value=>{fixtureAdmin=value;},refreshConfiguration:async()=>{
          const response=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v2/rockdev/maps/3d/configuration');
          await page.evaluate(()=>window.dispatchEvent(new Event('rockdev-map-3d-budget-changed')));await response;await page.waitForTimeout(500);
        }});
    }else if(process.env.ROCKDEV_TEST_CREDIT_LAYOUT_ONLY==='1'){
      await runCreditLayoutDiagnostic(page,{visualChecks,output});
    }else{
    await runMapRetentionChecks(page,{functional,checks,visualChecks,counts:()=>startCounts,setBudgetZero:()=>{budgetZero=true;},
      refreshConfiguration:async()=>{
        const response=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/v2/rockdev/maps/3d/configuration');
        await page.evaluate(()=>window.dispatchEvent(new Event('rockdev-map-3d-budget-changed')));await response;await page.waitForTimeout(500);
      }});
    }
    const trail3D=trailTesting&&process.env.ROCKDEV_TEST_AUTHORED_TRAILS_3D==='1';
    assert.equal(starts,navigationTesting||legendTesting||(trailTesting&&!trail3D)?0:2);assert.equal(rootHttpRequests,0);assert.deepEqual(unknown,[]);assert.deepEqual(errors,[]);
    await page.screenshot({path:join(output,'workspace.png')});
  }else{
  await page.getByRole('switch',{name:'Enable 3D view',exact:true}).click();
  await page.getByLabel('Cesium 3D map canvas',{exact:true}).waitFor({timeout:60000});
  await page.waitForFunction(()=>window.__rockdevCesiumDiagnostics?.().phase==='ready',undefined,{timeout:60000});
  await page.waitForTimeout(2000);assert.equal(starts,1);assert.deepEqual(unknown,[]);assert.deepEqual(errors,[]);
  await assertWorkspaceCredits(page);functional.push('mandatory provider credit visible, readable and not overlapping Map & layers');
  const originalCanvas=await page.getByLabel('Cesium 3D map canvas',{exact:true}).elementHandle();
  const restoreInitialView=await preserveMapView(page);
  await installNavigationProfile(page);
  if(browserName==='firefox'&&process.env.CESIUM_FIREFOX_PROFILE==='1')finishProfile=await startFirefoxCpuProfile(port);
  for(const pitch of [45,15]){
    for(let repeat=1;repeat<=3;repeat++)for(const [gesture,measure] of [['pan',measureMapPan],['rotation',measureMapRotation]]){
      // Independent cases must not inherit the preceding rotation's tilt or
      // drift outside the finite owned city fixture.
      await restoreInitialView();await setMapPitch(page,pitch);
      const metrics=await measure(page);let passed=true;
      try{assertNavigationBudget(metrics);}catch{passed=false;failed=true;}
      const check={pitch,repeat,gesture,passed,metrics};checks.push(check);console.log(JSON.stringify({check}));
    }
  }
  const navigation=await page.evaluate(()=>window.__navigationProfile.snapshot());
  const cpu=finishProfile?await finishProfile(navigation.longFrames):undefined;finishProfile=undefined;
  await writeFile(join(output,'profile.json'),JSON.stringify({navigation,cpu},null,2)+'\n');
  for(const path of ['/api/v4/rockdev/map-layers','/api/v1/rockdev/map-nodes/viewport'])
    assert(requests[path]>=24,'Navigation must continue publishing fresh viewport data: '+path);
  // Memoization must not turn current controls into stale snapshots.
  // Object, stage and characteristic filters share the Filters drawer.
  await page.locator('.workspace-filter-toggle').click();await page.locator('.ant-drawer-open .results-filters').waitFor();
  const boulder=page.getByRole('checkbox',{name:'Show Boulder objects',exact:true});
  await boulder.uncheck();assert(!await boulder.isChecked());await boulder.check();assert(await boulder.isChecked());
  const stage=page.locator('.legend-stage-filters input[type=checkbox]').first(),stageBefore=await stage.isChecked();
  await stage.setChecked(!stageBefore);assert.equal(await stage.isChecked(),!stageBefore);await stage.setChecked(stageBefore);
  functional.push('object and stage filter edits update current controls');
  const filter=page.locator('.characteristic-filter-entry input[type=checkbox]').first();
  const filtered=page.waitForResponse(response=>{const u=new URL(response.url());return u.pathname==='/api/v1/rockdev/map-nodes/viewport'&&
    JSON.parse(u.searchParams.get('characteristicFilters')??'[]').length>0;});
  await filter.check();await filtered;assert(await filter.isChecked());
  const cleared=page.waitForResponse(response=>{const u=new URL(response.url());return u.pathname==='/api/v1/rockdev/map-nodes/viewport'&&
    u.searchParams.get('characteristicFilters')==='[]';});
  await page.getByRole('button',{name:'Clear characteristics',exact:true}).click();await cleared;assert(!await filter.isChecked());
  await page.locator('.ant-drawer-open .ant-drawer-close').click();await page.locator('.ant-drawer-open').waitFor({state:'detached'}).catch(()=>undefined);
  functional.push('characteristic edits and clear reach fresh map queries');
  await startAddBoulder(page);await choosePositionSource(page,'Coordinates');
  const name=page.getByLabel('Location name (optional)',{exact:true});await name.fill('Retained local regression draft');
  await page.getByLabel('Longitude',{exact:true}).fill('-9.15');await page.getByLabel('Latitude',{exact:true}).fill('38.75');
  await page.locator('.workspace-detail-panel:not([hidden])').getByRole('button',{name:'Close selection',exact:true}).click();
  await resumeFromMyWork(page);assert.equal(await name.inputValue(),'Retained local regression draft');
  assert.equal(Number(await page.getByLabel('Longitude',{exact:true}).inputValue()),-9.15);
  assert.equal(Number(await page.getByLabel('Latitude',{exact:true}).inputValue()),38.75);
  functional.push('proposal opens with working fields and survives close/reopen');
  await page.locator('.workspace-detail-panel:not([hidden])').getByRole('button',{name:'Close selection',exact:true}).click();
  // Closing the draft can leave the panel it was resumed from (My work); close that too so the panel hides.
  {const close=page.locator('#workspace-context .workspace-mode-close:visible, .workspace-detail-panel:not([hidden]) .workspace-panel-heading-actions [aria-label="Close selection"]:visible').first();
    if(await close.isVisible())await close.click();await page.waitForFunction(()=>document.querySelector('#workspace-context')?.hidden===true);}
  // Closing the side panel changes aspect ratio. Recenter within the finite
  // owned city before the extra pair; input measurement itself stays native.
  await restoreInitialView();await setMapPitch(page,15);
  // Also navigate with a retained (mounted) draft, not only the initial state.
  for(const [gesture,measure] of [['pan',measureMapPan],['rotation',measureMapRotation]]){
    const metrics=await measure(page);let passed=true;try{assertNavigationBudget(metrics);}catch{passed=false;failed=true;}
    const check={pitch:15,repeat:1,gesture,retainedDraft:true,passed,metrics};checks.push(check);console.log(JSON.stringify({check}));
  }
  await resumeFromMyWork(page);
  assert.equal(await name.inputValue(),'Retained local regression draft');
  await page.getByRole('button',{name:'Discard draft',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('.create-location-card'));
  functional.push('retained draft survives navigation; explicit discard removes it');
  // Native button bounds against the actual compiled renderer. Camera setup
  // is fixture-only; the controls themselves receive trusted browser clicks.
  await restoreInitialView();
  await page.evaluate(()=>{
    const host=document.querySelector('.cesium-map-host'),canvas=host.querySelector('canvas');let viewer;
    for(let fiber=host[Object.keys(host).find(k=>k.startsWith('__reactFiber'))];fiber&&!viewer;fiber=fiber.return)
      for(let hook=fiber.memoizedState;hook&&typeof hook==='object';hook=hook.next){const value=hook.memoizedState?.current;if(value?.scene?.canvas===canvas&&value.isDestroyed)viewer=value;}
    const C=viewer.camera.positionWC.constructor,ahead=C.add(viewer.camera.positionWC,viewer.camera.directionWC,new C()),P=viewer.scene.cartesianToCanvasCoordinates(ahead).constructor;
    const target=viewer.scene.pickPosition(new P(canvas.clientWidth/2,canvas.clientHeight/2));if(!target)throw Error('Bounds setup requires visible terrain');
    const direction=C.normalize(C.subtract(viewer.camera.positionWC,target,new C()),new C());
    window.__zoomBounds={viewer,target,direction,place:range=>{const destination=C.add(target,C.multiplyByScalar(direction,range,new C()),new C());viewer.camera.setView({destination,orientation:{direction:viewer.camera.directionWC,up:viewer.camera.upWC}});viewer.scene.requestRender();},position:()=>{const p=viewer.camera.positionWC;return [p.x,p.y,p.z];}};
  });
  try{
    await page.waitForTimeout(800);
    const plus=page.locator('.cesium-map-navigation button[aria-label="Zoom in"]'),minus=page.locator('.cesium-map-navigation button[aria-label="Zoom out"]');
    // Reach the near limit through real controls. A depth-picked setup point
    // may be a fixture marker or roof rather than the controller's terrain;
    // directly placing the camera eight metres from that point is not a valid
    // test of the user-facing limit.
    for(let i=0;i<20;i++){await plus.click();await page.waitForTimeout(50);}
    await page.waitForTimeout(500);const near=await page.evaluate(()=>window.__zoomBounds.position());
    for(let i=0;i<4;i++)await plus.click();await page.waitForTimeout(500);
    const nearAfter=await page.evaluate(()=>window.__zoomBounds.position()),nearMovement=Math.hypot(...nearAfter.map((v,i)=>v-near[i]));
    if(nearMovement>=.05)console.log(JSON.stringify({nearZoomLimit:await page.evaluate(()=>{
      const v=window.__zoomBounds.viewer;let tiles;for(let i=0;i<v.scene.primitives.length;i++){const p=v.scene.primitives.get(i);if(p.statistics)tiles=p;}
      return {minimumZoomDistance:v.scene.screenSpaceCameraController.minimumZoomDistance,height:v.camera.positionCartographic.height,
        groundHeight:tiles.getHeight(v.camera.positionCartographic,v.scene),motion:window.__rockdevCesiumDiagnostics().scene.motion};
    }),nearMovement}));
    assert(nearMovement<.05,'Further zoom-in must stop at the near limit: '+nearMovement);
    await page.evaluate(()=>window.__zoomBounds.place(1e9));await page.waitForTimeout(800);
    const far=await page.evaluate(()=>window.__zoomBounds.position());for(let i=0;i<4;i++)await minus.click();await page.waitForTimeout(500);
    const farAfter=await page.evaluate(()=>window.__zoomBounds.position());assert(Math.hypot(...farAfter.map((v,i)=>v-far[i]))<.05,'Further zoom-out must stop at the overview limit');
    functional.push('native zoom controls retain near and overview limits');
  }finally{await page.evaluate(()=>{delete window.__zoomBounds;});await restoreInitialView();}
  const account=page.locator('.app-shell-account-trigger');
  // Language lives in Preferences (account area), not in the header.
  const switchLanguage=async(from,to)=>{
    if(await account.isVisible()&&await account.getAttribute('aria-expanded')!=='true')await account.click();
    await page.locator('.workspace-account-actions button').filter({hasText:from==='pt'?'Preferências':'Preferences'}).first().click();
    const preferences=page.locator('.workspace-detail-panel:not([hidden])');
    await preferences.locator('.ant-select').filter({has:page.getByRole('combobox',{name:from==='pt'?'Idioma':'Language',exact:true})}).locator('.ant-select-selector').click();
    await page.locator('.ant-select-item-option').filter({hasText:to==='pt'?'Português':'English'}).click();
    await page.waitForFunction(lang=>document.documentElement.lang===lang,to==='pt'?'pt-PT':'en');
    if(await account.isVisible()&&await account.getAttribute('aria-expanded')==='true')await account.click();
    await preferences.getByRole('button',{name:to==='pt'?'Fechar seleção':'Close selection',exact:true}).click();
  };
  await switchLanguage('en','pt');
  if(!await summary.evaluate(el=>el.parentElement.open))await summary.click();
  const paths=page.locator('[data-map-control-section="paths"] > summary');
  if(!await paths.evaluate(el=>el.parentElement.open))await paths.click();
  assert((await paths.textContent()).includes('Percursos e acessos'));
  assert.equal(await page.locator('.results-filters [aria-label="Filtros de características"]').count(),1);
  await switchLanguage('pt','en');
  assert((await objects.textContent()).includes('Objects'));
  functional.push('memoized controls follow language context changes');
  assert(await page.getByLabel('Cesium 3D map canvas',{exact:true}).evaluate((current,original)=>current===original,originalCanvas),
    'The admitted native canvas must survive UI, draft and language changes');
  functional.push('one native canvas and one admission across UI, draft and language changes');
  await page.screenshot({path:join(output,'workspace.png')});
  assert.equal(starts,1);assert.equal(rootHttpRequests,0,'The prefetched root must never be requested again by the browser');
  assert.equal(checks.length,14);assert.deepEqual(unknown,[]);assert.deepEqual(errors,[]);
  }
}catch(error){failed=true;failure=(error.stack??error.message).slice(0,2500);console.log(JSON.stringify({failure,unknown,errors}));
  if(page&&machineLoggedIn){
    const diagnostics=await page.evaluate(()=>({cesium:window.__rockdevCesiumDiagnostics?.(),resources:performance.getEntriesByType('resource').filter(r=>/Cesium|Retained|cesium/i.test(r.name)).map(r=>({name:r.name,duration:r.duration}))})).catch(()=>undefined);
    if(diagnostics)await writeFile(join(output,'failure-runtime.json'),JSON.stringify(diagnostics,null,2)+'\n');
    if(navigationTesting){
      const panel=await page.locator('.rockdev-navigation-panel').evaluate(element=>element.outerHTML).catch(()=>undefined);
      if(panel)await writeFile(join(output,'failure-navigation-panel.html'),panel);
    }
    await page.screenshot({path:join(output,'failure.png')}).catch(()=>{});
    const navigation=await page.evaluate(()=>window.__navigationProfile?.snapshot()).catch(()=>undefined);
    if(navigation)await writeFile(join(output,'failure-profile.json'),JSON.stringify({navigation},null,2)+'\n');}
}
finally{
  await finishProfile?.().catch(()=>{});await browser?.close();if(server.listening)await new Promise(done=>server.close(done));
  const report={diagnosticOnly:true,accepted:false,failed,failure,renderingProfile:graphics,compiledProductionUi:true,compiled,syntheticGeometry:true,googleContractMock:retention,paidStarts:0,rootHttpRequests,startCounts,
    runnerCommit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),checks,visualChecks,functional,requests,unknown,errors};
  try{await writeFile(join(output,'report.json'),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({passed:!failed,diagnosticOnly:true,compiled,browser:browserName,paidStarts:0,
      checks:checks.map(({metrics,...check})=>({...check,...(metrics?{p95FrameMs:metrics.p95FrameMs}:{})})),functional,requests}));
  }finally{if(!requestedOutput)await rm(output,{recursive:true,force:true});}
  if(failed)process.exitCode=1;
}
