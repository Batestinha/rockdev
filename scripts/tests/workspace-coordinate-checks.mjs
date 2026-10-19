import assert from 'node:assert/strict';
import {coordinateReads,landTileReads,landTileModes} from './workspace-coordinate-fixture.mjs';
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
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.map-context-menu button')].map(b=>[...b.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join(''))"),['38.440000, -9.090000','Add boulder here','Mark scouting area here','Route from here','Route to here','Open details','Measure distance']);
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
  await evaluate(`(()=>{document.querySelector('.rockdev-map-legend').open=true;document.querySelector('[data-map-control-section="environment"]').open=true;})()`);
  await eventually(()=>evaluate("document.querySelector('.thematic-layer-panel')?.innerText.includes('Land ownership')"));
  await evaluate(`document.querySelectorAll('[data-map-control-section]').forEach(e=>{e.open=e.dataset.mapControlSection==='environment';})`);
  const controls=await evaluate("[...document.querySelectorAll('.thematic-layer-panel label')].map(e=>e.innerText)");
  assert.deepEqual(controls,['ICNF','Land classification','Land ownership']);
  assert(!await evaluate("document.querySelector('.thematic-layer-panel').innerText.includes('READY')"));
  const toggle=label=>evaluate(`(()=>{const element=[...document.querySelectorAll('.thematic-layer-panel label')].find(e=>e.innerText===${JSON.stringify(label)});element.querySelector('input').click();})()`);
  await evaluate("void window.workspaceDiscoveryFixture.map.jumpTo({center:[-9.09,38.44],zoom:9})");
  await eventually(()=>evaluate("window.workspaceDiscoveryFixture.map.getZoom()===9&&!window.workspaceDiscoveryFixture.map.isMoving()"));
  await evaluate("new Promise(resolve=>setTimeout(resolve,350))");
  await toggle('Land classification');
  await eventually(()=>evaluate("(async()=>{const d=await window.workspaceDiscoveryFixture.map.getSource('rockdev-thematic').getData();return d.features.some(f=>f.properties.color==='#a6a052');})()"));
  assert(await evaluate("window.workspaceDiscoveryFixture.map.getZoom()>=12"));
  assert(await evaluate("Math.abs(window.workspaceDiscoveryFixture.map.getCenter().lng+9.09)<1e-8&&Math.abs(window.workspaceDiscoveryFixture.map.getCenter().lat-38.44)<1e-8"));
  await toggle('Land classification');
  await evaluate("void window.workspaceDiscoveryFixture.map.jumpTo({zoom:9})");
  await evaluate("new Promise(resolve=>setTimeout(resolve,350))");
  await toggle('Land ownership');
  await eventually(()=>evaluate("(async()=>{const d=await window.workspaceDiscoveryFixture.map.getSource('rockdev-thematic').getData();return d.features.some(f=>f.properties.color==='#3fa787')&&!d.features.some(f=>f.properties.color==='#a6a052');})()"));
  assert(await evaluate("window.workspaceDiscoveryFixture.map.getZoom()>=10"));
  assert(landTileReads.some(r=>r.kind==='classification')&&landTileReads.some(r=>r.kind==='ownership'));
  await record('land-toggles-zoom-from-overview-and-render-around-current-centre',true,{tileReads:landTileReads.slice()});
  await evaluate("void window.workspaceDiscoveryFixture.map.jumpTo({zoom:9})");
  await eventually(()=>evaluate("document.querySelector('.thematic-layer-panel').innerText.includes('Show on map')"));
  await evaluate("[...document.querySelectorAll('.thematic-layer-panel button')].find(b=>b.innerText==='Show on map').click()");
  await eventually(()=>evaluate("(async()=>{const d=await window.workspaceDiscoveryFixture.map.getSource('rockdev-thematic').getData();return d.features.some(f=>f.properties.color==='#3fa787');})()"));
  await toggle('Land ownership');landTileModes.ownership='empty';await toggle('Land ownership');
  await eventually(()=>evaluate("document.querySelector('.thematic-layer-panel').innerText.includes('No ownership evidence in this area.')"));
  await toggle('Land ownership');landTileModes.ownership='error';await toggle('Land ownership');
  await eventually(()=>evaluate("document.querySelector('.thematic-layer-panel').innerText.includes('Map layer could not load.')"));
  landTileModes.ownership='ready';
  await evaluate("[...document.querySelectorAll('.thematic-layer-panel button')].find(b=>b.innerText==='Retry').click()");
  await eventually(()=>evaluate("(async()=>{const d=await window.workspaceDiscoveryFixture.map.getSource('rockdev-thematic').getData();return d.features.some(f=>f.properties.color==='#3fa787');})()"));
  await record('land-layer-zoom-action-empty-coverage-and-retry',true);
  for(const theme of ['dark','light']){
    await evaluate(`(()=>{document.cookie='topomare-ui-preferences-v1='+encodeURIComponent(JSON.stringify({version:1,theme:${JSON.stringify(theme)},language:'en'}))+'; Path=/';window.dispatchEvent(new Event('focus'));})()`);
    await evaluate("new Promise(resolve=>setTimeout(resolve,500))");
    const contrast=await evaluate(`(()=>{
      const luminance=rgb=>rgb.match(/[0-9.]+/g).slice(0,3).map(Number).map(c=>{const v=c/255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((s,c,i)=>s+c*[.2126,.7152,.0722][i],0);
      return [...document.querySelectorAll('.coordinate-detail-section article')].flatMap(article=>{
        const bg=luminance(getComputedStyle(article).backgroundColor);
        return [article,...article.querySelectorAll('strong,p,small,a,summary')].map(e=>{const fg=luminance(getComputedStyle(e).color);return {text:e.textContent.slice(0,50),ratio:(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)};});});
    })()`);
    assert(contrast.length>8);for(const item of contrast)assert(item.ratio>=4.5,theme+' contrast '+JSON.stringify(item));
    await record('readable-coordinate-cards-'+theme,true,{contrast});
  }
  await evaluate("(()=>{document.cookie='topomare-ui-preferences-v1='+encodeURIComponent(JSON.stringify({version:1,theme:'dark',language:'en'}))+'; Path=/';window.dispatchEvent(new Event('focus'));})()");
  await toggle('Land ownership');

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
  await action('Add boulder here');
  await eventually(()=>evaluate("!!document.querySelector('.create-location-card input[id$=name]')"));
  await evaluate("(()=>{const input=document.querySelector('.create-location-card input[id$=name]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Retained coordinate draft');input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})()");
  await context(-9.12,38.42);await action('Open details');
  await eventually(()=>evaluate("document.querySelector('.coordinate-details-panel')?.innerText.includes('38.420000')"));
  await click('.coordinate-details-panel [aria-label="Close selection"]');
  assert.equal(await evaluate("document.querySelector('.create-location-card input[id$=name]').value"),'Retained coordinate draft');
  await record('coordinate-panel-preserves-place-draft',true);

}
