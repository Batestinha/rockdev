import {contractMapNodeV1,buildMapNodesV1,rockdevPlacePageScope,RockdevAccessPlaceResponseV3Schema} from '@topomare/rockdev-contracts';
import {phoneSector} from './workspace-phone-fixtures.mjs';
import {workspaceReadFixture,reviewedPlace,reviewCandidate,candidatePage,places} from './workspace-discovery-fixtures.mjs';
export const navigationNames=['Navigation sector','Califórnia','Pedra do Sol'];
const box=(w,s,e,n)=>({type:'Polygon',coordinates:[[[w,s],[e,s],[e,n],[w,n],[w,s]]]});
const container=(id,kind,name,parent,footprint,point,reveal)=>({...phoneSector,placeId:`60000000-0000-4000-8000-${String(id).padStart(12,'0')}`,
  kind,name,parentPlaceId:parent?.placeId??null,depth:parent?parent.depth+1:0,footprint,labelPoint:{type:'Point',coordinates:point},revealChildrenAtZoom:reveal});
export const navigationRegion=container(20,'REGION','Navigation region',null,box(-9.101,38.431,-9.073,38.459),[-9.098,38.445],14);
export const navigationOtherRegion=container(21,'REGION','Neighbor region',null,box(-9.072,38.431,-9.05,38.459),[-9.061,38.445],14);
export const navigationArea=container(22,'AREA','Navigation area',navigationRegion,box(-9.096,38.436,-9.084,38.448),[-9.095,38.442],16);
export const navigationOtherArea=container(23,'AREA','Neighbor area',navigationRegion,box(-9.082,38.436,-9.074,38.448),[-9.078,38.442],16);
export const navigationSector={...phoneSector,parentPlaceId:navigationArea.placeId,depth:2,name:new Intl.ListFormat('en-GB',{type:'conjunction'}).format(navigationNames)};
export const navigationOtherSector=container(24,'SECTOR','Neighbor sector',navigationArea,box(-9.088,38.439,-9.085,38.443),[-9.0865,38.441],17);
export const navigationBoulder={...reviewedPlace({name:'Human promoted boulder',lifecycle:'DEVELOPMENT_STARTED'}),
  parentPlaceId:navigationSector.placeId,depth:3,source:'DETECTOR',positionSource:'DETECTOR',
  location:{type:'Point',coordinates:[-9.093,38.4402]}};
const other={...navigationBoulder,placeId:'30000000-0000-4000-8000-000000000008',name:'Other child',source:'DIRECT',
  location:{type:'Point',coordinates:[-9.0898,38.442]}};
export const navigationNeighborBoulder={...other,placeId:'30000000-0000-4000-8000-000000000009',name:'Neighbor boulder',parentPlaceId:navigationOtherSector.placeId,
  location:{type:'Point',coordinates:[-9.0866,38.4408]}};
export const navigationSearchArea={...container(25,'SEARCH_AREA','Navigation search area',null,
  box(-9.131,38.439,-9.129,38.441),[-9.13,38.44],13),lifecycle:'DEVELOPMENT_STARTED'};
export const navigationBustedArea={...container(26,'SEARCH_AREA','Busted search area',null,
  box(-9.127,38.439,-9.125,38.441),[-9.126,38.44],13),lifecycle:'BUSTED'};
const navigationPlaces=[navigationRegion,navigationOtherRegion,navigationArea,navigationOtherArea,navigationSector,navigationOtherSector,navigationBoulder,other,navigationNeighborBoulder,
  navigationSearchArea,navigationBustedArea];
const candidates=candidatePage.candidates.map((c,i)=>({...c,location:{type:'Point',coordinates:[-9.09+i*.000002,38.442]}}));
const overlap={...candidatePage.candidates[0],candidateId:'10000000-0000-4000-8000-000000000008',objectId:'20000000-0000-4000-8000-000000000008',location:navigationBoulder.location};
const opportunities=[{candidateKind:'BOULDER'},{candidateKind:'SCOUTING_AREA',areaType:'COMPLEX_CLUSTER'},
  {candidateKind:'SCOUTING_AREA',areaType:'EXPOSED_BEDROCK'},{candidateKind:'CLIFF_TO_APRON',areaType:'ROCKFALL_RECEIVING'}].map((kind,i)=>({
    ...candidatePage.candidates[0],...kind,objectId:`20000000-0000-4000-8000-00000000001${i}`,candidateId:`10000000-0000-4000-8000-00000000001${i}`,
    location:{type:'Point',coordinates:[-9.13+(i+1)*.00004,38.44]}}));
