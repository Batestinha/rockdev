import assert from 'node:assert/strict';
import {RockdevPlaceV5Schema,RockdevPlaceDetailV6Schema,RockdevBrowsePageV2Schema,RockdevSearchQueryV6Schema,RockdevSearchResponseV6Schema,contractMapNodeV1,buildMapNodesV1} from '@topomare/rockdev-contracts';
import {reviewedPlace} from './workspace-discovery-fixtures.mjs';

export function createExplorationFixture(role){
  const records=Array.from({length:36},(_,index)=>RockdevPlaceV5Schema.parse({...reviewedPlace({name:`Fixture boulder ${String(index+1).padStart(2,'0')}`,lifecycle:'DEVELOPMENT_STARTED'}),
    placeId:`60000000-0000-4000-8000-${String(index+1).padStart(12,'0')}`,location:{type:'Point',coordinates:[-9.09066+index*.00001,38.44043]}}));
  let fieldRevision=1;const mutations=new Map();const requests=[];
  const target=records.at(-1),leaseId='70000000-0000-4000-8000-000000000001';
  const detail=place=>RockdevPlaceDetailV6Schema.parse({schemaVersion:6,contract:'topomare.rockdev.place-detail.v6',place,ancestorChain:[],
    capabilities:Object.fromEntries(['rename','lifecycle','position','geometry'].map(key=>[key,{transport:'DIRECT'}]))});
  for(const record of records)detail(record);
  const handle=async(requestId,request,send)=>{
    const fulfill=(id,body,status)=>{
      requests.push({path:new URL(request.url).pathname,query:new URL(request.url).search,method:request.method,...(request.postData?{body:JSON.parse(request.postData)}:{})});
      assert(requests.length<500);return send(id,body,status);
    };
    const url=new URL(request.url),path=url.pathname;
    if(path==='/api/v6/rockdev/search'){
      const query=RockdevSearchQueryV6Schema.parse(Object.fromEntries(url.searchParams));
      const matches=records.filter(r=>r.name.toLowerCase().includes(query.q.toLowerCase())&&(!query.kind||r.kind===query.kind));
      const offset=query.rockdevCursor?matches.findIndex(r=>r.placeId===query.rockdevCursor)+1:0;
      const page=matches.slice(offset,offset+query.limit);
      return fulfill(requestId,RockdevSearchResponseV6Schema.parse({schemaVersion:6,contract:'topomare.rockdev.search.v6',query,
        rockdev:{state:'READY',entries:page.map(({placeId,name,kind,source,featureKind,lifecycle,parentPlaceId,depth,location,characteristics})=>({origin:'ROCKDEV',
          place:{placeId,name,kind,source,featureKind,lifecycle,parentPlaceId,depth,location,characteristics,breadcrumbs:[],hasChildren:false}})),
          nextCursor:offset+page.length<matches.length?page.at(-1).placeId:null,message:null},
        geographic:{state:'READY',entries:[],nextCursor:null,message:null,snapshot:null,coverage:'PORTUGAL'}})).then(()=>true);
    }
    if(path==='/api/v7/rockdev/browse'||path==='/api/v7/rockdev/search'){
      const q=(url.searchParams.get('q')??'').toLowerCase();
      const matches=url.searchParams.get('records')==='CANDIDATES'?[]:records.filter(r=>r.name.toLowerCase().includes(q)&&(!url.searchParams.get('kind')||url.searchParams.get('kind')===r.kind));
      const offset=url.searchParams.get('cursor')==='exploration-page-2'?18:0;
      const nodes=matches.slice(offset,offset+18).map(place=>({nodeId:`place:${place.placeId}`,parentNodeId:'branch:ungrouped',kind:place.kind,name:place.name,
        path:[{nodeId:'branch:ungrouped',name:'Ungrouped',kind:'BRANCH'},{nodeId:`place:${place.placeId}`,name:place.name,kind:place.kind}],
        placeId:place.placeId,candidateId:null,photoId:null,problemId:null,mapPlaceId:place.placeId,stage:place.lifecycle,archiveState:'ACTIVE',
        lastEditedAt:place.updatedAt,grade:null,description:null,characteristics:[],matched:true,hasChildren:false}));
      return fulfill(requestId,RockdevBrowsePageV2Schema.parse({schemaVersion:2,contract:'topomare.rockdev.browse-page.v2',mode:url.searchParams.get('mode')??'TREE',filterCatalogVersion:1,
        nodes,nextCursor:offset+18<matches.length?'exploration-page-2':null})).then(()=>true);
    }
    if(path==='/api/v1/rockdev/map-nodes/viewport')return fulfill(requestId,{schemaVersion:1,contract:'topomare.rockdev.map-nodes.v1',places:records,
      nodes:buildMapNodesV1(records,Number(url.searchParams.get('zoom'))).map(contractMapNodeV1),truncated:false}).then(()=>true);
    const record=records.find(r=>path===`/api/v5/rockdev/places/${r.placeId}`);
    if(record)return fulfill(requestId,detail(record)).then(()=>true);
    if(/^\/api\/v6\/rockdev\/detector\/places\/60000000-[0-9a-f-]+\/source$/u.test(path))return fulfill(requestId,null).then(()=>true);
    const field=`/api/v11/rockdev/collaboration/PLACE/${target.placeId}/NAME`;
    if(path===field&&request.method==='GET')return fulfill(requestId,{placeId:target.placeId,fieldRevision,value:target.name,projection:'PENDING'}).then(()=>true);
    if(path===field||path.startsWith(field+'/')){
      if(role==='viewer')return fulfill(requestId,{error:'forbidden',message:'Read-only fixture actor'},403).then(()=>true);
      if(request.method==='DELETE')return fulfill(requestId,{released:true}).then(()=>true);
      const body=JSON.parse(request.postData??'{}');
      if(path===field+'/lease')return fulfill(requestId,{leaseId,fieldRevision,expiresAt:new Date(Date.now()+60000).toISOString()}).then(()=>true);
      if(request.method==='PATCH'){
        assert.equal(body.leaseId,leaseId);
        if(!mutations.has(body.mutationId)){
          assert.equal(body.expectedFieldRevision,fieldRevision);assert.equal(typeof body.value,'string');
          target.name=body.value;target.aggregateRevision++;target.updatedAt=new Date().toISOString();fieldRevision++;
          mutations.set(body.mutationId,{fieldRevision,projection:'PENDING'});
        }
        return fulfill(requestId,mutations.get(body.mutationId)).then(()=>true);
      }
    }
    return false;
  };
  return {handle,target,requests};
}
