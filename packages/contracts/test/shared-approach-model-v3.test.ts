import {describe,expect,it} from 'vitest';
import {
  ApproachCreateRequestV3Schema,
  createApproachRecordV3,
  editApproachPathV3,
  editApproachSegmentV3,
  type ApproachRecordV3,
  RockdevOfflineApproachContextV3Schema,
} from '../src/index.js';

const id=(value:number)=>`00000000-0000-4000-8000-${String(value).padStart(12,'0')}`;
const actor=id(1),observedAt='2026-10-07T00:00:00Z';
const start=[-9,38] as [number,number],fork=[-8.999,38] as [number,number];
const north=[-8.998,38.001] as [number,number],south=[-8.998,37.999] as [number,number];

function fixture(){
  return createApproachRecordV3(actor,ApproachCreateRequestV3Schema.parse({
    mutationId:id(2),observedAt,approachId:id(3),name:'Shared access',parkingId:id(4),
    segments:[
      {segmentId:id(10),sections:[{mode:'FREE',coordinates:[start,fork]}]},
      {segmentId:id(11),sections:[{mode:'FREE',coordinates:[fork,north]}]},
      {segmentId:id(12),sections:[{mode:'FREE',coordinates:[fork,south]}]},
    ],
    paths:[
      {pathId:id(20),segmentIds:[id(10),id(11)],notes:'North',characteristics:[]},
      {pathId:id(21),segmentIds:[id(10),id(12)],notes:'South',characteristics:[]},
    ],
    owners:[
      {sectorId:id(40),pathId:id(20)},
      {sectorId:id(41),pathId:id(20)},
      {sectorId:id(40),pathId:id(21)},
      {sectorId:id(42),pathId:id(21)},
    ],
  }));
}

const context=(record:ApproachRecordV3)=>record.owners.filter(owner=>!owner.retiredAt).map(owner=>({
  sectorId:owner.sectorId,approachId:record.approachId,pathId:owner.pathId,
  geometryRevision:record.paths.find(path=>path.pathId===owner.pathId)!.geometryRevision,
  membershipRevision:owner.membershipRevision,preferenceRevision:owner.preferenceRevision,
}));

