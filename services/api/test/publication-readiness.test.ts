import {describe,expect,it} from 'vitest';
import {RockdevCatalogProjectionV2Schema,PlacePublicationStatusV1Schema} from '@topomare/rockdev-contracts';
import {eligibleClosures,transitionFor} from '../src/rockdev/catalog-projection.js';
import {deriveDelivery,ineligibleReason,mutationRequestSha256,policyFor,type DeliveryEvidence} from '../src/rockdev/publication-service.js';

const place=(id:string,parent_id:string|null,lifecycle='POTENTIAL_UNVISITED',retired=false)=>({id,parent_id,kind:'BOULDER',name:id,lifecycle,retired,geometry:null,extent:null,aggregate_revision:'1',updated_at:new Date(),source:'DIRECT',scanner_derived:false});
const evidence=(e:Partial<DeliveryEvidence>):DeliveryEvidence=>({targeted:true,withdrawn:false,inDelivered:true,deliveredNodeRevision:3,deliveredClosure:'a',pendingClosure:null,currentRevision:3,headFailed:false,...e});
const uuid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;

describe('approval closures',()=>{
  it('roots approved places at every active stage and never by stage alone',()=>{
    const approved=new Set(['potential','started','advanced','scouted']);
    const places=[place('area',null,'DEVELOPMENT_STARTED'),place('potential','area'),place('started','area','DEVELOPMENT_STARTED'),
      place('advanced','area','DEVELOPMENT_ADVANCED'),place('scouted','area','SCOUTED'),place('unapproved','area','DEVELOPMENT_ADVANCED')];
    const result=eligibleClosures(places,p=>approved.has(p.id));
    expect([...result.keys()].sort()).toEqual(['advanced','area','potential','scouted','started']);
    expect([...result.get('area')!].sort()).toEqual(['advanced','potential','scouted','started']);
  });
  it('excludes busted, archived and retired roots or ancestors even when approved',()=>{
    expect(eligibleClosures([place('b',null,'BUSTED')],()=>true).size).toBe(0);
    expect(eligibleClosures([place('a',null,'ARCHIVED')],()=>true).size).toBe(0);
    expect(eligibleClosures([place('parent',null,'DEVELOPMENT_STARTED',true),place('child','parent')],()=>true).size).toBe(0);
  });
  it('keeps shared context while another approved sibling needs it',()=>{
    const result=eligibleClosures([place('area',null),place('a','area'),place('b','area')],p=>p.id==='b');
    expect([...result.get('area')!]).toEqual(['b']);expect(result.has('a')).toBe(false);
  });
});

describe('eligibility',()=>{
  const base={lifecycle:'DEVELOPMENT_STARTED',deleted:false,archived:false,quarantined:false,ancestors_retired:false};
  it('allows any active stage',()=>{for(const lifecycle of ['POTENTIAL_UNVISITED','SCOUTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED'])expect(ineligibleReason({...base,lifecycle})).toBeNull();});
  it('names the most specific exclusion',()=>{
    expect(ineligibleReason({...base,deleted:true,quarantined:true})).toBe('DELETED');
    expect(ineligibleReason({...base,quarantined:true})).toBe('QUARANTINED');
    expect(ineligibleReason({...base,archived:true})).toBe('ARCHIVED');
    expect(ineligibleReason({...base,lifecycle:'ARCHIVED'})).toBe('ARCHIVED');
    expect(ineligibleReason({...base,lifecycle:'BUSTED'})).toBe('BUSTED');
    expect(ineligibleReason({...base,ancestors_retired:true})).toBe('RETIRED');
  });
});

