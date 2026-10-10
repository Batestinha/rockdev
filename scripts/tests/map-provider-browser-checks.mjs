import assert from 'node:assert/strict';
import {nativeMapSnapshot} from './map-retention-browser-checks.mjs';
import {openMapControls} from './live-map-controls.mjs';

export async function nativeZoomSnapshot(page,mode){
  const snapshot=await nativeMapSnapshot(page,mode);
  const scale=await page.evaluate(mode=>{
    const native=window.__retentionNative[mode];
    if(mode==='maplibre')return {zoom:native.getZoom(),moving:native.isMoving()};
    let latitude,range,height,fov;
    if(mode==='google-maps'){
      latitude=native.center.lat;range=native.range;height=native.clientHeight;fov=native.fov*Math.PI/180;
    }else{
      const scene=native.scene,canvas=native.canvas,tiles=Array.from({length:scene.primitives.length},(_,i)=>scene.primitives.get(i)).find(p=>p._root&&typeof p.getHeight==='function');
      const hit=tiles.pick(native.camera.getPickRay({x:canvas.clientWidth/2,y:canvas.clientHeight/2}),scene._frameState);
      assertHit(hit);
      latitude=scene.mapProjection.ellipsoid.cartesianToCartographic(hit).latitude*180/Math.PI;
      const eye=native.camera.positionWC;range=Math.hypot(eye.x-hit.x,eye.y-hit.y,eye.z-hit.z);height=canvas.clientHeight;fov=native.camera.frustum.fovy;
    }
    const metresPerPixel=range*2*Math.tan(fov/2)/height;
    return {zoom:Math.log2(40075016.686*Math.cos(latitude*Math.PI/180)/(512*metresPerPixel)),range,height,fov,metresPerPixel};
    function assertHit(hit){if(!hit)throw Error('Zoom verification requires the rendered ground surface');}
  },mode);
  return {...snapshot,...scale};
}
export async function waitForNativeZoom(page,mode,expected,tolerance=.005){
  let last;
  for(let attempt=0;attempt<40;attempt++){
    await page.waitForTimeout(250);last=await nativeZoomSnapshot(page,mode);
    if(!last.moving&&Math.abs(last.zoom-expected)<tolerance)return last;
  }
  assert.fail(`${mode} did not settle at zoom ${expected}: ${JSON.stringify(last)}`);
}

