import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {trailFields,canonicalJson,trailGeometryFromSections} from '@topomare/rockdev-contracts';
import {RockdevTrailService} from '../src/rockdev/trail-service.js';
import {RockdevOfflineTrailSync} from '../src/rockdev/offline-trail-sync.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('authored trail persistence and offline replay',()=>{
 it('saves without network evidence, lists spatially, rejects stale edits, retains retirement and exact retries',async()=>{
  await discoveryDatabaseFixture(file!,async(owner,pool)=>{
   const service=new RockdevTrailService(pool),actor=randomUUID(),trailId=randomUUID();
   const request={trailId,mutationId:randomUUID(),observedAt:'2026-10-16T12:00:00Z',name:'Independent crossing loop',notes:'No parking or Sector',difficulty:'T6',
     geometry:{type:'LineString',coordinates:[[-9,38],[-8.99,38.01],[-9,38.01],[-8.99,38],[-9,38]]}};
   const created=await service.create(actor,request);expect(created.record.revision).toBe(1);
   expect(await service.create(actor,request)).toEqual(created);
   await expect(service.create(actor,{...request,name:'Different bytes'})).rejects.toMatchObject({code:'idempotency_conflict'});
   const listed=await service.list({bbox:[-9.1,37.9,-8.9,38.1],search:'crossing'});expect(listed.records).toHaveLength(1);expect(listed.nextCursor).toBeNull();
   expect((await service.list({bbox:[0,0,1,1]})).records).toHaveLength(0);
   const update={...trailFields(created.record),name:'Revised trail',expectedRevision:1,mutationId:randomUUID(),observedAt:request.observedAt};
   const revised=await service.update(actor,trailId,update);expect(revised.record.revision).toBe(2);
   await expect(service.update(actor,trailId,{...update,mutationId:randomUUID()})).rejects.toMatchObject({code:'revision_conflict',current:revised.record});
   // Read paths add the derived OpenStreetMap status; it is never part of the stored record.
   expect((await service.snapshot([trailId])).records).toEqual([{...revised.record,osm:expect.objectContaining({status:'ROCKDEV'})}]);
   const retired=await service.retire(actor,trailId,{mutationId:randomUUID(),observedAt:request.observedAt,expectedRevision:2});
   expect(retired.record.retiredAt).toBeTruthy();expect((await service.list({})).records).toHaveLength(0);
   expect((await owner.query('SELECT count(*) FROM rockdev.authored_trail_revisions WHERE trail_id=$1',[trailId])).rows[0].count).toBe('3');
   await owner.query('SAVEPOINT immutable');await expect(owner.query('DELETE FROM rockdev.authored_trails WHERE id=$1',[trailId])).rejects.toThrow();await owner.query('ROLLBACK TO SAVEPOINT immutable');
  });
 });
 it('commits large geometry receipts atomically, replays after lost acknowledgements and preserves revoked/stale drafts',async()=>{
  await discoveryDatabaseFixture(file!,async(_owner,pool)=>{
   const actor=randomUUID(),service=new RockdevTrailService(pool);let allowed=true;
   const sync=new RockdevOfflineTrailSync(pool,{check:async()=>({allowed})} as never,service);
   const op={kind:'TRAIL_CREATE',trailId:randomUUID(),operationId:randomUUID(),observedAt:'2026-10-16T12:00:00Z',name:'Large local trail',notes:'',difficulty:null,
     geometry:{type:'LineString',coordinates:Array.from({length:2500},(_,i)=>[-9+i/100000,38+Math.sin(i)/1000])}};
   const batch={schemaVersion:12,contract:'topomare.rockdev.offline-sync.v12',batchId:randomUUID(),deviceId:randomUUID(),createdAt:op.observedAt,operations:[op]};
   const receipt=await sync.submit(actor,batch);expect(receipt.stage).toBe('COMMITTED');expect(canonicalJson(receipt).length).toBeGreaterThan(16384);
   allowed=false;expect(await sync.submit(actor,batch)).toEqual({...receipt,replayed:true});
   const base=receipt.results[0]!.trailMutation!.record;
   const update={...trailFields(base),kind:'TRAIL_UPDATE',trailId:base.trailId,operationId:randomUUID(),observedAt:op.observedAt,expectedRevision:1,base,name:'My offline update'};
   const denied=await sync.submit(actor,{...batch,batchId:randomUUID(),operations:[update]});expect(denied.results[0]).toMatchObject({status:'REVOKED',draftValue:update});
   allowed=true;await service.update(actor,base.trailId,{...trailFields(base),name:'Concurrent update',expectedRevision:1,mutationId:randomUUID(),observedAt:op.observedAt});
   const stale=await sync.submit(actor,{...batch,batchId:randomUUID(),operations:[{...update,operationId:randomUUID()}]});expect(stale.stage).toBe('NEEDS_REVIEW');expect(stale.results[0]).toMatchObject({status:'STALE',currentValue:{name:'Concurrent update'},draftValue:{name:'My offline update'}});
   await expect(sync.submit(actor,{...batch,operations:[{...op,name:'Changed request'}]})).rejects.toMatchObject({code:'idempotency_conflict'});
   expect(await sync.status(randomUUID(),batch.batchId)).toBeUndefined();
  });
 });
 it('joins touching trails into one branching trail through a shared junction, then separates the branch again',async()=>{
  await discoveryDatabaseFixture(file!,async(owner,pool)=>{
   const service=new RockdevTrailService(pool),actor=randomUUID(),at='2026-10-19T12:00:00Z';
   const path=(segmentId:string)=>({schemaVersion:1,segmentId,revision:1,classification:'UNVERIFIED',
     sources:[{sourceId:'own-gps',edition:'original',kind:'GPS',permission:'ALLOWED',recordedAt:at}],evidence:{method:'UNKNOWN',notes:'',photoIds:[]},attributes:{},derivedFrom:[]});
   const draw=async(name:string,coordinates:number[][])=>{const sections=[{mode:'FREE',path:path(randomUUID()),coordinates}];
     return (await service.create(actor,{trailId:randomUUID(),mutationId:randomUUID(),observedAt:at,name,notes:name+' notes',difficulty:null,sections,
       geometry:trailGeometryFromSections(sections as never)})).record;};
   // The branch was drawn ending 9 cm east of the main line, as hand-drawn trails usually do.
   const main=await draw('Main',[[-9,38],[-9,38.002]]),branch=await draw('Branch',[[-8.999999,38.001],[-8.998,38.001]]);
   const mainSegment=(main.sections![0] as {path:{segmentId:string}}).path.segmentId;
   const merge={mutationId:randomUUID(),observedAt:at,trails:[{trailId:main.trailId,expectedRevision:1},{trailId:branch.trailId,expectedRevision:1}]};
   const merged=await service.merge(actor,merge);
   expect(merged.record).toMatchObject({trailId:main.trailId,revision:2,name:'Main',notes:'Main notes\n\nBranch notes',geometry:{type:'MultiLineString'}});
   expect(merged.retired).toEqual([expect.objectContaining({trailId:branch.trailId,mergedInto:main.trailId,retiredAt:expect.any(String)})]);
   expect(await service.merge(actor,merge)).toEqual(merged);
   // The main line gained the junction as its next revision; history keeps the original.
   expect((await owner.query('SELECT max(revision)::int r FROM rockdev.path_segment_revisions WHERE segment_id=$1',[mainSegment])).rows[0].r).toBe(2);
   expect((await service.list({})).records.map(r=>r.trailId)).toEqual([main.trailId]);
   await expect(service.merge(actor,{...merge,mutationId:randomUUID()})).rejects.toMatchObject({code:'revision_conflict'});
   await expect(service.merge(actor,{...merge,mutationId:randomUUID(),trails:[{trailId:main.trailId,expectedRevision:2},{trailId:branch.trailId,expectedRevision:2}]})).rejects.toMatchObject({code:'trail_retired'});
   const branchSegment=(branch.sections![0] as {path:{segmentId:string}}).path.segmentId;
   const split=await service.split(actor,main.trailId,{mutationId:randomUUID(),observedAt:at,expectedRevision:2,newTrailId:randomUUID(),segmentIds:[branchSegment]});
   expect(split.record.geometry.type).toBe('LineString');expect(split.created.geometry).toEqual({type:'LineString',coordinates:[[-8.999999,38.001],[-8.998,38.001]]});
   await expect(service.split(actor,main.trailId,{mutationId:randomUUID(),observedAt:at,expectedRevision:3,newTrailId:randomUUID(),segmentIds:[mainSegment]}))
     .rejects.toMatchObject({code:'revision_conflict'});
   const far=await draw('Far',[[-8.9,38],[-8.9,38.002]]);
   await expect(service.merge(actor,{mutationId:randomUUID(),observedAt:at,trails:[{trailId:main.trailId,expectedRevision:3},{trailId:far.trailId,expectedRevision:1}]}))
     .rejects.toMatchObject({code:'trail_disconnected'});
  });
 });
});
