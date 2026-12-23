import assert from 'node:assert/strict';
import {navigationSector,navigationBoulder,navigationRegion,navigationOtherRegion,navigationArea,navigationOtherArea,
  navigationOtherSector,navigationNeighborBoulder,navigationSearchArea,navigationBustedArea} from './workspace-map-navigation-fixtures.mjs';
export async function runMapNavigationChecks({cdp,evaluate,click,record,eventually,delay,tapPoint}){
  // Map visibility filters live in the Filters drawer; open it for each change so the map stays reachable afterwards.
  const filterClick=async selector=>{
    await evaluate("[...document.querySelectorAll('.rockexplorer-toolbar button')].find(b=>b.textContent==='Filters').click()");await eventually(()=>evaluate("!!document.querySelector('[data-ui=drawer][data-open] .results-filters')"));await delay(350);
    await click('[data-ui=drawer][data-open] '+(selector.startsWith('.')?selector:'[data-ui=checkbox]:has('+selector+')'));
    await evaluate("document.querySelector('[data-ui=drawer][data-open] [data-ui=drawer-close] button')?.click()");await eventually(()=>evaluate("!document.querySelector('[data-ui=drawer][data-open]')"));await delay(350);
  };
  const map='window.workspaceDiscoveryFixture.map',detail='.explorer-detail-panel:not([hidden])';
  const camera=()=>evaluate(`JSON.stringify([${map}.getCenter().toArray(),${map}.getZoom()])`);
  const title=()=>evaluate(`document.querySelector('${detail} .explorer-panel-title')?.textContent`);
  const markerIds=()=>evaluate(`${map}.queryRenderedFeatures({layers:['rockdev-places']}).map(feature=>feature.properties.id)`);
  const footprints=()=>evaluate(`(async()=>{const source=${map}.getSource('rockdev-selected-footprint');return source?(await source.getData()).features.map(feature=>feature.properties):[];})()`);
  const categoryHeader=kind=>`.map-hit-chooser [data-ui=collapse-item]:has([data-map-hit-category="${kind}"]) [data-ui=collapse-header]`;
  const categories=()=>evaluate("[...document.querySelectorAll('[data-map-hit-category]')].map(label=>({kind:label.dataset.mapHitCategory,expanded:label.closest('[data-ui=collapse-header]').getAttribute('aria-expanded')==='true'}))");
  const visibleChoices=()=>evaluate("[...document.querySelectorAll('.map-hit-choice')].filter(button=>button.getClientRects().length).map(button=>button.querySelector('strong').textContent)");
  const settled=async()=>{
    await eventually(()=>evaluate(`!${map}.isMoving()`));
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  };
  await eventually(()=>evaluate("!!window.workspaceDiscoveryFixture.map?.getLayer('rockdev-places')"));
  await evaluate(`window.workspaceNavigationClicks=[];${map}.on('click',event=>{
    const m=${map};if(window.workspaceNavigationClicks.length<40)window.workspaceNavigationClicks.push({
      at:performance.now(),point:{x:event.point.x,y:event.point.y},coordinate:event.lngLat.toArray(),
      target:event.originalEvent.target?.className,center:m.getCenter().toArray(),zoom:m.getZoom(),
      hits:m.queryRenderedFeatures([[event.point.x-3,event.point.y-3],[event.point.x+3,event.point.y+3]])
        .slice(0,40).map(f=>({source:f.source,layer:f.layer.id,id:f.properties?.id,cluster:f.properties?.cluster_id}))});
  });undefined`);
  const tap=async coordinate=>{
    await settled();
    // Closing overlays (a drawer mask fading out) are transient; persistent cover still fails.
    const point=await eventually(()=>evaluate(`(()=>{const m=${map},p=m.project(${JSON.stringify(coordinate)}),r=m.getCanvas().getBoundingClientRect(),x=r.x+p.x,y=r.y+p.y;
      {const top=document.elementFromPoint(x,y);if(top!==m.getCanvas())throw Error('Navigation map hit is covered by '+(top?.closest('[class]')?.className||top?.tagName));}return{x,y};})()`));
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
    await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
  };
  const choose=async(name,keyboard=false)=>{
    await evaluate(`(()=>{document.querySelector('[data-navigation-choice]')?.removeAttribute('data-navigation-choice');
      const button=[...document.querySelectorAll('.map-hit-choice')].find(button=>button.querySelector('strong')?.textContent===${JSON.stringify(name)});
      if(!button)throw Error('Missing chooser entry: '+${JSON.stringify(name)});button.dataset.navigationChoice='true';})()`);
    if(keyboard){
      await cdp('Page.bringToFront');
      await evaluate("document.querySelector('[data-navigation-choice]').focus()");
      await eventually(()=>evaluate("document.activeElement===document.querySelector('[data-navigation-choice]')"));
      await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13,text:'\r',unmodifiedText:'\r'});
      await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
    }else await click('[data-navigation-choice]');
  };
  const inspectContainer=async place=>{
    const before=await camera();
    await tap(place.labelPoint.coordinates);
    await eventually(async()=> [place.name,'Choose an object'].includes(await title()));
    if(await title()==='Choose an object'){
      assert.equal(await camera(),before,'An overlapping container must use the stationary chooser');
      await choose(place.name);
    }
    await eventually(async()=>await title()===place.name);
    await eventually(async()=> (await footprints()).some(item=>item.placeId===place.placeId&&item.active));
    await settled();
    assert(await evaluate("document.querySelector('.rockdev-map-legend').open"),'Desktop selection must keep Map & layers open');
  };
  const jump=async(center,zoom)=>{await evaluate(`${map}.jumpTo({center:${JSON.stringify(center)},zoom:${zoom}});undefined`);await delay(600);};
  await eventually(()=>evaluate(`!!${map}?.getLayer('rockdev-places')`));
  assert.equal(await evaluate("document.querySelector('.rockdev-map-legend').open"),false,'Fresh workspaces start with map controls collapsed');
  await click('.rockdev-map-legend > summary');
  await eventually(()=>evaluate("document.querySelector('.rockdev-map-legend').open"));
  await eventually(()=>evaluate("!!document.querySelector('[data-map-control-section=analysis]')"));
  const sections=await evaluate("[...document.querySelectorAll('.map-legend-content > details[data-map-control-section], .map-legend-content > section')].map(element=>({key:element.dataset.mapControlSection??'basemap',open:element.open}))");
  // Layers are grouped by purpose; what appears on the map is set in Filters, not the legend.
  assert.deepEqual(sections.map(section=>section.key),['basemap','paths','environment','analysis']);
  assert.equal(sections[1].open,true);assert(sections.slice(2).every(section=>!section.open));
  assert.equal(await evaluate("[...document.querySelectorAll('.rockdev-map-legend button')].filter(button=>button.textContent==='Place marker').length"),0);
  // The open Layers panel spans the map-control column (Layers and Legend pills share it).
  const layersWidth=await evaluate("document.querySelector('.rockdev-map-legend').getBoundingClientRect().width");
  assert(layersWidth>=236&&layersWidth<=340,'Open Layers panel width '+layersWidth);
  await click('[data-map-control-section="analysis"] > summary');
  await eventually(()=>evaluate("document.querySelector('[data-map-control-section=\"analysis\"]').open"));
  await click('.rockdev-map-legend > summary');await click('.rockdev-map-legend > summary');
  await eventually(()=>evaluate("document.querySelector('[data-map-control-section=\"analysis\"]').open"));
  await click('[data-map-control-section="analysis"] > summary');
  await record('session-controls-preserve-sections-on-desktop-reopen',true);
  assert.equal(await evaluate("document.querySelectorAll('[aria-label=\"Show discovery candidates\"],[aria-label=\"Show development places\"]').length"),0);
  // Scan-cell overlaps have separate coverage checks; start this hierarchy
  // traversal with that optional overlay disabled through its actual control.
  await click('[data-map-control-section="analysis"] > summary');
  if(await evaluate('document.querySelector(\'[aria-label="Show scan coverage"]\')?.getAttribute("aria-checked")==="true"'))
    await click('[aria-label="Show scan coverage"]');
  await click('[data-map-control-section="analysis"] > summary');
  await record('filter-first-controls-have-no-duplicate-master-switches',true);
  await jump([-9.091,38.441],12);
  await eventually(async()=> (await markerIds()).includes(navigationRegion.placeId));
  await inspectContainer(navigationRegion);
  await eventually(async()=>{const items=await footprints();return [navigationRegion,navigationOtherRegion,navigationArea,navigationOtherArea].every(place=>items.some(item=>item.placeId===place.placeId));});
  await inspectContainer(navigationArea);
  await eventually(async()=>{const ids=await markerIds();return [navigationSector,navigationOtherSector].every(place=>ids.includes(place.placeId));});
  await inspectContainer(navigationSector);
  await eventually(async()=> (await markerIds()).includes(navigationBoulder.placeId));
  const firstContext=await footprints();
  for(const place of [navigationRegion,navigationOtherRegion,navigationArea,navigationOtherArea,navigationSector,navigationOtherSector])
    assert(firstContext.some(item=>item.placeId===place.placeId),`Missing context footprint: ${place.name}`);
  for(const place of [navigationRegion,navigationArea,navigationSector])assert(!firstContext.find(item=>item.placeId===place.placeId).interactive);
  assert(firstContext.find(item=>item.placeId===navigationOtherSector.placeId).interactive);
  for(const [place,color] of [[navigationRegion,'#A855F7'],[navigationArea,'#22D3EE'],[navigationSector,'#F4511E']]){
    const item=firstContext.find(item=>item.placeId===place.placeId);
    assert.equal(item.color,color);assert.equal(item.opacity,item.active?.12:.01);assert.equal(item.lineOpacity,item.active?1:.3);assert.equal(item.width,item.active?3:1);
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('[data-container-boundary="${place.kind}"]')).borderTopColor`),
      {REGION:'rgb(168, 85, 247)',AREA:'rgb(34, 211, 238)',SECTOR:'rgb(244, 81, 30)'}[place.kind]);
  }
  assert(await evaluate(`${map}.getLayer('rockdev-selected-footprint-casing')?.type==='line'`));
  await record('level-coloured-boundaries-and-object-swatches',true);
  await record('explicit-open-path-retains-sibling-footprints-at-all-levels',true);
  // Keep all hits, with Rockdev places first and expanded. Other categories
  // remain available behind their own headers without moving the camera.
  const beforeOverlap=await camera();await tap(navigationBoulder.location.coordinates);
  await eventually(async()=>await title()==='Choose an object');assert.equal(await camera(),beforeOverlap);
  assert.deepEqual(await categories(),[{kind:'PLACE',expanded:true},{kind:'CANDIDATE',expanded:false}]);
  assert.deepEqual(await visibleChoices(),[navigationBoulder.name]);
  await click(categoryHeader('CANDIDATE'));
  await eventually(async()=> (await visibleChoices()).length===2);
  assert.equal(await camera(),beforeOverlap);
  await click(categoryHeader('PLACE'));
  await eventually(async()=> (await visibleChoices()).length===1);
  await click(categoryHeader('PLACE'));
  await click(categoryHeader('CANDIDATE'));
  await eventually(async()=> (await visibleChoices()).length===1);
  await record('overlap-categories-put-rockdev-first-and-expand-only-places-by-default',true);
  await evaluate("document.querySelector('.map-hit-choice').focus()");await delay(100);assert.equal(await camera(),beforeOverlap);
  for(let refresh=0;refresh<3;refresh++){
  await filterClick('[aria-label="Show Opportunities"]');
  await eventually(async()=> (await categories()).length===1);
  assert.deepEqual(await visibleChoices(),[navigationBoulder.name]);
  assert.equal(await title(),'Choose an object','Reconciliation must not silently select the remaining result');
  assert.equal(await camera(),beforeOverlap);
  await filterClick('[aria-label="Show Opportunities"]');
  // A filter change crosses React and the GeoJSON worker. Camera-idle alone
  // does not mean the candidate has been painted and is ready for hit testing.
  await eventually(()=>evaluate(`${map}.queryRenderedFeatures(${map}.project(${JSON.stringify(navigationBoulder.location.coordinates)}),
    {layers:['rockdev-detector-candidates']}).length>0`));
  await settled();await tap(navigationBoulder.location.coordinates);
  await eventually(async()=> (await categories()).length===2);
  assert.deepEqual(await categories(),[{kind:'PLACE',expanded:true},{kind:'CANDIDATE',expanded:false}]);
  assert.equal(await camera(),beforeOverlap,'Repeated filter refreshes must keep the chooser camera stationary');
  }
  await choose(navigationBoulder.name,true);await eventually(async()=>await title()===navigationBoulder.name);
  const boulderContext=await footprints();
  assert(boulderContext.find(item=>item.placeId===navigationSector.placeId)?.active);
  assert(boulderContext.find(item=>item.placeId===navigationOtherSector.placeId)?.interactive);
  await record('mixed-overlap-chooser-keeps-camera-and-boulder-retains-neighbor-sectors',true);
  await click(`${detail} .explorer-panel-back`);
  await eventually(async()=>await title()==='Choose an object');
  await choose(navigationBoulder.name);await eventually(async()=>await title()===navigationBoulder.name);
  // Explicit pan keeps the neighboring sector out from underneath the menu.
  await jump(navigationOtherSector.labelPoint.coordinates,18);
  await evaluate(`${map}.panBy([220,0],{duration:0});undefined`);await settled();
  // An explicit branch keeps its sibling as a container marker until it is selected.
  await eventually(async()=> (await markerIds()).includes(navigationOtherSector.placeId));
  assert((await footprints()).some(item=>item.placeId===navigationOtherSector.placeId),'Neighboring container keeps its contextual footprint');
  const beforeSibling=await camera();await inspectContainer(navigationOtherSector);
  await eventually(async()=> (await markerIds()).includes(navigationNeighborBoulder.placeId));
  // The sibling must end up framed: either the camera fits its footprint, or it was already fully in view (no needless zoom-out).
  await settled();
  assert(await evaluate(`(()=>{const m=${map},c=m.getCanvas();return ${JSON.stringify(navigationOtherSector.footprint.coordinates[0])}
    .every(p=>{const q=m.project(p);return q.x>=0&&q.y>=0&&q.x<=c.clientWidth&&q.y<=c.clientHeight;});})()`),'Choosing the sibling must frame its own footprint');
  void beforeSibling;
  const switched=await footprints();assert(switched.some(item=>item.placeId===navigationSector.placeId&&item.interactive));
  assert(!(await markerIds()).includes(navigationBoulder.placeId),'Previous branch children must collapse');
  await record('sibling-vector-opens-and-fits-new-branch-without-zoom-expanding-others',true);
  await tap(navigationNeighborBoulder.location.coordinates);await eventually(async()=>await title()===navigationNeighborBoulder.name);
  await filterClick('[aria-label="Show Sector objects"]');
  await eventually(async()=> (await footprints()).some(item=>item.placeId===navigationSector.placeId&&!item.interactive));
  await eventually(async()=> !(await markerIds()).includes(navigationSector.placeId));await filterClick('[aria-label="Show Sector objects"]');
  // Drill-down navigation: the inspector always shows the ancestry trail; a step selects that container and
  // Escape climbs one level at a time.
  const crumbs=()=>evaluate(`[...document.querySelectorAll('${detail} .rockexplorer-breadcrumb li')].map(item=>item.textContent.trim())`);
  await eventually(async()=>JSON.stringify(await crumbs())===JSON.stringify([navigationRegion.name,navigationArea.name,navigationOtherSector.name,navigationNeighborBoulder.name]));
  await evaluate(`[...document.querySelectorAll('${detail} .rockexplorer-breadcrumb button')].find(button=>button.textContent===${JSON.stringify(navigationOtherSector.name)}).click()`);
  await eventually(async()=>await title()===navigationOtherSector.name);
  await eventually(()=>evaluate(`!!document.querySelector('${detail} .rockexplorer-place-children')||[...document.querySelectorAll('${detail} button')].some(b=>b.textContent==='Boulders')`));
  await evaluate(`[...document.querySelectorAll('${detail} button')].find(b=>b.textContent==='Boulders')?.click()`);
  await eventually(()=>evaluate(`[...document.querySelectorAll('${detail} .rockexplorer-place-children button')].some(button=>button.textContent===${JSON.stringify(navigationNeighborBoulder.name)})`));
  await settled();await eventually(()=>evaluate(`new URLSearchParams(location.search).get('place')===${JSON.stringify(navigationOtherSector.placeId)}`));
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await eventually(async()=>await title()===navigationArea.name);
  await record('breadcrumb-trail-selects-ancestors-and-escape-climbs-one-level',true);
  await settled();
  const beforeClose=await camera();await click(`${detail} [aria-label="Close selection"]`);
  await eventually(()=>evaluate(`!document.querySelector('${detail}')`));
  await eventually(async()=> (await footprints()).some(p=>p.placeId===navigationRegion.placeId));
  assert(!(await footprints()).some(p=>p.kind==='SEARCH_AREA'),'Closing selection must not expose unselected search areas');
  assert.equal(await camera(),beforeClose);
  await record('close-retains-zoom-container-context-without-camera-jump',true);
  await jump(navigationSearchArea.labelPoint.coordinates,16);
  const renderedAreas=()=>evaluate(`${map}.queryRenderedFeatures({layers:['rockdev-selected-footprint-fill']}).map(f=>f.properties)`);
  assert(!(await footprints()).some(p=>p.kind==='SEARCH_AREA'),'Search-area footprints require selection');
  assert(!(await footprints()).some(p=>p.placeId===navigationBustedArea.placeId),'Busted outlines must be hidden by default');
  // Search areas and opportunities cluster apart (user, 2026-11-13): the hand-drawn area stays its own marker
  // beside the four suggestions' cluster, and its filter removes only the area.
  const opportunityCluster=count=>evaluate(`${map}.queryRenderedFeatures({layers:['rockdev-detector-clusters']}).some(f=>f.properties.point_count===${count})`);
  const searchAreaMarker=placeId=>evaluate(`${map}.queryRenderedFeatures({layers:['rockdev-search-areas']}).some(f=>f.properties.placeId===${JSON.stringify(placeId)})`);
  await eventually(async()=>await opportunityCluster(4)&&await searchAreaMarker(navigationSearchArea.placeId));
  await filterClick('[aria-label="Show Boulder search area objects"]');
  await eventually(async()=>await opportunityCluster(4)&&!await searchAreaMarker(navigationSearchArea.placeId));
  await filterClick('[aria-label="Show Boulder search area objects"]');
  await eventually(async()=>await opportunityCluster(4)&&await searchAreaMarker(navigationSearchArea.placeId));
  await click('.rockdev-map-key > summary');
  await click('[aria-label="Show busted search areas"]');
  await click('.rockdev-map-key > summary');
  await click('.rockdev-map-legend > summary');
  await jump(navigationBustedArea.labelPoint.coordinates,16);
  const bustedMarker=()=>searchAreaMarker(navigationBustedArea.placeId);
  await eventually(bustedMarker);
  assert(!(await footprints()).some(p=>p.placeId===navigationBustedArea.placeId),'A visible search-area marker must not imply a selected footprint');
  await click('.rockdev-map-key > summary');
  await click('[aria-label="Show busted search areas"]');
  await click('.rockdev-map-key > summary');
  await click('.rockdev-map-legend > summary');
  await eventually(async()=>!await bustedMarker());
  await record('search-area-markers-respect-kind-and-busted-filters-without-unselected-polygons',true);
  // The Discovery panel can cover the center of the map on a narrow desktop.
  if(await evaluate("!!document.querySelector('#workspace-context:not([hidden]) .workspace-mode-close')")){
    await click('#workspace-context .workspace-mode-close');
    await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  }
  await jump(navigationSearchArea.labelPoint.coordinates,16);
  // The area's magnifier overlaps the suggestions' cluster beside it: one tap offers all five, typed.
  await eventually(()=>opportunityCluster(4));await tap(navigationSearchArea.labelPoint.coordinates);
  await eventually(async()=>await title()==='Choose an object');
  assert.deepEqual((await categories()).map(c=>c.kind),['PLACE','CANDIDATE']);
  assert(await evaluate("document.querySelector('.map-hit-chooser').textContent.includes('5 objects at this location')"));
  await choose(navigationSearchArea.name);await eventually(async()=>await title()===navigationSearchArea.name);
  await eventually(async()=> (await renderedAreas()).some(p=>p.placeId===navigationSearchArea.placeId&&p.active));
  await click(`${detail} [aria-label="Close selection"]`);await eventually(()=>evaluate(`!document.querySelector('${detail}')`));
  await eventually(async()=> !(await footprints()).some(p=>p.placeId===navigationSearchArea.placeId));
  await filterClick('.legend-filter-row:has([data-artwork="MACHINE_BOULDER"]) [data-ui=checkbox]');await eventually(()=>opportunityCluster(3));
  await filterClick('.legend-filter-row:has([data-artwork="MACHINE_BOULDER"]) [data-ui=checkbox]');await eventually(()=>opportunityCluster(4));
  await record('overlapping-search-area-and-opportunity-cluster-open-together-and-filter-machine-boulders',true);
  const layersWereOpen=await evaluate("document.querySelector('.rockdev-map-legend').open");
  await click('.rockdev-map-key > summary');await eventually(()=>evaluate("document.querySelector('.rockdev-map-key').open"));
  const legend='.rockdev-map-key [data-legend-section]';
  await eventually(()=>evaluate(`document.querySelectorAll('${legend}').length >= 3`));
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${legend}')].slice(0,3).map(g=>g.getAttribute('aria-label'))`),
    ['Places','Search areas','Opportunities']);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('${legend}[data-legend-section=places] [data-legend-kind]')].map(g=>g.dataset.legendKind)`),
    ['BOULDER','CLIFF','CLIMBING_FACILITY','SECTOR','AREA','REGION']);
  const symbols=section=>evaluate(`[...document.querySelectorAll('.rockdev-map-key [data-legend-section="${section}"] .legend-toggle-row svg[data-artwork]')].map(g=>g.dataset.artwork)`);
  assert.deepEqual(await symbols('search-areas'),['BOULDER_SEARCH_AREA','CLIFF_SEARCH_AREA']);
  assert.deepEqual(await symbols('opportunities'),['MACHINE_CLIFF','MACHINE_BOULDER','COMPLEX_CLUSTER','EXPOSED_BEDROCK','ROCKFALL_RECEIVING','UNCLASSIFIED']);
  assert.equal(await evaluate("document.querySelectorAll('.rockdev-map-key [data-legend-section=search-areas] .legend-toggle-row svg[data-role=SEARCH] [data-search-state]').length"),2);
  await click('.rockdev-map-key > summary');if(layersWereOpen)await click('.rockdev-map-legend > summary');
  await record('legend-groups-development-places-and-opportunities-with-magnifiers',true);
  await jump([-9.09,38.442],18);await eventually(()=>opportunityCluster(3));await settled();const beforeCluster=await camera();await tap([-9.09,38.442]);
  await eventually(async()=>await title()==='Choose an object');assert.equal(await camera(),beforeCluster);
  assert(await evaluate("document.querySelector('.map-hit-chooser').textContent.includes('objects at this location')"));
  assert.equal(await evaluate("document.querySelectorAll('.rockdev-map-frame .map-hit-chooser').length"),0);
  assert.deepEqual(await categories(),[{kind:'CANDIDATE',expanded:false}]);
  await click(categoryHeader('CANDIDATE'));
  await eventually(async()=> (await visibleChoices()).length>0);
  await click('.map-hit-choice');await eventually(()=>evaluate("!!new URL(location.href).searchParams.get('candidate')"));
  await click(`${detail} .explorer-panel-back`);await eventually(async()=>await title()==='Choose an object');
  await record('clusters-use-shared-panel-chooser-and-back-restores-it',true);
  await click(`${detail} [aria-label="Close selection"]`);await eventually(()=>evaluate(`!document.querySelector('${detail}')`));
  // The traversal started in Discovery. Close the mode before switching to the
  // phone viewport: closing it hides the panel and returns to place browsing.
  if(!await evaluate("document.querySelector('#workspace-context').hidden")){
    await click('#workspace-context .workspace-mode-close');
    await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  }
  if(await evaluate("document.querySelector('.rockdev-map-legend').open"))await click('.rockdev-map-legend > summary');
  await evaluate(`window.workspaceNavigationTouchDiagnostics=[];
    for(const type of ['pointerdown','pointerup','pointercancel','touchstart','touchend','mousedown','mouseup','click','toggle'])document.addEventListener(type,event=>{
      const row={type,time:performance.now(),trusted:event.isTrusted,x:event.clientX,y:event.clientY,
        target:event.target?.outerHTML?.slice(0,200),open:document.querySelector('.rockdev-map-legend')?.open};
      if(window.workspaceNavigationTouchDiagnostics.length<200)window.workspaceNavigationTouchDiagnostics.push(row);
      queueMicrotask(()=>row.prevented=event.defaultPrevented);
    },true)`);
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await cdp('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:1});await delay(400);
  const touch=async point=>{
    await tapPoint(point);await delay(250);
  };
  const touchControl=async selector=>{
    // Scrolling/resizing the desktop layout into its mobile sheet is
    // asynchronous. Deliver one touch only after the target is stationary.
    const point=await eventually(()=>evaluate(`(async()=>{const e=document.querySelector(${JSON.stringify(selector)});
      if(!e||!e.getClientRects().length||e.disabled)return null;e.scrollIntoView({block:'center',behavior:'instant'});
      const before=e.getBoundingClientRect();await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
      if(Math.abs(r.x-before.x)+Math.abs(r.y-before.y)+Math.abs(r.width-before.width)+Math.abs(r.height-before.height)>.5)return null;
      if(!e.contains(document.elementFromPoint(x,y)))return null;return{x,y};})()`));
    await touch(point);
  };
  // Discovery opened from the phone drawer is a near-full task drawer. Close it
  // through the phone control itself, which also returns to place browsing.
  await touchControl('.workspace-mobile-menu-toggle');await touchControl('#workspace-menu [data-destination="discovery"]');
  await eventually(()=>evaluate("(()=>{const panel=document.querySelector('#workspace-context');return !panel.hidden&&panel.dataset.sheetDetent==='near-full';})()"));
  await touchControl('#workspace-context .workspace-mode-close');
  await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  await touchControl('.rockdev-map-legend > summary');
  if(process.env.ROCKDEV_TEST_TOUCH_DIAGNOSTICS==='1')console.log(JSON.stringify({navigationTouch:await evaluate('window.workspaceNavigationTouchDiagnostics')}));
  await eventually(()=>evaluate("document.querySelector('.rockdev-map-legend').open"));
  await touchControl('[data-map-control-section="paths"] > summary');
  await touchControl('[data-map-control-section="environment"] > summary');
  await touchControl('.rockdev-map-legend > summary');await touchControl('.rockdev-map-legend > summary');
  await eventually(()=>evaluate("document.querySelector('[data-map-control-section=\"environment\"]').open&&!document.querySelector('[data-map-control-section=\"paths\"]').open"));
  await record('session-controls-preserve-collapsed-paths-and-expanded-environment-on-mobile',true);
  // Put the overlap in the narrow uncovered map strip. A genuine map tap while
  // controls are open must close that surface and open the separate drawer.
  await jump(navigationBoulder.location.coordinates,18);
  await evaluate(`(()=>{const m=${map},r=m.getCanvas().getBoundingClientRect(),legend=document.querySelector('.rockdev-map-legend').getBoundingClientRect();
    const x=Math.max(4,(legend.left-r.left)/2),p=m.project(${JSON.stringify(navigationBoulder.location.coordinates)});
    m.jumpTo({center:m.unproject([p.x+r.width/2-x,p.y])});})()`);await delay(400);
  const mobileCamera=await camera();
  const target=await evaluate(`(()=>{const m=${map},r=m.getCanvas().getBoundingClientRect(),p=m.project(${JSON.stringify(navigationBoulder.location.coordinates)}),x=r.x+p.x,y=r.y+p.y;
    if(document.elementFromPoint(x,y)!==m.getCanvas())throw Error('Mobile map hit is covered');return{x,y};})()`);
  await touch(target);await eventually(async()=>await title()==='Choose an object');
  assert.equal(await camera(),mobileCamera);
  assert.equal(await evaluate("document.querySelector('.rockdev-map-legend').open"),false);
  assert.deepEqual(await categories(),[{kind:'PLACE',expanded:true},{kind:'CANDIDATE',expanded:false}]);
  assert(await evaluate("[...document.querySelectorAll('.map-hit-chooser [data-ui=collapse-header]')].every(header=>header.getBoundingClientRect().height>=44)"));
  await touchControl(categoryHeader('CANDIDATE'));
  await eventually(async()=> (await visibleChoices()).length===2);
  assert.equal(await camera(),mobileCamera);
  await touchControl(categoryHeader('CANDIDATE'));
  await eventually(async()=> (await visibleChoices()).length===1);
  assert(await evaluate("[...document.querySelectorAll('.map-hit-choice')].filter(button=>button.getClientRects().length).every(button=>button.getBoundingClientRect().height>=44)"));
  await record('mobile-touch-expands-and-collapses-result-categories',true);
  await evaluate(`(()=>{const button=[...document.querySelectorAll('.map-hit-choice')].find(button=>button.querySelector('strong').textContent===${JSON.stringify(navigationBoulder.name)});button.dataset.mobileChoice='true';})()`);
  await touchControl('[data-mobile-choice]');await eventually(async()=>await title()===navigationBoulder.name);
  assert((await footprints()).some(item=>item.placeId===navigationOtherSector.placeId&&item.interactive));
  assert(await evaluate('document.documentElement.scrollWidth<=innerWidth'));
  await record('mobile-touch-chooser-closes-separate-controls-and-preserves-sibling-context',true);
  const revealSections=async()=>{
    if(!await evaluate("document.querySelector('.rockdev-map-legend').open"))await touchControl('.rockdev-map-legend > summary');
    await eventually(()=>evaluate("document.querySelectorAll('[data-map-control-section]').length===3"));
  };
  const reloadControls=async()=>{
    const before=await evaluate('performance.timeOrigin');
    await cdp('Page.reload',{ignoreCache:true});
    // Page.reload returns before the old document/context is discarded. Do not
    // accept its still-mounted controls as evidence that the new page is ready.
    await eventually(()=>evaluate(`performance.timeOrigin!==${before}&&document.readyState==='complete'&&!!document.querySelector('.rockdev-map-legend')`));
  };
  await revealSections();
  const savedSections=await evaluate("[...document.querySelectorAll('[data-map-control-section]')].map(e=>[e.dataset.mapControlSection,e.open])");
  await reloadControls();await revealSections();
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-map-control-section]')].map(e=>[e.dataset.mapControlSection,e.open])"),savedSections);
  await record('section-state-survives-reload-in-the-same-tab-session',true);
  // A new tab/session has an empty session store even when the old persistent
  // preferences still exist. Exercise that boundary without touching map/layer
  // preferences, account storage or protected offline drafts.
  await evaluate("sessionStorage.removeItem('rockdev-map-controls-session-v2');sessionStorage.removeItem('rockexplorer-layer-sections-v1');localStorage.setItem('rockdev-map-controls-v1',JSON.stringify({open:true,sections:{objects:false,stages:false,characteristics:true,underlays:true,overlays:true,tools:true}}))");
  await reloadControls();
  assert.equal(await evaluate("document.querySelector('.rockdev-map-legend').open"),false);
  await revealSections();
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-map-control-section]')].map(e=>[e.dataset.mapControlSection,e.open])"),
    [['paths',true],['environment',false],['analysis',false]]);
  await record('fresh-mobile-session-restores-defaults-without-importing-legacy-persistent-state',true);
}
