// Real, read-only browser acceptance. Credentials never leave the private mount.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium,firefox} from 'playwright-core';
import {measureMapPan,measureMapRotation,inspectMapScene,setMapPitch,preserveMapView} from './tests/browser-map-pan.mjs';
import {browserLaunchOptions,inspectBrowserRendering,requireHardwareAcceptance} from './tests/browser-rendering-profile.mjs';
import {unusedLoopbackPort} from './tests/firefox-graphics-probe.mjs';
import {mapPixels,pixelDifference,stableMapPixels,nativeRestorationDifference,assertNativeRestoration} from './tests/browser-map-pixels.mjs';
import {summarizeCpuProfile} from './tests/browser-cpu-profile.mjs';
import {installNavigationProfile} from './tests/browser-navigation-profile.mjs';
import {livePerformancePolicy,navigationPerformanceFinding} from './lib/live-performance-policy.mjs';
import {registerFirefoxPointer} from './tests/firefox-pointer-actions.mjs';
import {startFirefoxCpuProfile} from './tests/firefox-cpu-profile.mjs';
import {machineCredential,loginMachine,verifyLiveBuild,authorizeLiveCase,validateLiveStart,remainingStartupMs} from './tests/live-map-development-session.mjs';
import {nativeMapSnapshot} from './tests/map-retention-browser-checks.mjs';
import {openMapControlSection,savedNormalUnderlays} from './tests/live-map-controls.mjs';

process.umask(0o077);
const runnerCommit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(execFileSync('git',['status','--porcelain'],{encoding:'utf8'}).trim(),'',
  'Live browser evidence requires a frozen, clean test-runner commit');
const args={};
assert.equal((process.argv.length-2)%2,0);
for(let i=2;i<process.argv.length;i+=2){
  const key=process.argv[i].replace(/^--/u,'');
  assert(['credentials','output','browser','role','mobile','performance','camera','suite'].includes(key)&&!args[key]);args[key]=process.argv[i+1];
}
assert(['chromium','firefox'].includes(args.browser));
assert(['viewer','contributor_a','contributor_b','admin'].includes(args.role));
assert(args.mobile===undefined||['true','false'].includes(args.mobile));
assert(args.suite===undefined||['full','startup','dgt-transport'].includes(args.suite));
assert(args.performance===undefined||['baseline','regression','profile','profile-core','profile-height','profile-render','profile-navigation','profile-firefox'].includes(args.performance));
for(const key of ['credentials','output'])assert(args[key]&&args[key]===resolve(args[key]));
const origin='https://rockdev.topomare.de',mobile=args.mobile==='true';
const requestedCamera=(args.camera??'-9.1427,38.7369,17,0').split(',').map(Number);
assert(requestedCamera.length===4&&requestedCamera.every(Number.isFinite)&&Math.abs(requestedCamera[0])<=180&&Math.abs(requestedCamera[1])<=85&&
  requestedCamera[2]>=12&&requestedCamera[2]<=21&&Math.abs(requestedCamera[3])<=360,'Expected longitude,latitude,zoom,bearing');