export async function navigationRequestFixture(requestId,request,fulfill){
  const url=new URL(request.url),path=url.pathname;
  const language=Object.entries(request.headers).find(([key])=>key.toLowerCase()==='x-rockdev-name-language')?.[1];
  const sector={...navigationSector,name:new Intl.ListFormat(language==='pt'?'pt-PT':'en-GB',{type:'conjunction'}).format(navigationNames)};
  const localized=navigationPlaces.map(place=>place.placeId===sector.placeId?sector:place);
  if(path==='/api/v1/rockdev/climbing/explorer/detail'||(path==='/api/v6/rockdev/detector/candidates/map'&&url.searchParams.get('summaryContract')==='1'))
    return workspaceReadFixture(requestId,request,url,fulfill,undefined,localized,[...candidates,overlap,...opportunities]);
  let value;
  if(path==='/api/v1/rockdev/map-nodes/viewport')value={schemaVersion:1,contract:'topomare.rockdev.map-nodes.v1',places:localized,nodes:buildMapNodesV1(localized,Number(url.searchParams.get('zoom'))).map(contractMapNodeV1),truncated:false};
  else if(path==='/api/v7/rockdev/places/viewport')value={...places,places:localized};
  else if(path==='/api/v5/rockdev/places')value={...places,places:localized};
  else if(path==='/api/v6/rockdev/places/children')value={schemaVersion:1,contract:'topomare.rockdev.map-children.v1',
    parentPlaceId:url.searchParams.get('parentPlaceId'),places:localized.filter(place=>place.parentPlaceId===url.searchParams.get('parentPlaceId')),nextCursor:null};
  else if(path==='/api/v4/rockdev/places/children')value={schemaVersion:2,contract:'topomare.rockdev.place-page.v2',
    scope:rockdevPlacePageScope('CHILDREN',Object.fromEntries(url.searchParams)),places:navigationPlaces.filter(p=>p.parentPlaceId===url.searchParams.get('parentPlaceId')),nextCursor:null};
  else if(path==='/api/v6/rockdev/detector/candidates/map')value={...candidatePage,candidates:[...candidates,overlap,...opportunities]};
  else if(path.startsWith('/api/v6/rockdev/detector/candidates/')){
    const item=[...candidates,overlap,...opportunities].find(c=>path.endsWith(c.candidateId));if(!item)return false;
    value={...reviewCandidate,...item};
  }else if(/^\/api\/v6\/rockdev\/detector\/places\/.+\/source$/u.test(path))value=null;
  else if(/^\/api\/v5\/rockdev\/places\/[0-9a-f-]+\/access$/u.test(path)){
    const place=localized.find(p=>path.split('/').at(-2)===p.placeId);if(!place)return false;
    value=RockdevAccessPlaceResponseV3Schema.parse({schemaVersion:3,contract:'topomare.rockdev.access.v3',placeId:place.placeId,
      placeKind:place.kind,parkings:[],approaches:[],ownerContext:[],network:null,snapRadiusMetres:25,preferenceRevision:place.kind==='SECTOR'?1:null});
  }
  else if(/^\/api\/v[56]\/rockdev\/places\//u.test(path)){
    const place=localized.find(p=>path.endsWith(p.placeId));if(!place)return false;
    const ancestorChain=[];let parent=localized.find(value=>value.placeId===place.parentPlaceId);
    while(parent){ancestorChain.unshift({placeId:parent.placeId,name:parent.name,kind:parent.kind,lifecycle:parent.lifecycle});parent=localized.find(value=>value.placeId===parent.parentPlaceId);}
    value={schemaVersion:6,contract:'topomare.rockdev.place-detail.v6',place,ancestorChain,
      capabilities:Object.fromEntries(['rename','lifecycle','position','geometry'].map(k=>[k,{transport:'DIRECT'}]))};
  }else return false;
  await fulfill(requestId,value);return true;
}
