import {describe,expect,it} from 'vitest';
import {ApproachCreateRequestSchema,type ApproachRecord} from '@topomare/rockdev-contracts';
import {connectApproachEndpoint,createApproachRecord,editApproachIdentity,editApproachMembership,editApproachPath,
  editApproachSegment,retireApproach} from '../src/rockdev/shared-approach-model.js';
const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const actor=id(1),observedAt='2026-09-30T00:00:00Z',common={mutationId:id(2),observedAt};
const start=[-9,38] as [number,number],fork=[-8.999,38] as [number,number];
const a=[-8.998,38.001] as [number,number],b=[-8.998,37.999] as [number,number];
const editedSections=[{mode:'FREE' as const,coordinates:[start,[-8.9995,38.0001] as [number,number],fork]}];
function fixture(){return createApproachRecord(actor,ApproachCreateRequestSchema.parse({...common,approachId:id(3),name:'Shared approach',parkingId:id(4),
  segments:[{segmentId:id(10),sections:[{mode:'FREE',coordinates:[start,fork]}]},
    {segmentId:id(11),sections:[{mode:'FREE',coordinates:[fork,a]}]},{segmentId:id(12),sections:[{mode:'FREE',coordinates:[fork,b]}]}],
  paths:[{pathId:id(20),entryPointId:id(30),segmentIds:[id(10),id(11)],notes:'First sector',
    characteristics:[{key:'APPROACH_SAFETY',valueSchemaVersion:1,value:{stars:2}}]},
    {pathId:id(21),entryPointId:id(31),segmentIds:[id(10),id(12)],characteristics:[{key:'APPROACH_STEEPNESS',valueSchemaVersion:1,value:{stars:3}}]}],
  owners:[{sectorId:id(40),pathId:id(20)},{sectorId:id(41),pathId:id(21)}]}));}
const context=(r:ApproachRecord)=>r.owners.map(o=>({sectorId:o.sectorId,approachId:r.approachId,pathId:o.pathId,
  geometryRevision:r.paths.find(p=>p.pathId===o.pathId)!.geometryRevision,membershipRevision:o.membershipRevision,preferenceRevision:o.preferenceRevision}));
