// Two exact one-start grants; read-only real providers. Never a quota baseline
// editor, provider fallback retry, synthetic SDK, or substitute performance gate.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {browserLaunchOptions,inspectBrowserRendering,requireHardwareAcceptance} from './tests/browser-rendering-profile.mjs';
import {machineCredential,loginMachine,verifyLiveBuild,authorizeLiveCase,validateLiveStart} from './tests/live-map-development-session.mjs';
import {nativeMapSnapshot} from './tests/map-retention-browser-checks.mjs';
import {googleMapFrame,waitGoogleCameraSettled} from './tests/google-map-navigation.mjs';
import {openMapControls} from './tests/live-map-controls.mjs';
import {installGoogleLiveObserver} from './lib/google-live-observer.mjs';
import {googleVisibleMapPixels,googleLiveCredits,safeGoogleError} from './lib/google-live-browser-checks.mjs';
import {handoffSequence,validateLiveMapHandoff} from './lib/live-map-handoff-contract.mjs';

process.umask(0o077);
const args={};assert.equal((process.argv.length-2)%2,0);
for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i].replace(/^--/u,'');
  assert(['credentials','output'].includes(key)&&!args[key]);args[key]=process.argv[i+1];}
for(const key of ['credentials','output'])assert(args[key]&&args[key]===resolve(args[key]));
const runnerCommit=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
assert.equal(execFileSync('git',['status','--porcelain'],{encoding:'utf8'}).trim(),'');
const sourceCommit=process.env.ROCKDEV_ACCEPTANCE_COMMIT;assert(/^[a-f0-9]{40}$/u.test(sourceCommit));
await mkdir(args.output,{mode:0o700});
const origin='https://rockdev.topomare.de',grants=[],starts=[],errors=[],blockedWrites=[],handoffs=[],checks=[];
let browser,context,page,renderingProfile,sourceProof,authenticated=false,failed=false,stage='launch';
let offlineRetained=false,providerPixels=false,longSessionRetained=false,cesiumTiles=0;
const record=(name,detail)=>{checks.push({name,passed:true,detail});console.log(JSON.stringify({check:name,passed:true}));};
const waitMap=async mode=>{
  await page.locator(`[data-map-renderer="${mode}"]`).waitFor({state:'visible',timeout:45000});
  if(mode==='maplibre')await page.locator('[data-map-renderer="maplibre"] canvas.maplibregl-canvas').waitFor();
  else if(mode==='google-maps')await waitGoogleCameraSettled(page);
  else await page.waitForFunction(()=>window.__rockdevCesiumDiagnostics?.().phase==='ready',undefined,{timeout:45000});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
};
const select=async mode=>{
  await openMapControls(page);
  if(mode==='maplibre'){
    const toggle=page.getByRole('switch',{name:'Enable 3D view',exact:true});if(await toggle.isChecked())await toggle.click();
  }else{
    await page.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'Development renderer',exact:true})}).locator('.ant-select-selector').click();
    await page.locator('.ant-select-item-option').filter({hasText:mode==='cesium-ion'?/^Cesium ion$/:/^Google Maps 3D$/}).click();
  }
  await waitMap(mode);
};
process.once('SIGTERM',()=>{stage+='-timeout';void browser?.close();});
try{
  browser=await chromium.launch(browserLaunchOptions('chromium',{software:false,headed:true}));
  renderingProfile=await inspectBrowserRendering(browser,'chromium',{software:false,headed:true});requireHardwareAcceptance(renderingProfile);
  context=await browser.newContext({viewport:{width:1440,height:1000},locale:'en-US'});
  await context.addInitScript(installGoogleLiveObserver);
  await context.addInitScript(()=>{if(location.hostname==='rockdev.topomare.de')localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'dark',language:'en'}));});
  page=await context.newPage();page.setDefaultTimeout(20000);
  page.on('pageerror',error=>{if(authenticated)errors.push(safeGoogleError(error));});
  page.on('response',response=>{const url=new URL(response.url());
    if(response.status()===200&&url.hostname==='tile.googleapis.com'&&!url.pathname.endsWith('.json'))cesiumTiles++;});
  stage='login';await loginMachine(page,await machineCredential(args.credentials,'admin'));authenticated=true;
  sourceProof=await verifyLiveBuild(context,{entry:process.env.ROCKDEV_ACCEPTANCE_ENTRY,sha256:process.env.ROCKDEV_ACCEPTANCE_SHA256});
  await context.route('**/api/**',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin!==origin||['GET','HEAD','OPTIONS'].includes(request.method()))return route.continue();
    if(request.method()==='POST'&&url.pathname==='/api/v2/rockdev/maps/3d/starts'){
      try{const input=request.postDataJSON(),grant=grants.find(row=>row.proof.provider===input.provider);assert(grant);
        const start=validateLiveStart(input,{provider:grant.proof.provider,binding:grant.binding,previousStarts:starts.filter(row=>row.provider===input.provider).length});
        assert(starts.length<2);starts.push(start);return route.continue();
      }catch{blockedWrites.push({path:url.pathname});return route.abort('blockedbyclient');}
    }
    if(request.method()==='POST'&&['/api/v2/rockdev/maps/3d/observations','/api/v5/rockdev/geology/context'].includes(url.pathname))return route.continue();
    blockedWrites.push({path:url.pathname});return route.abort('blockedbyclient');
  });
  await page.goto(origin+'/?view=map&map=-9.1427,38.7369,17,0',{waitUntil:'domcontentloaded'});await waitMap('maplibre');
  let from='maplibre';const beginning=Date.now();
  for(const to of handoffSequence){
    stage=from+'-to-'+to;
    if(to!=='maplibre'&&!grants.some(row=>row.proof.provider===to))grants.push(await authorizeLiveCase({browser,context,page,
      credentials:args.credentials,role:'admin',provider:to,caseName:'retained cross-provider native center handoff'}));
    await nativeMapSnapshot(page,from);
    await page.evaluate(mode=>{
      const map=window.__retentionNative[mode];
      if(mode==='maplibre'){const c=map.getCenter();map.jumpTo({center:[c.lng+.000023456789,c.lat-.000015432109]});}
      else if(mode==='google-maps')map.center={...map.center,lng:map.center.lng-.000022345678,lat:map.center.lat+.000024321098};
      else{map.camera.moveRight(3);map.render();}
    },from);
    if(from==='google-maps')await waitGoogleCameraSettled(page);
    const before=await nativeMapSnapshot(page,from);await select(to);
    if(to==='cesium-ion')assert(cesiumTiles>0,'Real Cesium-brokered Google tiles are required');
    if(to==='google-maps'){
      const frame=await googleMapFrame(page);await frame.waitForFunction(()=>{const s=window.__rockdevGoogleLive?.snapshot();return s?.native&&s.connected&&s.steady&&s.draws>0&&s.textures>0;},undefined,{timeout:45000});
      record('google-native-pixels',await googleVisibleMapPixels(page));record('google-native-credits',await googleLiveCredits(page));
    }
    const after=await nativeMapSnapshot(page,to,before.center),degreeError=Math.max(...before.center.map((value,index)=>Math.abs(value-after.center[index])));
    assert(degreeError<=1e-7&&!after.googleContractMock);
    if(to!=='maplibre')assert(after.sameNative);
    if(to!=='google-maps')assert(after.pixelError<=1);
    handoffs.push({from,to,before:before.center,after:after.center,degreeError,pixelError:after.pixelError,
      sameNative:after.sameNative,googleContractMock:after.googleContractMock,passed:true});record(stage,handoffs.at(-1));from=to;
  }
  assert.equal(starts.length,2);assert(cesiumTiles>0);providerPixels=true;
  stage='offline-retention';await context.setOffline(true);await page.waitForFunction(()=>!navigator.onLine);
  offlineRetained=await page.evaluate(()=>!window.__retentionNative['cesium-ion'].isDestroyed()&&window.__retentionNative['google-maps'].isConnected);
  assert(offlineRetained);await context.setOffline(false);await page.waitForFunction(()=>navigator.onLine);
  // Keep both paid contexts for a real five-minute session, including all
  // previous switching time. Every later switch must still use those objects.
  stage='long-session-retention';while(Date.now()-beginning<5*60000)await page.waitForTimeout(Math.min(15000,5*60000-(Date.now()-beginning)));
  for(const mode of ['cesium-ion','google-maps','maplibre']){await select(mode);const snapshot=await nativeMapSnapshot(page,mode);if(mode!=='maplibre')assert(snapshot.sameNative);}
  assert.equal(starts.length,2);longSessionRetained=true;assert.deepEqual(errors,[]);assert.deepEqual(blockedWrites,[]);
  record(stage,{retainedMinutes:(Date.now()-beginning)/60000,starts:2});
}catch(error){failed=true;checks.push({name:stage,passed:false,diagnostic:safeGoogleError(error)});console.log(JSON.stringify({failedAt:stage,error:safeGoogleError(error)}));}
finally{
  for(const grant of grants)try{await grant.revoke();}catch{failed=true;checks.push({name:'grant-revocation',passed:false});}
  await context?.close().catch(()=>{});await browser?.close().catch(()=>{});
  const report={accepted:!failed,failed,diagnosticOnly:false,sourceCommit,runnerCommit,sourceProof,renderingProfile,authenticated,
    fixtureResponses:false,fieldWrites:0,errors,blockedWrites,starts,development:grants.map(grant=>grant.proof),handoffs,checks,
    offlineRetained,providerPixels,longSessionRetained};
  try{validateLiveMapHandoff(report,sourceCommit,runnerCommit);}catch(error){report.accepted=false;report.failed=true;report.validationError=safeGoogleError(error);}
  await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  console.log(JSON.stringify({accepted:report.accepted,paidStarts:starts.length,report:join(args.output,'report.json')}));if(!report.accepted)process.exitCode=1;
}
