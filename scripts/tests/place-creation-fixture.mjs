import {randomUUID} from 'node:crypto';
import {bootstrap,catalog,places,coverage,coverageStatus,zeroStatus,learningEvidence,reviewedPlace} from './workspace-discovery-fixtures.mjs';
import {emptyScanCoverage,emptyMapLayers} from './map-layer-fixture.ts';
import {buildMapNodesV1,DEFAULT_CONTAINER_BOUNDARY_COLORS,RockdevPlaceDetailV6Schema,RockdevAccessPlaceResponseV3Schema,RockdevMapChildrenPageSchema} from '@topomare/rockdev-contracts';
import {photoTopoFixture} from './photo-topo-browser-fixture.mjs';
import {cesiumFixture} from './cesium-fixture.mjs';

/** Stateful HTTP fixture for the actual Workspace. It is intentionally served
 * by HTTP so desktop and Waydroid Firefox exercise the same responses. */
export function placeCreationFixture(base,raster){
  const created=new Map(),mutations=[],errors=[];let failNext=true;
  const terrain=cesiumFixture(base),area={type:'Polygon',coordinates:[[[-9.2,38.7],[-9.1,38.7],[-9.1,38.8],[-9.2,38.8],[-9.2,38.7]]]};
  const fulfill=async(res,value,status=200,type='application/json')=>{
    res.writeHead(status,{'content-type':type,'cache-control':'no-store','Cross-Origin-Resource-Policy':'same-origin'});
    res.end(Buffer.isBuffer(value)?value:type==='application/json'?JSON.stringify(value):value);
  };
  const photos=photoTopoFixture(fulfill,base,raster);
  const identity={id:'10000000-0000-4000-8000-000000000099',displayName:'Owned creation regression actor'};
  return {created,mutations,errors,async handle(req,res){
    const url=new URL(req.url,base),p=url.pathname;
    if(!p.startsWith('/api/')&&!p.startsWith('/platform-api/')&&!p.startsWith('/fixture/')&&!p.startsWith('/__photo_fixture__/'))return false;
    const chunks=[];let length=0;for await(const b of req){length+=b.length;assertBound(length);chunks.push(b);}
    const postData=Buffer.concat(chunks).toString(),body=postData?JSON.parse(postData):undefined;
    const json=(value,status)=>fulfill(res,value,status);
    try{
      if(await photos.handle(res,{url:url.href,method:req.method,postData}))return true;
      if(p==='/fixture/surface.glb'){await fulfill(res,terrain.glb,200,'model/gltf-binary');return true;}
      if(p==='/fixture/facade.png'||p.startsWith('/fixture/raster/')){await fulfill(res,raster,200,'image/png');return true;}
      if(p==='/api/health/live'){await json({ok:true});return true;}
      if(p==='/platform-api/v1/auth/session'){await json({authenticated:true,user:identity});return true;}
      if(p==='/api/v5/rockdev/workspace-bootstrap'){await json({...bootstrap,capabilities:{...bootstrap.capabilities,canCreate:true,canAddBoulder:true,canAddPhoto:true}});return true;}
      if(p==='/api/v5/rockdev/map-catalog'){await json({message:'Owned legacy catalog'},404);return true;}
      if(p==='/api/v4/rockdev/map-catalog'){
        await json({...catalog,territory:area,sources:catalog.sources.filter(s=>s.kind==='XYZ_RASTER').map(s=>({...s,coverage:area}))});return true;
      }
      if(p==='/api/v4/rockdev/map-layers'){await json(emptyMapLayers);return true;}
      if(p==='/api/v1/rockdev/map-appearance'){await json({schemaVersion:1,revision:1,containerColors:DEFAULT_CONTAINER_BOUNDARY_COLORS,updatedAt:'2026-10-14T00:00:00Z',updatedBy:null});return true;}
      if(p==='/api/v4/rockdev/map-preferences'){await json({schemaVersion:1,actorId:identity.id,categories:['OUTDOORS']});return true;}
      if(p==='/api/v1/rockdev/overlays'){await json({schemaVersion:1,layers:[]});return true;}
      if(p==='/api/v1/rockdev/icnf-overlay'){await json({message:'Owned fixture has no conservation layer'},503);return true;}
      if(p==='/api/v1/rockdev/notifications'){await json({items:[],unread:0,highWater:0,nextBefore:null});return true;}
      if(p==='/api/v4/rockdev/actors/labels'){await json({labels:(body.ids??[]).map(id=>({id,displayName:identity.displayName}))});return true;}
      if(p==='/api/v2/rockdev/maps/3d/configuration'){await json({schemaVersion:2,providers:['cesium-ion','google-maps'].map(provider=>({provider,selectionRevision:1,available:provider==='cesium-ion',accounts:[{accountId:'00000000-0000-4000-8000-000000000001',credentialVersion:1,enabled:true}],budget:{provider,verified:true,allowed:provider==='cesium-ion',monthlyLimit:100,monthlyUsed:0,monthlyRemaining:100,todayRelease:10,carriedBalance:0,availableToday:10,developmentUsed:0}}))});return true;}
      if(p==='/api/v2/rockdev/maps/3d/starts'){await json({schemaVersion:2,provider:'cesium-ion',requestId:body.requestId,accountId:'00000000-0000-4000-8000-000000000001',credentialVersion:1,label:'Owned fixture',root:terrain.tileset,endpoint:{url:'https://tile.googleapis.com/v1/3dtiles/root.json?key=owned-fixture-only',attributions:[]}});return true;}
      if(p==='/api/v2/rockdev/maps/3d/observations'){await fulfill(res,'',204);return true;}
      if(p==='/api/v4/rockdev/places/point-proposals'){
        mutations.push(body);
        if(failNext){failNext=false;await json({message:'Owned fixture recoverable save failure'},503);return true;}
        const existing=[...created.values()].find(v=>v.mutation===body.mutationId);
        const place=existing?.place??{...reviewedPlace({...body,lifecycle:'POTENTIAL_UNVISITED'}),placeId:randomUUID(),location:body.location};
        created.set(place.placeId,{mutation:body.mutationId,place});photos.places.set(place.placeId,place);await json({place,replayed:!!existing});return true;
      }
      const eligible=[...created.values()].map(v=>v.place);
      if(p==='/api/v1/rockdev/map-nodes/viewport'){await json({schemaVersion:1,contract:'topomare.rockdev.map-nodes.v1',places:eligible,nodes:buildMapNodesV1(eligible,Number(url.searchParams.get('zoom'))),truncated:false});return true;}
      if(p==='/api/v7/rockdev/places/viewport'){await json({...places,places:eligible});return true;}
      if(p==='/api/v6/rockdev/places/children'){
        const parentPlaceId=url.searchParams.get('parentPlaceId');
        await json(RockdevMapChildrenPageSchema.parse({schemaVersion:1,contract:'topomare.rockdev.map-children.v1',parentPlaceId,
          places:eligible.filter(place=>place.parentPlaceId===parentPlaceId),nextCursor:null}));return true;
      }
      if(p==='/api/v4/rockdev/places/parent-candidates'){await json({schemaVersion:2,contract:'topomare.rockdev.parent-candidates.v2',childKind:url.searchParams.get('kind')??'BOULDER',location:{type:'Point',coordinates:[Number(url.searchParams.get('longitude')),Number(url.searchParams.get('latitude'))]},candidates:[]});return true;}
      if(p==='/api/v5/rockdev/geology/context'){await json({schemaVersion:1,contract:'topomare.rockdev.geology-context.v1',samples:body.coordinates.map(coordinate=>({coordinate,status:'MISSING',degradedFallback:false,boundaryUncertain:false,units:[]}))});return true;}
      if(p==='/api/v4/rockdev/coverage'){await json(coverage);return true;}
      if(p==='/api/v4/rockdev/coverage/status'){await json(coverageStatus);return true;}
      if(p==='/api/v5/rockdev/detector/status'){await json(url.searchParams.get('detail')==='learning-evidence'?learningEvidence:zeroStatus);return true;}
      if(p==='/api/v7/rockdev/detector/coverage'){await json(emptyScanCoverage);return true;}
      if(p==='/api/v6/rockdev/detector/candidates/map'){await json({schemaVersion:6,contract:'topomare.rockdev.discovery-map.v6',candidates:[],nextCursor:null});return true;}
      if(p.match(/^\/api\/v5\/rockdev\/places\/[^/]+$/)){
        await json(RockdevPlaceDetailV6Schema.parse({schemaVersion:6,contract:'topomare.rockdev.place-detail.v6',ancestorChain:[],place:created.get(p.split('/').at(-1))?.place,capabilities:Object.fromEntries(['rename','lifecycle','position','geometry'].map(k=>[k,{transport:'DIRECT'}]))}));return true;
      }
      if(p.match(/^\/api\/v6\/rockdev\/detector\/places\/[^/]+\/source$/)){await json(null);return true;}
      if(p.endsWith('/collaboration')){await json({sequence:0,leases:[],presence:[],activity:[]});return true;}
      if(p.endsWith('/events')){await fulfill(res,'',200,'text/event-stream');return true;}
      if(p.match(/^\/api\/v3\/rockdev\/places\/[^/]+\/access$/)){
        const place=created.get(p.split('/').at(-2))?.place;
        await json(RockdevAccessPlaceResponseV3Schema.parse({schemaVersion:3,contract:'topomare.rockdev.access.v3',placeId:place.placeId,placeKind:place.kind,parkings:[],approaches:[],ownerContext:[],network:null,snapRadiusMetres:25,preferenceRevision:null}));return true;
      }
      throw Error('Unrecognized creation fixture: '+req.method+' '+p);
    }catch(error){errors.push(String(error));await json({message:String(error)},503);return true;}
  }};
}
function assertBound(bytes){if(bytes>2*1024**2)throw Error('Unbounded fixture request');}