describe('delivery state',()=>{
  it('derives every state from snapshots and receipts',()=>{
    expect(deriveDelivery(evidence({targeted:false,inDelivered:false,deliveredNodeRevision:null}))).toBe('NOT_ENABLED');
    expect(deriveDelivery(evidence({withdrawn:true,targeted:false}))).toBe('WITHDRAWN');
    expect(deriveDelivery(evidence({inDelivered:false,deliveredNodeRevision:null,deliveredClosure:null,pendingClosure:'x'}))).toBe('PENDING_PUBLICATION');
    expect(deriveDelivery(evidence({}))).toBe('PUBLISHED');
    expect(deriveDelivery(evidence({pendingClosure:'a'}))).toBe('PUBLISHED');
    expect(deriveDelivery(evidence({pendingClosure:'b'}))).toBe('UPDATES_PENDING');
    expect(deriveDelivery(evidence({currentRevision:4}))).toBe('UPDATES_PENDING');
    expect(deriveDelivery(evidence({pendingClosure:'b',headFailed:true}))).toBe('DELIVERY_FAILED');
    expect(deriveDelivery(evidence({inDelivered:false,deliveredNodeRevision:null,headFailed:true}))).toBe('DELIVERY_FAILED');
    expect(deriveDelivery(evidence({headFailed:true}))).toBe('PUBLISHED');
  });
  it('reports removal of a no-longer-targeted place as pending until confirmed',()=>{
    expect(deriveDelivery(evidence({targeted:false}))).toBe('UPDATES_PENDING');
  });
  it('maps producer modes to policies',()=>{expect([policyFor('V1'),policyFor('PAUSED'),policyFor('V2')]).toEqual(['STAGE_ADVANCED','PAUSED','EXPLICIT_APPROVAL']);});
});

describe('idempotency identity',()=>{
  it('binds the request to actor, place, action and expected revision',()=>{
    const base=mutationRequestSha256(uuid(1),uuid(2),'APPROVE',0);
    expect(mutationRequestSha256(uuid(1),uuid(2),'APPROVE',0)).toBe(base);
    for(const other of [mutationRequestSha256(uuid(3),uuid(2),'APPROVE',0),mutationRequestSha256(uuid(1),uuid(3),'APPROVE',0),
      mutationRequestSha256(uuid(1),uuid(2),'WITHDRAW',0),mutationRequestSha256(uuid(1),uuid(2),'APPROVE',1)])expect(other).not.toBe(base);
  });
});

describe('v2 transition',()=>{
  it('names the exact gap after the confirmed head',()=>{
    expect(transitionFor(uuid(9),3,'a'.repeat(64),6).skippedRevisions).toEqual([4,5,6]);
    expect(transitionFor(uuid(9),0,null,2).skippedRevisions).toEqual([1,2]);
    expect(()=>transitionFor(uuid(9),5,'a'.repeat(64),4)).toThrow('projection_confirmed_head_ahead_of_producer');
  });
  it('produces a contract-valid first v2 snapshot',()=>{
    const node={id:uuid(1),parentId:null,kind:'BOULDER',name:'Root',description:'',lifecycle:'POTENTIAL_UNVISITED',rootIds:[uuid(1)],context:false,
      geometry:{type:'Point',coordinates:[-8.5,40]},extent:null,revision:2,updatedAt:new Date().toISOString(),details:{},media:[],
      provenance:{source:'DIRECT',scannerDerived:false},publication:{approvalId:uuid(5),approvedRevision:2,approvedAt:new Date().toISOString(),origin:'CURATOR'}};
    const payload={schemaVersion:2,contract:'rockdev.catalog-projection.v2',sourceId:uuid(7),snapshotId:uuid(8),revision:7,previousSha256:'a'.repeat(64),
      createdAt:new Date().toISOString(),transition:transitionFor(uuid(9),3,'a'.repeat(64),6),nodes:[node]};
    expect(RockdevCatalogProjectionV2Schema.safeParse(payload).success).toBe(true);
    expect(RockdevCatalogProjectionV2Schema.safeParse({...payload,revision:8}).success).toBe(false);
    expect(RockdevCatalogProjectionV2Schema.safeParse({...payload,nodes:[{...node,publication:null}]}).success).toBe(false);
  });
  it('requires the policy on place status',()=>{expect(PlacePublicationStatusV1Schema.shape.policy.options).toEqual(['STAGE_ADVANCED','PAUSED','EXPLICIT_APPROVAL','STAGE_AUTOMATIC']);});
});
