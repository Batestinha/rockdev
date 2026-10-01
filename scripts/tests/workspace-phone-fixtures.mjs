import {RockdevPlaceV5Schema,RockdevAccessPlaceResponseV2Schema,approachLength} from '@topomare/rockdev-contracts';
const id=n=>`60000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const point=coordinates=>({type:'Point',coordinates});
export const phoneSector=RockdevPlaceV5Schema.parse({placeId:id(1),parentPlaceId:id(2),kind:'SECTOR',depth:2,
  name:'Phone fixture sector with a long name',source:'DIRECT',lifecycle:'POTENTIAL_UNVISITED',aggregateRevision:1,geometryRevision:1,
  characteristics:[],createdAt:'2026-10-01T00:00:00.000Z',updatedAt:'2026-10-01T00:00:00.000Z',
  management:{renameMode:'DIRECT',deletion:{status:'ALLOWED',blockers:[]}},labelPoint:point([-9.091,38.441]),
  footprint:{type:'Polygon',coordinates:[[[-9.094,38.439],[-9.089,38.439],[-9.089,38.443],[-9.094,38.443],[-9.094,38.439]]]},
  footprintMode:'CURATED',revealChildrenAtZoom:17});
const coordinates=[[-9.092,38.44],[-9.0915,38.4405],[-9.091,38.441]];
export const phoneAccess=RockdevAccessPlaceResponseV2Schema.parse({schemaVersion:2,contract:'topomare.rockdev.access.v2',
  placeId:phoneSector.placeId,placeKind:'SECTOR',network:null,snapRadiusMetres:25,preferenceRevision:1,
  parkings:[{parkingId:id(3),name:'Parking beside the road with a long descriptive name',location:point(coordinates[0]),notes:'Saved authored parking',
    provenance:{source:'MANUAL'},placeIds:[phoneSector.placeId],aggregateRevision:1,geometryRevision:1}],
  accessPoints:[{accessPointId:id(4),sectorId:phoneSector.placeId,name:'Named entry to the sector with a long descriptive name',
    location:point(coordinates.at(-1)),notes:'Saved authored entry',provenance:{source:'MANUAL'},aggregateRevision:1,geometryRevision:1}],
  approaches:[{approachId:id(5),name:'Complete authored approach with a long descriptive name',parkingId:id(3),identityRevision:1,membershipRevision:1,
    segments:[{segmentId:id(6),revision:1,sections:[{mode:'FREE',coordinates}]}],
    paths:[{pathId:id(7),entryPointId:id(4),segmentIds:[id(6)],notes:'Saved approach description',geometryRevision:1,notesRevision:1,
      characteristicsRevision:1,coordinates,distanceMetres:approachLength(coordinates),characteristics:[]}],
    owners:[{sectorId:phoneSector.placeId,approachId:id(5),pathId:id(7),membershipRevision:1,preferenceRevision:1,preferenceTier:1,preferred:true}]}],
  ownerContext:[{sectorId:phoneSector.placeId,approachId:id(5),pathId:id(7),geometryRevision:1,membershipRevision:1,preferenceRevision:1}]});
export async function phoneRequestFixture(requestId,request,fulfill){
  const path=new URL(request.url).pathname;
  if(path===`/api/v2/rockdev/places/${phoneSector.placeId}/access`){await fulfill(requestId,phoneAccess);return true;}
  const endpoint=path.match(/^\/api\/v2\/rockdev\/access\/(parkings|sector-points)\/([^/]+)\/context$/u);
  if(endpoint){await fulfill(requestId,{schemaVersion:2,contract:'topomare.rockdev.access.v2',endpointKind:endpoint[1]==='parkings'?'PARKING':'ENTRY_POINT',
    endpointId:endpoint[2],endpointRevision:1,ownerContext:phoneAccess.ownerContext,sectorNames:[{sectorId:phoneSector.placeId,name:phoneSector.name}]});return true;}
  return false;
}
