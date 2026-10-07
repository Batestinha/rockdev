import assert from 'node:assert/strict';
import {navigationSector,navigationBoulder} from './workspace-map-navigation-fixtures.mjs';
export async function runMapNavigationChecks({cdp,evaluate,click,record,eventually,delay}){
  const map='window.workspaceDiscoveryFixture.map';
  const camera=()=>evaluate(`JSON.stringify([${map}.getCenter().toArray(),${map}.getZoom()])`);
  const detail='.workspace-detail-panel:not([hidden])';
  const title=()=>evaluate(`document.querySelector('${detail} .workspace-panel-title')?.textContent`);
  const tap=async coordinate=>{
    const point=await evaluate(`(()=>{const m=${map},p=m.project(${JSON.stringify(coordinate)}),r=m.getCanvas().getBoundingClientRect();return{x:r.x+p.x,y:r.y+p.y};})()`);
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
    await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
  };
  await eventually(()=>evaluate(`!!${map}?.getLayer('rockdev-places')`));
  await eventually(()=>evaluate(`(()=>{const m=${map};if(m.getZoom()!==16){m.jumpTo({center:[-9.091,38.441],zoom:16});return false;}
    return m.queryRenderedFeatures({layers:['rockdev-places']}).some(f=>f.properties.id==='${navigationSector.placeId}');})()`));
  await tap(navigationSector.labelPoint.coordinates);
  await eventually(async()=>await title()===navigationSector.name);
  await eventually(()=>evaluate(`${map}.getZoom()>=17&&${map}.queryRenderedFeatures({layers:['rockdev-places']}).some(f=>f.properties.id==='${navigationBoulder.placeId}')`));
  assert.equal(await evaluate(`[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Explore children')`),false);
  await record('container-click-directly-explores-children',true);
  // The candidate is exactly underneath this promoted detector-origin place.
  await tap(navigationBoulder.location.coordinates);
  await eventually(async()=>await title()===navigationBoulder.name);
  assert.equal(await evaluate(`new URL(location.href).searchParams.get('candidate')`),null);
  await record('promoted-human-place-wins-overlapping-candidate-click',true);
  await click(`${detail} .workspace-panel-heading-actions button:first-child`);
  await eventually(async()=>await title()===navigationSector.name);
  await delay(400);const beforeClose=await camera();
  await click(`${detail} [aria-label="Close selection"]`);
  await eventually(()=>evaluate(`!document.querySelector('${detail}')`));
  assert.equal(await camera(),beforeClose);
  assert.equal(await evaluate(`new URL(location.href).searchParams.get('place')`),null);
  await record('back-restores-container-and-close-clears-without-camera-jump',true);
  await evaluate(`${map}.jumpTo({center:[-9.091,38.441],zoom:18});undefined`);
  await eventually(()=>evaluate(`${map}.queryRenderedFeatures({layers:['rockdev-detector-clusters']}).length>0`));
  await tap([-9.091,38.441]);
  await eventually(()=>evaluate(`document.querySelector('#workspace-context .discovery-map-choices')?.textContent.includes('3 nearby candidates')`));
  assert.equal(await evaluate(`!!document.querySelector('.rockdev-map-frame .discovery-map-choices')`),false);
  await click('#workspace-context .discovery-map-choices li button');
  await eventually(()=>evaluate(`!!new URL(location.href).searchParams.get('candidate')`));
  await click(`${detail} .workspace-panel-heading-actions button:first-child`);
  await eventually(()=>evaluate(`document.querySelector('#workspace-context .discovery-map-choices')?.textContent.includes('3 nearby candidates')`));
  await record('cluster-summary-in-panel-and-back-restores-summary',true);
  const groupCamera=await camera();await click(`${detail} [aria-label="Close selection"]`);
  await eventually(()=>evaluate(`!document.querySelector('${detail}')`));assert.equal(await camera(),groupCamera);
  await record('cluster-close-clears-visualization-without-navigation',true);
  await evaluate(`${map}.jumpTo({center:[-9.091,38.441],zoom:16});undefined`);
  await eventually(()=>evaluate(`${map}.queryRenderedFeatures({layers:['rockdev-places']}).some(f=>f.properties.id==='${navigationSector.placeId}')`));
  await tap(navigationSector.labelPoint.coordinates);
  await eventually(async()=>await title()===navigationSector.name);
  await click('[aria-label="Language"]');
  await eventually(()=>evaluate(`!!document.querySelector('.ant-select-item-option[title="Português"]')`));
  await click('.ant-select-item-option[title="Português"]');
  await eventually(async()=>await title()==='Navigation sector, Califórnia e Pedra do Sol');
  await record('merged-container-keeps-all-names-and-relocalizes-without-reload',true);
}
