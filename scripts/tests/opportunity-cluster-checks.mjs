import assert from 'node:assert/strict';

export async function checkOpportunityClusters({page,evaluate,eventually,screenshot}){
  await evaluate(`viewFixture.setMode('DGT_2D');viewFixture.setSelected(undefined);viewFixture.setSelectedCandidate(undefined);
    viewFixture.setSelectedNode(undefined);viewFixture.setSelectedFootprint(undefined);viewFixture.setCoverageVisible(false);
    viewFixture.setAreaContext(true);viewFixture.setCollectHits(true);viewFixture.setCandidates(true);
    window.opportunityArea={...viewFixture.sector,placeId:'manual-opportunity',name:'Hand-drawn opportunity',kind:'SEARCH_AREA',lifecycle:'POTENTIAL_UNVISITED'};
    window.opportunityCandidates=[{candidateKind:'BOULDER'},{candidateKind:'SCOUTING_AREA',areaType:'COMPLEX_CLUSTER'},
      {candidateKind:'SCOUTING_AREA',areaType:'EXPOSED_BEDROCK'},{candidateKind:'CLIFF_TO_APRON'}].map((type,i)=>({...viewFixture.candidate,...type,
        candidateId:'opportunity-'+i,location:{type:'Point',coordinates:[-9.09+(i+1)*.00004,38.44]}}));
    window.developmentPlace={...viewFixture.place,location:{type:'Point',coordinates:[-9.092,38.441]}};
    viewFixture.setPlaces([opportunityArea,developmentPlace]);viewFixture.setCandidateData(opportunityCandidates);`);
  await eventually(()=>evaluate(`viewFixture.mode==='DGT_2D'&&viewFixture.flat.getCanvas().isConnected&&viewFixture.flat.isStyleLoaded()`));
  await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  await evaluate(`viewFixture.flat.jumpTo({center:[-9.09,38.44],zoom:16,bearing:0});undefined`);
  const clusterCount=count=>evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-clusters']}).some(f=>f.properties.point_count===${count})`);
  await eventually(()=>clusterCount(5));
  assert.deepEqual(await evaluate(`(async()=>{const data=await viewFixture.flat.getSource('rockdev-places').getData();return data.features.map(f=>f.properties.id)})()`),['place-one']);
  assert.equal(await evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-selected-footprint-fill']}).some(f=>f.properties.placeId==='manual-opportunity')`),false,'Unselected search areas must not paint a footprint');
  const clickFlatCluster=async()=>{
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const point=await eventually(()=>evaluate(`(()=>{const m=viewFixture.flat;if(m.isMoving()||!m.areTilesLoaded())return;
      const f=m.queryRenderedFeatures({layers:['rockdev-detector-clusters']}).find(f=>f.properties.point_count===5&&!f.properties.selectedCount);if(!f)return;
      const p=m.project(f.geometry.coordinates),r=m.getCanvas().getBoundingClientRect(),x=r.left+p.x,y=r.top+p.y;
      if(document.elementFromPoint(x,y)!==m.getCanvas())return;return {x,y}})()`));
    await page.mouse.click(point.x,point.y);
  };
  await clickFlatCluster();
  await eventually(()=>evaluate(`viewFixture.hits?.hits.length===5&&viewFixture.hits.hits.some(h=>h.key==='place:manual-opportunity')`));
  await page.locator('.map-hit-choice').filter({hasText:'Hand-drawn opportunity'}).click();
  await eventually(()=>evaluate(`viewFixture.selected==='manual-opportunity'&&!viewFixture.selectedCandidate`));
  await eventually(()=>evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-selected-footprint-fill']}).some(f=>f.properties.placeId==='manual-opportunity')`));
  await evaluate(`viewFixture.setSelected(undefined);viewFixture.setHits(undefined);viewFixture.flat.jumpTo({zoom:16});undefined`);
  await eventually(()=>evaluate(`!viewFixture.selected&&!viewFixture.hits`));
  await eventually(()=>clusterCount(5));await clickFlatCluster();
  await eventually(()=>evaluate(`viewFixture.hits?.hits.length===5`));
  await page.locator('[data-map-hit-category="CANDIDATE"]').click();
  await page.locator('.map-hit-choice').filter({hasText:'Rock cluster'}).click();
  await eventually(()=>evaluate(`viewFixture.selectedCandidate==='opportunity-1'&&!viewFixture.selected`));
  await evaluate(`viewFixture.setSelectedCandidate(undefined);viewFixture.setHits(undefined);viewFixture.flat.jumpTo({center:[-9.09,38.44],zoom:21});undefined`);
  await eventually(()=>evaluate(`new Set(viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-candidates']}).map(f=>f.properties.opportunityKey)).size===5`));
  await evaluate(`viewFixture.flat.jumpTo({zoom:12});undefined`);await eventually(()=>clusterCount(5));
  await evaluate(`viewFixture.setCandidates(false)`);
  await eventually(()=>evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-candidates']}).some(f=>f.properties.placeId==='manual-opportunity')`));
  await evaluate(`viewFixture.setPlaces([developmentPlace])`);
  await eventually(()=>evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-candidates','rockdev-detector-clusters']}).length===0`));

  await evaluate(`viewFixture.setPlaces([opportunityArea,developmentPlace]);viewFixture.setCandidates(true);viewFixture.setMode('GOOGLE_3D')`);
  await eventually(()=>evaluate(`viewFixture.mode==='GOOGLE_3D'&&!viewFixture.loading`));
  await evaluate(`viewFixture.maps.at(-1).center={lng:-9.09,lat:38.44};viewFixture.setGoogleZoom(16)`);
  const googleCluster='test-google-3d-marker[title="5 opportunities"]';
  await eventually(()=>evaluate(`!!document.querySelector('${googleCluster}')`));
  assert.equal(await evaluate(`document.querySelectorAll('test-google-3d-marker[title^="Hand-drawn opportunity"]').length`),0,'A clustered area must not also draw a standalone marker');
  await evaluate(`document.querySelector('${googleCluster}').dispatchEvent(new Event('gmp-click'))`);
  await eventually(()=>evaluate(`viewFixture.hits?.hits.length===5&&viewFixture.hits.hits.some(h=>h.key==='place:manual-opportunity')`));
  await page.locator('.map-hit-choice').filter({hasText:'Hand-drawn opportunity'}).click();
  await eventually(()=>evaluate(`viewFixture.selected==='manual-opportunity'`));
  await evaluate(`viewFixture.setSelected(undefined);viewFixture.setHits(undefined);viewFixture.setGoogleZoom(20)`);
  await eventually(()=>evaluate(`document.querySelectorAll('test-google-3d-marker[title^="Hand-drawn opportunity"]').length===1`));
  assert.equal(await evaluate(`!!document.querySelector('${googleCluster}')`),false);
  await evaluate(`viewFixture.setGoogleZoom(12)`);await eventually(()=>evaluate(`!!document.querySelector('${googleCluster}')`));
  await evaluate(`viewFixture.setCandidates(false)`);
  await eventually(()=>evaluate(`!!document.querySelector('test-google-3d-marker[title^="Hand-drawn opportunity"]')&&!document.querySelector('${googleCluster}')`));
  await evaluate(`viewFixture.setPlaces([developmentPlace])`);
  await eventually(()=>evaluate(`!document.querySelector('test-google-3d-marker[title^="Hand-drawn opportunity"]')`));

  await eventually(()=>evaluate('!!viewFixture.markPixels()'));
  for(const result of await evaluate('viewFixture.markPixels()')){
    assert(result.changed>100,`Missing ${result.mark} pixels: ${result.key}`);assert(result.plainBoulder<20,`A saved boulder must not carry the ${result.mark}`);
  }
  await evaluate(`viewFixture.setLegendVisible(true)`);
  const groups=page.locator('.map-key-object-group');await groups.first().waitFor();
  const rows=await groups.locator('.legend-row > span').allTextContents();
  for(const label of ['Boulder search area','Cliff search area','Rock cluster','Exposed bedrock','Rockfall receiving area'])assert(rows.includes(label),`Legend row missing: ${label}`);
  assert(!rows.some(row=>/Search area · created by hand|Exposed Bedrock/u.test(row)),'Retired legend wording');
  assert.match(await groups.nth(0).textContent(),/Boulders being explored and developed/);
  // Search areas and opportunities are separate families: magnifying glasses for one, amber outlines for the other.
  assert.match(await groups.nth(1).textContent(),/Places someone chose to search/);
  assert.match(await groups.nth(2).textContent(),/suggested by machine and map sources/);
  assert.equal(await groups.nth(1).locator('svg[data-role="SEARCH"]').count(),await groups.nth(1).locator('svg').count());
  assert.equal(await groups.nth(2).locator('svg[data-role="OPPORTUNITY"]').count(),await groups.nth(2).locator('svg').count());
  assert.equal(await groups.locator('svg line').count(),await groups.nth(1).locator('svg line').count(),'Only search areas draw a magnifying glass');
  if(screenshot)await page.locator('.rockdev-map-key').screenshot({path:screenshot});
  return ['2D and Google share mixed opportunity clusters at close and wide zooms',
    'clusters expand into typed choices and open both saved areas and machine suggestions',
    'development boulders stay separate and clustered area markers are not duplicated',
    'machine visibility and area filters remove the correct members',
    'canvas and legend icons carry magnifiers, with two explained legend groups'];
}
