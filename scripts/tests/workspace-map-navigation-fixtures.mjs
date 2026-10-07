import {buildMapNodesV1,rockdevPlacePageScope} from '@topomare/rockdev-contracts';
import {phoneSector} from './workspace-phone-fixtures.mjs';
import {reviewedPlace,reviewCandidate,candidatePage,places} from './workspace-discovery-fixtures.mjs';
export const navigationNames=['Navigation sector','Califórnia','Pedra do Sol'];
export const navigationSector={...phoneSector,parentPlaceId:null,depth:0,name:new Intl.ListFormat('en-GB',{type:'conjunction'}).format(navigationNames)};
export const navigationBoulder={...reviewedPlace({name:'Human promoted boulder',lifecycle:'DEVELOPMENT_STARTED'}),
  parentPlaceId:navigationSector.placeId,depth:1,source:'DETECTOR',positionSource:'DETECTOR',
  location:{type:'Point',coordinates:[-9.093,38.4402]}};
const other={...navigationBoulder,placeId:'30000000-0000-4000-8000-000000000008',name:'Other child',source:'DIRECT',
  location:{type:'Point',coordinates:[-9.0898,38.442]}};
const all=[navigationSector,navigationBoulder,other];
const candidates=candidatePage.candidates.map((c,i)=>({...c,location:{type:'Point',coordinates:[-9.091+i*.000002,38.441]}}));
const overlap={...candidatePage.candidates[0],candidateId:'10000000-0000-4000-8000-000000000008',location:navigationBoulder.location};
export async function navigationRequestFixture(requestId,request,fulfill){
  const url=new URL(request.url),path=url.pathname;
  const language=Object.entries(request.headers).find(([key])=>key.toLowerCase()==='x-rockdev-name-language')?.[1];
  const sector={...navigationSector,name:new Intl.ListFormat(language==='pt'?'pt-PT':'en-GB',{type:'conjunction'}).format(navigationNames)};
  const localized=all.map(place=>place.placeId===sector.placeId?sector:place);
  let value;
  if(path==='/api/v1/rockdev/map-nodes/viewport')value={schemaVersion:1,contract:'topomare.rockdev.map-nodes.v1',places:localized,nodes:buildMapNodesV1(localized,Number(url.searchParams.get('zoom'))),truncated:false};
  else if(path==='/api/v7/rockdev/places/viewport')value={...places,places:localized};
  else if(path==='/api/v5/rockdev/places')value={...places,places:localized};
  else if(path==='/api/v4/rockdev/places/children')value={schemaVersion:2,contract:'topomare.rockdev.place-page.v2',
    scope:rockdevPlacePageScope('CHILDREN',Object.fromEntries(url.searchParams)),places:all.filter(p=>p.parentPlaceId===url.searchParams.get('parentPlaceId')),nextCursor:null};
  else if(path==='/api/v6/rockdev/detector/candidates/map')value={...candidatePage,candidates:[...candidates,overlap]};
  else if(path.startsWith('/api/v6/rockdev/detector/candidates/')){
    const item=[...candidates,overlap].find(c=>path.endsWith(c.candidateId));if(!item)return false;
    value={...reviewCandidate,...item};
  }else if(/^\/api\/v6\/rockdev\/detector\/places\/.+\/source$/u.test(path))value=null;
  else if(/^\/api\/v[56]\/rockdev\/places\//u.test(path)){
    const place=localized.find(p=>path.endsWith(p.placeId));if(!place)return false;
    value={schemaVersion:6,contract:'topomare.rockdev.place-detail.v6',place,
      ancestorChain:place.parentPlaceId?[{placeId:sector.placeId,name:sector.name,kind:'SECTOR',lifecycle:sector.lifecycle}]:[],
      capabilities:Object.fromEntries(['rename','lifecycle','position','geometry'].map(k=>[k,{transport:'DIRECT'}]))};
  }else return false;
  await fulfill(requestId,value);return true;
}
