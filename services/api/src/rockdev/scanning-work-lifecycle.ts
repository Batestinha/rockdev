import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryFail,discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';
import {scanningLock} from './scanning-plan-service.js';

/** Runs during API maintenance even with a paused queue. Re-check immediately
 * after a request/revision change, otherwise at most once per five minutes. */
export async function reconcileScanningLifecycle(c:PoolClient){
 await scanningLock(c);
 const due=(await c.query<{generation:string;revision:string|null}>(`SELECT ctl.queue_generation generation,
  rockdev.discovery_current_scanner_revision() revision FROM rockdev.scanning_selection_control ctl
  JOIN rockdev.scanning_lifecycle_sweeps sweep USING(singleton)
  WHERE sweep.generation<>ctl.queue_generation OR sweep.scanner_revision IS DISTINCT FROM rockdev.discovery_current_scanner_revision()
   OR sweep.checked_at<clock_timestamp()-interval '5 minutes' FOR UPDATE OF sweep`)).rows[0];
 if(!due)return 0;
 const retired=await c.query(`WITH obsolete AS MATERIALIZED(
  SELECT j.id,revision.revision_id FROM rockdev.discovery_jobs j
  LEFT JOIN rockdev.discovery_scan_revision_bindings revision ON revision.job_id=j.id
  WHERE j.kind='SCAN' AND j.state IN('QUEUED','RUNNING')
   AND (revision.revision_id IS DISTINCT FROM $1 OR NOT rockdev.scanning_job_has_consumer(j))
   AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='SCAN' AND r.job_id=j.id)
  ORDER BY j.queued_at,j.id LIMIT 64 FOR UPDATE OF j SKIP LOCKED)
  INSERT INTO rockdev.scanning_work_retirements(kind,job_id,reason,scanner_revision,queue_generation)
  SELECT 'SCAN',id,CASE WHEN revision_id IS DISTINCT FROM $1 THEN 'scanner_revision_replaced' ELSE 'no_current_consumer' END,$1,$2
  FROM obsolete ON CONFLICT DO NOTHING`,[due.revision,due.generation]);
 const obsolete=(await c.query<{id:string}>(`SELECT j.id FROM rockdev.dgt_acquisition_jobs j
  JOIN LATERAL(SELECT state FROM rockdev.dgt_acquisition_job_events e WHERE e.job_id=j.id
   ORDER BY occurred_at DESC,recorded_at DESC,id DESC LIMIT 1)e ON true
  WHERE e.state IN('QUEUED','DOWNLOADING','VALIDATING','PUBLISHING','CANCEL_REQUESTED')
   AND NOT rockdev.dgt_acquisition_needed(j.id)
   AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='ACQUISITION' AND r.job_id=j.id)
   AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_receipts receipt WHERE receipt.job_id=j.id)
  ORDER BY j.queued_at,j.id LIMIT 64`)).rows;
 let acquisitions=0;
 for(const job of obsolete){
  // Never wait while holding the scheduling lock: an admitted mutation may
  // itself need scheduling state. Recheck ownership after obtaining the lock.
  if(!(await c.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) locked',
    [`rockdev:dgt:lifecycle:${job.id}`])).rows[0]?.locked)continue;
  acquisitions+=(await c.query(`INSERT INTO rockdev.scanning_work_retirements(kind,job_id,reason,scanner_revision,queue_generation)
   SELECT 'ACQUISITION',$1,'no_current_consumer',$2,$3
   WHERE NOT rockdev.dgt_acquisition_needed($1)
    AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_receipts WHERE job_id=$1)
   ON CONFLICT DO NOTHING`,[job.id,due.revision,due.generation])).rowCount??0;
 }
 // Running workers stop at their next checkpoint. Preserve the live lease until
 // it ends, so a draining process is never mistaken for idle capacity.
 await c.query(`UPDATE rockdev.discovery_jobs j SET state='CANCELLED',failure_code='work_retired',lease_id=NULL,lease_until=NULL
  FROM rockdev.scanning_work_retirements r WHERE r.kind='SCAN' AND r.job_id=j.id
   AND j.state IN('QUEUED','RUNNING') AND (j.lease_until IS NULL OR j.lease_until<=clock_timestamp())`);
 const staging=(await c.query<{job_id:string;retired_at:Date}>(`SELECT r.job_id,r.retired_at FROM rockdev.scanning_work_retirements r
  WHERE r.kind='ACQUISITION' AND rockdev.dgt_retired_staging_safe(r.job_id)
   AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_retention_ledger l WHERE l.job_id=r.job_id AND l.reason_code='work_retired')
  ORDER BY r.retired_at,r.job_id LIMIT 16`)).rows;
 for(const r of staging){
  const id=randomUUID(),hash=discoveryDigest({kind:'STAGING_PREFIX',jobId:r.job_id});
  await c.query(`INSERT INTO rockdev.dgt_acquisition_retention_ledger(id,job_id,action,object_key_sha256,reason_code,eligible_at,evidence_sha256)
   VALUES($1,$2,'STAGING_RETAINED',$3,'work_retired',$4,$5)`,[id,r.job_id,hash,r.retired_at,discoveryDigest({id,jobId:r.job_id,hash,reason:'work_retired'})]);
 }
 const count=(retired.rowCount??0)+acquisitions;
 await c.query(`UPDATE rockdev.scanning_lifecycle_sweeps SET generation=$1,scanner_revision=$2,
  checked_at=CASE WHEN $3 THEN 'epoch'::timestamptz ELSE clock_timestamp() END`,[due.generation,due.revision,(retired.rowCount??0)===64||acquisitions===64||staging.length===16]);
 return count;
}