let credential=await machineCredential(args.credentials,args.role);
await mkdir(args.output,{mode:0o700});
const engine={chromium,firefox}[args.browser];
let browser,context,page,renderingProfile,runtimeDiagnostics,development,sourceProof,stage='launch',authenticated=false,failed=false;
const software=process.env.ROCKDEV_TEST_GPU==='software',headed=process.env.ROCKDEV_BROWSER_HEADED!=='0';
process.once('SIGTERM',()=>{stage+='-timeout';void browser?.close();});
const checks=[],errors=[],blockedWrites=[],mapRuntimeRequests=[],tileResults=[],assetFailures=[];
const performancePolicy=livePerformancePolicy();
const record=(name,detail)=>{checks.push({name,passed:true,detail});console.log(JSON.stringify({check:name,passed:true,role:args.role}));};
const recordNavigation=(name,metrics)=>{
  try{
    if(args.performance!=='baseline'&&process.env.ROCKDEV_TEST_GPU!=='software')metrics.performanceFinding=navigationPerformanceFinding(metrics,performancePolicy);
    record(name,metrics);
  }catch(error){
    // Keep the failed gate and a failing exit status, while still testing the
    // independent edit/layout/raster regressions in this admitted live session.
    failed=true;checks.push({name,passed:false,error:error.name,detail:metrics});
    console.log(JSON.stringify({check:name,passed:false,detail:metrics}));
  }
};
const checkCredits=async()=>{
  const layout=await page.evaluate(()=>{
    const credits=document.querySelector('.cesium-map-credits').getBoundingClientRect();
    const footer=document.querySelector('.map-unified-attribution').getBoundingClientRect();
    const legend=document.querySelector('.rockdev-map-legend').getBoundingClientRect();
    return {visible:credits.width>0&&credits.height>0,oneFooter:document.querySelectorAll('.cesium-widget-credits').length===1,
      clear:legend.bottom+4<=footer.top,withinViewport:footer.bottom<=innerHeight+1&&footer.top>=0,
      height:footer.height,fontSize:getComputedStyle(document.querySelector('.cesium-credit-textContainer')).fontSize};
  });
  assert(layout.visible&&layout.oneFooter&&layout.clear&&layout.withinViewport,JSON.stringify(layout));
  assert(Number.parseFloat(layout.fontSize)>=11&&Number.parseFloat(layout.fontSize)<=12,
    'Required credits must remain readable and compact: '+JSON.stringify(layout));
  assert(layout.height<=(mobile?96:48),'Credit footer must not take over the map: '+JSON.stringify(layout));
  return layout;
};
try{
  const firefoxPort=args.browser==='firefox'?await unusedLoopbackPort():undefined;
  browser=await engine.launch(browserLaunchOptions(args.browser,{software,headed,firefoxPort}));
  stage='browser-rendering-qualification';renderingProfile=await inspectBrowserRendering(browser,args.browser,{software,headed,firefoxPort});
  if(!software)requireHardwareAcceptance(renderingProfile);
  record(stage,renderingProfile);
  context=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:1000},
    locale:'en-US',...(mobile?{hasTouch:true,...(args.browser==='chromium'?{isMobile:true}:{})}:{})});
  await context.addInitScript(()=>{
    if(location.hostname!=='rockdev.topomare.de')return;
    localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,language:'en',theme:'dark'}));
    localStorage.setItem('rockdev-language-v1','en');
  });
  page=await context.newPage();
  registerFirefoxPointer(page,firefoxPort);
  page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(45000);
  page.on('response',response=>{const u=new URL(response.url());if(u.hostname==='tile.googleapis.com')tileResults.push({status:response.status(),kind:u.pathname.endsWith('.json')?'metadata':'tile'});});
  page.on('requestfailed',request=>{const u=new URL(request.url());if(u.pathname.startsWith('/cesium/')||u.hostname==='tile.googleapis.com'){
    const raw=request.failure()?.errorText??'';
    const reason=/abort|cancel/iu.test(raw)?'cancelled':/timeout/iu.test(raw)?'timeout':/connection|network|internet/iu.test(raw)?'network':'other';
    assetFailures.push({origin:u.origin,kind:u.pathname.startsWith('/cesium/')?'engine':u.pathname.endsWith('/root.json')?'root':u.pathname.endsWith('.json')?'metadata':'tile',reason,stage});
  }});
  page.on('pageerror',error=>{if(authenticated)errors.push({name:error.name,
    message:error.message.replace(/https?:\/\/[^\s)"']+/gu,'[URL]').replace(/\beyJ[\w.-]+/gu,'[private]').slice(0,400)});});
  stage='machine-login';await loginMachine(page,credential);
  authenticated=true;credential=undefined;record('fresh-machine-login',{role:args.role});
  stage='frozen-live-build';sourceProof=await verifyLiveBuild(context,{entry:process.env.ROCKDEV_ACCEPTANCE_ENTRY,sha256:process.env.ROCKDEV_ACCEPTANCE_SHA256});record(stage,sourceProof);
  if(args.suite!=='dgt-transport'){
    stage='audited-development-grant';development=await authorizeLiveCase({browser,context,page,credentials:args.credentials,
      role:args.role,provider:'cesium-ion',caseName:args.browser+' '+(mobile?'mobile':'desktop')+' '+requestedCamera.join(',')});
    record(stage,development.proof);
  }
  // No fixture writes, proposals, scanning changes, or saved human sessions.
  // Starting a real 3D renderer must retain the application's usage accounting.
  await context.route('**/api/**',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin===origin&&!['GET','HEAD','OPTIONS'].includes(request.method())){
      if(request.method()==='POST'&&['/api/v2/rockdev/maps/3d/starts',
        '/api/v2/rockdev/maps/3d/observations','/api/v5/rockdev/geology/context'].includes(url.pathname)){
        let admission;
        if(url.pathname.endsWith('/starts'))try{
          admission=validateLiveStart(request.postDataJSON(),{provider:'cesium-ion',binding:development.binding,
            previousStarts:mapRuntimeRequests.filter(r=>r.path.endsWith('/starts')).length});
        }catch{blockedWrites.push({method:request.method(),path:url.pathname});return route.abort('blockedbyclient');}
        mapRuntimeRequests.push({method:request.method(),path:url.pathname,...admission});return route.continue();
      }
      blockedWrites.push({method:request.method(),path:url.pathname});return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  stage='saved-map-camera';await page.goto(origin+'/?view=map&map='+requestedCamera.join(','),{waitUntil:'domcontentloaded'});
  await page.locator('.site-map .maplibregl-canvas').waitFor({state:'visible',timeout:45000});
  await page.locator('.rockdev-map-legend > summary').waitFor({state:'visible',timeout:45000});
  await page.waitForTimeout(1800);
  const camera=()=>new URL(page.url()).searchParams.get('map')?.split(',').map(Number);
  const before=camera();assert(before&&Math.abs(before[2]-requestedCamera[2])<0.02);record('saved-map-camera',{camera:before});
  const twoDPreferences=await savedNormalUnderlays(page);
  stage='public-progress-and-role-boundary';
  const status=await page.evaluate(async()=>{
    const progress=await fetch('/api/v5/rockdev/detector/progress',{credentials:'same-origin',cache:'no-store'});
    const data=await progress.json().catch(()=>undefined);
    const feedback=await fetch('/api/v5/rockdev/detector/feedback',{credentials:'same-origin',cache:'no-store'});
    const accounts=await fetch('/platform-api/v1/applications/rockdev/provider-accounts/cesium-ion',{credentials:'same-origin',cache:'no-store'});
    return {progress:progress.status,scans:data?.scans,feedback:feedback.status,accounts:accounts.status};
  });
  console.log(JSON.stringify({boundaryStatus:status}));
  assert.equal(status.progress,200);assert.equal(status.feedback,args.role==='admin'?200:403);
  assert.equal(status.accounts,args.role==='admin'?200:403);
  record('public-progress-and-role-boundary',status);
  await page.screenshot({path:join(args.output,'map-2d.png')});
  if(args.suite==='dgt-transport'){
    stage='dgt-transport-preflight';
    const results=await page.evaluate(async camera=>{
      const catalog=await fetch('/api/v4/rockdev/map-catalog').then(r=>r.json()),source=catalog.sources.find(s=>s.sourceId==='ortofotos');
      if(source?.kind!=='XYZ_RASTER')throw Error('Expected the current published XYZ delivery');
      const results=[];
      for(const z of [16,17,18,19]){
        const x=Math.floor((camera[0]+180)/360*2**z),y=Math.floor((1-Math.asinh(Math.tan(camera[1]*Math.PI/180))/Math.PI)/2*2**z);
        const url=new URL(source.urlTemplate.replaceAll('{z}',String(z)).replaceAll('{x}',String(x)).replaceAll('{y}',String(y))),start=performance.now();
        if(url.origin!==location.origin)throw Error('Unexpected map delivery origin');
        const response=await fetch(url,{cache:'no-store',signal:AbortSignal.timeout(20000)}),record={z,status:response.status,
          mime:response.headers.get('content-type'),delivery:response.headers.get('x-rockdev-imagery')};
        if(response.ok){const bitmap=await createImageBitmap(await response.blob()),canvas=document.createElement('canvas');canvas.width=canvas.height=256;
          const context=canvas.getContext('2d');context.drawImage(bitmap,0,0);bitmap.close();const data=context.getImageData(0,0,256,256).data;
          record.opaquePixels=0;for(let i=3;i<data.length;i+=4)if(data[i]>0)record.opaquePixels++;}
        record.elapsedMs=performance.now()-start;results.push(record);
      }return {sourceVersion:source.sourceVersion,kind:source.kind,results};
    },requestedCamera);
    record(stage,results);assert(results.results.every(result=>result.status===200&&result.opaquePixels>0));
  }else{
  stage='cesium-3d-and-return';
  const summary=page.locator('.rockdev-map-legend > summary');
  if(!await summary.evaluate(el=>el.parentElement.open))await summary.click();
  await page.getByRole('combobox',{name:'Development renderer',exact:true}).waitFor();
  const toggle=page.locator('.rockdev-map-legend [role="switch"][aria-label="Enable 3D view"]');
  assert(await toggle.isEnabled());const startupStartedAt=Date.now();await toggle.click();
  await page.getByLabel('Cesium 3D map canvas',{exact:true}).waitFor({state:'visible',timeout:60000});
  record('cesium-canvas-visible');
  record('actual-browser-renderer',await page.locator('.cesium-map-host canvas').evaluate(canvas=>{
    const gl=canvas.getContext('webgl2'),debug=gl?.getExtension('WEBGL_debug_renderer_info');
    return {renderer:debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):gl?.getParameter(gl.RENDERER)};
  }));
  stage='fresh-startup-deadline';
  await page.waitForFunction(()=>{
    const state=window.__rockdevCesiumDiagnostics?.();
    return state?.phase==='ready'&&state.scene?.selectedTiles>0&&state.scene?.textureBytes>0;
  },undefined,{timeout:remainingStartupMs(startupStartedAt)});
  await page.waitForFunction(()=>document.querySelector('.cesium-widget-credits')?.textContent.includes('Google'),undefined,{timeout:remainingStartupMs(startupStartedAt)});
  assert.equal(await page.evaluate(()=>crossOriginIsolated),true);
  await page.waitForTimeout(2500);
  assert.equal(await toggle.isChecked(),true,'3D must not silently fall back');
  assert.equal(await page.getByLabel('Cesium 3D map canvas',{exact:true}).isVisible(),true);
  assert.equal(await page.locator('.cesium-widget-credits').isVisible(),true);
  if(args.performance!=='baseline'){
    record('compact-credits-clear-of-expanded-controls',await checkCredits());
  }
  assert(tileResults.some(r=>r.kind==='tile'&&r.status===200),'Real Google mesh requests must succeed');
  record('live-google-stream-ready');
  const visibleRenderers=await page.locator('[data-map-renderer]').evaluateAll(elements=>elements.filter(e=>!e.hidden&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0).map(e=>e.dataset.mapRenderer));
  assert.deepEqual(visibleRenderers,['cesium-ion'],'Only the selected renderer may be visible');
  assert.equal(await page.locator('.cesium-map-host canvas').evaluate(canvas=>canvas.getContext('webgl2').getContextAttributes().antialias),false);
  record('single-active-map-renderer',{visibleRenderers,retainedPaidMapsAllowed:true});
  const startup=await page.evaluate(()=>window.__rockdevCesiumDiagnostics?.());
  assert(startup&&['ready','degraded'].includes(startup.phase),'Startup must reach a real validated mesh frame');
  const ready=startup.events.find(event=>event.phase==='ready');
  assert(ready&&ready.atMs<=45000,'The complete startup, not just the final phase, has a 45 second deadline');
  record('fresh-startup-deadline',{readyMs:ready.atMs,events:startup.events});
  if(!args.performance||args.performance==='regression'){
    const scene=await inspectMapScene(page);
    assert.equal(scene.imageryLayers,0,'3D defaults must preserve native Google textures, not inherit opaque 2D orthophotos');
    assert(scene.textureBytes>0&&scene.selectedTiles>0&&scene.pitch> -1.5&&scene.pitch< -.2,'Real textured tiles must render at an oblique angle');
    const logos=await page.locator('.cesium-widget-credits img').evaluateAll(images=>images.map(img=>({loaded:img.complete&&img.naturalWidth>0,alt:img.alt})));
    assert(logos.every(logo=>logo.loaded),'Attribution must not contain broken logo images');
    assert.match(await page.locator('.cesium-widget-credits').innerText(),/Google Maps/u);
    record('native-photorealistic-oblique-textures-and-readable-logos',{...scene,logos});
  }
  await page.screenshot({path:join(args.output,'map-3d.png'),timeout:20000});
  if(args.suite!=='startup'){
  stage='sustained-real-pointer-panning';
  if(args.performance?.startsWith('profile')){
    if(args.performance==='profile-firefox'){
      assert.equal(args.browser,'firefox');
      if(await summary.evaluate(el=>el.parentElement.open))await summary.click();
      await installNavigationProfile(page);
      const restoreView=await preserveMapView(page);
      try{
        for(const pitch of [45,15])for(let repeat=1;repeat<=2;repeat++){
          await restoreView();await setMapPitch(page,pitch);
          for(const [gesture,measure] of [['pan',measureMapPan],['rotation',measureMapRotation]]){
            await page.evaluate(()=>window.__navigationProfile.reset());
            const finish=await startFirefoxCpuProfile(firefoxPort);let navigation,sampling,timings;
            try{navigation=await measure(page);}finally{
              timings=await page.evaluate(()=>window.__navigationProfile.snapshot());
              sampling=await finish(timings.longFrames.map(({startEpochMs,endEpochMs})=>({startEpochMs,endEpochMs})));
            }
            record(`diagnostic-firefox-cpu-${pitch}-${gesture}-${repeat}`,{diagnosticOnly:true,navigation,timings,sampling});
            console.log(JSON.stringify({firefoxCpuProfile:{pitch,gesture,repeat,navigation,timings,sampling}}));
          }
        }
      }finally{await page.evaluate(()=>window.__navigationProfile.finish());}
      throw Error('Diagnostic Firefox CPU profile complete; not an acceptance run');
    }
    if(args.performance==='profile-navigation'){
      if(await summary.evaluate(el=>el.parentElement.open))await summary.click();
      await installNavigationProfile(page);
      const restoreView=await preserveMapView(page);
      try{
        const streamingDiagnostic=process.env.CESIUM_STREAMING_DIAGNOSTIC==='1';
        for(const variant of (streamingDiagnostic?['normal','continuous','deferred-processing','continuous-deferred','lean-motion']:
          process.env.CESIUM_QUALITY_DIAGNOSTIC==='1'?['normal','continuous','reduced-motion','coarse-motion']:['normal','no-osm'])){
          if(variant==='no-osm'){
            if(!await summary.evaluate(el=>el.parentElement.open))await summary.click();
            await openMapControlSection(page,'overlays');
            for(const name of ['Show OSM labels','Show OSM roads','Show OSM points of interest','Show OSM trails']){
              const control=page.locator(`.rockdev-map-legend [role="switch"][aria-label="${name}"]`);
              if(await control.isEnabled()&&await control.getAttribute('aria-checked')==='true')await control.click();
            }
            await summary.click();await page.waitForTimeout(1500);
          }
          await page.evaluate(variant=>{
            window.__navigationProfile.continuous(variant==='continuous'||variant==='continuous-deferred');
            window.__navigationProfile.deferProcessing(variant==='deferred-processing'||variant==='continuous-deferred');
            window.__navigationProfile.overlays(variant!=='no-overlays');
            window.__navigationProfile.halfResolution(variant==='half-resolution');
            window.__navigationProfile.motionQuality(variant==='reduced-motion'?{scale:.4,error:64}:variant==='coarse-motion'?{scale:.35,error:96}:
              variant==='lean-motion'?{scale:.3,error:160}:undefined);
          },variant);
          for(const pitch of [45,15])for(let repeat=1;repeat<=(streamingDiagnostic?2:1);repeat++){
            await restoreView();await setMapPitch(page,pitch);
            for(const [gesture,measure] of [['pan',measureMapPan],['rotation',measureMapRotation]]){
              await page.evaluate(()=>window.__navigationProfile.reset());
              const cpu=args.browser==='chromium'&&variant==='normal'?await context.newCDPSession(page):undefined;
              if(cpu){await cpu.send('Profiler.enable');await cpu.send('Profiler.start');}
              const navigation=await measure(page),timings=await page.evaluate(()=>window.__navigationProfile.snapshot());
              let sampling;if(cpu){const {profile}=await cpu.send('Profiler.stop');sampling=summarizeCpuProfile(profile);await cpu.detach();}
              record(`diagnostic-${variant}-${pitch}-${gesture}-${repeat}`,{diagnosticOnly:true,navigation,timings,sampling});
              console.log(JSON.stringify({diagnostic:variant,pitch,gesture,repeat,navigation,timings,sampling}));
            }
          }
        }
      }finally{await page.evaluate(()=>window.__navigationProfile.finish());}
      throw Error('Diagnostic navigation profile complete; not an acceptance run');
    }
    if(args.performance==='profile-render'){
      const settings=await page.evaluate(()=>{
        const host=document.querySelector('.cesium-map-host'),canvas=host.querySelector('canvas');
        let fiber=host[Object.keys(host).find(k=>k.startsWith('__reactFiber'))];
        for(;fiber;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
          const v=h.memoizedState?.current;if(v?.scene?.canvas===canvas&&typeof v.isDestroyed==='function'){
            const before={msaa:v.scene.msaaSamples,scale:v.resolutionScale,fxaa:v.scene.postProcessStages.fxaa.enabled};
            v.scene.msaaSamples=1;v.scene.postProcessStages.fxaa.enabled=true;v.scene.requestRender();
            window.__renderProfileViewer=v;
            return before;
          }
        }throw Error('Viewer unavailable');
      });
      await page.waitForTimeout(1500);await summary.click();
      record('profile-single-sample-with-fxaa',{settings,pan:await measureMapPan(page),rotation:await measureMapRotation(page)});
      await page.evaluate(()=>{window.__renderProfileViewer.resolutionScale=.75;window.__renderProfileViewer.scene.requestRender();});
      await page.waitForTimeout(500);
      record('profile-three-quarter-resolution',{pan:await measureMapPan(page),rotation:await measureMapRotation(page)});
      throw new Error('Diagnostic rendering profile complete; not an acceptance run');
    }
    if(args.performance==='profile-height'){
      const {transform}=await import('esbuild');
      const code=await transform(await readFile(new URL('../apps/rockdev-web/src/cesium-frame-heights.ts',import.meta.url),'utf8'),
        {loader:'ts',format:'iife',globalName:'__heightFix'});
      await page.evaluate(code.code);
      const installed=await page.evaluate(()=>{
        const host=document.querySelector('.cesium-map-host'),canvas=host.querySelector('canvas');
        let fiber=host[Object.keys(host).find(k=>k.startsWith('__reactFiber'))];
        for(;fiber;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
          const v=h.memoizedState?.current;if(v?.scene?.canvas===canvas&&typeof v.isDestroyed==='function'){
            for(let i=0;i<v.scene.primitives.length;i++){const p=v.scene.primitives.get(i);if(p.statistics){
              window.__restoreHeightFix=__heightFix.shareCesiumFrameHeights(p,v.scene);return true;
            }}
          }
        }return false;
      });assert(installed);
      await openMapControlSection(page,'underlays');
      const raster=page.locator('.rockdev-map-legend [role="switch"][aria-label="Show Orthophotos"]');
      if(await raster.getAttribute('aria-checked')==='true')await raster.click();
      await page.waitForTimeout(1500);await summary.click();
      record('profile-frame-height-sharing-pan',await measureMapPan(page));
      record('profile-frame-height-sharing-rotation',await measureMapRotation(page));
      await page.screenshot({path:join(args.output,'profile-native-textures.png')});
      await page.evaluate(()=>window.__restoreHeightFix());
      throw new Error('Diagnostic height-sharing profile complete; not an acceptance run');
    }
    // Diagnostic UI variants only; not reported as unmodified acceptance.
    for(const name of ['Show OSM labels','Show OSM points of interest','Show OSM trails']){
      const control=page.locator(`.rockdev-map-legend [role="switch"][aria-label="${name}"]`);
      if(await control.isEnabled()&&await control.getAttribute('aria-checked')==='true')await control.click();
    }
    await page.waitForTimeout(2500);await summary.click();
    if(args.performance==='profile')record('profile-no-osm',await measureMapPan(page));
    await summary.click();
    const raster=page.locator('.rockdev-map-legend [role="switch"][aria-label="Show DGT orthophotos"]');
    if(await raster.getAttribute('aria-checked')==='true')await raster.click();
    await page.waitForTimeout(2500);await summary.click();
    await page.evaluate(()=>{
      const host=document.querySelector('.cesium-map-host'),canvas=host.querySelector('canvas');
      let fiber=host[Object.keys(host).find(k=>k.startsWith('__reactFiber'))],v;
      for(;fiber&&!v;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
        const c=h.memoizedState?.current;if(c?.scene?.canvas===canvas&&typeof c.isDestroyed==='function')v=c;
      }
      if(!v)throw Error('Viewer not found');
      const stats={},restore=[];
      const wrap=(object,key,label=key)=>{const original=object[key];if(typeof original!=='function')return;
        object[key]=function(...args){const start=performance.now();try{return original.apply(this,args);}finally{
          const s=stats[label]??={calls:0,ms:0,maxMs:0};const ms=performance.now()-start;s.calls++;s.ms+=ms;s.maxMs=Math.max(s.maxMs,ms);
        }};restore.push(()=>{object[key]=original;});};
      wrap(v.scene,'getHeight');wrap(v.scene,'initializeFrame');wrap(v.scene,'render');
      wrap(v.scene.screenSpaceCameraController,'update','cameraController');
      wrap(v.dataSourceDisplay,'update','dataSources');
      for(let i=0;i<v.scene.primitives.length;i++){const p=v.scene.primitives.get(i);if(p.statistics){
        wrap(p,'getHeight','tileset.getHeight');wrap(p,'pick','tileset.pick');wrap(p,'update','tileset.update');
      }}
      window.__coreProfile={stats,reset:()=>{for(const key of Object.keys(stats))delete stats[key];},finish:()=>{restore.forEach(r=>r());delete window.__coreProfile;}};
    });
    const cpu=args.browser==='chromium'?await context.newCDPSession(page):undefined;
    if(cpu){await cpu.send('Profiler.enable');await cpu.send('Profiler.start');}
    const bare=await measureMapPan(page);record('profile-no-osm-no-raster',{pan:bare,timings:await page.evaluate(()=>window.__coreProfile.stats)});
    if(cpu){const {profile}=await cpu.send('Profiler.stop');record('diagnostic-cpu-sampling',summarizeCpuProfile(profile));await cpu.detach();}
    await page.evaluate(()=>window.__coreProfile.reset());
    const collisionProfile=await page.evaluate(()=>{
      const host=document.querySelector('.cesium-map-host'),canvas=host.querySelector('canvas');
      let fiber=host[Object.keys(host).find(k=>k.startsWith('__reactFiber'))];
      for(;fiber;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
        const v=h.memoizedState?.current;
        if(v?.scene?.canvas===canvas&&typeof v.isDestroyed==='function'){
          const restore=[];for(let i=0;i<v.scene.primitives.length;i++){const p=v.scene.primitives.get(i);if(p.statistics){
            const before=p.enableCollision;p.enableCollision=false;restore.push(()=>{p.enableCollision=before;});
          }}
          window.__restoreCollision=()=>{restore.forEach(r=>r());delete window.__restoreCollision;};
          return {diagnosticTileCollisionDisabled:true,sources:Array.from({length:v.dataSources.length},(_,i)=>{const s=v.dataSources.get(i);return {name:s.name,entities:s.entities.values.length};})};
        }
      }throw new Error('Viewer not found');
    });
    try{record('profile-tile-collision-disabled',{...collisionProfile,pan:await measureMapPan(page),timings:await page.evaluate(()=>window.__coreProfile.stats)});}
    finally{await page.evaluate(()=>window.__restoreCollision?.());}
    await page.evaluate(()=>{
      window.__coreProfile.reset();
      const host=document.querySelector('.cesium-map-host'),canvas=host.querySelector('canvas');
      let fiber=host[Object.keys(host).find(k=>k.startsWith('__reactFiber'))];
      for(;fiber;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
        const v=h.memoizedState?.current;if(v?.scene?.canvas===canvas&&typeof v.isDestroyed==='function'){
          const samples=v.scene.msaaSamples;v.scene.msaaSamples=1;
          window.__restoreMsaa=()=>{v.scene.msaaSamples=samples;delete window.__restoreMsaa;};return;
        }
      }
    });
    try{record('profile-msaa-disabled-collision-retained',{pan:await measureMapPan(page),timings:await page.evaluate(()=>window.__coreProfile.stats)});}
    finally{await page.evaluate(()=>window.__restoreMsaa?.());}
    await page.evaluate(()=>window.__coreProfile.finish());
    await page.screenshot({path:join(args.output,'profile-bare-3d.png')});
    throw new Error('Diagnostic profile complete; not an acceptance run');
  }
  if(await summary.evaluate(el=>el.parentElement.open))await summary.click();
  if(args.performance==='baseline')recordNavigation(stage,await measureMapPan(page,{regression:false}));
  else{
    // Three consecutive runs at each pitch; retain each result independently.
    // Never average a slow run away. Record actual tile traffic during motion.
    const restoreView=await preserveMapView(page);
    for(const pitch of [45,15])for(let repeat=1;repeat<=3;repeat++){
      await restoreView();
      await setMapPitch(page,pitch);
      for(const [gesture,measure] of [['pan',measureMapPan],['rotation',measureMapRotation]]){
        stage=`navigation-${pitch}-${gesture}-${repeat}`;const traffic=tileResults.length;
        const metrics=await measure(page);
        recordNavigation(stage,{...metrics,pitchDegrees:pitch,repeat,tileResponses:tileResults.length-traffic,
          workload:tileResults.length>traffic?'streaming':'warm'});
        assert.equal(await toggle.getAttribute('aria-checked'),'true','Navigation must stay in 3D');
      }
    }
    await restoreView();await setMapPitch(page,45);
    const scene=await inspectMapScene(page);
    assert(scene.collision&&scene.active,'Navigation must retain collision protection and an active 3D map');
    assert(scene.heightCallbacks<=2,'Labels must not register per-glyph terrain callbacks: '+JSON.stringify(scene));
    record('bounded-live-height-callbacks',scene);
  }
  if(args.performance!=='baseline'){
    stage='live-draft-context-keyboard-and-drag';
    const canvas=page.getByLabel('Cesium 3D map canvas',{exact:true}),box=await canvas.boundingBox();
    await page.mouse.click(box.x+box.width*.45,box.y+box.height*.53,{button:'right'});
    const menu=page.getByRole('menu',{name:'Actions at map coordinates',exact:true});await menu.waitFor();
    const coordinateText=await menu.locator('.map-context-coordinate').innerText();
    const picked=coordinateText.split(',').map(Number);
    assert(picked.length===2&&picked.every(Number.isFinite)&&Math.abs(picked[1]-requestedCamera[0])<.2&&Math.abs(picked[0]-requestedCamera[1])<.2,
      'Context coordinates must hit the requested live map area');
    await menu.getByRole('menuitem',{name:'Place a marker here',exact:true}).click();
    const draft=page.locator('.draft-marker-sheet');
    const draftCoordinate=()=>draft.locator('.ant-typography-secondary').first().textContent();
    const waitForDraftMove=previous=>page.waitForFunction(value=>{
      const current=document.querySelector('.draft-marker-sheet .ant-typography-secondary')?.textContent;
      return current&&current!==value;
    },previous);
    stage='live-draft-repeated-keyboard-edits';
    const handle=page.getByRole('button',{name:'Draft position: drag or use arrow keys',exact:true});await handle.waitFor();
    const beforeKeyboard=await draftCoordinate();
    if(await summary.evaluate(el=>el.parentElement.open))await summary.click();
    await handle.focus();await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowRight');
    await waitForDraftMove(beforeKeyboard);
    assert(await handle.evaluate(el=>el===document.activeElement),'Repeated edits must retain keyboard focus');
    stage='live-draft-pointer-drag';
    const beforeDrag=await draftCoordinate();
    if(await summary.evaluate(el=>el.parentElement.open))await summary.click();
    assert(await handle.evaluate(el=>{const r=el.getBoundingClientRect();return document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===el;}),
      'The drag must target the visible handle, not the expanded layer legend');
    const position=await handle.boundingBox();await page.mouse.move(position.x+position.width/2,position.y+position.height/2);
    await page.mouse.down();await page.mouse.move(position.x+position.width/2+20,position.y+position.height/2+10,{steps:8});await page.mouse.up();
    await waitForDraftMove(beforeDrag);
    assert(await handle.isVisible());assert.equal(await toggle.getAttribute('aria-checked'),'true');
    stage='live-draft-removal';
    if(!await summary.evaluate(el=>el.parentElement.open))await summary.click();
    const toolsGroup=page.locator('.rockdev-map-legend .legend-control-group').filter({has:page.locator('.draft-marker-sheet')});
    if(!await toolsGroup.evaluate(el=>el.open))await toolsGroup.locator(':scope > summary').click();
    await draft.waitFor();
    await draft.getByRole('button',{name:'Remove',exact:true}).click();await handle.waitFor({state:'hidden'});
    record('live-draft-context-keyboard-and-drag',{nativeMeshContext:true,repeatedKeyboardEdit:true,drag:true,draftRemoved:true,persistedWrites:0});
    stage='live-label-and-raster-controls';
    const labels=page.locator('.rockdev-map-legend [role="switch"][aria-label="Show OSM labels"]');
    await labels.click();assert.equal(await labels.getAttribute('aria-checked'),'false');
    await labels.click();assert.equal(await labels.getAttribute('aria-checked'),'true');
    await openMapControlSection(page,'overlays');
    const roads=page.getByRole('switch',{name:'Show OSM roads',exact:true}),roadsInitially=await roads.isChecked();
    await roads.click();assert.equal(await roads.isChecked(),!roadsInitially);
    await roads.click();assert.equal(await roads.isChecked(),roadsInitially);
    await openMapControlSection(page,'underlays');
    const raster=page.locator('.rockdev-map-legend [role="switch"][aria-label="Show Orthophotos"]');
    const nativeFrame=await stableMapPixels(page),nativePixels=nativeFrame.pixels;
    record('native-raster-baseline-stable',{state:nativeFrame.state,stability:nativeFrame.stability});
    await page.screenshot({path:join(args.output,'map-native-before-dgt.png')});
    let rasterDifference;
    try{
      await raster.click();assert.equal(await raster.getAttribute('aria-checked'),'true');
      await page.waitForFunction(()=>{
        const raster=window.__rockdevCesiumDiagnostics?.().scene?.raster;
        return raster?.rendered>0&&raster.pending===0;
      },{},{timeout:110000});
      for(let sample=0;sample<30;sample++){
        rasterDifference=pixelDifference(nativePixels,await mapPixels(page));
        if(rasterDifference.changedFraction>=.05&&rasterDifference.meanRgbDifference>=2)break;
        await page.waitForTimeout(100);
      }
      assert(rasterDifference.changedFraction>=.05&&rasterDifference.meanRgbDifference>=2,'DGT must change rendered ground pixels');
      const detail=await page.evaluate(()=>window.__rockdevCesiumDiagnostics().scene.raster);
      assert(!detail.lastFailure&&detail.failedTiles.length===0,'Every visible failed XYZ must recover, not just a neighboring tile: '+JSON.stringify(detail));
      record('live-dgt-raster-render',{...detail,pixels:rasterDifference});
      record('raster-credits-clear-of-expanded-controls',await checkCredits());
      await page.screenshot({path:join(args.output,'map-dgt.png')});
    }catch(error){
      const screenshot='map-dgt-failed.png';
      // Capture the failing ground, not the native textures restored in finally.
      await page.screenshot({path:join(args.output,screenshot)});
      const detail=await page.evaluate(()=>window.__rockdevCesiumDiagnostics?.().scene?.raster);
      failed=true;checks.push({name:'live-dgt-raster-render',passed:false,error:error.name,
        assertion:String(error.message).slice(0,2000),pixels:rasterDifference,screenshot,detail});
      console.log(JSON.stringify({check:'live-dgt-raster-render',passed:false,error:error.name,assertion:String(error.message).slice(0,2000),pixels:rasterDifference,screenshot,detail}));
    }finally{if(await raster.getAttribute('aria-checked')==='true')await raster.click();}
    assert.equal(await raster.getAttribute('aria-checked'),'false');
    assert.equal((await inspectMapScene(page)).imageryLayers,0,'Disabling overlays must restore native textures');
    let restored;
    try{
      restored=nativeRestorationDifference(nativeFrame,await stableMapPixels(page));
      assertNativeRestoration(restored);record('native-raster-pixel-restoration',restored);
    }catch(error){
      failed=true;checks.push({name:'native-raster-pixel-restoration',passed:false,error:error.name,
        diagnostic:error.message,detail:restored??error.detail});
      console.log(JSON.stringify({check:'native-raster-pixel-restoration',passed:false,detail:restored??error.detail}));
    }
    await page.screenshot({path:join(args.output,'map-native-after-dgt.png')});
    assert.deepEqual(await savedNormalUnderlays(page),twoDPreferences,
      '3D overlay changes must not overwrite saved 2D layer settings');
    assert.equal(mapRuntimeRequests.filter(r=>r.path.endsWith('/starts')).length,1,'Editing/layers must reuse the admitted renderer');
    record(stage,{osmLabels:true,osmRoads:true,rasterToggle:true,singleAdmission:true});
    await summary.click();
    stage='live-map-navigation';
    const zoomBefore=camera()[2];
    await page.locator('.cesium-map-navigation [aria-label="Zoom in"]').click();
    await page.waitForFunction(z=>Number(new URL(location.href).searchParams.get('map').split(',')[2])>z+.5,zoomBefore);
    await page.locator('.cesium-map-navigation [aria-label="Zoom out"]').click();
    await page.waitForFunction(z=>Math.abs(Number(new URL(location.href).searchParams.get('map').split(',')[2])-z)<.2,zoomBefore);
    record(stage,{zoomInOut:true});
    await page.screenshot({path:join(args.output,'map-after-interactions.png')});
  }
  }
  await page.waitForTimeout(1500);const pannedCamera=camera(),nativeBefore=await nativeMapSnapshot(page,'cesium-ion');
  if(!await summary.evaluate(el=>el.parentElement.open))await summary.click();
  await toggle.click();await page.locator('.site-map .maplibregl-canvas').waitFor({state:'visible',timeout:45000});
  await page.waitForTimeout(1000);assert(Math.abs(camera()[2]-pannedCamera[2])<0.1,`Camera zoom changed from ${pannedCamera[2]} to ${camera()[2]}`);
  const nativeAfter=await nativeMapSnapshot(page,'maplibre',nativeBefore.center);
  const centerError=Math.max(...nativeBefore.center.map((value,index)=>Math.abs(value-nativeAfter.center[index])));
  assert(centerError<=1e-7&&nativeAfter.pixelError<=1,'The native viewport center must survive a 3D/2D handoff');
  record('exact-native-center-handoff',{before:nativeBefore.center,after:nativeAfter.center,degreeError:centerError,pixelError:nativeAfter.pixelError});
  if(!args.performance||args.performance==='regression'){
    const ortho=twoDPreferences.find(state=>state.id==='ortofotos');
    await openMapControlSection(page,'underlays');
    assert.equal(await page.locator('.rockdev-map-legend [role="switch"][aria-label="Show Orthophotos"]').getAttribute('aria-checked'),String(ortho.visible));
    assert.deepEqual(await savedNormalUnderlays(page),twoDPreferences);
    record('2d-raster-preferences-restored');
  }
  record('cesium-3d-and-return',{zoomPreserved:true,attributionVisible:true,isolationPreserved:true});
  const waitForToggle=async(enabled)=>{
    const deadline=Date.now()+25000;
    while(Date.now()<deadline){if(await toggle.isEnabled()===enabled)return;await page.waitForTimeout(250);}
    assert.equal(await toggle.isEnabled(),enabled,`3D toggle did not become ${enabled?'enabled after recovery':'disabled while offline'}`);
  };
  stage='offline-retained-map';await context.setOffline(true);await waitForToggle(false);
  assert.equal(await page.evaluate(()=>navigator.onLine),false);
  const offlineRetained=await page.evaluate(()=>{const viewer=window.__retentionNative?.['cesium-ion'];
    return {present:!!viewer,destroyed:viewer?.isDestroyed(),renderLoop:viewer?.useDefaultRenderLoop};});
  assert(offlineRetained.present&&!offlineRetained.destroyed&&!offlineRetained.renderLoop,'Offline must keep the already-paid map suspended, not destroy it');
  // The product deliberately requires connectivity to re-enter 3D. Retention
  // means preserving the paid native object, not bypassing that online policy.
  stage='network-recovery';await context.setOffline(false);await waitForToggle(true);
  await toggle.click();await page.getByLabel('Cesium 3D map canvas',{exact:true}).waitFor();
  assert((await nativeMapSnapshot(page,'cesium-ion')).sameNative,'An admitted native map must survive network recovery');
  assert.equal(mapRuntimeRequests.filter(r=>r.path.endsWith('/starts')).length,1);
  record('retained-paid-map-without-readmission',{offline:offlineRetained,sameNative:true,starts:1});
  await page.waitForTimeout(1000);
  await toggle.click();await page.locator('.site-map .maplibregl-canvas').waitFor();
  record('offline-and-network-recovery',{mapStateRetained:!!camera(),retainedPaidMap:true,starts:mapRuntimeRequests.filter(r=>r.path.endsWith('/starts')).length});
  }
  assert.deepEqual(errors,[]);assert.deepEqual(blockedWrites,[]);
}catch(error){
  let diagnostic=String(error.message??'').split('\n')[0];
  for(const secret of Object.values(credential??{}))if(typeof secret==='string'&&secret)diagnostic=diagnostic.replaceAll(secret,'[private]');
  diagnostic=diagnostic.replace(/https?:\/\/[^\s)]+/gu,value=>{try{const u=new URL(value);return u.origin+u.pathname;}catch{return '[URL]';}}).slice(0,240);
  failed=true;checks.push({name:stage,passed:false,error:error.name,diagnostic,
    runnerLocation:String(error.stack??'').match(/live-machine-browser-smoke\.mjs:\d+:\d+/u)?.[0]});
  if(page)checks.push({name:'failure-location',passed:false,detail:await page.evaluate(()=>({origin:location.origin,path:location.pathname,
    forms:[...document.forms].map(f=>f.id),canvas:document.querySelectorAll('canvas').length,
    inputs:[...document.querySelectorAll('input')].map(e=>({id:e.id,name:e.name,type:e.type}))})).catch(()=>({unavailable:true}))});
  if(authenticated)checks.push({name:'scene-diagnostics',passed:false,detail:await page.evaluate(()=>{
    const host=document.querySelector('.cesium-map-host'),canvas=host?.querySelector('canvas');
    let fiber=host?.[Object.keys(host).find(k=>k.startsWith('__reactFiber'))];
    for(;fiber;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
      const v=h.memoizedState?.current;
      try{if(v?.scene?.canvas===canvas&&typeof v.isDestroyed==='function'){
        const tiles=[];for(let i=0;i<v.scene.primitives.length;i++){const p=v.scene.primitives.get(i);if(p.statistics)tiles.push({loaded:p.tilesLoaded,show:p.show,selected:p.statistics.selected,pending:p.statistics.numberOfPendingRequests,processing:p.statistics.numberOfTilesProcessing,imagery:p.imageryLayers?.length});}
        return {camera:v.camera.positionCartographic,pitch:v.camera.pitch,loop:v.useDefaultRenderLoop,hidden:document.hidden,tiles,
          surface:!!v.scene.pickPosition({x:canvas.clientWidth/2,y:canvas.clientHeight/2}),
          loading:[...document.querySelectorAll('[role=status]')].map(n=>n.textContent).filter(s=>s.includes('Cesium'))};
      }}catch{}
    }return {found:false};
  }).catch(()=>({unavailable:true}))});
  // Never capture the login form or include Playwright's credential-bearing call log.
  if(authenticated&&new URL(page.url()).origin===origin)
    await page.screenshot({path:join(args.output,'failure.png'),timeout:10000}).catch(()=>{});
}finally{
  if(authenticated)runtimeDiagnostics=await page.evaluate(()=>window.__rockdevCesiumDiagnostics?.()).catch(()=>undefined);
  if(authenticated&&runtimeDiagnostics?.events.some(event=>event.failure==='AUTH'||event.failure==='QUOTA')){
    failed=true;checks.push({name:'provider-terminal-errors',passed:false});
  }
  try{await development?.revoke();}catch{failed=true;checks.push({name:'development-grant-revocation',passed:false});}
  await context?.close().catch(()=>{});await browser?.close().catch(()=>{});
  const diagnosticOnly=process.env.ROCKDEV_LIVE_DIAGNOSTIC==='1'||process.env.ROCKDEV_SERIAL_POINTER==='1'||process.env.ROCKDEV_PLAYWRIGHT_POINTER==='1'||process.env.ROCKDEV_FIREFOX_NATIVE_STREAM==='1'||process.env.ROCKDEV_POINTER_STREAM==='1'||process.env.ROCKDEV_FIREFOX_ACTIONS==='1'||args.suite==='dgt-transport'||args.performance==='baseline'||(args.performance?.startsWith('profile')??false)||process.env.ROCKDEV_TEST_GPU==='software';
  const report={browser:args.browser,role:args.role,mobile,suite:args.suite??'full',camera:requestedCamera,
    sourceCommit:process.env.ROCKDEV_ACCEPTANCE_COMMIT,runnerCommit,sourceProof,development:development?.proof,renderingProfile,runtimeDiagnostics,diagnosticOnly,performancePolicy,
    accepted:!failed&&!diagnosticOnly&&renderingProfile?.qualified===true,authenticated,failed,checks,errors,blockedWrites,
    mapRuntimeRequests,tileResults:tileResults.reduce((counts,r)=>{const key=r.kind+':'+r.status;counts[key]=(counts[key]??0)+1;return counts;},{}),assetFailures,
    fieldWrites:0,fixtureResponses:false};
  await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  console.log(JSON.stringify(report));if(failed)process.exitCode=1;
}
