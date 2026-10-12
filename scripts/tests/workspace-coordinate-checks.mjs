import assert from 'node:assert/strict';
import {coordinateReads} from './workspace-coordinate-fixture.mjs';
export async function runCoordinateChecks({cdp,evaluate,eventually,record,click}){
  const context=async(lon=-9.09,lat=38.44)=>{
    await evaluate(`(()=>{const m=window.workspaceDiscoveryFixture.map;m.fire('contextmenu',{lngLat:{lng:${lon},lat:${lat}},point:m.project([${lon},${lat}]),preventDefault(){},originalEvent:{preventDefault(){}}});})()`);
    await eventually(()=>evaluate("!!document.querySelector('.map-context-menu')"));
  };
  const action=async label=>{
    await evaluate(`(()=>{const b=[...document.querySelectorAll('.map-context-menu button')].find(b=>b.textContent===${JSON.stringify(label)});if(!b)throw Error('Missing menu action');b.click();})()`);
  };
  await eventually(()=>evaluate("window.workspaceDiscoveryFixture.map?.loaded()&&!window.workspaceDiscoveryFixture.map.isMoving()"));
  await evaluate("new Promise(resolve=>setTimeout(resolve,400))");
  await context();
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.map-context-menu button')].map(b=>[...b.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join(''))"),['38.440000, -9.090000','Propose a place here','Route from here','Route to here','Open details','Measure distance']);
  assert.equal(coordinateReads.length,0,'Opening the menu must not acquire context');
  await evaluate("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.copiedCoordinate=text;}}});document.querySelector('.map-context-coordinate').click()");
  await eventually(()=>evaluate("document.querySelector('.map-context-coordinate').textContent.includes('Copied')"));
  assert.equal(await evaluate('window.copiedCoordinate'),'38.440000, -9.090000');
  await action('Open details');
  await eventually(()=>evaluate("document.querySelector('.coordinate-details-panel')?.innerText.includes('parcel-123')"));
  assert.equal(await evaluate("!!document.querySelector('.map-context-menu')"),false);
  const text=await evaluate("document.querySelector('.coordinate-details-panel').innerText");
  for(const expected of ['Geology','ICNF','Fixture protected area','6.1.1.1','Matos','Inculto likely','State','Domínio privado do Estado'])assert(text.includes(expected),expected);
  assert.equal(coordinateReads.filter(r=>r.path.includes('land-context')).length,2);
  assert.equal(await evaluate("document.querySelector('#workspace-context').hidden"),false);
  assert(await evaluate("(async()=>{const data=await window.workspaceDiscoveryFixture.map.getSource('rockdev-thematic').getData();return data.features.some(f=>f.id==='coordinate-details');})()"));
  await record('ordered-lazy-menu-and-four-coordinate-sections',true);
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await eventually(()=>evaluate("document.documentElement.scrollWidth<=innerWidth"));
  assert(await evaluate("(()=>{const r=document.querySelector('#workspace-context').getBoundingClientRect();return r.bottom<=innerHeight+1&&r.height>200;})()"));
  await click('.coordinate-details-panel [aria-label="Close selection"]');
  await context();await action('Measure distance');
  const add=async(lng,lat)=>evaluate(`(()=>{const m=window.workspaceDiscoveryFixture.map;m.fire('click',{lngLat:{lng:${lng},lat:${lat}},point:m.project([${lng},${lat}]),originalEvent:{target:m.getCanvas()}});})()`);
  await add(-9.08,38.44);await add(-9.08,38.45);
  await eventually(()=>evaluate("document.querySelectorAll('.map-distance-panel li').length===2"));
  assert.equal(await evaluate("(async()=>{const data=await window.workspaceDiscoveryFixture.map.getSource('rockdev-thematic').getData();return data.features.filter(f=>f.properties.label).length;})()"),3);
  await evaluate("[...document.querySelectorAll('.map-distance-panel button')].find(b=>b.textContent==='Undo').click()");
  await eventually(()=>evaluate("document.querySelectorAll('.map-distance-panel li').length===1"));
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await eventually(()=>evaluate("document.querySelector('.map-distance-panel').innerText.includes('Measurement finished.')"));
  await context(-9.1,38.43);await action('Measure distance');
  await eventually(()=>evaluate("document.querySelectorAll('.map-distance-panel li').length===0"));
  await evaluate("[...document.querySelectorAll('.map-distance-panel button')].find(b=>b.textContent==='Clear').click()");
  await eventually(()=>evaluate("!document.querySelector('.map-distance-panel')"));
  await record('mobile-sheet-and-multipoint-distance-lifecycle',true);
  await context();await evaluate("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw Error('Denied');}}});document.querySelector('.map-context-coordinate').click()");
  await eventually(()=>evaluate("!!document.querySelector('.map-context-menu input[readonly]')"));
  assert.equal(await evaluate("document.querySelector('.map-context-menu input').value"),'38.440000, -9.090000');
  await record('clipboard-denial-retains-selectable-coordinates',true);
  await action('Propose a place here');
  await eventually(()=>evaluate("!!document.querySelector('.create-location-card input[id$=name]')"));
  await evaluate("(()=>{const input=document.querySelector('.create-location-card input[id$=name]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Retained coordinate draft');input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})()");
  await context(-9.12,38.42);await action('Open details');
  await eventually(()=>evaluate("document.querySelector('.coordinate-details-panel')?.innerText.includes('38.420000')"));
  await click('.coordinate-details-panel [aria-label="Close selection"]');
  assert.equal(await evaluate("document.querySelector('.create-location-card input[id$=name]').value"),'Retained coordinate draft');
  await record('coordinate-panel-preserves-place-draft',true);

}