export const AcquisitionCheckpointSchema=z.object({claimId:z.string().uuid(),jobId:z.string().uuid(),workerInstanceId:z.string().uuid(),
 outcome:z.enum(['YIELDED','COMPLETED','FAILED','RETIRED']),reason:z.string().regex(/^[a-z][a-z0-9_]{0,127}$/u),
 itemOrdinal:z.number().int().min(0).max(4999).optional()}).strict();
export async function checkpointAcquisition(pool:DatabasePool,input:unknown){
 const value=AcquisitionCheckpointSchema.parse(input);
 return discoveryTransaction(pool,async c=>{
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`rockdev:dgt:claim:${value.claimId}`]);
  const claim=(await c.query(`SELECT 1 FROM rockdev.dgt_acquisition_claims WHERE id=$1 AND job_id=$2 AND worker_instance_id=$3`,
   [value.claimId,value.jobId,value.workerInstanceId])).rowCount;
  if(!claim)discoveryFail('claim_binding','The checkpoint must identify the issued claim');
  const inserted=await c.query(`INSERT INTO rockdev.dgt_claim_outcomes(claim_id,job_id,worker_instance_id,outcome,reason,item_ordinal)
   VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[value.claimId,value.jobId,value.workerInstanceId,value.outcome,value.reason,value.itemOrdinal??null]);
  const row=(await c.query('SELECT * FROM rockdev.dgt_claim_outcomes WHERE claim_id=$1',[value.claimId])).rows[0]!;
  if(row.outcome!==value.outcome||row.reason!==value.reason||row.item_ordinal!==(value.itemOrdinal??null))
   discoveryFail('checkpoint_conflict','The claim already ended with a different checkpoint');
  return {recorded:true,replayed:inserted.rowCount===0};
 });
}

/** A request header
 * binds old and new worker processes even when they share a service account. */
export async function assertAcquisitionClaim(db:DiscoveryDatabase,jobId:string,claimId:string,workerInstanceId:string){
 const valid=(await db.query(`SELECT 1 FROM rockdev.dgt_acquisition_claims c WHERE c.id=$1 AND c.job_id=$2 AND c.worker_instance_id=$3
  AND rockdev.dgt_claim_live(c.id) AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='ACQUISITION' AND r.job_id=c.job_id)`,
  [claimId,jobId,workerInstanceId])).rowCount;
 if(!valid)discoveryFail('claim_ended','The acquisition claim ended; retain the checkpoint and request eligible work again');
}

export async function withAcquisitionMutation<T>(pool:DatabasePool,headers:Record<string,unknown>,jobId:unknown,operation:()=>Promise<T>,allowRawRecovery=false){
 if(headers['x-rockdev-raw-operation']&&!allowRawRecovery)discoveryFail('raw_claim_scope','Raw recovery may only reserve and publish its exact file');
 const raw=headers['x-rockdev-raw-operation']?z.object({id:z.string().uuid(),sha:z.string().regex(/^[a-f0-9]{64}$/u),jobId:z.string().uuid()}).parse({
  id:headers['x-rockdev-raw-operation'],sha:headers['x-rockdev-raw-sha256'],jobId}):undefined;
 const binding=raw?undefined:z.object({jobId:z.string().uuid(),claimId:z.string().uuid(),workerInstanceId:z.string().uuid()}).parse({jobId,
  claimId:headers['x-rockdev-acquisition-claim'],workerInstanceId:headers['x-rockdev-worker-instance']});
 // Domain operations own their transactions. Separate session locks serialize
 // them with checkpoint and retirement without altering their evidence writes.
 const c=await pool.connect(),keys:string[]=[];
 let releaseError:Error|undefined;
 try{
  for(const key of [...(binding?[`rockdev:dgt:claim:${binding.claimId}`]:[]),`rockdev:dgt:lifecycle:${raw?.jobId??binding!.jobId}`]){
   await c.query('SELECT pg_advisory_lock(hashtextextended($1,0))',[key]);keys.push(key);
  }
  if(raw){
   const valid=(await c.query(`SELECT 1 FROM rockdev.national_raw_cache WHERE sha256=$1 AND reacquisition_id=$2
    AND lease_until>clock_timestamp() AND acquisition_job_id=$3`,[raw.sha,raw.id,raw.jobId])).rowCount;
   if(!valid)discoveryFail('raw_claim_ended','The raw file recovery lease ended');
  }else await assertAcquisitionClaim(c,binding!.jobId,binding!.claimId,binding!.workerInstanceId);
  return await operation();
 }finally{
  for(const key of keys.reverse())try{await c.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[key]);}
  catch(error){releaseError=error instanceof Error?error:new Error('Claim lock release failed');}
  c.release(releaseError);
 }
}
