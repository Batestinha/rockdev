// Real read-only Google SDK acceptance; one audited start, no fixture responses.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium,firefox} from 'playwright-core';
import {browserLaunchOptions,inspectBrowserRendering,requireHardwareAcceptance} from './tests/browser-rendering-profile.mjs';
import {unusedLoopbackPort} from './tests/firefox-graphics-probe.mjs';
import {registerFirefoxPointer} from './tests/firefox-pointer-actions.mjs';
import {livePerformancePolicy,navigationPerformanceFinding} from './lib/live-performance-policy.mjs';
import {machineCredential,loginMachine,verifyLiveBuild,authorizeLiveCase,validateLiveStart,remainingStartupMs} from './tests/live-map-development-session.mjs';
import {nativeMapSnapshot} from './tests/map-retention-browser-checks.mjs';
import {openMapControls,openMapControlSection,savedNormalUnderlays} from './tests/live-map-controls.mjs';
import {googleMapFrame,googleNativeView,waitGoogleCameraSettled,preserveGoogleView,setGooglePitch,measureGoogleNavigation} from './tests/google-map-navigation.mjs';
import {installGoogleRenderFrameProbe} from './lib/google-render-frame-probe.mjs';
import {installGoogleLiveObserver} from './lib/google-live-observer.mjs';
import {googleLiveCredits,googleVisibleMapPixels,liveMapLibrePixels,safeGoogleError} from './lib/google-live-browser-checks.mjs';
import {pixelDifference} from './tests/browser-map-pixels.mjs';

process.umask(0o077);
const performancePolicy=livePerformancePolicy(); // Reject an invalid policy before browser login or paid admission.
const runnerCommit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(execFileSync('git',['status','--porcelain'],{encoding:'utf8'}).trim(),'','Live evidence requires a clean frozen runner');
const args={};assert.equal((process.argv.length-2)%2,0);
for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i].replace(/^--/u,'');
  assert(['credentials','output','browser','role','mobile','camera','suite'].includes(key)&&!args[key]);args[key]=process.argv[i+1];}
