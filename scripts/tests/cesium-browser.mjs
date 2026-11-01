import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {deflateSync} from 'node:zlib';
import {createServer} from 'vite';
import {chromium,firefox} from 'playwright-core';
import {cesiumFixture} from './cesium-fixture.mjs';
import {geographyFixture} from './geography-fixture.mjs';
import {checkCesiumSearchAreas} from './cesium-search-area-checks.mjs';
import {cesiumCityFixture} from './cesium-city-fixture.mjs';
import {measureMapPan,measureMapRotation,assertNavigationBudget,preserveMapView} from './browser-map-pan.mjs';
import {stableMapPixels,nativeRestorationDifference,assertNativeRestoration} from './browser-map-pixels.mjs';
import {registerFirefoxPointer} from './firefox-pointer-actions.mjs';
import {browserLaunchOptions,inspectBrowserRendering,requireHardwareAcceptance} from './browser-rendering-profile.mjs';
import {unusedLoopbackPort} from './firefox-graphics-probe.mjs';
import {installNavigationProfile} from './browser-navigation-profile.mjs';
import {startFirefoxCpuProfile} from './firefox-cpu-profile.mjs';

function png(r,g,b,a=255){
  const chunk=(type,data)=>{
    const name=Buffer.from(type),size=Buffer.alloc(4),crcBytes=Buffer.alloc(4);size.writeUInt32BE(data.length);
    let crc=0xffffffff;for(const value of Buffer.concat([name,data])){crc^=value;for(let k=0;k<8;k++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
    crcBytes.writeUInt32BE((crc^0xffffffff)>>>0);return Buffer.concat([size,name,data,crcBytes]);
  };
  const ihdr=Buffer.alloc(13);ihdr.writeUInt32BE(1,0);ihdr.writeUInt32BE(1,4);ihdr[8]=8;ihdr[9]=6;
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(Buffer.from([0,r,g,b,a]))),chunk('IEND',Buffer.alloc(0))]);
}
const scratch=await mkdtemp(join(tmpdir(),'rockdev-cesium-browser-'));
console.log(JSON.stringify({ownedScratch:scratch,removalCondition:'runner finally'}));
let server,browser,firefoxPort;
try{
  server=await createServer({root:resolve('apps/rockdev-web'),configFile:resolve('apps/rockdev-web/vite.config.ts'),
    cacheDir:join(scratch,'vite-cache'),logLevel:'error',server:{host:'127.0.0.1',port:0,hmr:false,watch:null,headers:{
      'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}},
    resolve:{alias:[{find:/^cesium$/u,replacement:resolve('apps/rockdev-web/test/browser-cesium-engine.mjs')},
      {find:'cesium-test-engine',replacement:resolve('node_modules/cesium/Source/Cesium.js')}]},
  });
  await server.listen();const base='http://127.0.0.1:'+server.httpServer.address().port,dense=process.env.CESIUM_DENSE_FIXTURE==='1',
    fixture=dense?cesiumCityFixture(base,{height:2000}):cesiumFixture(base);
  const browserName=process.env.ROCKDEV_TEST_BROWSER??'chromium';
  assert.ok(['chromium','firefox'].includes(browserName));
  if(process.env.ROCKDEV_TEST_GPU==='hardware'){
    firefoxPort=browserName==='firefox'?await unusedLoopbackPort():undefined;
    browser=await {chromium,firefox}[browserName].launch(browserLaunchOptions(browserName,{headed:true,firefoxPort}));
    const profile=await inspectBrowserRendering(browser,browserName,{headed:true,firefoxPort});requireHardwareAcceptance(profile);
    console.log(JSON.stringify({fixtureRenderingProfile:profile,diagnosticOnly:true}));
  }else browser=browserName==='firefox'?await firefox.launch({headless:true,firefoxUserPrefs:{'webgl.force-enabled':true,'gfx.webrender.software':true}}):
    await chromium.launch({executablePath:process.env.ROCKDEV_TEST_CHROMIUM??'/home/sidecar/.local/bin/chromium',headless:true,
      args:['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--enable-webgl','--use-gl=angle','--use-angle=swiftshader','--disable-background-networking']});
  const page=await browser.newPage({viewport:dense?{width:1440,height:1000}:{width:1100,height:800}});
  registerFirefoxPointer(page,firefoxPort);
  const failures=[],external=[],observations=[];let starts=0,rasters=0,roots=0;
  let failedRasterPath,rasterFailureAt,rasterRecoveryMs;
  const failedAssets=[];
  page.on('response',response=>{if(response.status()>=400&&response.url().includes('/cesium/'))failedAssets.push([new URL(response.url()).pathname,response.status()]);});
  page.on('requestfailed',request=>{if(request.url().includes('/cesium/'))failedAssets.push([new URL(request.url()).pathname,request.failure()?.errorText]);});
  page.on('pageerror',error=>failures.push(error.message));
  page.on('console',message=>{if(message.type()==='error'&&!/404|ERR_ABORTED|Failed to fetch/u.test(message.text()))console.log('browser:',message.text().slice(0,500));});
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    const headers={'access-control-allow-origin':'*','cross-origin-resource-policy':'cross-origin'};
    if(url.pathname==='/api/v1/rockdev/geography')return route.fulfill({json:await geographyFixture()});
    if(url.hostname==='tile.googleapis.com'&&url.pathname==='/v1/3dtiles/root.json'){
      // The server already dispatched this paid root. Any browser HTTP root
      // request, including an automatic retry, would be an extra paid start.
      roots++;external.push(url.origin+url.pathname);return route.abort();
    }
    if(request.url().startsWith(base)){
      if(url.pathname==='/api/v4/rockdev/map-layers')return route.fulfill({json:{schemaVersion:1,
        contract:'topomare.rockdev.map-layers.v1',revision:String(Date.now()),generatedAt:new Date().toISOString(),layers:[]}});
      if(fixture.assets?.has(url.pathname)){
        if(url.pathname.endsWith('-fine.glb'))await new Promise(resolve=>setTimeout(resolve,150));
        return route.fulfill({body:fixture.assets.get(url.pathname),contentType:'model/gltf-binary',headers});
      }
      if(url.pathname==='/fixture/surface.glb')return route.fulfill({body:fixture.glb,contentType:'model/gltf-binary',headers});
      if(url.pathname.startsWith('/fixture/red/')){rasters++;if(rasters===1){failedRasterPath=url.pathname;rasterFailureAt=performance.now();
        return route.fulfill({status:503,headers:{'retry-after':'2'}});}
        if(url.pathname===failedRasterPath)rasterRecoveryMs=performance.now()-rasterFailureAt;
        return route.fulfill({body:png(255,0,0),contentType:'image/png'});}
      if(url.pathname.startsWith('/fixture/blue/')){rasters++;return route.fulfill({body:png(0,0,255),contentType:'image/png'});}
      if(url.pathname==='/fixture/facade.png')return route.fulfill({body:png(180,40,160),contentType:'image/png'});
      if(url.pathname==='/api/v2/rockdev/maps/3d/starts'){
        const input=request.postDataJSON();assert.equal(input.provider,'cesium-ion');
        starts++;return route.fulfill({json:{schemaVersion:2,provider:input.provider,requestId:input.requestId,
          accountId:'00000000-0000-4000-8000-000000000001',credentialVersion:1,label:'Synthetic ion account',root:fixture.tileset,
          endpoint:{url:'https://tile.googleapis.com/v1/3dtiles/root.json?key=synthetic-test-key',
            attributions:[{html:'Synthetic Google tile attribution',showOnScreen:true}]}}});
      }
      if(url.pathname==='/api/v2/rockdev/maps/3d/observations'){observations.push(request.postDataJSON());return route.fulfill({status:204});}
      if(url.pathname.endsWith('/inspect')){
        const body=request.postDataJSON();return route.fulfill({json:{layerId:'fixture-elevation',revision:'1',
          samples:body.coordinates.map(coordinate=>({coordinate,status:'COMPLETE',value:432.1}))}});
      }
      return route.continue();
    }
    external.push(url.origin+url.pathname);return route.abort();
  });
  const evaluate=expression=>page.evaluate(expression);
  const until=async(expression)=>{try{return await page.waitForFunction(expression,{},{timeout:60000});}
    catch(error){await page.waitForTimeout(100);console.log('synthetic browser failure',expression,failures,JSON.stringify(await page.evaluate(()=>({failures:window.cesiumFixture?.failures,
      diagnostics:window.cesiumFixture?.diagnostics,mode:window.cesiumFixture?.currentMode,
      events:window.cesiumFixture?.events,status:document.querySelector('.cesium-map-status')?.textContent,
      scene:window.cesiumFixture?.viewers.map(v=>({camera:v.camera.positionCartographic,pitch:v.camera.pitch,loop:v.useDefaultRenderLoop,
        center:window.cesiumFixture?.pick(v.canvas.clientWidth/2,v.canvas.clientHeight/2),start:window.cesiumFixture?.project(-9.1505,38.7495)})),
      viewers:window.cesiumFixture?.viewers.map(v=>({destroyed:v.isDestroyed(),widget:!!v._cesiumWidget,keys:Object.keys(v).slice(0,12)}))}))));throw error;}};
  await page.goto(base+'/test/browser-cesium.html?map=-9.15,38.75,16,0');
  await until('!!window.cesiumFixture?.change');
  assert.equal(await evaluate('cesiumFixture.viewers.length'),0,'2D must not initialize Cesium');
  assert.equal(starts,0,'2D must not reserve an admission');
  await evaluate("cesiumFixture.mode('CESIUM_3D')");
  if(process.env.CESIUM_BROWSER_DEBUG==='1'){
    await page.waitForTimeout(12000);
    console.log('scene diagnostics',await evaluate(`(()=>{const v=cesiumFixture.viewers[0],t=cesiumFixture.tilesets?.[0];return {
      failures:cesiumFixture.failures,diagnostics:cesiumFixture.diagnostics,loop:v?.useDefaultRenderLoop,canvas:[v?.canvas.clientWidth,v?.canvas.clientHeight],
      position:v?.camera.positionCartographic,tilesLoaded:t?.tilesLoaded,show:t?.show,selected:t?._selectedTiles?.length,
      stats:t?.statistics,root:t?.root?.boundingSphere
    };})()`));
    await page.screenshot({path:join(scratch,'scene.png')});console.log('scene screenshot',join(scratch,'scene.png'));
  }
  await until('cesiumFixture.viewers.length===1 && !cesiumFixture.loading');
  assert.equal(await page.locator('canvas.maplibregl-canvas').count(),0,'Inactive 2D renderer must release its canvas and GPU resources');
  assert.equal(await evaluate("cesiumFixture.viewers[0].canvas.getContext('webgl2').getContextAttributes().antialias"),false,'FXAA must not be combined with native canvas MSAA');
  assert.equal(await evaluate('cesiumFixture.suppressedRefinementReady'),true,'Readiness does not depend on completed refinement');
  assert.deepEqual(await evaluate('cesiumFixture.failures'),[],JSON.stringify(await evaluate('({diagnostics:cesiumFixture.diagnostics,tilesets:cesiumFixture.tilesets?.length})')));
  assert.equal(starts,1);
  assert.equal(await evaluate('crossOriginIsolated'),true,'Preserve Drawpile cross-origin isolation');
  assert.match(await page.locator('.cesium-widget-credits').innerText(),/Synthetic Google tile attribution/u);
  await until('cesiumFixture.tilesets[0].tilesLoaded');
  if(process.env.CESIUM_AREA_OVERLAYS_ONLY==='1'){
    const checks=await checkCesiumSearchAreas({evaluate,until,click:async(lng,lat)=>{
      const point=await evaluate(`cesiumFixture.project(${lng},${lat})`);assert(point);await page.mouse.click(point.x,point.y);
    }});
    assert.deepEqual(failures,[]);assert.deepEqual(external,[]);assert.deepEqual(failedAssets,[]);assert.equal(starts,1);
    console.log(JSON.stringify({passed:true,scope:'search-area-overlays',checks,externalRequests:0}));
  }else{
  if(!dense){
  const nativeFacade=await evaluate('cesiumFixture.facadePixel()');
  assert(nativeFacade&&nativeFacade[0]>nativeFacade[1]*2&&nativeFacade[2]>nativeFacade[1]*2,
    'The oblique vertical facade must show its native texture: '+nativeFacade);
  const heightWork=await evaluate('cesiumFixture.probeLabelHeightWork()');
  assert(heightWork.collision,'Height-query sharing must preserve native collision detection');
  assert(heightWork.maxMeshScansPerFrame<=12,'Clamped label glyphs must share surface queries: '+JSON.stringify(heightWork));
  console.log(JSON.stringify({nativeFacade,heightWork}));
  const collisionReads=await evaluate('cesiumFixture.probeCollisionBufferReads()');
  assert(collisionReads.exact&&collisionReads.queries===135,'Every distinct collision query must retain the exact mesh height');
  assert(collisionReads.reads<=4,'Camera navigation must not read mesh buffers back from the GPU per step: '+JSON.stringify(collisionReads));
  console.log(JSON.stringify({collisionReads}));
  assert.equal(roots,0,'The admitted root must stay in memory: no browser HTTP fetch or silent paid retry');
  await evaluate(`(()=>{for(let i=0;i<4;i++)cesiumFixture.tilesets[0].tileFailed.raiseEvent({message:'Request has failed. Status Code: 503'});})()`);
  await page.waitForTimeout(100);
  assert.equal(await evaluate('cesiumFixture.currentMode'),'CESIUM_3D','Optional refinement failures must not destroy a ready viewer');
  assert.equal(starts,1);
  await until('cesiumFixture.pick(cesiumFixture.viewers[0].canvas.clientWidth/2,cesiumFixture.viewers[0].canvas.clientHeight/2)');
  const position=await evaluate('cesiumFixture.pick(cesiumFixture.viewers[0].canvas.clientWidth/2,cesiumFixture.viewers[0].canvas.clientHeight/2)');
  assert.ok(Math.abs(position[0]+9.15)<.002&&Math.abs(position[1]-38.75)<.002&&Math.abs(position[2]-100)<3,'Depth picking must hit the synthetic surface');
  const click=async(lng,lat,button='left')=>{
    const point=await evaluate(`cesiumFixture.project(${lng},${lat})`);assert.ok(point,'Projected point must be visible');
    if(process.env.CESIUM_BROWSER_DEBUG==='1')console.log('click before',button,point,await evaluate(`(()=>{const v=cesiumFixture.viewers[0],r=v.canvas.getBoundingClientRect();return {rect:[r.left,r.top],pick:cesiumFixture.pick(${point.x}-r.left,${point.y}-r.top),camera:v.camera.positionCartographic}})()`));
    await page.mouse.click(point.x,point.y,{button});return point;
  };
  // Surface anchors and the billboard atlas finish after mesh readiness. Wait
  // for the actual native pick target, not an arbitrary startup sleep; a missing
  // marker still fails this check before exercising the real pointer click.
  await until("cesiumFixture.drill(-9.151,38.751).includes('place:'+cesiumFixture.place.placeId)");
  await click(-9.151,38.751);await until("cesiumFixture.events.some(e=>e.kind==='node')");
  await evaluate('cesiumFixture.change({markerPlacementEnabled:true});cesiumFixture.resetEvents()');
  await click(-9.15,38.75);await until("cesiumFixture.events.some(e=>e.kind==='draft')");
  assert.equal(await evaluate('cesiumFixture.currentMode'),'CESIUM_3D','Editing must stay in 3D');
  await evaluate('cesiumFixture.change({markerPlacementEnabled:false,coordinatePicking:true});cesiumFixture.resetEvents()');
  await click(-9.149,38.749);await until("cesiumFixture.events.some(e=>e.kind==='coordinate')");
  await evaluate('cesiumFixture.change({coordinatePicking:false,inspectCoordinate:true});cesiumFixture.resetEvents()');
  await click(-9.149,38.749);await until("cesiumFixture.events.some(e=>e.kind==='inspect')");
  await evaluate('cesiumFixture.change({inspectCoordinate:false});cesiumFixture.resetEvents()');
  await page.waitForTimeout(100);
  if(process.env.CESIUM_BROWSER_DEBUG==='1')await evaluate(`document.addEventListener('contextmenu',e=>console.log('context target',e.target.className,e.clientX,e.clientY),true)`);
  const contextPoint=await click(-9.149,38.749,'right');
  await page.waitForTimeout(200);
  if(process.env.CESIUM_BROWSER_DEBUG==='1')console.log('context diagnostics',await evaluate(`({events:cesiumFixture.events,status:document.querySelector('.cesium-map-status')?.textContent,target:document.elementFromPoint(${contextPoint.x},${contextPoint.y})?.outerHTML.slice(0,300),pick:cesiumFixture.pick(${contextPoint.x}-1,${contextPoint.y}-1),failures:cesiumFixture.failures})`));
  await until("cesiumFixture.events.some(e=>e.kind==='context')");
  // Numeric sampling must use the RockDev inspection API, not mesh height 100m.
  await evaluate("cesiumFixture.change({terrainTool:'ELEVATION',rasterLayers:[{...cesiumFixture.layer,id:'fixture-elevation',kind:'ELEVATION'}]});cesiumFixture.resetEvents()");
  await click(-9.149,38.749);await until("cesiumFixture.events.some(e=>e.kind==='measurement')");
  assert.equal(await evaluate("cesiumFixture.events.find(e=>e.kind==='measurement').data[0].elevationMetres"),432.1);
  await evaluate("cesiumFixture.change({terrainTool:'PROFILE'});cesiumFixture.resetEvents()");
  await click(-9.149,38.749);await click(-9.1485,38.7495);
  await until("cesiumFixture.events.some(e=>e.kind==='measurement')");
  assert.equal(await evaluate("cesiumFixture.events.find(e=>e.kind==='measurement').data[0].samples.length"),64);
  await evaluate("cesiumFixture.change({terrainTool:'NONE',rasterLayers:[cesiumFixture.layer],rasterStates:[]})");
  const nativeBaseline=await stableMapPixels(page);
  await evaluate("cesiumFixture.change({rasterStates:[{id:'fixture-raster',visible:true,opacity:1}]})");
  await until('cesiumFixture.tilesets[0].imageryLayers.length===1');
  // Read inside postRender, before the browser discards the drawing buffer.
  await evaluate(`cesiumFixture.pixel=()=>new Promise(resolve=>{
    const v=cesiumFixture.viewers[0],remove=v.scene.postRender.addEventListener(()=>{
      remove();const gl=v.canvas.getContext('webgl2'),pixel=new Uint8Array(4);
      gl.readPixels(Math.floor(v.canvas.width*.65),Math.floor(v.canvas.height*.45),1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel);resolve([...pixel]);
    });v.scene.requestRender();
  })`);
  await until("cesiumFixture.tilesets[0].tilesLoaded");
  let pixel;for(let pass=0;pass<40;pass++){pixel=await evaluate('cesiumFixture.pixel()');if(pixel[0]>pixel[1]*2&&pixel[0]>pixel[2]*2)break;await page.waitForTimeout(100);}
  assert.ok(pixel[0]>pixel[1]*2&&pixel[0]>pixel[2]*2,'Real tile rendering must show the red raster: '+pixel);
  await until('window.__rockdevCesiumDiagnostics().scene.raster.pending===0');
  assert(rasterRecoveryMs>=1900,'The failed tile must recover after its advertised cooldown');
  const recoveredRaster=await evaluate('window.__rockdevCesiumDiagnostics().scene.raster');
  assert.equal(recoveredRaster.cooldowns,1);assert.equal(recoveredRaster.failed,0);assert.equal(recoveredRaster.lastFailure,undefined);
  console.log(JSON.stringify({rasterCooldownRecovery:{delayMs:rasterRecoveryMs,...recoveredRaster}}));
  assert.ok(rasters>0);assert.equal(starts,1,'Raster changes must not consume a new map admission');
  await evaluate("cesiumFixture.change({rasterLayers:[{...cesiumFixture.layer,revision:'2',tiles:'/fixture/blue/{z}/{x}/{y}.png'}]})");
  for(let pass=0;pass<40;pass++){pixel=await evaluate('cesiumFixture.pixel()');if(pixel[2]>pixel[0]*2&&pixel[2]>pixel[1]*2)break;await page.waitForTimeout(100);}
  assert.ok(pixel[2]>pixel[0]*2&&pixel[2]>pixel[1]*2,'A new raster revision must replace pixels: '+pixel);
  const notRestored=nativeRestorationDifference(nativeBaseline,await stableMapPixels(page));
  assert.throws(()=>assertNativeRestoration(notRestored),'A visible raster must not pass native restoration');
  await evaluate('cesiumFixture.change({rasterStates:[]})');
  await until('cesiumFixture.tilesets[0].imageryLayers.length===0');
  let restoredFacade;
  for(let pass=0;pass<40;pass++){restoredFacade=await evaluate('cesiumFixture.facadePixel()');
    if(restoredFacade?.[0]>restoredFacade?.[1]*2&&restoredFacade?.[2]>restoredFacade?.[1]*2)break;await page.waitForTimeout(100);}
  assert(restoredFacade&&restoredFacade[0]>restoredFacade[1]*2&&restoredFacade[2]>restoredFacade[1]*2,
    'Disabling a raster must restore native facade textures: '+restoredFacade);
  const restoredNative=nativeRestorationDifference(nativeBaseline,await stableMapPixels(page));
  assertNativeRestoration(restoredNative);console.log(JSON.stringify({stableNativeRestoration:restoredNative}));
  await evaluate('cesiumFixture.editApproach();cesiumFixture.resetEvents()');
  const handle=page.getByRole('button',{name:'Approach vertex',exact:true});await handle.waitFor({state:'visible'});
  await handle.focus();await page.keyboard.press('ArrowRight');
  await until("cesiumFixture.events.some(e=>e.kind==='approach')");
  await page.keyboard.press('ArrowRight');
  await until("cesiumFixture.events.filter(e=>e.kind==='approach').length===2");
  assert.equal(await handle.evaluate(node=>document.activeElement===node),true,'Editing preserves keyboard focus');
  const handleBox=await handle.boundingBox(),destination=await evaluate('cesiumFixture.project(-9.1488,38.7506)');
  await page.mouse.move(handleBox.x+handleBox.width/2,handleBox.y+handleBox.height/2);await page.mouse.down();
  await page.mouse.move(destination.x,destination.y,{steps:8});await page.mouse.up();
  await until("cesiumFixture.events.filter(e=>e.kind==='approach').length===3");
  const dragged=await evaluate("cesiumFixture.events.filter(e=>e.kind==='approach').at(-1).data[2]");
  assert.ok(Math.abs(dragged[0]+9.1488)<.00005&&Math.abs(dragged[1]-38.7506)<.00005,'Approach drag resolves the visible surface');
  await evaluate('cesiumFixture.change({approachDraft:undefined,scanCoverage:cesiumFixture.coverage,showScanCoverage:true});cesiumFixture.resetEvents()');
  await until("cesiumFixture.entities().getById('coverage:fixture-cell:0')");
  assert.equal(await evaluate("cesiumFixture.entities().getById('coverage:fixture-cell:0').polygon.hierarchy.getValue().holes.length"),1);
  if(process.env.CESIUM_BROWSER_DEBUG==='1'){
    await page.waitForTimeout(2000);
    console.log('coverage diagnostics',await evaluate(`(()=>{const v=cesiumFixture.viewers[0],s=v.dataSources.getByName('RockDev workspace')[0];return {
      point:cesiumFixture.project(-9.1515,38.7505),picks:cesiumFixture.drill(-9.1515,38.7505),ground:s._groundPrimitives.length,
      groundState:JSON.stringify(s._groundPrimitives._collectionsArray.map(c=>c._primitives.map(p=>({type:p.constructor.name,ready:p.ready,show:p.show,min:p._minHeight,max:p._maxHeight,classification:p.classificationType,bounds:p._boundingVolumes2D?.length,innerReady:p._primitive?.ready,state:p._primitive?._state,deepState:p._primitive?._primitive?._state})))),
      ready:v.dataSourceDisplay.ready,entity:s.entities.getById('coverage:fixture-cell:0').polygon.material.getValue(),camera:v.camera.positionCartographic};})()`));
    await page.screenshot({path:join(scratch,'coverage.png')});console.log('coverage screenshot',join(scratch,'coverage.png'),'failed assets',failedAssets);
  }
  await until("cesiumFixture.drill(-9.1515,38.7505).some(id=>typeof id==='string'&&id.startsWith('coverage:'))");
  await click(-9.1515,38.7505);await until("cesiumFixture.events.some(e=>e.kind==='coverage')");
  await evaluate("cesiumFixture.change({showScanCoverage:false,showDetectorCandidates:true,detectorCandidates:Array.from({length:5000},(_,i)=>({candidateId:'candidate-'+i,candidateKind:'BOULDER',status:'UNREVIEWED',score:.9,modalities:[],location:{type:'Point',coordinates:[-9.1495+(i%10)*.000001,38.751]}}))});cesiumFixture.resetEvents()");
  await until("cesiumFixture.entities().values.some(e=>e.id.startsWith('candidate-group:'))");
  const clusterId=await evaluate("cesiumFixture.entities().values.find(e=>e.id.startsWith('candidate-group:')).id");
  await until("cesiumFixture.drill(-9.1495,38.751).some(id=>typeof id==='string'&&id.startsWith('candidate-group:'))");
  await click(-9.1495,38.751);await until("cesiumFixture.events.some(e=>e.kind==='cluster')");
  assert.equal(await evaluate("cesiumFixture.events.find(e=>e.kind==='cluster').data[0].ids.length"),5000);
  assert.ok(await page.locator('.cesium-edit-handle').count()<5,'Thousands of candidates must not become DOM markers');
  await evaluate("cesiumFixture.change({selectedDetectorCandidateId:'candidate-0'})");
  await until(`cesiumFixture.entities().getById(${JSON.stringify(clusterId)})?.billboard`);
  await checkCesiumSearchAreas({evaluate,until,click});
  await evaluate("cesiumFixture.change({showDetectorCandidates:false,selectedDetectorCandidateId:undefined,mapCatalog:{schemaVersion:4,catalogVersion:'fixture',sources:cesiumFixture.osmSources},overlaySourceIds:['portugal-trails'],poisEnabled:true});cesiumFixture.labels(true)");
  await until("cesiumFixture.osmEntities()?.values.some(e=>e.name==='Fixture viewpoint')");
  await until("cesiumFixture.osmEntities().values.some(e=>e.label?.text?.getValue()==='Fixture village')");
  assert.equal(await evaluate("cesiumFixture.viewers[0].dataSources.getByName('OpenStreetMap')[0].clustering.enabled"),true,'Native OSM labels must declutter');
  assert.match(await page.locator('.cesium-widget-credits').innerText(),/OpenStreetMap contributors/u);
  await evaluate("cesiumFixture.change({poiCategories:['FOOD'],overlaySourceIds:[]});cesiumFixture.labels(false)");
  await until('cesiumFixture.osmEntities().values.length===0');
  // Return to the center after the selected-candidate locate action.
  await evaluate('cesiumFixture.change({discoveryLocate:{coordinate:[-9.15,38.75],revision:1}})');
  await evaluate('cesiumFixture.change({rasterStates:[],selectingScanCells:true});cesiumFixture.resetEvents()');
  await until('!cesiumFixture.viewers[0].scene.screenSpaceCameraController.enableInputs && Math.abs(cesiumFixture.viewers[0].camera.pitch+Math.PI/2)<.001');
  await evaluate(`new Promise(resolve=>{const v=cesiumFixture.viewers[0],remove=v.scene.postRender.addEventListener(()=>{remove();resolve();});v.scene.requestRender();})`);
  await until('(()=>{const v=cesiumFixture.viewers[0],p=cesiumFixture.pick(v.canvas.clientWidth/2,v.canvas.clientHeight/2);return p&&Math.abs(p[0]+9.15)<.0001&&Math.abs(p[1]-38.75)<.0001;})()');
  const start=await evaluate('cesiumFixture.project(-9.1505,38.7495)'),end=await evaluate('cesiumFixture.project(-9.1495,38.7505)');
  assert.equal(await page.evaluate(p=>document.elementFromPoint(p.x,p.y)?.tagName,start),'CANVAS','Selection start must be on the visible map');
  if(process.env.CESIUM_BROWSER_DEBUG==='1')console.log('selection points',start,end,await evaluate(`(()=>{const v=cesiumFixture.viewers[0];return {camera:v.camera.positionCartographic,pitch:v.camera.pitch,rect:v.canvas.getBoundingClientRect().toJSON(),startTarget:document.elementFromPoint(${start.x},${start.y})?.className,endTarget:document.elementFromPoint(${end.x},${end.y})?.className}})()`));
  await page.keyboard.down('Shift');await page.mouse.move(start.x,start.y);await page.mouse.down();
  await page.mouse.move(end.x,end.y,{steps:8});await page.mouse.up();await page.keyboard.up('Shift');
  if(process.env.CESIUM_BROWSER_DEBUG==='1'){await page.waitForTimeout(2200);console.log('selection result',await evaluate(`({events:cesiumFixture.events,status:document.querySelector('.cesium-map-status')?.textContent,rectangle:document.querySelector('.priority-selection-rectangle')?.outerHTML})`));}
  await until("cesiumFixture.events.some(e=>e.kind==='selection'&&e.data[0].preview===false)");
  assert.equal(await evaluate("cesiumFixture.events.find(e=>e.kind==='selection'&&e.data[0].preview===false).data[0].operation"),'ADD');
  await evaluate('cesiumFixture.change({selectingScanCells:false});cesiumFixture.active(false)');
  await until('!cesiumFixture.viewers[0].useDefaultRenderLoop');
  await evaluate("cesiumFixture.active(true);cesiumFixture.mode('DGT_2D')");
  await until('!cesiumFixture.viewers[0].useDefaultRenderLoop');
  await page.locator('canvas.maplibregl-canvas').waitFor({state:'visible'});
  assert.equal(await page.locator('canvas.maplibregl-canvas').count(),1,'Returning to 2D recreates exactly one renderer');
  await evaluate("cesiumFixture.mode('CESIUM_3D')");
  await until('cesiumFixture.viewers[0].useDefaultRenderLoop');
  await until("document.querySelectorAll('canvas.maplibregl-canvas').length===0");
  assert.equal(starts,1);assert.equal(await evaluate('cesiumFixture.viewers.length'),1,'View toggles reuse the admitted viewer');
  assert.ok(await evaluate('!!cesiumFixture.draft'),'Draft survives 2D/3D handoff');
  await page.setViewportSize({width:390,height:800});
  await until('cesiumFixture.viewers[0].canvas.clientWidth<400');
  await evaluate('cesiumFixture.resetEvents()');
  const mobilePoint=await evaluate('cesiumFixture.project(-9.1503,38.7503)');
  if(browserName==='chromium'){
    const cdp=await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:mobilePoint.x,y:mobilePoint.y}]});
    await page.waitForTimeout(750);
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    await cdp.detach();
  }else{
    const canvas=page.getByLabel('Cesium 3D map canvas'),pointer={pointerId:1,pointerType:'touch',isPrimary:true,clientX:mobilePoint.x,clientY:mobilePoint.y};
    await canvas.dispatchEvent('pointerdown',pointer);await page.waitForTimeout(750);await canvas.dispatchEvent('pointerup',pointer);
  }
  await until("cesiumFixture.events.some(e=>e.kind==='context')");
  await evaluate('cesiumFixture.change({selectingScanCells:false,coordinatePicking:false,markerPlacementEnabled:false,inspectCoordinate:false})');
  const panning=await measureMapPan(page);console.log(JSON.stringify({panning}));
  const rotation=await measureMapRotation(page);console.log(JSON.stringify({rotation}));
  // The isolated Chromium fixture deliberately uses software WebGL. The live
  // hardware suite has the stricter 33.3/66.7/250 ms acceptance budgets.
  for(const result of [panning,rotation])assertNavigationBudget(result,process.env.ROCKDEV_TEST_GPU==='hardware'?{}:{median:200,p95:350,longest:1000,inputP95:1000});
  }else{
    assert(fixture.triangles>=170000);
    const height=await evaluate('cesiumFixture.pick(550,400)?.[2]');
    assert(height>1900&&height<2100,'High-ground startup must reach the elevated mesh');
    // Exercise first navigation before the exact-height/ray comparisons warm
    // CPU readback/index caches. The later dense-overlay checks cover warm use.
    const restoreColdView=await preserveMapView(page);
    const finishProfile=process.env.CESIUM_FIREFOX_PROFILE==='1'?await startFirefoxCpuProfile(firefoxPort):undefined;
    let coldPan,coldRotation;
    try{coldPan=await measureMapPan(page);coldRotation=await measureMapRotation(page);}
    finally{if(finishProfile)console.log(JSON.stringify({firefoxCpuProfile:await finishProfile()}));}
    for(const metrics of [coldPan,coldRotation])assertNavigationBudget(metrics,
      process.env.ROCKDEV_TEST_GPU==='hardware'?{}:{median:200,p95:350,longest:1000,inputP95:1000});
    console.log(JSON.stringify({coldNavigation:{pan:coldPan,rotation:coldRotation},diagnosticOnly:true}));
    {
      await evaluate('cesiumFixture.uiChurn(true)');await until('cesiumFixture.uiChurnStats?.responses>=2');
      const before=await evaluate('cesiumFixture.uiChurnStats.responses');
      let pan,rotation;
      try{pan=await measureMapPan(page);rotation=await measureMapRotation(page);}
      finally{await evaluate('cesiumFixture.uiChurn(false)');}
      const stats=await evaluate('cesiumFixture.uiChurnStats');
      assert(stats.responses-before>=8,'Background map responses must keep progressing during navigation');
      console.log(JSON.stringify({backgroundMapData:{pan,rotation,stats,responsesDuringNavigation:stats.responses-before},diagnosticOnly:true}));
      for(const result of [pan,rotation])assertNavigationBudget(result,
        process.env.ROCKDEV_TEST_GPU==='hardware'?{}:{median:200,p95:350,longest:1000,inputP95:1000});
    }
    await restoreColdView();
    await stableMapPixels(page);
    const exact=await evaluate('cesiumFixture.compareCollisionHeights()');
    assert(exact.exact&&exact.hits>0&&exact.compared===40,'Spatial filtering must preserve native collision heights: '+JSON.stringify(exact));
    console.log(JSON.stringify({nativeCollisionComparison:exact}));
    const cameraRays=await evaluate('cesiumFixture.compareCameraRays()');
    assert(cameraRays.exact&&cameraRays.compared===40&&cameraRays.hits>=20&&cameraRays.meshDepthReads===0,
      'Camera navigation must preserve exact mesh rays without depth readbacks and exact native no-hit fallback: '+JSON.stringify(cameraRays));
    console.log(JSON.stringify({nativeCameraRayComparison:cameraRays}));
    await evaluate(`(()=>{const t=cesiumFixture.tilesets[0];cesiumFixture.unloaded=0;
      t.tileUnload.addEventListener(()=>cesiumFixture.unloaded++);t.cacheBytes=1024*1024;})()`);
    for(const [revision,lng] of [[1,-9.136],[2,-9.164],[3,-9.15]]){
      await evaluate(`cesiumFixture.change({discoveryLocate:{coordinate:[${lng},38.75],revision:${revision}}})`);
      await until('cesiumFixture.tilesets[0].tilesLoaded');await page.waitForTimeout(500);
    }
    await until('cesiumFixture.unloaded>0');
    // Exercise vector decoding and 1,800 native labels/POIs together with the
    // city mesh. A dense mesh with a handful of labels missed this regression.
    await evaluate("cesiumFixture.osmDensity=900;cesiumFixture.change({mapCatalog:{schemaVersion:4,catalogVersion:'dense-osm',sources:cesiumFixture.osmSources},overlaySourceIds:['portugal-trails'],poisEnabled:true});cesiumFixture.labels(true)");
    await until('cesiumFixture.osmEntities().values.length>=1799');
    await until('cesiumFixture.osmEntities().values.filter(e=>e.position?.getValue(cesiumFixture.viewers[0].clock.currentTime)).length>=1750');
    await evaluate('cesiumFixture.retainedOsm=new Map(cesiumFixture.osmEntities().values.map(e=>[e.id,e]))');
    if(process.env.CESIUM_PROFILE_NAV==='1'){
      await installNavigationProfile(page);
      if(process.env.CESIUM_HALF_RESOLUTION==='1')await page.evaluate(()=>window.__navigationProfile.halfResolution(true));
    }
    for(const pitch of [45,15]){
      await evaluate(`cesiumFixture.setPitch(${pitch})`);
      await until('window.__rockdevCesiumDiagnostics().scene.resolutionScale===1');
      // A held button must neither move the camera nor count as a frame stall.
      const pan=await measureMapPan(page,{buttonDwellMs:500}),rotation=await measureMapRotation(page,{buttonDwellMs:500});
      if(process.env.CESIUM_PROFILE_NAV==='1'){
        console.log(JSON.stringify({fixtureProfile:pitch,timings:await page.evaluate(()=>window.__navigationProfile.snapshot())}));
        await page.evaluate(()=>window.__navigationProfile.reset());
      }
      for(const metrics of [pan,rotation])assertNavigationBudget(metrics,process.env.ROCKDEV_TEST_GPU==='hardware'?{}:{median:200,p95:350,longest:1000,inputP95:1000});
      assert.equal(await evaluate('cesiumFixture.currentMode'),'CESIUM_3D');
    }
    const stable=await evaluate('(()=>{const current=cesiumFixture.osmEntities().values;return {entities:current.length,retained:current.filter(e=>cesiumFixture.retainedOsm.get(e.id)===e).length};})()');
    assert(stable.retained>=1000,'Viewport refresh must retain unchanged native entities: '+JSON.stringify(stable));
    console.log(JSON.stringify({denseOsmOverlay:stable,diagnosticOnly:true}));
    console.log(JSON.stringify({denseCity:true,diagnosticOnly:true,triangles:fixture.triangles,
      unloaded:await evaluate('cesiumFixture.unloaded'),runtime:await evaluate('window.__rockdevCesiumDiagnostics()')}));
    if(process.env.ROCKDEV_TEST_GPU==='hardware'||process.env.CESIUM_INPUT_SENSITIVITY==='1'){
      await page.evaluate(()=>{window.__navigationStall=setInterval(()=>{
        const until=performance.now()+180;while(performance.now()<until){}
      },300);});
      let stalled;
      try{stalled=await measureMapPan(page);}finally{await page.evaluate(()=>clearInterval(window.__navigationStall));}
      assert.throws(()=>assertNavigationBudget(stalled),/Navigation (?:frame|input response|native dispatch response) budget exceeded/u,
        'The native driver must detect deliberate main-thread stalls');
      console.log(JSON.stringify({inputStallDetected:true,diagnosticOnly:true,metrics:stalled}));
    }
  }
  assert.deepEqual(external,[],'No default imagery, geocoder, ion token, or unrelated network request');
  assert.deepEqual(failedAssets,[],'All Cesium workers and assets must load under cross-origin isolation');
  assert.deepEqual(failures,[]);
  assert.equal(observations.filter(o=>o.result==='VALID').length,1);
  console.log(JSON.stringify({passed:true,diagnosticOnly:true,dense,browser:browserName,engine:'Cesium 1.146',starts,rasters,checks:dense?
    ['owned multi-tile city','two refinement levels','high-ground startup','real tile unloading','1800 OSM entities and retained identity','45 and 15 degree navigation','prefetched root without browser HTTP or readmission']:[
    'lazy 3D admission','real GLB rendering','native oblique facade texture and restoration','bounded glyph surface queries with collisions retained','bounded exact collision GPU readbacks','attribution','depth-backed picking','place selection','marker drafting',
    'coordinate editing','inspection','context menu','retained numeric elevation/profile','real raster draping/revision',
    'approach drag and repeated keyboard edits','coverage holes and selection','5000 GPU candidates and stable clusters','clustered search-area polygons, holes and native selection',
    'OSM trails, labels, categories and attribution','scan rectangle + modifiers','hidden suspension','camera/draft handoff',
    'mobile long press','sustained real-pointer panning and rotation without GPU hover picks','no external services','cross-origin isolation']}));
  }
}finally{await browser?.close();await server?.close();await rm(scratch,{recursive:true,force:true});}
