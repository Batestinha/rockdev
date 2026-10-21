import assert from 'node:assert/strict';

export async function checkCesiumSearchAreas({evaluate,until,click}){
  await evaluate(`window.clusteredArea={type:'Polygon',coordinates:[
    [[-9.1498,38.7507],[-9.1492,38.7507],[-9.1492,38.7513],[-9.1498,38.7513],[-9.1498,38.7507]],
    [[-9.14955,38.75095],[-9.14955,38.75105],[-9.14945,38.75105],[-9.14945,38.75095],[-9.14955,38.75095]]
  ]};cesiumFixture.change({hierarchyPlaces:[],showScanCoverage:false,showDetectorCandidates:true,
    selectedDetectorCandidateId:undefined,detectorCandidates:['area-one','area-two'].map(candidateId=>({
    candidateId,candidateKind:'SCOUTING_AREA',areaType:'EXPOSED_BEDROCK',status:'UNREVIEWED',score:.9,modalities:[],
    location:{type:'Point',coordinates:[-9.1495,38.751]},footprint:clusteredArea}))});cesiumFixture.resetEvents()`);
  await until("cesiumFixture.entities().values.some(e=>e.id.startsWith('candidate-group:'))&&['area-one','area-two'].every(id=>cesiumFixture.entities().getById('candidate-area:'+id+':0')?.polygon)");
  assert.equal(await evaluate("cesiumFixture.entities().getById('candidate-area:area-one:0').polygon.hierarchy.getValue().holes.length"),1);
  await until("cesiumFixture.drill(-9.1497,38.7511).some(id=>typeof id==='string'&&id.startsWith('candidate-area:'))");
  assert.equal(await evaluate("cesiumFixture.drill(-9.1495,38.751).some(id=>typeof id==='string'&&id.startsWith('candidate-area:'))"),false,
    'Clustered search areas must retain their unfilled holes');
  await click(-9.1497,38.7511);await until("cesiumFixture.events.some(e=>e.kind==='candidate')");
  await evaluate(`cesiumFixture.change({showDetectorCandidates:false,containerFootprints:[{
    place:{...cesiumFixture.place,placeId:'saved-area',name:'Saved search area',kind:'SEARCH_AREA',
      labelPoint:{type:'Point',coordinates:[-9.1495,38.751]},footprint:clusteredArea},active:false,interactive:true
  }]});cesiumFixture.resetEvents()`);
  await until("cesiumFixture.drill(-9.1497,38.7511).includes('footprint:saved-area:0')");
  assert.equal(await evaluate("cesiumFixture.entities().values.some(e=>e.id.startsWith('candidate-area:'))"),false);
  await click(-9.1497,38.7511);await until("cesiumFixture.events.some(e=>e.kind==='place'&&e.data[0]==='saved-area')");
  await evaluate("cesiumFixture.change({hierarchyPlaces:[cesiumFixture.place],containerFootprints:[]})");
  await until("!cesiumFixture.entities().getById('footprint:saved-area:0')");
  return ['clustered search-area polygons remain separate','polygon holes stay unfilled',
    'native area picking selects the candidate','unselected saved areas draw and select','hiding areas removes their polygons'];
}