assert(['chromium','firefox'].includes(args.browser));assert(['viewer','contributor_a','contributor_b','admin'].includes(args.role));
assert(args.mobile===undefined||['true','false'].includes(args.mobile));assert(['full','startup'].includes(args.suite??'full'));
for(const key of ['credentials','output'])assert(args[key]&&args[key]===resolve(args[key]));
assert(/^[a-f0-9]{40}$/u.test(process.env.ROCKDEV_ACCEPTANCE_COMMIT));
const camera=(args.camera??'-9.1427,38.7369,17,0').split(',').map(Number),mobile=args.mobile==='true';
assert(camera.length===4&&camera.every(Number.isFinite)&&Math.abs(camera[0])<=180&&Math.abs(camera[1])<=85&&camera[2]>=12&&camera[2]<=21&&Math.abs(camera[3])<=360);
const origin='https://rockdev.topomare.de',software=process.env.ROCKDEV_TEST_GPU==='software',headed=process.env.ROCKDEV_BROWSER_HEADED!=='0';
await mkdir(args.output,{mode:0o700});
let browser,context,page,development,sourceProof,renderingProfile,runtimeDiagnostics,authenticated=false,failed=false,stage='launch';
const checks=[],errors=[],blockedWrites=[],mapRuntimeRequests=[],providerResponses=[],rasterResponses=[];
const record=(name,detail)=>{checks.push({name,passed:true,detail});console.log(JSON.stringify({check:name,passed:true}));};
const starts=()=>mapRuntimeRequests.filter(request=>request.path.endsWith('/starts')).length;
const waitTwoD=()=>page.locator('[data-map-renderer="maplibre"] canvas.maplibregl-canvas').waitFor({state:'visible'});
const waitThreeD=async()=>{await (await googleMapFrame(page)).locator('gmp-map-3d').waitFor({state:'visible'});await waitGoogleCameraSettled(page);};
const centerError=(a,b)=>Math.max(...a.map((value,index)=>Math.abs(value-b[index])));
process.once('SIGTERM',()=>{stage+='-timeout';void browser?.close();});
try{
  const port=args.browser==='firefox'?await unusedLoopbackPort():undefined;
  browser=await {chromium,firefox}[args.browser].launch(browserLaunchOptions(args.browser,{software,headed,firefoxPort:port}));
  renderingProfile=await inspectBrowserRendering(browser,args.browser,{software,headed,firefoxPort:port});
  if(!software)requireHardwareAcceptance(renderingProfile);record('hardware-renderer',renderingProfile);
  context=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:1000},locale:'en-US',
    ...(mobile?{hasTouch:true,...(args.browser==='chromium'?{isMobile:true}:{})}:{})});
  await context.addInitScript(()=>{if(location.hostname==='rockdev.topomare.de'){
    localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,language:'en',theme:'dark'}));
  }});
  await context.addInitScript(installGoogleLiveObserver);await context.addInitScript(installGoogleRenderFrameProbe);
  page=await context.newPage();registerFirefoxPointer(page,port);page.setDefaultTimeout(20000);
  page.on('pageerror',error=>{if(authenticated)errors.push(safeGoogleError(error));});
  page.on('response',response=>{
    const url=new URL(response.url()),headers=response.headers(),mime=headers['content-type']?.split(';')[0]??'',size=Number(headers['content-length']??0);
    if(/(^|\.)(googleapis\.com|google\.com|gstatic\.com|googleusercontent\.com)$/u.test(url.hostname)&&
      /^(?:image\/|application\/(?:octet-stream|x-protobuf|vnd\.google\.protobuf))/u.test(mime)&&size>=16384)
      providerResponses.push({origin:url.origin,status:response.status(),mime,bytes:size});
    if(url.origin===origin&&/\/rockdev\/(?:map-tiles\/ortofotos|map-layer-tiles)\//u.test(url.pathname))
      rasterResponses.push({status:response.status(),mime});
  });
  stage='fresh-machine-login';await loginMachine(page,await machineCredential(args.credentials,args.role));authenticated=true;record(stage,{role:args.role});
  stage='frozen-live-build';sourceProof=await verifyLiveBuild(context,{entry:process.env.ROCKDEV_ACCEPTANCE_ENTRY,sha256:process.env.ROCKDEV_ACCEPTANCE_SHA256});record(stage,sourceProof);
  stage='audited-development-grant';development=await authorizeLiveCase({browser,context,page,credentials:args.credentials,role:args.role,
    provider:'google-maps',caseName:args.browser+' '+(mobile?'mobile':'desktop')+' '+camera.join(',')});record(stage,development.proof);
  await context.route('**/api/**',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin===origin&&!['GET','HEAD','OPTIONS'].includes(request.method())){
      if(request.method()==='POST'&&['/api/v2/rockdev/maps/3d/starts','/api/v2/rockdev/maps/3d/observations','/api/v5/rockdev/geology/context'].includes(url.pathname)){
        let admission;
        if(url.pathname.endsWith('/starts'))try{admission=validateLiveStart(request.postDataJSON(),{provider:'google-maps',binding:development.binding,previousStarts:starts()});}
        catch{blockedWrites.push({method:request.method(),path:url.pathname});return route.abort('blockedbyclient');}
        mapRuntimeRequests.push({method:request.method(),path:url.pathname,...admission});return route.continue();
      }
      blockedWrites.push({method:request.method(),path:url.pathname});return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  stage='initial-map';await page.goto(origin+'/?view=map&map='+camera.join(','),{waitUntil:'domcontentloaded'});await waitTwoD();
  await openMapControls(page);await page.waitForTimeout(1000);
  const before=await nativeMapSnapshot(page,'maplibre'),twoDPreferences=await savedNormalUnderlays(page);
  stage='public-progress-and-role-boundary';
  const boundary=await page.evaluate(async()=>{
    const status=async path=>(await fetch(path,{credentials:'same-origin',cache:'no-store'})).status;
    return {progress:await status('/api/v5/rockdev/detector/progress'),feedback:await status('/api/v5/rockdev/detector/feedback'),
      accounts:await status('/platform-api/v1/applications/rockdev/provider-accounts/google-maps')};
  });
  assert.equal(boundary.progress,200);assert.equal(boundary.feedback,args.role==='admin'?200:403);assert.equal(boundary.accounts,args.role==='admin'?200:403);record(stage,boundary);
  stage='fresh-startup-deadline';const startedAt=Date.now();
  await page.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'Development renderer',exact:true})}).locator('.ant-select-selector').click();
  await page.locator('.ant-select-item-option').filter({hasText:/^Google Maps 3D$/u}).click();
  await page.locator('[data-map-renderer="google-maps"] iframe').waitFor({state:'visible',timeout:remainingStartupMs(startedAt)});
  const frame=await googleMapFrame(page);
  await frame.waitForFunction(()=>{const s=window.__rockdevGoogleLive?.snapshot();return s?.native&&s.connected&&s.steady&&s.draws>0&&s.textures>0;},
    undefined,{timeout:remainingStartupMs(startedAt)});
  const startup=await frame.evaluate(()=>window.__rockdevGoogleLive.snapshot());
  assert(startup.firstSteadyEpochMs>=startedAt&&startup.firstSteadyEpochMs-startedAt<=45000);
  assert.equal(startup.errorCount,0);assert(startup.contexts.length>0);assert(providerResponses.some(result=>result.status===200),'Real provider binary imagery traffic is required');
  record(stage,{readyMs:startup.firstSteadyEpochMs-startedAt,...startup});
  await waitGoogleCameraSettled(page);
  const threeD=await nativeMapSnapshot(page,'google-maps');assert(!threeD.googleContractMock);
  assert(centerError(before.center,threeD.center)<=1e-7,'2D to Google must preserve the exact native geographic centre');
  record('exact-native-center-entry',{before:before.center,after:threeD.center,degreeError:centerError(before.center,threeD.center)});
  record('native-photorealistic-oblique-textures',await googleVisibleMapPixels(page));
  const view=await googleNativeView(page);assert(view.tilt>=15&&view.tilt<=75);
  record('native-provider-credits-unobstructed',await googleLiveCredits(page));
  const visible=await page.locator('[data-map-renderer]').evaluateAll(elements=>elements.filter(element=>!element.hidden).map(element=>element.dataset.mapRenderer));
  assert.deepEqual(visible,['google-maps']);record('single-active-map-renderer',{visible});
  assert.equal(starts(),1);
  await frame.evaluate(()=>window.__rockdevGoogleLive.suspendCounters());
  const summary=page.locator('.rockdev-map-legend > summary'),toggle=page.getByRole('switch',{name:'Enable 3D view',exact:true});
  if((args.suite??'full')==='full'){
    if(await summary.evaluate(element=>element.parentElement.open))await summary.click();
    const restore=await preserveGoogleView(page);
    for(const pitch of [45,15])for(let repeat=1;repeat<=3;repeat++)for(const gesture of ['pan','rotation']){
      await restore();await setGooglePitch(page,pitch);stage=`navigation-${pitch}-${gesture}-${repeat}`;
      const metrics=await measureGoogleNavigation(page,{gesture});
      try{metrics.performanceFinding=navigationPerformanceFinding(metrics,performancePolicy);record(stage,metrics);}catch(error){failed=true;checks.push({name:stage,passed:false,diagnostic:safeGoogleError(error),detail:metrics});}
      assert(await toggle.isChecked(),'Navigation must remain on the native Google map');
    }
    await restore();await setGooglePitch(page,45);
    stage='live-overlay-controls';await openMapControlSection(page,'overlays');
    for(const name of ['Show OSM roads','Show OSM trails','Show OSM points of interest']){
      const control=page.getByRole('switch',{name,exact:true});assert(await control.isEnabled());const initial=await control.isChecked();
      await control.click();assert.equal(await control.isChecked(),!initial);await control.click();assert.equal(await control.isChecked(),initial);
    }
    assert((await nativeMapSnapshot(page,'google-maps')).sameNative);record(stage,{sameNative:true,starts:starts()});
    stage='underlay-fallback-with-retained-native-map';const prior=await nativeMapSnapshot(page,'google-maps');
    await openMapControlSection(page,'underlays');await page.getByRole('switch',{name:'Show Orthophotos',exact:true}).click();await waitTwoD();
    const fallback=await nativeMapSnapshot(page,'maplibre',prior.center);
    assert(centerError(prior.center,fallback.center)<=1e-7&&fallback.pixelError<=1);
    const ortho=page.getByRole('switch',{name:'Show Orthophotos',exact:true});assert(await ortho.isChecked());
    await page.waitForFunction(()=>{
      const map=window.__retentionNative?.maplibre;return !!map&&map.loaded()&&map.areTilesLoaded();
    },undefined,{timeout:45000});
    assert(rasterResponses.some(response=>response.status===200),'Fallback must fetch real published orthophotos');
    await ortho.click();await page.waitForTimeout(500);const noImagery=await liveMapLibrePixels(page);
    await ortho.click();await page.waitForFunction(()=>window.__retentionNative.maplibre.areTilesLoaded(),undefined,{timeout:30000});
    await page.waitForTimeout(500);const difference=pixelDifference(noImagery,await liveMapLibrePixels(page));
    assert(difference.changedFraction>=.05&&difference.meanRgbDifference>=2,'Real orthophotos must change rendered fallback pixels');
    record(stage,{degreeError:centerError(prior.center,fallback.center),pixelError:fallback.pixelError,realRasterResponses:rasterResponses.length,pixels:difference});
    // Restore only the user-facing preferences changed by this synthetic actor.
    const saved=twoDPreferences.find(state=>state.id==='ortofotos');if(!saved.visible)await ortho.click();
    await toggle.click();await waitThreeD();assert((await nativeMapSnapshot(page,'google-maps')).sameNative);
    record('retained-native-after-underlay',{starts:starts(),sameNative:true});
    stage='context-fallback-keeps-native-map';
    if(await summary.evaluate(element=>element.parentElement.open))await summary.click();
    const box=await (await googleMapFrame(page)).locator('gmp-map-3d').boundingBox();assert(box);
    const contextBefore=await nativeMapSnapshot(page,'google-maps');
    await page.mouse.click(box.x+box.width*.35,box.y+box.height*.5,{button:'right'});await waitTwoD();
    const contextAfter=await nativeMapSnapshot(page,'maplibre',contextBefore.center);
    assert(centerError(contextBefore.center,contextAfter.center)<=1e-7&&contextAfter.pixelError<=1);
    await openMapControls(page);await toggle.click();await waitThreeD();assert((await nativeMapSnapshot(page,'google-maps')).sameNative);record(stage,{sameNative:true,starts:starts()});
    stage='live-map-navigation';
    if(await summary.evaluate(element=>element.parentElement.open))await summary.click();
    const initialRange=(await googleNativeView(page)).range;
    await frame.getByRole('button',{name:'Zoom in',exact:true}).click();
    await frame.waitForFunction(range=>document.querySelector('gmp-map-3d').range<range*.8,initialRange);
    await frame.getByRole('button',{name:'Zoom out',exact:true}).click();await waitGoogleCameraSettled(page);
    assert(Math.abs((await googleNativeView(page)).range/initialRange-1)<.02);record(stage,{zoomInOut:true});
  }
  stage='exact-native-center-handoff';await waitGoogleCameraSettled(page);const outgoing=await nativeMapSnapshot(page,'google-maps');
  await openMapControls(page);await toggle.click();await waitTwoD();await page.waitForTimeout(500);
  const incoming=await nativeMapSnapshot(page,'maplibre',outgoing.center),error=centerError(outgoing.center,incoming.center);
  assert(error<=1e-7&&incoming.pixelError<=1);record(stage,{before:outgoing.center,after:incoming.center,degreeError:error,pixelError:incoming.pixelError});
  assert.deepEqual(await savedNormalUnderlays(page),twoDPreferences);record('2d-raster-preferences-restored');
  stage='offline-and-network-recovery';await context.setOffline(true);await page.waitForFunction(()=>!navigator.onLine);
  assert((await frame.evaluate(()=>window.__rockdevGoogleLive.snapshot())).connected,'Offline may not destroy the already-paid map');
  await context.setOffline(false);await page.waitForFunction(()=>navigator.onLine);
  await page.waitForFunction(()=>!document.querySelector('[aria-label="Enable 3D view"]').disabled);
  await toggle.click();await waitThreeD();assert((await nativeMapSnapshot(page,'google-maps')).sameNative);assert.equal(starts(),1);
  record(stage,{sameNative:true,starts:1});record('retained-paid-map-without-readmission',{sameNative:true,starts:1});
  record('native-provider-credits-after-recovery',await googleLiveCredits(page));
  runtimeDiagnostics=await frame.evaluate(()=>window.__rockdevGoogleLive.snapshot());assert.equal(runtimeDiagnostics.errorCount,0);
  assert.deepEqual(errors,[]);assert.deepEqual(blockedWrites,[]);
}catch(error){failed=true;checks.push({name:stage,passed:false,error:error.name,diagnostic:safeGoogleError(error)});
  console.log(JSON.stringify({failedAt:stage,diagnostic:safeGoogleError(error)}));
}finally{
  try{await development?.revoke();}catch{failed=true;checks.push({name:'development-grant-revocation',passed:false});}
  await context?.close().catch(()=>{});await browser?.close().catch(()=>{});
  const diagnosticOnly=software||!headed||process.env.ROCKDEV_LIVE_DIAGNOSTIC==='1';
  const report={provider:'google-maps',browser:args.browser,role:args.role,mobile,suite:args.suite??'full',camera,
    sourceCommit:process.env.ROCKDEV_ACCEPTANCE_COMMIT,runnerCommit,sourceProof,development:development?.proof,renderingProfile,runtimeDiagnostics,performancePolicy,
    diagnosticOnly,accepted:!failed&&!diagnosticOnly&&renderingProfile?.qualified===true,authenticated,failed,checks,errors,blockedWrites,
    mapRuntimeRequests,providerResponses,rasterResponses,fieldWrites:0,fixtureResponses:false};
  await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  console.log(JSON.stringify({accepted:report.accepted,paidStarts:starts(),report:join(args.output,'report.json')}));if(failed)process.exitCode=1;
}