export async function runMapProviderChecks(page,{functional,checks,counts,setBudgetZero,restoreBudget,refreshConfiguration,setAdmin,refineTerrain}){
  const admin=async()=>{
    await page.locator('.rockdev-map-legend > summary').waitFor();
    // Bootstrap arrives after the map shell. Wait for the authorized controls
    // before deciding whether Administration has already reopened on reload.
    await page.getByRole('button',{name:'Administration',exact:true,includeHidden:true}).first().waitFor({state:'attached'});
    const header=page.locator('.ant-collapse-header').filter({hasText:/^Map behavior$/});
    // A responsive breakpoint can reopen the retained Administration drawer.
    // Use that surface directly; its resize handle legitimately covers the
    // account menu while the drawer is nearly full.
    if(await header.isVisible()){
      if(await header.getAttribute('aria-expanded')!=='true')await header.click();
      await page.getByRole('combobox',{name:'3D provider',exact:true}).waitFor();return;
    }
    const account=page.getByRole('button',{name:'Account and settings',exact:true});
    if(await account.isVisible()&&await account.getAttribute('aria-expanded')!=='true')await account.click();
    await page.getByRole('button',{name:'Administration',exact:true}).click();
    if(await header.getAttribute('aria-expanded')!=='true')await header.click();
    await page.getByRole('combobox',{name:'3D provider',exact:true}).waitFor();
  };
  const choose=async name=>{
    await page.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'3D provider',exact:true})}).locator('.ant-select-selector').click();
    await page.locator('.ant-select-item-option').filter({hasText:new RegExp('^'+name+'$')}).click();
  };
  const close=async()=>{
    const button=page.getByRole('button',{name:/^Hide (side )?panel$/});if(await button.isVisible())await button.click();
  };
  const open=async mode=>{
    await page.getByRole('button',{name:'Open selected 3D view',exact:true}).click();
    if(mode==='cesium-ion')await page.waitForFunction(()=>window.__rockdevCesiumDiagnostics?.().phase==='ready',undefined,{timeout:60000});
    else await page.waitForFunction(()=>document.querySelector('[data-map-renderer="google-maps"] iframe')?.contentWindow?.__rockdevGoogleFixture?.creations===1);
    await close();await page.waitForTimeout(1500);
  };
  const assertCentre=(a,b)=>{
    const error=Math.max(...a.map((value,i)=>Math.abs(value-b[i])));
    assert(error<1e-7,'Switch/zoom must preserve the geographic centre: '+JSON.stringify({before:a,after:b,error}));
  };
  const zoom=async mode=>{
    const before=await nativeZoomSnapshot(page,mode);
    const slot=mode==='google-maps'?page.frameLocator('[data-map-renderer="google-maps"] iframe'):page.locator(`[data-map-renderer="${mode}"]`);
    await slot.getByRole('button',{name:'Zoom in',exact:true}).click();
    const after=await waitForNativeZoom(page,mode,before.zoom+1);
    assert(Math.abs(after.zoom-before.zoom-1)<.005,`${mode} zoom + must be one level: ${before.zoom} → ${after.zoom}`);assertCentre(before.center,after.center);
    await slot.getByRole('button',{name:'Zoom out',exact:true}).click();
    const restored=await waitForNativeZoom(page,mode,before.zoom);assertCentre(before.center,restored.center);
    checks.push({check:'native-zoom-buttons',mode,before,after,restored,googleContractMock:mode==='google-maps',passed:true});
    console.log(JSON.stringify({check:'native-zoom-buttons',mode,zoomBefore:before.zoom,zoomAfter:after.zoom,passed:true}));
  };
  await page.locator('[data-map-renderer="maplibre"] canvas').waitFor();await page.waitForTimeout(1500);
  await zoom('maplibre');
  await admin();assert.deepEqual(counts(),{'cesium-ion':0,'google-maps':0});
  await choose('Google Maps 3D');await page.waitForTimeout(200);assert.deepEqual(counts(),{'cesium-ion':0,'google-maps':0});
  const before=await nativeMapSnapshot(page,'maplibre');await open('google-maps');
  assertCentre(before.center,(await nativeMapSnapshot(page,'google-maps')).center);
  assert.deepEqual(counts(),{'cesium-ion':0,'google-maps':1});await zoom('google-maps');
  functional.push('Administration opens Google first with normal daily budget and no development grant; selecting alone spends no start');
  await openMapControls(page);await page.getByRole('switch',{name:'Enable 3D view',exact:true}).click();
  await page.getByRole('switch',{name:'Enable 3D view',exact:true}).click();await page.waitForTimeout(1000);
  assert((await nativeMapSnapshot(page,'google-maps')).sameNative);assert.deepEqual(counts(),{'cesium-ion':0,'google-maps':1});
  await admin();await choose('Cesium ion');setBudgetZero();await refreshConfiguration();
  assert(await page.getByRole('button',{name:'Open selected 3D view',exact:true}).isDisabled());
  assert.deepEqual(counts(),{'cesium-ion':0,'google-maps':1});
  functional.push('Pinned unavailable Cesium is blocked instead of opening retained Google or spending a new start');
  restoreBudget();await refreshConfiguration();
  const outgoingGoogle=await nativeMapSnapshot(page,'google-maps');
  await open('cesium-ion');
  const initialCesium=await nativeMapSnapshot(page,'cesium-ion');assertCentre(outgoingGoogle.center,initialCesium.center);
  if(refineTerrain){
    await refineTerrain();const refined=await nativeMapSnapshot(page,'cesium-ion');
    checks.push({check:'geographic-centre-through-terrain-refinement',before:initialCesium,after:refined,passed:
      Math.max(...initialCesium.center.map((v,i)=>Math.abs(v-refined.center[i])))<1e-7});
    assertCentre(initialCesium.center,refined.center);
    assert(refined.surfaceHeight-initialCesium.surfaceHeight>35,'Refinement must genuinely raise the rendered owned surface');
    functional.push('Geographic centre preserved while delayed fine tiles raise the owned surface by forty metres');
  }
  await zoom('cesium-ion');
  setBudgetZero();await refreshConfiguration();
  let outgoingMode='cesium-ion';
  for(const [name,mode]of [['Google Maps 3D','google-maps'],['Cesium ion','cesium-ion']]){
    await admin();await choose(name);const before=await nativeMapSnapshot(page,outgoingMode);
    await open(mode);const after=await nativeMapSnapshot(page,mode);
    const degreeError=Math.max(...before.center.map((v,i)=>Math.abs(v-after.center[i])));
    checks.push({check:'retained-provider-centre',before,after,degreeError,passed:degreeError<1e-7&&after.sameNative});
    assertCentre(before.center,after.center);assert(after.sameNative);outgoingMode=mode;
    if(mode==='google-maps'){
      await page.evaluate(()=>{const map=window.__retentionNative['google-maps'];
        map.dispatchEvent(new Event('wheel',{bubbles:true}));map.center={lng:map.center.lng,lat:map.center.lat+.00003,altitude:map.center.altitude};});
      await page.waitForTimeout(250);
      const moved=await nativeMapSnapshot(page,mode);
      assert(Math.abs(moved.center[1]-after.center[1]-.00003)<1e-9,'Native wheel input must release the temporary camera target');
      functional.push('Native input releases the Google ground target instead of snapping back after the next steady event');
    }
  }
  assert.deepEqual(counts(),{'cesium-ion':1,'google-maps':1});
  functional.push('Both native maps survive administrator switching and are reusable with exhausted daily/monthly budgets');
  await page.setViewportSize({width:390,height:844});await page.waitForTimeout(500);await admin();await choose('Google Maps 3D');
  await page.getByRole('button',{name:'Open selected 3D view',exact:true}).scrollIntoViewIfNeeded();
  const box=await page.getByRole('button',{name:'Open selected 3D view',exact:true}).boundingBox();assert(box&&box.x>=0&&box.x+box.width<=390);
  await close();await admin();
  assert((await page.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'3D provider',exact:true})}).textContent()).includes('Google Maps 3D'));
  await page.reload();await admin();
  assert((await page.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'3D provider',exact:true})}).textContent()).includes('Google Maps 3D'));
  assert.deepEqual(counts(),{'cesium-ion':1,'google-maps':1});
  functional.push('Mobile selection is accessible; close/reopen/reload remembers the tab preference without auto-starting 3D');
  setAdmin(false);await page.reload();await page.locator('[data-map-renderer="maplibre"] canvas').waitFor();
  assert.equal(await page.getByRole('combobox',{name:'3D provider',exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'Administration',exact:true}).count(),0);
  functional.push('Non-administrators cannot access the provider-testing surface');
}