describe('shared approach independent revisions',()=>{
  it('forks selected owner geometry and preserves excluded paths, ranks and notes',()=>{
    const current=fixture();current.owners[0]!.preferenceTier=2;current.owners[0]!.preferred=true;
    const unchanged=structuredClone(current.paths[1]);
    const result=editApproachSegment(current,id(10),{...common,expectedSegmentRevision:1,selectedPathIds:[id(20)],
      sections:[{mode:'FREE',coordinates:[start,[-8.9995,38.0001],fork]}],ownerContext:[context(current)[0]!]},()=>id(99));
    expect(result.forkedSegmentId).toBe(id(99));
    expect(result.record.paths[1]).toEqual(unchanged);
    expect(result.record.paths[0]!.geometryRevision).toBe(2);
    expect(result.record.paths[0]!.characteristicsRevision).toBe(1);
    expect(result.record.paths[0]!.characteristics[0]!.status).toBe('NEEDS_REVIEW');
    expect(result.record.paths[0]!.notes).toBe('First sector');
    expect(result.record.owners).toEqual(current.owners);
    expect(result.record.segments.find(s=>s.segmentId===id(10))).toEqual(current.segments[0]);
  });
  it('requires context only for selected owners, and preserves concurrent notes',()=>{
    const current=fixture(),saved=context(current);
    const notes=editApproachPath(current,id(20),actor,{...common,ownerContext:saved,notes:{expectedRevision:1,value:'New note'}});
    const edited=editApproachSegment(notes,id(10),{...common,expectedSegmentRevision:1,selectedPathIds:[id(20)],
      sections:[{mode:'FREE',coordinates:[start,[-8.9995,38.0001],fork]}],ownerContext:[saved[0]!]},()=>id(99));
    expect(edited.record.paths[0]!.notes).toBe('New note');expect(edited.record.paths[0]!.notesRevision).toBe(2);
    expect(()=>editApproachSegment(current,id(10),{...common,expectedSegmentRevision:1,selectedPathIds:[id(20),id(21)],
      sections:current.segments[0]!.sections,ownerContext:[saved[0]!]})).toThrow('each affected Sector');
  });
  it('retains geometry conflicts while independent identity edits can proceed',()=>{
    const current=fixture(),saved=context(current),request={...common,expectedSegmentRevision:1,selectedPathIds:[id(20)],
      sections:editedSections,ownerContext:saved};
    const changed=editApproachSegment(current,id(10),request,()=>id(99)).record;
    expect(()=>editApproachSegment(changed,id(99),request)).toThrow('Path geometry changed');
    const renamed=editApproachIdentity(changed,{...common,expectedIdentityRevision:1,name:'Renamed',ownerContext:[]});
    expect(renamed.name).toBe('Renamed');expect(renamed.paths).toEqual(changed.paths);
  });
  it('reconfirms characteristics against the current geometry without changing preferences',()=>{
    const current=fixture(),changed=editApproachSegment(current,id(10),{...common,expectedSegmentRevision:1,selectedPathIds:[id(20)],
      sections:editedSections,ownerContext:context(current)},()=>id(99)).record;
    expect(()=>editApproachPath(changed,id(20),actor,{...common,ownerContext:context(changed),
      characteristics:{expectedRevision:1,expectedGeometryRevision:1,value:[]}})).toThrow('geometry basis changed');
    const reviewed=editApproachPath(changed,id(20),actor,{...common,ownerContext:context(changed),
      characteristics:{expectedRevision:1,expectedGeometryRevision:2,value:[{key:'APPROACH_SAFETY',valueSchemaVersion:1,value:{stars:3}}]}});
    expect(reviewed.paths[0]!.characteristics[0]!.status).toBe('ACTIVE');expect(reviewed.paths[0]!.characteristicsRevision).toBe(2);
    expect(reviewed.owners).toEqual(current.owners);
  });
  it('preserves removed owner path evidence in the original record and advances membership separately',()=>{
    const current=fixture(),changed=editApproachMembership(current,actor,{...common,expectedMembershipRevision:1,
      owners:[{sectorId:id(40),pathId:id(20)}],ownerContext:context(current),newPaths:[],newSegments:[]});
    expect(changed.membershipRevision).toBe(2);expect(changed.paths).toEqual([current.paths[0]]);
    expect(current.paths).toHaveLength(2);expect(changed.identityRevision).toBe(1);
    expect(()=>retireApproach(changed,{...common,expectedIdentityRevision:1,expectedMembershipRevision:1,
      reason:'Retire',ownerContext:context(changed)},observedAt)).toThrow('membership changed');
  });
  it('adds explicit endpoint connectors and reviews only affected path geometry',()=>{
    const current=fixture(),changed=connectApproachEndpoint(current,[id(20)],[-9.0001,38],'PARKING',()=>id(99));
    expect(changed.paths[0]!.coordinates[0]).toEqual([-9.0001,38]);
    expect(changed.paths[0]!.coordinates[1]).toEqual(start);expect(changed.paths[1]).toEqual(current.paths[1]);
    expect(changed.paths[0]!.characteristics[0]!.status).toBe('NEEDS_REVIEW');
  });
  it('pins every reused prefix revision while creating an owner branch',()=>{
    const current=fixture(),request={...common,expectedMembershipRevision:1,owners:[...current.owners.map(o=>({sectorId:o.sectorId,pathId:o.pathId})),
      {sectorId:id(42),pathId:id(22)}],ownerContext:[],newSegments:[{segmentId:id(13),sections:[{mode:'FREE' as const,coordinates:[fork,[-8.997,38] as [number,number]]}]}],
      newPaths:[{pathId:id(22),entryPointId:id(32),segmentIds:[id(10),id(13)],notes:'',characteristics:[]}],
      sharedSegmentRevisions:[{segmentId:id(10),expectedRevision:1}]};
    const branched=editApproachMembership(current,actor,request);expect(branched.paths[2]!.segmentIds).toEqual([id(10),id(13)]);
    expect(branched.paths.slice(0,2)).toEqual(current.paths);expect(branched.owners[2]!.preferenceTier).toBeNull();
    expect(()=>editApproachMembership(current,actor,{...request,sharedSegmentRevisions:[]})).toThrow('every shared segment');
    const changed=structuredClone(current);changed.segments[0]!.revision=2;
    expect(()=>editApproachMembership(changed,actor,request)).toThrow('Shared prefix segment changed');
  });
});
