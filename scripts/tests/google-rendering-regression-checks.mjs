import assert from 'node:assert/strict';

// Use the actual React renderer and Supercluster. Count SDK work instead of
// asserting fragile machine-speed thresholds against a fake rendering engine.
export async function checkGoogleRenderingRegressions({evaluate,eventually,delay}){
  await evaluate(`viewFixture.setSelected(undefined);viewFixture.setSelectedCandidate(undefined);
    viewFixture.setSelectedNode(undefined);viewFixture.setSelectedFootprint(undefined);
    viewFixture.setPlaces([viewFixture.place]);viewFixture.setCandidateKind(undefined);viewFixture.setCandidates(true);
    viewFixture.maps.at(-1).center={lng:-9.091,lat:38.441};viewFixture.setGoogleZoom(15);
    window.pageCandidates=n=>Array.from({length:n},(_,i)=>({...viewFixture.candidate,candidateId:'page-'+i}));
    viewFixture.setCandidateData(pageCandidates(5));`);
  await eventually(()=>evaluate(`!!document.querySelector('test-google-3d-marker[title="5 discovery candidates"]')`));
  await delay(300);
  await evaluate(`window.retainedCluster=document.querySelector('test-google-3d-marker[title="5 discovery candidates"]');
    window.hiddenMapWrites=0;
    for(const id of ['rockdev-places','rockdev-detector-candidates']){
      const source=viewFixture.flat.getSource(id),original=source.setData;
      source.setData=function(...args){hiddenMapWrites++;if(id==='rockdev-detector-candidates')window.lastFlatCandidateCount=args[0].features.length;return original.apply(this,args);};
    }`);
  for(const count of [25,50,100,5000]){
    await evaluate(`viewFixture.resetMarkerWork();viewFixture.setCandidateData(pageCandidates(${count}));`);
    await eventually(()=>evaluate(`retainedCluster.title===${JSON.stringify(`${count.toLocaleString('en-US')} discovery candidates`)}`));
    assert.equal(await evaluate('retainedCluster.isConnected'),true,'Changing a cluster count must retain its connected marker');
    assert.deepEqual(await evaluate('viewFixture.markerWork'),
      {connected:0,disconnected:0,positionWrites:0,graphicsChanges:1,appends:0},
      'Page growth should change one sprite, not remove/reinsert markers or re-clamp positions');
  }
  await evaluate('viewFixture.resetMarkerWork();viewFixture.setCandidateData(pageCandidates(5000));');
  await delay(350);
  assert.deepEqual(await evaluate('viewFixture.markerWork'),
    {connected:0,disconnected:0,positionWrites:0,graphicsChanges:0,appends:0},'An unchanged snapshot must do zero SDK marker work');
  await evaluate(`retainedCluster.dispatchEvent(new Event('gmp-click'));`);
  await eventually(()=>evaluate(`document.querySelector('.discovery-map-choices')?.innerText.includes('5000 nearby candidates')`));
  assert.equal(await evaluate('hiddenMapWrites'),0,'The hidden 2D renderer must not rebuild either vector source');
  await evaluate(`document.querySelector('#workspace-context [aria-label="Close selection"]').click()`);
  await evaluate(`window.denseCandidates=n=>Array.from({length:225*n},(_,i)=>{
    const group=Math.floor(i/n);return {...viewFixture.candidate,candidateId:'dense-'+group+'-'+i%n,
      location:{type:'Point',coordinates:[-9.098+(group%15)*.001,38.434+Math.floor(group/15)*.001]}};
    });viewFixture.setGoogleZoom(16);viewFixture.setCandidateData(denseCandidates(10));`);
  await eventually(()=>evaluate(`document.querySelectorAll('test-google-3d-marker[title="10 discovery candidates"]').length>=50`));
  await delay(350);
  const visible=await evaluate(`window.denseMarkers=[...document.querySelectorAll('test-google-3d-marker[title="10 discovery candidates"]')];
    viewFixture.resetMarkerWork();denseMarkers.length`);
  await evaluate('viewFixture.setCandidateData(denseCandidates(20));');
  await eventually(()=>evaluate('denseMarkers.every(marker=>marker.isConnected&&marker.title==="20 discovery candidates")'));
  assert.deepEqual(await evaluate('viewFixture.markerWork'),
    {connected:0,disconnected:0,positionWrites:0,graphicsChanges:visible,appends:0},
    'A dense paginated viewport must update sprites in place, with zero scene topology churn');
  await evaluate(`viewFixture.resetMarkerWork();viewFixture.maps.at(-1).center={lng:-9.09101,lat:38.441};viewFixture.maps.at(-1).changed();`);
  await delay(400);
  assert.deepEqual(await evaluate('viewFixture.markerWork'),
    {connected:0,disconnected:0,positionWrites:0,graphicsChanges:0,appends:0},
    'A small pan that retains the same clusters must not invalidate their scene nodes');
  assert.equal(await evaluate('hiddenMapWrites'),0);
  await evaluate(`viewFixture.setMode('DGT_2D');`);
  await eventually(()=>evaluate(`lastFlatCandidateCount===4500&&viewFixture.flat.queryRenderedFeatures({layers:['rockdev-detector-candidates','rockdev-detector-clusters']}).length>0`));
  assert(await evaluate('hiddenMapWrites>0'),'Returning to 2D must catch up with the latest complete snapshot');
  return ['stable paginated cluster identity and fresh click membership','zero SDK work on unchanged snapshots and small pans',
    'dense 4500-candidate viewport updates without scene churn','hidden 2D rendering suspended, current data restored on handoff'];
}
