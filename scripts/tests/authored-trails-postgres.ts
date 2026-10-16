// Standalone fixture worker, for an owned disposable PostgreSQL container only.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {canonicalJson,trailFields} from '@topomare/rockdev-contracts';
import {RockdevTrailService} from '../../services/api/src/rockdev/trail-service.js';
import {RockdevOfflineTrailSync} from '../../services/api/src/rockdev/offline-trail-sync.js';
const pool=new pg.Pool({connectionString:'postgresql://rockdev_owner:trail-fixture-only@127.0.0.1:5432/rockdev',max:2});
assert.equal(process.env.ROCKDEV_AUTHORED_TRAIL_FIXTURE,'1');
try{
 const migrations=JSON.parse(await readFile('/tmp/trail-test/migrations.json','utf8')) as {version:string;sql:string;sha256:string}[];
 for(const migration of migrations){
  if(migration.version.startsWith('236_'))await pool.query(await readFile('/tmp/trail-test/migration-boundary-fixture.sql','utf8'));
  await pool.query(migration.sql);
 }
 const actor=randomUUID(),service=new RockdevTrailService(pool),trailId=randomUUID(),at=new Date().toISOString();
 const input={trailId,mutationId:randomUUID(),observedAt:at,name:'Independent loop',notes:'No network or parking',difficulty:'T6',
  geometry:{type:'LineString',coordinates:[[-9,38],[-8.99,38.01],[-9,38.01],[-8.99,38],[-9,38]]}};
 const first=await service.create(actor,input);assert.deepEqual(await service.create(actor,input),first);
 await assert.rejects(service.create(actor,{...input,name:'Changed bytes'}),{code:'idempotency_conflict'});
 assert.equal((await service.list({bbox:[-9.1,37.9,-8.9,38.1],search:'loop'})).records.length,1);
 assert.equal((await service.list({})).nextCursor,null);assert.equal((await service.list({bbox:[0,0,1,1]})).records.length,0);
 const update={...trailFields(first.record),mutationId:randomUUID(),observedAt:at,expectedRevision:1,name:'Revised trail'};
 const second=await service.update(actor,trailId,update);assert.equal(second.record.revision,2);
 await assert.rejects(service.update(actor,trailId,{...update,mutationId:randomUUID()}),{code:'revision_conflict'});
 const races=await Promise.allSettled([1,2].map(()=>service.update(actor,trailId,{...update,mutationId:randomUUID(),expectedRevision:2})));
 assert.equal(races.filter(r=>r.status==='fulfilled').length,1);
 assert.equal((await service.snapshot([trailId])).records[0]!.revision,3);
 await service.retire(actor,trailId,{mutationId:randomUUID(),observedAt:at,expectedRevision:3});
 assert.equal((await service.list({})).records.length,0);
 await assert.rejects(pool.query('DELETE FROM rockdev.authored_trails WHERE id=$1',[trailId]));
 assert.equal((await pool.query('SELECT count(*) FROM rockdev.authored_trail_revisions WHERE trail_id=$1',[trailId])).rows[0].count,'4');
 let allowed=true;const sync=new RockdevOfflineTrailSync(pool,{check:async()=>({allowed})} as never,service);
 const op={kind:'TRAIL_CREATE',trailId:randomUUID(),operationId:randomUUID(),observedAt:at,name:'Long offline trail',notes:'',difficulty:null,
  geometry:{type:'LineString',coordinates:Array.from({length:2500},(_,i)=>[-9+i/100000,38+Math.sin(i)/1000])}};
 const batch={schemaVersion:12,contract:'topomare.rockdev.offline-sync.v12',batchId:randomUUID(),deviceId:randomUUID(),createdAt:at,operations:[op]};
 const receipt=await sync.submit(actor,batch);assert.equal(receipt.stage,'COMMITTED');assert(canonicalJson(receipt).length>16384);
 allowed=false;assert.deepEqual(await sync.submit(actor,batch),{...receipt,replayed:true});
 const base=receipt.results[0]!.trailMutation!.record,change={...trailFields(base),kind:'TRAIL_UPDATE',trailId:base.trailId,
  operationId:randomUUID(),observedAt:at,expectedRevision:1,base,name:'Offline change'};
 const revoked=await sync.submit(actor,{...batch,batchId:randomUUID(),operations:[change]});assert.equal(revoked.results[0]!.status,'REVOKED');
 allowed=true;await service.update(actor,base.trailId,{...trailFields(base),name:'Concurrent change',expectedRevision:1,mutationId:randomUUID(),observedAt:at});
 const stale=await sync.submit(actor,{...batch,batchId:randomUUID(),operations:[{...change,operationId:randomUUID()}]});
 assert.equal(stale.results[0]!.status,'STALE');assert.deepEqual(stale.results[0]!.draftValue,{...change,operationId:stale.results[0]!.operationId});
 assert.equal(await sync.status(randomUUID(),batch.batchId),undefined);
 const dependency={...op,trailId:randomUUID(),operationId:randomUUID(),journalDependencies:[{batchId:batch.batchId,operationId:op.operationId}]};
 const invalid=await sync.submit(actor,{...batch,batchId:randomUUID(),operations:[dependency]});assert.equal(invalid.results[0]!.status,'REJECTED');
 // Fault before receipt commit must also roll back the mutation.
 const original=pool.connect.bind(pool);let fail=true;
 const failing={query:pool.query.bind(pool),connect:async()=>{const client=await original(),query=client.query.bind(client);
  return {release:()=>client.release(),query:async(sql:string,values?:unknown[])=>{if(fail&&sql.includes('INSERT INTO rockdev.offline_sync_operation_receipts_v9')){fail=false;throw Error('synthetic receipt interruption');}return query(sql,values);}};}};
 const interruptedSync=new RockdevOfflineTrailSync(failing as never,{check:async()=>({allowed:true})} as never,new RockdevTrailService(failing as never));
 const interrupted={...batch,batchId:randomUUID(),operations:[{...op,trailId:randomUUID(),operationId:randomUUID()}]};
 await assert.rejects(interruptedSync.submit(actor,interrupted),/synthetic receipt interruption/);
 await assert.rejects(service.get(interrupted.operations[0]!.trailId),{code:'trail_not_found'});
 assert.equal((await interruptedSync.submit(actor,interrupted)).stage,'COMMITTED');
 console.log(JSON.stringify({passed:true,migrations:migrations.length,checks:['free loops','spatial lookup','exact retries','concurrent revisions','retirement history','large offline receipts','revoked grants','conflict evidence','account separation','journal dependencies','atomic interrupted replay']}));
}finally{await pool.end();}
