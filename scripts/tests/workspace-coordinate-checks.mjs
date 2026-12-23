import assert from 'node:assert/strict';
import {LAND_OVERLAYS} from '@topomare/rockdev-contracts';
import {coordinateReads,landTileReads,landTileModes} from './workspace-coordinate-fixture.mjs';
export async function runCoordinateChecks({cdp,evaluate,eventually,record,click}){
  // Native MVT layers render in MapLibre workers; they no longer copy land
  // polygons into the application's transient GeoJSON source.
  const landRendered=(kind,category,color)=>evaluate(`(()=>{
    const map=window.workspaceDiscoveryFixture.map;
    const source=Object.entries(map.getStyle().sources).find(([,s])=>s.type==='vector'&&s.tiles?.some(url=>url.includes(${JSON.stringify(LAND_OVERLAYS[kind].id)})))?.[0];
    if(!source||!map.isSourceLoaded(source)||!map.getLayer(source+'-fill'))return false;
    return JSON.stringify(map.getPaintProperty(source+'-fill','fill-color')).includes(${JSON.stringify(color)})&&
      map.queryRenderedFeatures({layers:[source+'-fill']}).some(f=>f.properties.category===${JSON.stringify(category)});
  })()`);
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
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.map-context-menu button')].map(b=>[...b.childNodes].filter(n=>n.nodeType===3).map(n=>n.textContent).join(''))"),['38.440000, -9.090000','Add climbing place here','Mark scouting area here','Route from here','Route to here','Open details','Measure distance']);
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
  await evaluate("document.querySelector('.rockdev-map-legend').open=true");
  await eventually(()=>evaluate("!!document.querySelector('[data-map-control-section=environment]')"));
  await evaluate("document.querySelector('[data-map-control-section=environment]').open=true");
  await eventually(()=>evaluate("document.querySelector('.thematic-layer-panel')?.innerText.includes('Land ownership')"));
  await evaluate(`document.querySelectorAll('[data-map-control-section]').forEach(e=>{e.open=e.dataset.mapControlSection==='environment';})`);
  const controls=await evaluate("[...document.querySelectorAll('.thematic-layer-panel .map-tool-toggle')].map(e=>e.innerText.trim())");
  assert.deepEqual(controls,['ICNF','Land classification','Land ownership']);
  assert(!await evaluate("document.querySelector('.thematic-layer-panel').innerText.includes('READY')"));
  const toggle=label=>evaluate(`(()=>{const element=[...document.querySelectorAll('.thematic-layer-panel .map-tool-toggle')].find(e=>e.innerText.trim()===${JSON.stringify(label)});element.querySelector('[role=switch]').click();})()`);
  await evaluate("void window.workspaceDiscoveryFixture.map.jumpTo({center:[-9.09,38.44],zoom:9})");
  await eventually(()=>evaluate("window.workspaceDiscoveryFixture.map.getZoom()===9&&!window.workspaceDiscoveryFixture.map.isMoving()"));
  await evaluate("new Promise(resolve=>setTimeout(resolve,350))");
  await toggle('Land classification');
  await eventually(()=>landRendered('classification','6','#a6a052'));
  // Land overlays render at every zoom from their detail levels, so a toggle never moves the camera.
  const unmoved="window.workspaceDiscoveryFixture.map.getZoom()===9&&Math.abs(window.workspaceDiscoveryFixture.map.getCenter().lng+9.09)<1e-8&&Math.abs(window.workspaceDiscoveryFixture.map.getCenter().lat-38.44)<1e-8";
  assert(await evaluate(unmoved),'Turning on land classification must not move the map');
  await toggle('Land classification');
  await evaluate("void window.workspaceDiscoveryFixture.map.jumpTo({zoom:9})");
  await evaluate("new Promise(resolve=>setTimeout(resolve,350))");
  await toggle('Land ownership');
  await eventually(()=>landRendered('ownership','COMMUNAL','#3fa787'));
  assert(!await landRendered('classification','6','#a6a052'),'Disabled classification must not remain rendered');
  assert(await evaluate(unmoved),'Turning on land ownership must not move the map');
  assert(landTileReads.some(r=>r.kind==='classification'&&r.zoom<=9)&&landTileReads.some(r=>r.kind==='ownership'&&r.zoom<=9),'Land tiles must load at the overview zoom');
  await record('land-toggles-render-at-overview-without-moving-the-map',true,{tileReads:landTileReads.slice()});
  await toggle('Land ownership');landTileModes.ownership='empty';await toggle('Land ownership');
  await eventually(()=>evaluate("document.querySelector('.thematic-layer-panel').innerText.includes('No ownership evidence in this area.')"));
  const beforeInjectedFailure=await evaluate('window.workspaceDiscoveryFixture.mapErrors.length');
  await toggle('Land ownership');landTileModes.ownership='error';await toggle('Land ownership');
  await eventually(()=>evaluate("document.querySelector('.thematic-layer-panel').innerText.includes('Map layer could not load.')"));
  landTileModes.ownership='ready';
  await evaluate("[...document.querySelectorAll('.thematic-layer-panel button')].find(b=>b.innerText==='Retry').click()");
  await eventually(()=>landRendered('ownership','COMMUNAL','#3fa787'));
  const injectedErrors=await evaluate(`window.workspaceDiscoveryFixture.mapErrors.slice(${beforeInjectedFailure})`);
  assert(injectedErrors.length>0,'The injected native MVT outage must actually reach the map');
  for(const error of injectedErrors){assert(error.startsWith('Error: AJAXError: Service Unavailable (503): '));const url=new URL(error.slice(error.indexOf('http:')));assert(url.pathname.startsWith('/api/v2/rockdev/overlays/'+LAND_OVERLAYS.ownership.id+'/'));assert(url.pathname.endsWith('.mvt'));}
  await record('land-layer-zoom-action-empty-coverage-and-retry',true,{injectedErrors});
  // Only remove the deliberately injected failures, after the same source recovered.
  await evaluate(`window.workspaceDiscoveryFixture.mapErrors.splice(${beforeInjectedFailure},${injectedErrors.length})`);
  for(const theme of ['dark','light']){
    await evaluate(`(()=>{document.cookie='topomare-ui-preferences-v1='+encodeURIComponent(JSON.stringify({version:1,theme:${JSON.stringify(theme)},language:'en'}))+'; Path=/';window.dispatchEvent(new Event('focus'));})()`);
    await evaluate("new Promise(resolve=>setTimeout(resolve,500))");
    // Links fade their colour; a background tab does not advance transitions, so settle them before measuring.
    await evaluate("document.getAnimations().forEach(animation=>animation.finish())");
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
  await action('Add climbing place here');
  await eventually(()=>evaluate("!!document.querySelector('.create-location-card input[id$=name]')"));
  await evaluate("(()=>{const input=document.querySelector('.create-location-card input[id$=name]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Retained coordinate draft');input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}));})()");
  // Marker placement owns the map until the draft is put away.
  await click('#workspace-context [aria-label="Close selection"]');
  await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  await context(-9.12,38.42);await action('Open details');
  await eventually(()=>evaluate("document.querySelector('.coordinate-details-panel')?.innerText.includes('38.420000')"));
  await click('.coordinate-details-panel [aria-label="Close selection"]');
  await click('.workspace-mobile-menu-toggle');
  await click('#workspace-menu [data-destination=work]');
  await eventually(()=>evaluate("document.querySelector('#workspace-context').innerText.includes('Retained coordinate draft')"));
  await evaluate("[...document.querySelectorAll('#workspace-context button')].find(b=>b.textContent==='Resume').click()");
  await eventually(()=>evaluate("document.querySelector('.create-location-card input[id$=name]')?.value==='Retained coordinate draft'"));
  await click('#workspace-context [aria-label="Close selection"]');
  await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  await record('coordinate-panel-preserves-place-draft',true);
  // The panel is a stack: Discovery opened over coordinate details covers them, Back returns, Close forgets both.
  const visible=selector=>evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].some(e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden')`);
  const backLabel=()=>evaluate("[...document.querySelectorAll('#workspace-context .workspace-panel-back')].find(b=>b.getClientRects().length)?.textContent??null");
  // This phase runs at phone size from the mobile-sheet step on, where the menu button lives in the app bar.
  const openDiscovery=async()=>{await click(await visible('.workspace-mobile-menu-toggle')?'.workspace-mobile-menu-toggle':'.workspace-menu-toggle');await eventually(()=>visible('#workspace-menu [data-destination="discovery"]'));
    await click('#workspace-menu [data-destination="discovery"]');await eventually(()=>visible('#workspace-context .discovery-navigation'));};
  await context(-9.1,38.43);await action('Open details');
  await eventually(()=>evaluate("document.querySelector('.coordinate-details-panel')?.innerText.includes('38.430000')"));
  await openDiscovery();
  assert.equal(await visible('.coordinate-details-panel'),false,'Discovery must cover the coordinate details it was opened over');
  assert.equal(await backLabel(),'Back to coordinate details');
  await evaluate("[...document.querySelectorAll('#workspace-context .workspace-panel-back')].find(b=>b.getClientRects().length).dataset.stackBack='true'");
  await click('[data-stack-back]');
  await eventually(async()=>await visible('.coordinate-details-panel')&&!await visible('#workspace-context .discovery-navigation'));
  assert.equal(new URL(await evaluate('location.href')).searchParams.get('panel'),null,'Back must leave Discovery');
  await click('.coordinate-details-panel [aria-label="Close selection"]');
  await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  await openDiscovery();
  assert.equal(await backLabel(),null,'Close must clear the panel Back history');
  await click('#workspace-context .workspace-mode-close');await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  await record('panel-stack-coordinate-discovery-back-and-close',true);

}
