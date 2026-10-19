import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {trailFields,canonicalJson} from '@topomare/rockdev-contracts';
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
});
