import assert from 'node:assert/strict';
import {join} from 'node:path';
import {navigationPortugalFixture} from './navigation-portugal-fixture.mjs';
import {nativeMapSnapshot} from './map-retention-browser-checks.mjs';

export async function runActiveNavigationChecks(page,{panel,start,output,setGeolocation}){
  const fixture=await navigationPortugalFixture();
  const steps=fixture.routes[0].legs[0].steps;
  // Model a running GPS source, including while screenshots/gestures execute.
  let location,pending=Promise.resolve();
  const deliver=()=>{
    const fix=location;if(!fix)return pending;
    pending=pending.then(()=>setGeolocation(fix));return pending;
  };
  const heartbeat=setInterval(()=>{void deliver().catch(()=>{});},1000);
  const locate=async(index,accuracy)=>{
    const [longitude,latitude]=steps[index].maneuver.location;
    location={longitude,latitude,accuracy};await deliver();return [longitude,latitude];
  };
  const centered=async(coordinate,precise)=>{await nativeMapSnapshot(page,'maplibre');return page.waitForFunction(({coordinate,precise})=>{
    const map=window.__retentionNative.maplibre,{lng,lat}=map.getCenter(),zoom=map.getZoom();
    return Math.abs(lng-coordinate[0])<.00002&&Math.abs(lat-coordinate[1])<.00002&&(precise?zoom>=16:zoom<16);
  },{coordinate,precise},{timeout:60000});};
  const progress=panel.locator('p').filter({hasText:/^\d+ m · [\d.]+ km · \d+ min$/});
  const changedProgress=async previous=>page.waitForFunction(previous=>Array.from(document.querySelectorAll('.rockdev-navigation-panel p'))
    .some(p=>/^\d+ m · [\d.]+ km · \d+ min$/.test(p.textContent)&&p.textContent!==previous),previous,{timeout:60000});
  try{
  const first=await locate(0,1200);
  await start.click();await panel.getByRole('button',{name:'Recenter',exact:true}).waitFor();
  await panel.getByText('Showing your approximate location',{exact:true}).waitFor();
  await panel.getByText('Location accuracy: about 1200 m',{exact:true}).waitFor();
  assert.equal(await progress.count(),0,'Approximate positions must not claim turn progress');
  assert.equal(await panel.getByText(steps[0].maneuver.instruction,{exact:true}).count(),0,'Do not show a stale first maneuver as live guidance');
  await centered(first,false);
  await page.locator('[data-map-renderer="maplibre"] [data-rockdev-location]').waitFor({state:'visible'});
  await page.screenshot({path:join(output,'navigation-approximate-mobile.png'),timeout:60000});
  await locate(0,5);await centered(first,true);await progress.waitFor();
  const initial=await progress.innerText();
  const next=await locate(4,5);await centered(next,true);
  await changedProgress(initial);
  assert.equal(await panel.getByRole('alert').count(),0);
  const canvas=page.locator('[data-map-renderer="maplibre"] canvas.maplibregl-canvas'),box=await canvas.boundingBox();assert(box);
  // Pan in the open upper map: on phones the guidance card occupies the lower left.
  await page.mouse.move(box.x+box.width*.45,box.y+box.height*.32);await page.mouse.down();
  await page.mouse.move(box.x+box.width*.7,box.y+box.height*.38,{steps:12});await page.mouse.up();
  await page.waitForFunction(next=>{
    const {lng,lat}=window.__retentionNative.maplibre.getCenter();
    return Math.abs(lng-next[0])+Math.abs(lat-next[1])>.0001;
  },next,{timeout:60000});
  // The native camera settles before checking that a new fix respects panning.
  await page.waitForTimeout(700);
  const panned=await nativeMapSnapshot(page,'maplibre'),url=page.url();
  const moving=await locate(6,7);
  // Confirm receipt of this fix independently of rounded maneuver distances.
  await panel.getByText('Location accuracy: about 7 m',{exact:true}).waitFor();await page.waitForTimeout(700);
  assert.deepEqual((await nativeMapSnapshot(page,'maplibre')).center,panned.center,'GPS must not undo an intentional map pan');
  assert.equal(page.url(),url,'GPS updates must not enter the URL');
  await panel.getByRole('button',{name:'Recenter',exact:true}).click();await centered(moving,true);
  await page.screenshot({path:join(output,'navigation-active-mobile.png'),timeout:60000});
  await page.evaluate(()=>{
    document.cookie='topomare-ui-preferences-v1='+encodeURIComponent(JSON.stringify({version:1,theme:'dark',language:'pt'}))+'; Path=/';
    window.dispatchEvent(new Event('focus'));
  });
  await locate(6,1200);
  await panel.getByText('Precisão da localização: cerca de 1200 m',{exact:true}).waitFor();
  await panel.getByText('A mostrar a sua localização aproximada',{exact:true}).waitFor();
  assert.equal(await progress.count(),0);
  await page.screenshot({path:join(output,'navigation-approximate-pt.png'),timeout:60000});
  await page.evaluate(()=>{
    document.cookie='topomare-ui-preferences-v1='+encodeURIComponent(JSON.stringify({version:1,theme:'dark',language:'en'}))+'; Path=/';
    window.dispatchEvent(new Event('focus'));
  });
  await locate(6,5);await centered(moving,true);await progress.waitFor();
  await panel.getByRole('button',{name:'Stop navigation',exact:true}).click();
  }finally{clearInterval(heartbeat);await pending;}
}
