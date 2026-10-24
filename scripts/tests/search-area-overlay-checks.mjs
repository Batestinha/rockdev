import assert from 'node:assert/strict';

// Real WorkspaceMap/MapLibre and the isolated Google SDK boundary. Inspect rendered
// fills and SDK geometry, not just the presence of polygons in an API response.
export async function checkSearchAreaOverlays({evaluate,eventually}){
  await evaluate(`viewFixture.setMode('DGT_2D');viewFixture.setSelected(undefined);
    viewFixture.setSelectedCandidate(undefined);viewFixture.setSelectedNode(undefined);viewFixture.setSelectedFootprint(undefined);
    viewFixture.setCandidateData([]);viewFixture.setCoverageVisible(false);viewFixture.setAreaContext(true);
    window.searchArea={...viewFixture.sector,placeId:'search-area',name:'Search area',kind:'SEARCH_AREA',
      footprint:{type:'Polygon',coordinates:[
        [[-9.091,38.439],[-9.089,38.439],[-9.089,38.441],[-9.091,38.441],[-9.091,38.439]],
        [[-9.0902,38.4398],[-9.0902,38.4402],[-9.0898,38.4402],[-9.0898,38.4398],[-9.0902,38.4398]]
      ]}};
    viewFixture.setPlaces([searchArea]);`);
  await eventually(()=>evaluate(`viewFixture.mode==='DGT_2D'&&viewFixture.flat.getCanvas().isConnected&&viewFixture.flat.isStyleLoaded()`));
  await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  await evaluate(`viewFixture.flat.jumpTo({center:[-9.09,38.44],zoom:16,bearing:0});undefined`);
  const rendered=()=>evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-selected-footprint-fill']})
    .filter(f=>f.properties.placeId==='search-area').map(f=>f.properties)`);
  assert.equal((await rendered()).length,0,'Unselected search areas must not paint contextual overlays');
  await evaluate(`viewFixture.setSelected('search-area')`);
  await eventually(async()=>(await rendered()).some(f=>f.active));
  assert.equal(await evaluate(`viewFixture.flat.queryRenderedFeatures(viewFixture.flat.project([-9.09,38.44]),
    {layers:['rockdev-selected-footprint-fill']}).length`),0,'Search-area holes must remain unfilled');
  assert(await evaluate(`viewFixture.flat.queryRenderedFeatures(viewFixture.flat.project([-9.0906,38.4405]),
    {layers:['rockdev-selected-footprint-fill']}).some(f=>f.properties.placeId==='search-area')`),'The area outside its hole must be filled');
  await evaluate(`viewFixture.setSelected(undefined)`);
  await eventually(async()=>(await rendered()).length===0);
  await evaluate(`viewFixture.setPlaces([])`);
  await eventually(async()=>(await rendered()).length===0);
  await evaluate(`viewFixture.setPlaces([searchArea]);viewFixture.setMode('GOOGLE_3D')`);
  const savedSelector='test-google-polygon[aria-label="Search area footprint"]';
  await eventually(()=>evaluate(`viewFixture.mode==='GOOGLE_3D'`));
  assert.equal(await evaluate(`!!document.querySelector(${JSON.stringify(savedSelector)})`),false);
  await evaluate(`viewFixture.setSelected('search-area')`);
  await eventually(()=>evaluate(`!!document.querySelector(${JSON.stringify(savedSelector)})`));
  assert.equal(await evaluate(`document.querySelector(${JSON.stringify(savedSelector)}).innerPaths.length`),1);
  await evaluate(`document.querySelector(${JSON.stringify(savedSelector)}).dispatchEvent(new Event('gmp-click'))`);
  await eventually(()=>evaluate(`viewFixture.selected==='search-area'&&document.querySelector(${JSON.stringify(savedSelector)}).strokeWidth===3`));
  await evaluate(`viewFixture.setSelected(undefined)`);
  await eventually(()=>evaluate(`!document.querySelector(${JSON.stringify(savedSelector)})`));
  await evaluate(`viewFixture.setPlaces([])`);
  await eventually(()=>evaluate(`!document.querySelector(${JSON.stringify(savedSelector)})`));

  await evaluate(`window.areaCandidates=['area-one','area-two'].map(candidateId=>({...viewFixture.candidate,candidateId,
    candidateKind:'SCOUTING_AREA',areaType:'EXPOSED_BEDROCK',footprint:searchArea.footprint,
    location:{type:'Point',coordinates:[-9.09,38.44]}}));
    viewFixture.maps.at(-1).center={lng:-9.09,lat:38.44};viewFixture.setGoogleZoom(16);
    viewFixture.setCandidates(true);viewFixture.setCandidateData(areaCandidates);`);
  const polygons=()=>evaluate(`document.querySelectorAll('test-google-polygon[aria-label]').length`);
  await eventually(async()=>await polygons()===0);
  await evaluate(`viewFixture.setSelectedCandidate('area-one')`);
  await eventually(async()=>await polygons()===1);
  assert(await evaluate(`!!document.querySelector('test-google-3d-marker[title="2 opportunities"]')`),
    'Candidate markers can cluster independently of selected footprints');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('test-google-polygon[aria-label]')].map(p=>p.innerPaths.length)`),[1]);
  await evaluate(`window.changedArea={...areaCandidates[0],footprint:{type:'Polygon',coordinates:
    searchArea.footprint.coordinates.map(ring=>ring.map(([x,y])=>[x-.0003,y]))}};
    viewFixture.setCandidateData([changedArea,areaCandidates[1]]);`);
  await eventually(()=>evaluate(`[...document.querySelectorAll('test-google-polygon[aria-label]')]
    .some(p=>Math.abs(p.path[0].lng-changedArea.footprint.coordinates[0][0][0])<1e-9)`));
  await evaluate(`viewFixture.setSelectedCandidate(undefined);viewFixture.setGoogleZoom(14)`);
  await eventually(async()=>await polygons()===0);
  await evaluate(`viewFixture.setSelectedCandidate('area-one')`);
  await eventually(()=>evaluate(`viewFixture.selectedCandidate==='area-one'`));
  await evaluate(`viewFixture.setGoogleZoom(14)`);
  await eventually(async()=>await polygons()===1);
  await evaluate(`viewFixture.setCandidates(false)`);
  await eventually(async()=>await polygons()===0);

  await evaluate(`viewFixture.setSelectedCandidate(undefined);viewFixture.setCandidates(true);
    viewFixture.setMode('DGT_2D')`);
  await eventually(()=>evaluate(`viewFixture.mode==='DGT_2D'&&viewFixture.flat.getCanvas().isConnected&&viewFixture.flat.isStyleLoaded()`));
  await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  await evaluate(`viewFixture.flat.jumpTo({center:[-9.09,38.44],zoom:16,bearing:0});undefined`);
  await eventually(()=>evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-area-fill']}).length===0`));
  assert(await evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-clusters']})
    .some(f=>f.properties.point_count===2)`),'2D polygons must also survive marker clustering');
  await evaluate(`viewFixture.flat.jumpTo({zoom:14});undefined`);
  await eventually(()=>evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-area-fill']}).length===0`));
  await evaluate(`viewFixture.setSelectedCandidate('area-one')`);
  await eventually(()=>evaluate(`viewFixture.selectedCandidate==='area-one'&&!viewFixture.flat.isMoving()`));
  await evaluate(`viewFixture.flat.jumpTo({zoom:14});undefined`);
  await eventually(()=>evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-area-selected-fill']})
    .some(f=>f.properties.id==='area-one')`));
  await evaluate(`viewFixture.setCandidates(false)`);
  await eventually(()=>evaluate(`viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-area-selected-fill']}).length===0`));
  await evaluate(`viewFixture.setAreaContext(false);viewFixture.setSelectedCandidate(undefined);
    viewFixture.setCandidateData(viewFixture.candidateItems);viewFixture.setPlaces([viewFixture.place]);viewFixture.setCoverageVisible(true);`);
  return ['unselected search-area fills stay hidden in 2D and Google 3D',
    'polygon holes and visibility filters survive selection and view changes',
    'candidate markers cluster without painting unselected polygons',
    'Google replaces changed geometry under the same candidate ID',
    'selected candidate outlines remain visible below the ordinary area zoom threshold'];
}
