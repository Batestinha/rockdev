import assert from 'node:assert/strict';
import {join} from 'node:path';
import {openMapControls} from './live-map-controls.mjs';
import {nativeMapSnapshot} from './map-retention-browser-checks.mjs';

/** Synthetic sensors only. The production hook, controls, cameras and overlays run unchanged. */
export function installLocationFixture(){
  const callbacks=new Map();let next=0;
  const fixture=window.__locationFixture={starts:0,clears:0,permissions:0,active:()=>callbacks.size,
    fix:(lng,lat,accuracy=8,heading=90)=>{for(const {success} of callbacks.values())success({timestamp:Date.now(),
      coords:{longitude:lng,latitude:lat,accuracy,heading,speed:1,altitude:null,altitudeAccuracy:null}});},
    error:code=>{for(const {error} of callbacks.values())error?.({code,message:'Synthetic permission outcome'});}};
  Object.defineProperty(navigator,'geolocation',{configurable:true,value:{
    watchPosition:(success,error)=>{fixture.starts++;callbacks.set(++next,{success,error});return next;},
    clearWatch:id=>{fixture.clears++;callbacks.delete(id);},
  }});
  class Orientation extends Event {static requestPermission(){fixture.permissions++;return Promise.resolve('granted');}}
  window.DeviceOrientationEvent=Orientation;
}
const camera=async(page,mode)=>page.evaluate(mode=>{
  const native=window.__retentionNative[mode];
  if(mode==='maplibre')return {...native.getCenter(),zoom:native.getZoom(),bearing:native.getBearing()};
  if(mode==='google-maps')return {center:{...native.center},range:native.range,heading:native.heading,tilt:native.tilt};
  const c=native.camera;return {position:{...c.positionWC},direction:{...c.directionWC},up:{...c.upWC}};
},mode);
export async function runWorkspaceLocationChecks(page,{functional,output,counts}){
  await openMapControls(page);
  const enable=page.getByRole('switch',{name:'Enable 3D view',exact:true});
  if(await enable.isChecked())await enable.click();
  await page.locator('[data-map-renderer="maplibre"]:not([hidden])').waitFor();
  await page.locator('[data-map-renderer="maplibre"] canvas.maplibregl-canvas').waitFor();
  await nativeMapSnapshot(page,'maplibre');
  await page.evaluate(()=>window.__retentionNative.maplibre.jumpTo({bearing:35,zoom:17}));await page.waitForTimeout(700);
  const initialUrl=page.url(),initial=await camera(page,'maplibre');
  const locate=page.locator('.workspace-location-button');
  assert.equal(await page.evaluate(()=>window.__locationFixture.starts),0,'Sensors require a deliberate tap');
  const size=await locate.boundingBox();assert.equal(size.width,44);assert.equal(size.height,44);
  await locate.click();await page.waitForFunction(()=>window.__locationFixture.active()===1);
  assert.equal(await page.evaluate(()=>window.__locationFixture.permissions),1,'Compass permission begins in the tap');
  await page.evaluate(()=>window.__locationFixture.fix(-9.1497,38.7501));
  await page.waitForFunction(()=>document.querySelector('.workspace-location-button')?.dataset.active==='true');
  await page.waitForTimeout(900);
  const first=await camera(page,'maplibre');assert(Math.abs(first.lng+9.1497)<.00001&&Math.abs(first.lat-38.7501)<.00001);
  assert.equal(first.zoom,initial.zoom);assert.equal(first.bearing,initial.bearing);assert.equal(page.url(),initialUrl,'GPS recenter must not write the URL');
  await page.evaluate(()=>window.__locationFixture.fix(-9.1494,38.7502));await page.waitForTimeout(450);
  assert.deepEqual(await camera(page,'maplibre'),first,'Movement changes only the marker');assert.equal(page.url(),initialUrl);
  await locate.click();await page.waitForTimeout(900);assert(Math.abs((await camera(page,'maplibre')).lng+9.1494)<.00001);
  await page.locator('[data-map-renderer="maplibre"] [data-rockdev-location]').waitFor({state:'visible'});
  await page.screenshot({path:join(output,'location-maplibre.png')});
  const selects=async name=>{
    await openMapControls(page);
    const enable=page.getByRole('switch',{name:'Enable 3D view',exact:true});if(!await enable.isChecked())await enable.click();
    if(name!=='Cesium ion'){
      // Renderer testing lives in Administration → Providers and diagnostics.
      const renderer=page.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'Development renderer',exact:true})});
      if(!await renderer.isVisible())await page.locator('.workspace-account-actions button').filter({hasText:'Administration'}).first().click();
      await renderer.locator('.ant-select-selector').click();
      await page.locator('.ant-select-item-option').filter({hasText:name}).click();
    }
    if(name==='Cesium ion')await page.waitForFunction(()=>window.__rockdevCesiumDiagnostics?.().phase==='ready',undefined,{timeout:60000});
    else await page.waitForFunction(()=>document.querySelector('[data-map-renderer="google-maps"] iframe')?.contentWindow?.__rockdevGoogleFixture?.creations===1);
    await page.waitForTimeout(1200);
  };
  for(const [name,mode] of [['Cesium ion','cesium-ion'],['Google Maps 3D','google-maps']]){
    await selects(name);await nativeMapSnapshot(page,mode);
    const before=await camera(page,mode),url=page.url(),admissions=counts();
    await page.evaluate(()=>window.__locationFixture.fix(-9.1492,38.7503));await page.waitForTimeout(500);
    assert.deepEqual(await camera(page,mode),before,'GPS must not move '+mode);assert.equal(page.url(),url);
    assert.equal(await page.evaluate(()=>window.__locationFixture.starts),1,'Renderer changes share the existing GPS watcher');
    assert.deepEqual(counts(),admissions,'Sensor changes must not open a 3D session');
    const present=await page.evaluate(mode=>{
      const native=window.__retentionNative[mode];
      if(mode==='google-maps')return [...native.querySelectorAll('[data-rockdev-location]')].some(n=>n.style.display==='block');
      return Array.from({length:native.dataSources.length},(_,i)=>native.dataSources.get(i)).some(s=>s.name==='My location'&&s.entities.getById('rockdev-location-dot')?.show);
    },mode);assert(present,'Shared location overlay visible in '+mode);
    await locate.click();await page.waitForTimeout(1000);assert.notDeepEqual(await camera(page,mode),before,'Tap recenters '+mode);
    assert.equal(page.url(),url);await page.screenshot({path:join(output,'location-'+mode+'.png')});
  }
  // A second tap while centred on the current fix turns location off.
  await locate.click();await page.waitForFunction(()=>window.__locationFixture.active()===0);
  const beforeDenied=await camera(page,'google-maps');await locate.click();await page.waitForFunction(()=>window.__locationFixture.active()===1);
  await page.evaluate(()=>window.__locationFixture.error(1));await page.getByRole('button',{name:'Location permission denied',exact:true}).waitFor();
  assert.deepEqual(await camera(page,'google-maps'),beforeDenied,'Denied permission cannot move the camera');
  await locate.click();await page.waitForFunction(()=>window.__locationFixture.active()===0);
  const stored=await page.evaluate(()=>JSON.stringify({...localStorage,...sessionStorage}));
  for(const coordinate of ['-9.1497','-9.1494','-9.1492'])assert(!stored.includes(coordinate),'Sensor coordinates must remain in memory');
  functional.push('one shared GPS watcher; first-tap and explicit recenter; movement leaves all three cameras and URL unchanged; retained 3D sessions; permission denial and tap-to-turn-off; no persisted sensor coordinates');
}
