import {describe,expect,it} from 'vitest';
import {RockdevOfflineApproachContextV3Schema,type RockdevOfflineApproachOperationV11} from '@topomare/rockdev-contracts';
import {projectApproachOperationV3} from '../src/offline-approach-drafts-v3.js';

const id=(value:number)=>`00000000-0000-4000-8000-${String(value).padStart(12,'0')}`,
  observedAt='2026-10-07T12:00:00.000Z',actor=id(1),parkingId=id(2),approachId=id(3),pathId=id(4),segmentId=id(5),
  sectorA=id(6),sectorB=id(7);
const common=(operationId:number)=>({operationId:id(operationId),observedAt});
const initial=()=>RockdevOfflineApproachContextV3Schema.parse({approaches:[],parkings:[{parkingId,name:'Trailhead',
  location:{type:'Point',coordinates:[-9,38]},provenance:{source:'MANUAL'},placeIds:[sectorA,sectorB],aggregateRevision:1,geometryRevision:1}],
  ownerContext:[],sectorPreferences:[],networkReleases:[],currentNetwork:null,snapRadiusMetres:25});
const apply=(access:ReturnType<typeof initial>,operation:RockdevOfflineApproachOperationV11)=>
  projectApproachOperationV3(access,operation,actor);

describe('entry-free v11 access drafts',()=>{
  it('projects shared paths, association-scoped forks, free arrivals and exact parking moves',()=>{
    let access=apply(initial(),{...common(10),kind:'APPROACH_CREATE',approachId,name:'North path',parkingId,
      segments:[{segmentId,sections:[{mode:'FREE',coordinates:[[-9,38],[-8.999,38.001]]}]}],
      paths:[{pathId,segmentIds:[segmentId],notes:'',characteristics:[]}],owners:[{sectorId:sectorA,pathId},{sectorId:sectorB,pathId}]});
    expect(access.approaches[0]!.paths[0]!.coordinates.at(-1)).toEqual([-8.999,38.001]);
    access=apply(access,{...common(15),kind:'APPROACH_PATH',approachId,pathId,selectedSectorIds:[sectorA,sectorB],ownerContext:access.ownerContext,
      exposure:{expectedRevision:1,expectedGeometryRevision:1,value:'HIGH'}});
    expect(access.approaches[0]!.paths[0]!.exposure).toEqual({rating:'HIGH',geometryRevision:1,observedAt,actorUserId:actor});
    const context=access.ownerContext.filter(value=>value.approachId===approachId);
    access=apply(access,{...common(11),kind:'APPROACH_SEGMENT',approachId,segmentId,expectedSegmentRevision:1,
      selectedOwners:[{sectorId:sectorA,pathId}],ownerContext:context.filter(value=>value.sectorId===sectorA),
      sections:[{mode:'FREE',coordinates:[[-9,38],[-8.998,38.002]]}]});
    const approach=access.approaches[0]!,ownerA=approach.owners.find(value=>value.sectorId===sectorA)!,
      ownerB=approach.owners.find(value=>value.sectorId===sectorB)!;
    expect(ownerA.pathId).not.toBe(pathId);expect(ownerB.pathId).toBe(pathId);
    expect(approach.paths.find(value=>value.pathId===ownerA.pathId)!.coordinates.at(-1)).toEqual([-8.998,38.002]);
    expect(approach.paths.find(value=>value.pathId===ownerB.pathId)!.coordinates.at(-1)).toEqual([-8.999,38.001]);
    expect(approach.paths.find(value=>value.pathId===ownerA.pathId)!.exposure!.geometryRevision)
      .not.toBe(approach.paths.find(value=>value.pathId===ownerA.pathId)!.geometryRevision);
    expect(approach.paths.find(value=>value.pathId===ownerB.pathId)!.exposure!.geometryRevision)
      .toBe(approach.paths.find(value=>value.pathId===ownerB.pathId)!.geometryRevision);
    access=apply(access,{...common(12),kind:'APPROACH_PREFERENCES',sectorId:sectorA,expectedRevision:1,
      preferences:[{approachId,pathId:ownerA.pathId,tier:1}]});
    const parkingContext=access.ownerContext;
    access=apply(access,{...common(13),kind:'APPROACH_PARKING_UPDATE',parkingId,expectedRevision:1,name:'New trailhead',
      location:{type:'Point',coordinates:[-9.001,38.0005]},provenance:{source:'MANUAL'},placeIds:[sectorA,sectorB],ownerContext:parkingContext});
    expect(access.approaches[0]!.paths.every(value=>JSON.stringify(value.coordinates[0])===JSON.stringify([-9.001,38.0005]))).toBe(true);
    expect(access.approaches[0]!.owners.find(value=>value.sectorId===sectorA)!.preferenceTier).toBe(1);
  });
});
