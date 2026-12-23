import assert from 'node:assert/strict';
import {hierarchyContext} from '@topomare/rockexplorer/map/container-footprints';

export async function checkCesiumSearchAreas({evaluate,until,click}){
  await evaluate(`window.clusteredArea={type:'Polygon',coordinates:[
    [[-9.1498,38.7507],[-9.1492,38.7507],[-9.1492,38.7513],[-9.1498,38.7513],[-9.1498,38.7507]],
    [[-9.14955,38.75095],[-9.14955,38.75105],[-9.14945,38.75105],[-9.14945,38.75095],[-9.14955,38.75095]]
  ]};cesiumFixture.change({hierarchyPlaces:[],showScanCoverage:false,showDetectorCandidates:true,
    selectedDetectorCandidateId:undefined,detectorCandidates:['area-one','area-two'].map(candidateId=>({
    candidateId,candidateKind:'SCOUTING_AREA',areaType:'EXPOSED_BEDROCK',status:'UNREVIEWED',score:.9,modalities:[],
    location:{type:'Point',coordinates:[-9.1495,38.751]},footprint:clusteredArea}))});cesiumFixture.resetEvents()`);
  await until("cesiumFixture.entities().values.some(e=>e.id.startsWith('group:CANDIDATE:'))");
  assert.equal(await evaluate("cesiumFixture.entities().values.some(e=>e.id.startsWith('candidate-area:'))"),false,'Unselected candidate areas must not paint polygons');
  await evaluate("cesiumFixture.change({selectedDetectorCandidateId:'area-one'})");
  await until("!!cesiumFixture.entities().getById('candidate-area:area-one:0')?.polygon");
  assert.equal(await evaluate("!!cesiumFixture.entities().getById('candidate-area:area-two:0')"),false);
  assert.equal(await evaluate("cesiumFixture.entities().getById('candidate-area:area-one:0').polygon.hierarchy.getValue().holes.length"),1);
  await until("cesiumFixture.drill(-9.1497,38.7511).some(id=>typeof id==='string'&&id.startsWith('candidate-area:'))");
  assert.equal(await evaluate("cesiumFixture.drill(-9.1495,38.751).some(id=>typeof id==='string'&&id.startsWith('candidate-area:'))"),false,
    'Clustered search areas must retain their unfilled holes');
  await click(-9.1497,38.7511);await until("cesiumFixture.events.some(e=>e.kind==='candidate')");
  await evaluate(`window.savedSearchArea={...cesiumFixture.place,placeId:'saved-area',name:'Saved search area',kind:'SEARCH_AREA',
    labelPoint:{type:'Point',coordinates:[-9.1495,38.751]},footprint:clusteredArea}`);
  const savedArea=await evaluate('savedSearchArea'),eligible=new Set([savedArea.placeId]);
  const savedContext=selectedId=>hierarchyContext([savedArea],selectedId,eligible,16).footprints;
  await evaluate(`cesiumFixture.change({showDetectorCandidates:false,containerFootprints:${JSON.stringify(savedContext(undefined))}});cesiumFixture.resetEvents()`);
  await until("!cesiumFixture.entities().values.some(e=>e.id.startsWith('candidate-area:'))");
  assert.equal(await evaluate("!!cesiumFixture.entities().getById('footprint:saved-area:0')"),false,'Unselected saved search areas must not paint polygons');
  await evaluate(`cesiumFixture.change({containerFootprints:${JSON.stringify(savedContext(savedArea.placeId))}})`);
  await until("cesiumFixture.drill(-9.1497,38.7511).includes('footprint:saved-area:0')");
  assert.equal(await evaluate("cesiumFixture.entities().values.some(e=>e.id.startsWith('candidate-area:'))"),false);
  assert.equal(await evaluate("cesiumFixture.entities().getById('footprint:saved-area:0').polygon.hierarchy.getValue().holes.length"),1);
  await evaluate("cesiumFixture.change({hierarchyPlaces:[cesiumFixture.place],containerFootprints:[]})");
  await until("!cesiumFixture.entities().getById('footprint:saved-area:0')");
  await evaluate(`window.mixedArea={...cesiumFixture.place,placeId:'mixed-area',name:'Hand-drawn opportunity',kind:'SEARCH_AREA',
    lifecycle:'DEVELOPMENT_STARTED',labelPoint:{type:'Point',coordinates:[-9.1495,38.751]},footprint:clusteredArea};
    window.mixedCandidates=[{candidateKind:'BOULDER'},{candidateKind:'SCOUTING_AREA',areaType:'COMPLEX_CLUSTER'},
      {candidateKind:'SCOUTING_AREA',areaType:'EXPOSED_BEDROCK'},{candidateKind:'CLIFF_TO_APRON'}].map((type,i)=>({
        ...type,candidateId:'mixed-'+i,status:'UNREVIEWED',score:.9,modalities:[],location:{type:'Point',coordinates:[-9.1495,38.751]}}));
    cesiumFixture.change({hierarchyPlaces:[cesiumFixture.place,mixedArea],detectorCandidates:mixedCandidates,showDetectorCandidates:true,
      onMapHits:collection=>cesiumFixture.events.push({kind:'mixed-hits',data:collection})});cesiumFixture.resetEvents()`);
  await until("cesiumFixture.entities().values.some(e=>e.id.startsWith('group:CANDIDATE:')&&e.name==='4 opportunities')");
  assert.equal(await evaluate("!!cesiumFixture.entities().getById('place:mixed-area')"),true,'The hand-drawn search area remains separate from the four suggestions');
  assert.equal(await evaluate("!!cesiumFixture.entities().getById('place:'+cesiumFixture.place.placeId)"),true,'Development places stay separate');
  await until("cesiumFixture.drill(-9.1495,38.751).some(id=>typeof id==='string'&&id.startsWith('group:CANDIDATE:'))");
  await click(-9.1495,38.751);await until("cesiumFixture.events.some(e=>e.kind==='mixed-hits'&&e.data.hits.length===5)");
  assert.deepEqual(await evaluate("cesiumFixture.events.find(e=>e.kind==='mixed-hits').data.hits.map(h=>h.key).sort()"),
    ['candidate:mixed-0','candidate:mixed-1','candidate:mixed-2','candidate:mixed-3','place:mixed-area']);
  await evaluate("cesiumFixture.change({showDetectorCandidates:false});cesiumFixture.resetEvents()");
  await until("!!cesiumFixture.entities().getById('place:mixed-area')&&!cesiumFixture.entities().values.some(e=>e.id.startsWith('group:CANDIDATE:'))");
  await until("cesiumFixture.drill(-9.1495,38.751).includes('place:mixed-area')");
  await click(-9.1495,38.751);await until("cesiumFixture.events.some(e=>e.kind==='mixed-hits'&&e.data.hits.some(h=>h.key==='place:mixed-area'))");
  await evaluate("cesiumFixture.change({hierarchyPlaces:[cesiumFixture.place],onMapHits:undefined})");
  await until("!cesiumFixture.entities().getById('place:mixed-area')");
  return ['unselected search-area polygons stay hidden','selected polygon holes stay unfilled',
    'native area picking selects the candidate','only selected saved search areas draw with their holes','hiding areas removes their polygons',
    'native search areas, groups of four suggestions and development places are drawn separately',
    'native cluster picking returns both record types and filtering retains the saved area'];
}
