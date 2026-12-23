import assert from 'node:assert/strict';

export async function checkOpportunityClusters({page,evaluate,eventually,screenshot}){
  await evaluate(`viewFixture.setMode('DGT_2D');viewFixture.setSelected(undefined);viewFixture.setSelectedCandidate(undefined);
    viewFixture.setSelectedNode(undefined);viewFixture.setSelectedFootprint(undefined);viewFixture.setCoverageVisible(false);
    viewFixture.setAreaContext(true);viewFixture.setCollectHits(true);viewFixture.setCandidates(true);
    window.opportunityArea={...viewFixture.sector,placeId:'manual-opportunity',name:'Hand-drawn opportunity',kind:'SEARCH_AREA',lifecycle:'DEVELOPMENT_STARTED'};
    window.opportunityCandidates=[{candidateKind:'BOULDER'},{candidateKind:'SCOUTING_AREA',areaType:'COMPLEX_CLUSTER'},
      {candidateKind:'SCOUTING_AREA',areaType:'EXPOSED_BEDROCK'},{candidateKind:'CLIFF_TO_APRON'}].map((type,i)=>({...viewFixture.candidate,...type,
        candidateId:'opportunity-'+i,location:{type:'Point',coordinates:[-9.09+(i+1)*.00004,38.44]}}));
    window.developmentPlace={...viewFixture.place,location:{type:'Point',coordinates:[-9.092,38.441]}};
    viewFixture.setPlaces([opportunityArea,developmentPlace]);viewFixture.setCandidateData(opportunityCandidates);`);
  await eventually(()=>evaluate(`viewFixture.mode==='DGT_2D'&&viewFixture.flat.getCanvas().isConnected&&viewFixture.flat.isStyleLoaded()`));
  await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  await evaluate(`viewFixture.flat.jumpTo({center:[-9.09,38.44],zoom:16,bearing:0});undefined`);
  // Search areas and opportunities cluster apart (user, 2026-11-13): the hand-drawn area stays its own marker beside
  // the four suggestions' cluster, and two search areas (boulder and cliff) share a plain magnifying glass.
  const opportunityCluster=count=>evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-clusters']}).some(f=>f.properties.point_count===${count})`);
  const searchAreaCluster=count=>evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-search-area-clusters']}).some(f=>f.properties.point_count===${count})`);
  const searchAreaMarker=id=>evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-search-areas']}).some(f=>f.properties.placeId===${JSON.stringify(id)})`);
  const apart=async()=>await opportunityCluster(4)&&await searchAreaMarker('manual-opportunity')&&
    !(await evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-search-area-clusters']}).length`));
  await eventually(apart);
  assert.deepEqual(await evaluate(`(async()=>{const data=await viewFixture.flat.getSource('rockdev-places').getData();return data.features.map(f=>f.properties.id)})()`),['place-one']);
  assert.deepEqual(await evaluate(`(async()=>{const data=await viewFixture.flat.getSource('rockdev-detector-candidates').getData();return data.features.filter(f=>f.properties.placeId).length})()`),0,
    'Search areas never enter the opportunity source');
  assert(await evaluate(`viewFixture.flat.hasImage('rockexplorer-discovery-group:OPPORTUNITY:4:0')`),'The opportunity cluster uses the core group marker');
  assert.equal(await evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-selected-footprint-fill']}).some(f=>f.properties.placeId==='manual-opportunity')`),false,'Unselected search areas must not paint a footprint');
  const clickFlatCluster=async()=>{
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const point=await eventually(()=>evaluate(`(()=>{const m=viewFixture.flat;if(m.isMoving()||!m.areTilesLoaded())return;
      const f=m.queryRenderedFeatures({layers:['rockdev-detector-clusters']}).find(f=>f.properties.point_count===4&&!f.properties.selectedCount);if(!f)return;
      const p=m.project(f.geometry.coordinates),r=m.getCanvas().getBoundingClientRect(),x=r.left+p.x,y=r.top+p.y;
      if(document.elementFromPoint(x,y)!==m.getCanvas())return;return {x,y}})()`));
    await page.mouse.click(point.x,point.y);
  };
  // Overlapping groups must leave the hand-drawn marker reachable.
  await clickFlatCluster();
  await eventually(()=>evaluate(`viewFixture.hits?.hits.length===5&&viewFixture.hits.hits.some(h=>h.key==='place:manual-opportunity')`));
  assert.equal(await evaluate('viewFixture.flat.getZoom()'),16);
  await evaluate('viewFixture.setHits(undefined);viewFixture.setPlaces([developmentPlace])');
  await eventually(async()=>!(await searchAreaMarker('manual-opportunity'))&&await opportunityCluster(4));
  // An isolated, separable group zooms on the first tap.
  await clickFlatCluster();
  await eventually(()=>evaluate(`viewFixture.flat.getZoom()>16&&!viewFixture.flat.isMoving()`));
  assert.equal(await evaluate(`!!viewFixture.hits`),false,'A reachable expansion zoom opens the group before a chooser');
  await evaluate(`viewFixture.setPlaces([opportunityArea,developmentPlace]);viewFixture.flat.jumpTo({center:[-9.09,38.44],zoom:21});undefined`);
  await eventually(()=>evaluate(`new Set(viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-candidates']}).map(f=>f.properties.opportunityKey)).size===4`));
  await eventually(()=>searchAreaMarker('manual-opportunity'));
  await evaluate(`viewFixture.flat.jumpTo({zoom:12});undefined`);await eventually(apart);
  // A cliff search area next to the boulder one: both join one search-area group, still apart from the opportunities.
  await evaluate(`window.cliffSearchArea={...opportunityArea,placeId:'cliff-search',name:'Cliff search',labelPoint:{type:'Point',coordinates:[-9.0901,38.4401]},prospect:{origin:'MANUAL',target:'CLIFFS'}};
    viewFixture.setPlaces([opportunityArea,cliffSearchArea,developmentPlace])`);
  await eventually(async()=>await searchAreaCluster(2)&&await opportunityCluster(4));
  assert(await evaluate(`viewFixture.flat.hasImage('rockexplorer-discovery-group:SEARCH_AREA:2:0')`),'The search-area cluster uses the plain magnifier');
  await evaluate(`viewFixture.setPlaces([opportunityArea,developmentPlace])`);await eventually(apart);
  await evaluate(`viewFixture.setCandidates(false)`);
  await eventually(async()=>await searchAreaMarker('manual-opportunity')&&!(await evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-candidates','rockdev-detector-clusters']}).length`)));
  await evaluate(`viewFixture.setPlaces([developmentPlace])`);
  await eventually(()=>evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-candidates','rockdev-detector-clusters','rockdev-search-areas','rockdev-search-area-clusters']}).length===0`));

  await evaluate(`viewFixture.setPlaces([opportunityArea,developmentPlace]);viewFixture.setCandidates(true);viewFixture.setMode('GOOGLE_3D')`);
  await eventually(()=>evaluate(`viewFixture.mode==='GOOGLE_3D'&&!viewFixture.loading`));
  await evaluate(`viewFixture.maps.at(-1).center={lng:-9.09,lat:38.44};viewFixture.setGoogleZoom(16)`);
  const googleCluster='test-google-3d-marker[title="4 opportunities"]',googleArea='test-google-3d-marker[title^="Hand-drawn opportunity"]';
  await eventually(()=>evaluate(`!!document.querySelector('${googleCluster}')&&document.querySelectorAll('${googleArea}').length===1`));
  await evaluate(`document.querySelector('${googleCluster}').dispatchEvent(new Event('gmp-click'))`);
  await eventually(()=>evaluate(`!document.querySelector('${googleCluster}')`));
  assert.equal(await evaluate(`!!viewFixture.hits`),false,'Google opens the same separable group instead of a renderer-specific chooser');
  await evaluate(`viewFixture.setHits(undefined);document.querySelector('${googleArea}').dispatchEvent(new Event('gmp-click'))`);
  await eventually(()=>evaluate(`viewFixture.selected==='manual-opportunity'||viewFixture.hits?.hits.some(h=>h.key==='place:manual-opportunity')`));
  await evaluate(`viewFixture.setSelected(undefined);viewFixture.setHits(undefined);viewFixture.setGoogleZoom(20)`);
  await eventually(()=>evaluate(`document.querySelectorAll('${googleArea}').length===1&&!document.querySelector('${googleCluster}')`));
  await evaluate(`viewFixture.setGoogleZoom(12)`);await eventually(()=>evaluate(`!!document.querySelector('${googleCluster}')`));
  await evaluate(`viewFixture.setPlaces([opportunityArea,cliffSearchArea,developmentPlace])`);
  await eventually(()=>evaluate(`!!document.querySelector('test-google-3d-marker[title="2 search areas"]')&&!!document.querySelector('${googleCluster}')`));
  await evaluate(`viewFixture.setPlaces([opportunityArea,developmentPlace]);viewFixture.setCandidates(false)`);
  await eventually(()=>evaluate(`!!document.querySelector('${googleArea}')&&!document.querySelector('${googleCluster}')`));
  await evaluate(`viewFixture.setPlaces([developmentPlace])`);
  await eventually(()=>evaluate(`!document.querySelector('${googleArea}')`));
  await evaluate(`viewFixture.setCandidates(true);viewFixture.setPlaces([opportunityArea,cliffSearchArea,developmentPlace]);
    viewFixture.maps.at(-1).center={lng:-8.2,lat:39.6};viewFixture.setGoogleZoom(3)`);
  await eventually(()=>evaluate(`document.querySelectorAll('test-google-marker button[aria-label]').length===2`));
  const slots=await evaluate(`[...document.querySelectorAll('test-google-marker')].filter(m=>m.querySelector('button')).map(m=>m.anchorLeft).sort()`);
  assert.deepEqual(slots,['calc(-50% + -38px)','calc(-50% + 38px)']);
  await evaluate(`viewFixture.setMode('DGT_2D')`);
  await eventually(()=>evaluate(`viewFixture.flat.getCanvas().isConnected&&viewFixture.flat.isStyleLoaded()`));
  await evaluate(`viewFixture.flat.jumpTo({center:[-8.2,39.6],zoom:3});undefined`);
  await eventually(async()=>await searchAreaCluster(2)&&await opportunityCluster(4));
  const countries=await evaluate(`(async()=>{const m=viewFixture.flat,search=await m.getSource('rockdev-search-areas').getData(),opportunities=await m.getSource('rockdev-detector-candidates').getData(),places=await m.getSource('rockdev-places').getData();
    return {search:search.features.map(f=>f.properties),opportunities:opportunities.features.map(f=>f.properties),places:places.features.map(f=>f.properties)}})()`);
  assert(countries.search.some(p=>p.nodeKey==='area:country:PT|SEARCH_AREA'));
  assert(countries.opportunities.some(p=>p.nodeKey==='area:country:PT|CANDIDATE'));
  assert(countries.places.some(p=>p.nodeKey==='area:country:PT'));


  await eventually(()=>evaluate('!!viewFixture.markPixels()'));
  for(const result of await evaluate('viewFixture.markPixels()')){
    assert(result.changed>100,`Missing ${result.mark} pixels: ${result.key}`);assert(result.plainBoulder<20,`A saved boulder must not carry the ${result.mark}`);
  }
  await evaluate(`viewFixture.setLegendVisible(true)`);
  // The map key is the shared explorer legend: one <details> per section, keyed by data-legend-section.
  const section=key=>page.locator(`.rockdev-map-key .map-key-section[data-legend-section="${key}"]`);
  await section('search-areas').waitFor();await section('opportunities').waitFor();
  const rows=await page.locator('.rockdev-map-key .legend-row > span').allTextContents();
  for(const label of ['Boulder search area','Cliff search area','Rock cluster','Exposed bedrock','Rockfall receiving area','Nearby search areas','Nearby opportunities'])
    assert(rows.includes(label),`Legend row missing: ${label}`);
  assert(!rows.some(row=>/Search area · created by hand|Exposed Bedrock/u.test(row)),'Retired legend wording');
  // Search areas and opportunities are separate families: magnifying glasses for one, amber outlines for the other,
  // and each has its own group marker (user, 2026-11-13).
  for(const [key,help] of [['search-areas',/matching boulder or cliff inside its search area/],['opportunities',/Amber outlines and \? mark opportunities/]]){
    const button=section(key).locator('summary .legend-help');
    await button.click();
    const tooltip=page.getByRole('tooltip');
    await tooltip.waitFor();
    assert.match(await tooltip.textContent(),help);
    await button.click();
    await tooltip.waitFor({state:'hidden'});
  }
  const searchSymbols=section('search-areas').locator('svg[data-role="SEARCH"]'),searchGroup=section('search-areas').locator('svg.discovery-group-symbol[data-family="SEARCH_AREA"]');
  assert.equal(await searchGroup.count(),1);assert.equal(await searchSymbols.count()+1,await section('search-areas').locator('.legend-row svg:not(.lucide)').count());
  const opportunitySymbols=section('opportunities').locator('svg[data-role="OPPORTUNITY"]'),opportunityGroup=section('opportunities').locator('svg.discovery-group-symbol[data-family="OPPORTUNITY"]');
  assert.equal(await opportunityGroup.count(),1);assert.equal(await opportunitySymbols.count()+1,await section('opportunities').locator('.legend-row svg:not(.lucide)').count());
  assert.match(await opportunityGroup.textContent(),/\?/u,'The opportunity group carries the ? badge');
  assert.equal(await page.locator('.rockdev-map-key svg line').count(),await section('search-areas').locator('svg line').count(),'Only search areas draw a magnifying glass');
  if(screenshot)await page.locator('.rockdev-map-key').screenshot({path:screenshot});
  return ['2D and Google cluster search areas and opportunities apart at close and wide zooms',
    'boulder and cliff search areas share one plain magnifier group; opportunities use the ? badge group',
    'group taps expand at the core split zoom; country groups occupy separate screen slots',
    'development boulders stay separate',
    'machine visibility and area filters remove the correct members',
    'canvas and legend icons carry magnifiers, with two explained legend sections and their group markers'];
}
