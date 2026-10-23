import assert from 'node:assert/strict';
import {openMapControls} from './live-map-controls.mjs';
import {nativeMapSnapshot} from './map-retention-browser-checks.mjs';

/** Exercise the current provider controls against the compiled lazy workspace. */
export async function runLazyMapRetentionChecks(page,{functional,checks,counts}){
  assert.deepEqual(counts(),{'cesium-ion':0,'google-maps':0});
  assert.equal(await page.locator('[data-map-renderer="cesium-ion"] canvas,[data-map-renderer="google-maps"] iframe').count(),0);
  const choose=async mode=>{
    if(mode==='maplibre'){
      await openMapControls(page);
      const toggle=page.getByRole('switch',{name:'Enable 3D view',exact:true});if(await toggle.isChecked())await toggle.click();
      await page.locator('[data-map-renderer="maplibre"] canvas.maplibregl-canvas').waitFor();
    }else{
      await page.getByRole('button',{name:'Administration',exact:true}).click();
      await page.getByRole('button',{name:'Providers and diagnostics',exact:true}).click();
      await page.getByRole('combobox',{name:'3D provider',exact:true}).waitFor();
      await page.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'3D provider',exact:true})}).locator('.ant-select-selector').click();
      await page.locator('.ant-select-item-option').filter({hasText:mode==='cesium-ion'?/^Cesium ion$/:/^Google Maps 3D$/}).click();
      await page.getByRole('button',{name:'Open selected 3D view',exact:true}).click();
      if(mode==='cesium-ion'){await page.locator('.cesium-map-host').waitFor();assert((await page.locator('.cesium-map-host').boundingBox()).height>600,'Native 3D renderer must fill the explorer frame');await page.waitForFunction(()=>window.__rockdevCesiumDiagnostics?.().phase==='ready',undefined,{timeout:60000});}
      else await page.waitForFunction(()=>document.querySelector('[data-map-renderer="google-maps"] iframe')?.contentWindow?.__rockdevGoogleFixture?.creations===1);
      await page.getByRole('button',{name:'Close Administration',exact:true}).click();
    }
    await page.waitForTimeout(1500);
  };
  let from='maplibre';const initial=await nativeMapSnapshot(page,from,undefined,true);assert.deepEqual(initial.center,[-9.15,38.75]);
  for(const to of ['cesium-ion','google-maps','maplibre','google-maps','cesium-ion','maplibre']){
    const before=await nativeMapSnapshot(page,from);await choose(to);const after=await nativeMapSnapshot(page,to,before.center);
    const error=Math.max(...before.center.map((v,i)=>Math.abs(v-after.center[i])));
    assert(error<1e-7,'Deferred handoff changed the geographic center: '+JSON.stringify({from,to,error}));
    if(to!=='maplibre')assert(after.sameNative,'A previously admitted 3D renderer was recreated');
    checks.push({from,to,geographicError:error,sameNative:after.sameNative,googleContractMock:after.googleContractMock,passed:true});from=to;
  }
  assert.deepEqual(counts(),{'cesium-ion':1,'google-maps':1});
  functional.push('Lazy 3D views load only on first use, retain native instances across six switches and preserve the geographic camera');
}
