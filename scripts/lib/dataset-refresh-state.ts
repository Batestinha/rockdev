import {randomUUID} from 'node:crypto';
import type pg from 'pg';
import {DatasetObservationSchema,canonicalJson,nextDatasetCheck,type DatasetObservation} from '@topomare/rockdev-contracts';
type Db=Pick<pg.PoolClient,'query'>;
export type RefreshClaim={key:string;token:string;intervalDays:number;generation:string;previousFingerprint:string|null};
export async function claimDatasetCheck(pool:pg.Pool,key?:string):Promise<RefreshClaim|null>{
  const token:string=randomUUID();
  const result=await pool.query(`WITH candidate AS (
    SELECT key FROM rockdev.dataset_refresh_schedules WHERE enabled AND next_check_at<=clock_timestamp()
      AND (claim_until IS NULL OR claim_until<clock_timestamp()) AND ($2::text IS NULL OR key=$2) ORDER BY next_check_at,key FOR UPDATE SKIP LOCKED LIMIT 1
  ) UPDATE rockdev.dataset_refresh_schedules s SET claim_token=$1,claim_until=clock_timestamp()+interval '10 minutes',
    state='CHECKING',claimed_generation=requested_generation,failure=NULL,deferred_reason=NULL
    FROM candidate c WHERE s.key=c.key RETURNING s.*`,[token,key??null]);
  const r=result.rows[0];return r?{key:r.key,token,intervalDays:r.interval_days,generation:String(r.requested_generation),previousFingerprint:r.observed_fingerprint}:null;
}
export async function renewDatasetCheck(pool:pg.Pool,claim:RefreshClaim){
  const r=await pool.query(`UPDATE rockdev.dataset_refresh_schedules SET claim_until=clock_timestamp()+interval '10 minutes'
    WHERE key=$1 AND claim_token=$2 AND claim_until>clock_timestamp() AND enabled`,[claim.key,claim.token]);
  if(!r.rowCount)throw Error('Dataset check lease expired');
}
async function owned(db:Db,claim:RefreshClaim){
  if(!(await db.query(`SELECT 1 FROM rockdev.dataset_refresh_schedules WHERE key=$1 AND claim_token=$2
    AND claim_until>clock_timestamp() AND enabled FOR UPDATE`,[claim.key,claim.token])).rowCount)throw Error('Dataset check lease expired');
}
export async function finishDatasetCheck(pool:pg.Pool,claim:RefreshClaim,raw:DatasetObservation,at=new Date()){
  const observation=DatasetObservationSchema.parse(raw),id=randomUUID(),changed=observation.fingerprint!==claim.previousFingerprint;
  if(Buffer.byteLength(canonicalJson(observation))>1024**2)throw Error('Dataset evidence exceeds 1 MiB');
  const db=await pool.connect();
  try{await db.query('BEGIN');await owned(db,claim);
    await db.query(`INSERT INTO rockdev.dataset_refresh_checks(id,key,checked_at,outcome,fingerprint,source_published_at,evidence)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,claim.key,at,changed?'CHANGED':'UNCHANGED',observation.fingerprint,observation.sourcePublishedAt,canonicalJson(observation.evidence)]);
    let versionId:string|null=null;
    if(changed){
      const proposed=randomUUID();
      await db.query(`INSERT INTO rockdev.dataset_refresh_versions(id,key,check_id,fingerprint,source_published_at,evidence)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(key,fingerprint) DO NOTHING`,[proposed,claim.key,id,observation.fingerprint,observation.sourcePublishedAt,canonicalJson(observation.evidence)]);
      versionId=(await db.query('SELECT id FROM rockdev.dataset_refresh_versions WHERE key=$1 AND fingerprint=$2',[claim.key,observation.fingerprint])).rows[0]!.id;
      await db.query(`INSERT INTO rockdev.dataset_refresh_jobs(version_id) VALUES($1) ON CONFLICT DO NOTHING`,[versionId]);
      // A new provider observation supersedes only unclaimed candidates. An
      // in-flight build keeps its lease and is checked again before publication.
      await db.query(`UPDATE rockdev.dataset_refresh_jobs j SET state='SUPERSEDED',updated_at=clock_timestamp()
        FROM rockdev.dataset_refresh_versions v WHERE v.id=j.version_id AND v.key=$1 AND v.id<>$2
        AND j.state NOT IN ('PUBLISHED','SUPERSEDED','PUBLISHING')
        AND (j.claim_until IS NULL OR j.claim_until<clock_timestamp())`,[claim.key,versionId]);
    }
    await db.query(`UPDATE rockdev.dataset_refresh_schedules SET observed_fingerprint=$3,last_checked_at=$4,
      source_published_at=coalesce($5,CASE WHEN observed_fingerprint=$3 THEN source_published_at END),
      next_check_at=CASE WHEN requested_generation<>claimed_generation THEN clock_timestamp() ELSE $6 END,
      state=$7,claim_token=NULL,claim_until=NULL,failure=NULL,deferred_reason=NULL WHERE key=$1 AND claim_token=$2`,
      [claim.key,claim.token,observation.fingerprint,at,observation.sourcePublishedAt,nextDatasetCheck(at,claim.intervalDays,'SUCCESS'),changed?'QUEUED':'CURRENT']);
    await db.query('COMMIT');return {changed,versionId,checkId:id};
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
}
export async function failDatasetCheck(pool:pg.Pool,claim:RefreshClaim,message:string,deferred=false,at=new Date()){
  const db=await pool.connect(),failure=message.slice(0,2000);
  try{await db.query('BEGIN');await owned(db,claim);
    await db.query(`INSERT INTO rockdev.dataset_refresh_checks(id,key,checked_at,outcome,evidence,failure) VALUES($1,$2,$3,$4,'{}',$5)`,[randomUUID(),claim.key,at,deferred?'DEFERRED':'FAILED',failure]);
    await db.query(`UPDATE rockdev.dataset_refresh_schedules SET state=$3,failure=$4,deferred_reason=$5,
      next_check_at=CASE WHEN requested_generation<>claimed_generation THEN clock_timestamp() ELSE $6 END,
      last_checked_at=$7,claim_token=NULL,claim_until=NULL WHERE key=$1 AND claim_token=$2`,[claim.key,claim.token,deferred?'DEFERRED':'FAILED',deferred?null:failure,deferred?failure:null,nextDatasetCheck(at,claim.intervalDays,deferred?'DEFERRED':'FAILED'),at]);
    await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
}
export async function claimDatasetBuild(pool:pg.Pool,versionId?:string){
  const token:string=randomUUID();
  const r=(await pool.query(`WITH candidate AS (
    SELECT j.version_id FROM rockdev.dataset_refresh_jobs j JOIN rockdev.dataset_refresh_versions v ON v.id=j.version_id
      JOIN rockdev.dataset_refresh_schedules s ON s.key=v.key
    WHERE s.enabled AND v.fingerprint=s.observed_fingerprint AND j.state NOT IN ('PUBLISHED','SUPERSEDED') AND j.retry_at<=clock_timestamp()
      AND ($2::uuid IS NULL OR j.version_id=$2)
      AND (j.claim_until IS NULL OR j.claim_until<clock_timestamp())
    ORDER BY j.retry_at,v.created_at FOR UPDATE OF j SKIP LOCKED LIMIT 1
  ) UPDATE rockdev.dataset_refresh_jobs j SET claim_token=$1,claim_until=clock_timestamp()+interval '10 minutes',
    state=CASE WHEN state IN ('READY','PUBLISHING') THEN state ELSE 'BUILDING' END,attempt=attempt+1,updated_at=clock_timestamp()
    FROM candidate c WHERE j.version_id=c.version_id RETURNING j.*`,[token,versionId??null])).rows[0];
  if(!r)return null;
  const version=(await pool.query('SELECT * FROM rockdev.dataset_refresh_versions WHERE id=$1',[r.version_id])).rows[0];
  return {versionId:r.version_id as string,token,key:version.key as string,stage:r.stage as string,checkpoint:r.checkpoint as Record<string,unknown>,
    evidence:version.evidence as Record<string,unknown>,fingerprint:version.fingerprint as string,state:r.state as string};
}
export type BuildClaim=NonNullable<Awaited<ReturnType<typeof claimDatasetBuild>>>;
export async function checkpointDatasetBuild(pool:pg.Pool,claim:BuildClaim,stage:string,checkpoint:Record<string,unknown>,state:'BUILDING'|'READY'='BUILDING',wait=false){
  if(Buffer.byteLength(canonicalJson(checkpoint))>1024**2)throw Error('Dataset checkpoint exceeds 1 MiB');
  const r=await pool.query(`UPDATE rockdev.dataset_refresh_jobs SET stage=$3,checkpoint=$4,state=$5,
    claim_token=NULL,claim_until=NULL,failure=NULL,deferred_reason=NULL,updated_at=clock_timestamp(),retry_at=clock_timestamp()+($6::int*interval '1 second')
    WHERE version_id=$1 AND claim_token=$2 AND claim_until>clock_timestamp()`,[claim.versionId,claim.token,stage,canonicalJson(checkpoint),state,wait?120:0]);
  if(!r.rowCount)throw Error('Dataset build lease expired');
}
export async function releaseDatasetBuild(pool:pg.Pool,claim:BuildClaim,message:string,deferred=false){
  await pool.query(`UPDATE rockdev.dataset_refresh_jobs SET state=$3,failure=$4,deferred_reason=$5,
    retry_at=clock_timestamp()+($6::int*interval '1 second'),claim_token=NULL,claim_until=NULL,updated_at=clock_timestamp()
    WHERE version_id=$1 AND claim_token=$2`,[claim.versionId,claim.token,deferred?'DEFERRED':'FAILED',deferred?null:message.slice(0,2000),deferred?message.slice(0,2000):null,deferred?900:86400]);
}
export async function renewDatasetBuild(pool:pg.Pool,claim:BuildClaim){
  const r=await pool.query(`UPDATE rockdev.dataset_refresh_jobs j SET claim_until=clock_timestamp()+interval '10 minutes'
    WHERE version_id=$1 AND claim_token=$2 AND claim_until>clock_timestamp() AND EXISTS(
      SELECT 1 FROM rockdev.dataset_refresh_versions v JOIN rockdev.dataset_refresh_schedules s ON s.key=v.key WHERE v.id=j.version_id AND s.enabled)`,[claim.versionId,claim.token]);
  if(!r.rowCount)throw Error('Dataset build lease expired');
}
export async function recordDatasetPublication(pool:pg.Pool,claim:BuildClaim,receipt:Record<string,unknown>){
  const db=await pool.connect();
  try{await db.query('BEGIN');
    const existing=(await db.query('SELECT receipt FROM rockdev.dataset_refresh_publications WHERE id=$1',[receipt.id])).rows[0];
    if(existing){if(canonicalJson(existing.receipt)!==canonicalJson(receipt))throw Error('Publication identity already binds other evidence');
      await db.query('COMMIT');return;}
    const row=(await db.query(`SELECT s.active_version_id FROM rockdev.dataset_refresh_schedules s
      JOIN rockdev.dataset_refresh_versions v ON v.key=s.key JOIN rockdev.dataset_refresh_jobs j ON j.version_id=v.id
      WHERE v.id=$1 AND j.claim_token=$2 AND j.claim_until>clock_timestamp() AND s.enabled FOR UPDATE OF s,j`,[claim.versionId,claim.token])).rows[0];
    if(!row)throw Error('Dataset publication lease expired');
    await db.query(`INSERT INTO rockdev.dataset_refresh_publications(id,version_id,action,previous_version_id,receipt)
      VALUES($1,$2,'PUBLISH',$3,$4)`,[receipt.id,claim.versionId,row.active_version_id,canonicalJson(receipt)]);
    await db.query(`UPDATE rockdev.dataset_refresh_schedules SET active_version_id=$2,
      last_imported_at=CASE WHEN $3 THEN clock_timestamp() ELSE last_imported_at END,
      source_published_at=coalesce($4,source_published_at),state='CURRENT' WHERE key=$1`,[claim.key,claim.versionId,receipt.imported!==false,receipt.sourcePublishedAt??null]);
    await db.query(`UPDATE rockdev.dataset_refresh_jobs SET state='PUBLISHED',stage='complete',claim_token=NULL,claim_until=NULL,updated_at=clock_timestamp() WHERE version_id=$1`,[claim.versionId]);
    await db.query('COMMIT');
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
}