describe('entry-free shared approach v3',()=>{
  it('retains imported directions and unlocated parking in saved access',()=>{
    const unmapped={parkings:[{id:id(4),name:'Source parking',notes:'Beside the gate',sources:[],placeIds:[id(40)]}],
      approaches:[{id:id(99),name:'Source approach',notes:'Follow the wall',sources:[],sectorId:id(40),parkingId:id(4),
        estimate:{minutes:5,metres:300,lineOrigin:null}}]};
    const snapshot={approaches:[],parkings:[],unmapped,ownerContext:[],sectorPreferences:[{sectorId:id(40),revision:1}],
      networkReleases:[],currentNetwork:null,snapRadiusMetres:10};
    expect(RockdevOfflineApproachContextV3Schema.parse(snapshot).unmapped).toEqual(unmapped);
  });
  it('saves original path geometry and association bases without inventing parking connectors',()=>{
    const approach=fixture(),snapshot={approaches:[approach],
      parkings:[{parkingId:id(4),name:'Parking',notes:'',location:{type:'Point',coordinates:[-9.0001,38]},
        provenance:{source:'UNKNOWN'},placeIds:[id(40),id(41),id(42)],aggregateRevision:1,geometryRevision:1}],
      ownerContext:context(approach),sectorPreferences:[40,41,42].map(n=>({sectorId:id(n),revision:2})),
      networkReleases:[],currentNetwork:null,snapRadiusMetres:10};
    const saved=RockdevOfflineApproachContextV3Schema.parse(snapshot);
    expect(saved.approaches).toEqual(snapshot.approaches);
    expect(saved.ownerContext).toEqual(snapshot.ownerContext);
    expect(()=>RockdevOfflineApproachContextV3Schema.parse({...snapshot,parkings:[]})).toThrow();
    expect(()=>RockdevOfflineApproachContextV3Schema.parse({...snapshot,ownerContext:[]})).toThrow();
    expect(()=>RockdevOfflineApproachContextV3Schema.parse({...snapshot,sectorPreferences:[]})).toThrow();
    const future=structuredClone(snapshot);future.approaches[0]!.owners[0]!.preferenceRevision=3;
    future.ownerContext[0]!.preferenceRevision=3;
    expect(()=>RockdevOfflineApproachContextV3Schema.parse(future)).toThrow();
  });
  it('retains human exposure evidence, rejects stale reviews, and does not reconfirm it when notes change',()=>{
    const current=fixture(),pathId=id(20),base={mutationId:id(90),observedAt,selectedSectorIds:[id(40),id(41)],ownerContext:context(current)};
    const reviewed=editApproachPathV3(current,pathId,actor,{...base,exposure:{expectedRevision:1,expectedGeometryRevision:1,value:'HIGH'}}).record;
    expect(current.paths[0]!.exposure).toBeUndefined();
    expect(reviewed.paths[0]!.exposure).toEqual({rating:'HIGH',geometryRevision:1,observedAt,actorUserId:actor});
    expect(reviewed.paths[0]!.characteristicsRevision).toBe(2);
    expect(()=>editApproachPathV3(reviewed,pathId,actor,{...base,exposure:{expectedRevision:1,expectedGeometryRevision:1,value:'LOW'}})).toThrow('changed');
    const changed=editApproachSegmentV3(reviewed,id(11),{mutationId:id(91),observedAt,expectedSegmentRevision:1,
      selectedOwners:[{sectorId:id(40),pathId},{sectorId:id(41),pathId}],ownerContext:context(reviewed),
      sections:[{mode:'FREE',coordinates:[fork,[-8.997,38.001]]}]}).record;
    expect(changed.paths[0]!.exposure!.geometryRevision).not.toBe(changed.paths[0]!.geometryRevision);
    const noted=editApproachPathV3(changed,pathId,actor,{...base,ownerContext:context(changed),notes:{expectedRevision:1,value:'Updated note'}}).record;
    expect(noted.paths[0]!.exposure).toEqual(reviewed.paths[0]!.exposure);
    expect(()=>editApproachPathV3(noted,pathId,actor,{...base,ownerContext:context(noted),
      exposure:{expectedRevision:2,expectedGeometryRevision:1,value:'LOW'}})).toThrow('changed');
    const cleared=editApproachPathV3(noted,pathId,actor,{...base,ownerContext:context(noted),
      exposure:{expectedRevision:2,expectedGeometryRevision:2,value:null}}).record;
    expect(cleared.paths[0]!.exposure).toBeNull();expect(cleared.paths[0]!.characteristicsRevision).toBe(3);
  });
  it('retains distance overrides, rejects stale edits and allows returning to automatic calculation',()=>{
    const current=fixture(),base={mutationId:id(95),observedAt,selectedSectorIds:[id(40),id(41)],ownerContext:context(current)};
    const changed=editApproachPathV3(current,id(20),actor,{...base,distanceRating:{expectedRevision:1,expectedGeometryRevision:1,value:1}}).record;
    expect(changed.paths[0]!.distanceRating).toEqual({stars:1,geometryRevision:1,observedAt,actorUserId:actor});
    expect(changed.paths[0]!.characteristicsRevision).toBe(2);
    expect(()=>editApproachPathV3(changed,id(20),actor,{...base,distanceRating:{expectedRevision:1,expectedGeometryRevision:1,value:3}})).toThrow('changed');
    expect(editApproachPathV3(changed,id(20),actor,{...base,distanceRating:{expectedRevision:2,expectedGeometryRevision:1,value:null}}).record.paths[0]!.distanceRating).toBeNull();
  });
  it('supports several paths per Sector and several Sectors per path without an entry point',()=>{
    const record=fixture();
    expect(record.owners.filter(owner=>owner.sectorId===id(40))).toHaveLength(2);
    expect(record.owners.filter(owner=>owner.pathId===id(20))).toHaveLength(2);
    expect(record.paths[0]!.coordinates.at(-1)).toEqual(north);
    expect(record.paths[0]).not.toHaveProperty('entryPointId');
  });

  it('forks a path only for the selected Sector association',()=>{
    const current=fixture();
    const result=editApproachPathV3(current,id(20),actor,{
      mutationId:id(50),observedAt,selectedSectorIds:[id(40)],ownerContext:context(current),
      notes:{expectedRevision:1,value:'Sector-specific note'},
    });
    expect(result.forkedPathId).toBeDefined();
    expect(result.record.owners.find(owner=>owner.sectorId===id(40)&&owner.pathId===result.pathId)).toBeDefined();
    expect(result.record.owners.find(owner=>owner.sectorId===id(41))!.pathId).toBe(id(20));
    expect(result.record.paths.find(path=>path.pathId===id(20))!.notes).toBe('North');
    expect(result.record.paths.find(path=>path.pathId===result.pathId)!.notes).toBe('Sector-specific note');
  });

  it('maps each partially selected path to its own fork during a shared-segment edit',()=>{
    const current=fixture();
    const result=editApproachSegmentV3(current,id(10),{
      mutationId:id(51),observedAt,expectedSegmentRevision:1,
      selectedOwners:[{sectorId:id(40),pathId:id(20)},{sectorId:id(40),pathId:id(21)}],
      sections:[{mode:'FREE',coordinates:[start,[-8.9995,38.0002],fork]}],ownerContext:context(current),
    });
    expect(result.forkedPathIds).toHaveLength(2);
    const selected=result.record.owners.filter(owner=>owner.sectorId===id(40));
    expect(new Set(selected.map(owner=>owner.pathId))).toEqual(new Set(result.forkedPathIds));
    expect(selected.every(owner=>result.record.paths.find(path=>path.pathId===owner.pathId)!.geometryRevision===2)).toBe(true);
    expect(result.record.paths.find(path=>path.pathId===id(20))!.geometryRevision).toBe(1);
    expect(result.record.paths.find(path=>path.pathId===id(21))!.geometryRevision).toBe(1);
    expect(result.forkedSegmentId).toBeDefined();
  });
});
