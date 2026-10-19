import {randomUUID} from 'node:crypto';
import {ProjectionCutoverReceiptV1Schema,ProjectionCutoverRequestV1Schema,ProjectionStatusV1Schema,ROCKDEV_CATALOG_PROJECTION_V1,UuidSchema,ROCKDEV_CATALOG_PROJECTION_V2,
  type ProjectionCutoverReceiptV1,type ProjectionStatusV1} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import {ACTIVE_LIFECYCLES,type ProjectionMode} from './catalog-projection.js';

export class ProjectionCutoverError extends Error{}
export type CutoverSummary={mode:ProjectionMode;cutoverId:string|null;confirmedRevision:number|null;confirmedSha256:string|null;backfilled:number;superseded:number};
type Endpoint={origin:string;token:string;fetch?:typeof fetch};
const tx=async<T>(pool:DatabasePool,work:(c:PoolClient)=>Promise<T>):Promise<T>=>{const c=await pool.connect();try{
  await c.query('BEGIN');await c.query("SET LOCAL statement_timeout='120s'");const r=await work(c);await c.query('COMMIT');return r;
}catch(e){await c.query('ROLLBACK').catch(()=>undefined);throw e;}finally{c.release();}};
/** Waits for in-flight capture and delivery, so nothing is captured or sent after the fence is requested. */
const fence=async(c:PoolClient)=>{for(const name of ['capture','deliver'])await c.query(`SELECT pg_advisory_xact_lock(hashtext('rockdev.catalog-projection.${name}'))`);};
const lockedState=async(c:PoolClient)=>(await c.query('SELECT * FROM rockdev.catalog_projection_state WHERE singleton FOR UPDATE')).rows[0];
const summary=async(c:PoolClient,backfilled=0,superseded=0):Promise<CutoverSummary>=>{const s=(await c.query('SELECT * FROM rockdev.catalog_projection_state WHERE singleton')).rows[0];
  return {mode:s.contract_mode,cutoverId:s.cutover_id,confirmedRevision:s.confirmed_revision===null?null:Number(s.confirmed_revision),confirmedSha256:s.confirmed_sha256,backfilled,superseded};};
async function call(endpoint:Endpoint,path:string,init:RequestInit={}):Promise<unknown>{
  const response=await (endpoint.fetch??fetch)(new URL(path,endpoint.origin),{...init,headers:{authorization:`Bearer ${endpoint.token}`,'content-type':'application/json'},
    redirect:'error',signal:AbortSignal.timeout(60000)});
  if(!response.ok){await response.body?.cancel();throw new ProjectionCutoverError(`projection_cutover_http_${response.status}`);}
  const text=await response.text();if(text.length>65536)throw new ProjectionCutoverError('projection_cutover_response_too_large');return JSON.parse(text);
}
/** RockDB scopes projection status to one producer source. */
export async function receiverStatus(endpoint:Endpoint,sourceId:string):Promise<ProjectionStatusV1>{
  return ProjectionStatusV1Schema.parse(await call(endpoint,`/api/v1/rockdev-projections/status?sourceId=${encodeURIComponent(UuidSchema.parse(sourceId))}`));}

/** Step 1 (idempotent): stop capturing and delivering v1. */
export async function pauseProjection(pool:DatabasePool):Promise<CutoverSummary>{return tx(pool,async c=>{await fence(c);const s=await lockedState(c);
  if(s.contract_mode==='V1')await c.query("UPDATE rockdev.catalog_projection_state SET contract_mode='PAUSED' WHERE singleton");return summary(c);});}

/** Step 2 (resumable): persist the cutover id before calling RockDB, so a lost acknowledgement is replayed with the same id. */
export async function requestCutover(pool:DatabasePool,endpoint:Endpoint):Promise<CutoverSummary>{
  const prepared=await tx(pool,async c=>{const s=await lockedState(c);
    if(s.contract_mode==='V2')return {done:true as const};
    if(s.contract_mode!=='PAUSED')throw new ProjectionCutoverError('projection_cutover_requires_paused');
    const cutoverId:string=s.cutover_id??randomUUID();
    if(!s.cutover_id)await c.query('UPDATE rockdev.catalog_projection_state SET cutover_id=$1,cutover_requested_at=clock_timestamp() WHERE singleton',[cutoverId]);
    const sourceId:string=(await c.query('SELECT source_id FROM rockdev.fact_producer_identity WHERE singleton')).rows[0].source_id;
    return {done:Boolean(s.cutover_receipt),cutoverId,sourceId};});
  if(prepared.done)return tx(pool,c=>summary(c));
  const request=ProjectionCutoverRequestV1Schema.parse({schemaVersion:1,contract:'rockdb.projection-cutover.v1',sourceId:prepared.sourceId,cutoverId:prepared.cutoverId,
    acceptedContract:ROCKDEV_CATALOG_PROJECTION_V2});
  const receipt=ProjectionCutoverReceiptV1Schema.parse(await call(endpoint,'/api/v1/rockdev-projections/cutover',{method:'POST',body:JSON.stringify(request)}));
  if(receipt.sourceId!==request.sourceId||receipt.cutoverId!==request.cutoverId)throw new ProjectionCutoverError('projection_cutover_receipt_mismatch');
  return tx(pool,async c=>{await verifyHead(c,receipt);const s=await lockedState(c);
    if(!s.cutover_receipt)await c.query('UPDATE rockdev.catalog_projection_state SET cutover_receipt=$1::jsonb,confirmed_revision=$2,confirmed_sha256=$3 WHERE singleton',
      [JSON.stringify(receipt),receipt.head?.revision??0,receipt.head?.sha256??null]);
    return summary(c);});
}
/** The receiver's confirmed head must be a v1 snapshot this producer retained, and not behind anything the producer saw confirmed. */
export async function verifyHead(c:PoolClient,receipt:ProjectionCutoverReceiptV1){
  const delivered=Number((await c.query('SELECT coalesce(max(revision),0) r FROM rockdev.catalog_projection_outbox WHERE delivered_at IS NOT NULL')).rows[0].r);
  if(!receipt.head){if(delivered>0)throw new ProjectionCutoverError('projection_cutover_head_behind_delivered');return;}
  const own=(await c.query("SELECT sha256,snapshot_id,payload->>'contract' contract FROM rockdev.catalog_projection_snapshots WHERE revision=$1",[receipt.head.revision])).rows[0];
  if(!own||own.sha256!==receipt.head.sha256||own.snapshot_id!==receipt.head.snapshotId||own.contract!==ROCKDEV_CATALOG_PROJECTION_V1||receipt.head.contract!==ROCKDEV_CATALOG_PROJECTION_V1)
    throw new ProjectionCutoverError('projection_cutover_head_unknown');
  if(receipt.head.revision<delivered)throw new ProjectionCutoverError('projection_cutover_head_behind_delivered');
}
/**
 * Step 3 (atomic): approve only active roots of the producer's own snapshot that equals the confirmed head,
 * retain undelivered v1 rows as superseded evidence, and switch to v2. The next capture emits the transition snapshot.
 */
export async function completeCutover(pool:DatabasePool):Promise<CutoverSummary>{return tx(pool,async c=>{await fence(c);const s=await lockedState(c);
  if(s.contract_mode==='V2')return summary(c);
  if(s.contract_mode!=='PAUSED'||!s.cutover_receipt)throw new ProjectionCutoverError('projection_cutover_receipt_required');
  let backfilled=0;
  if(s.confirmed_sha256){
    const rows=(await c.query(`WITH roots AS (SELECT (n->>'id')::uuid id,(n->>'revision')::bigint revision FROM rockdev.catalog_projection_snapshots s
          CROSS JOIN LATERAL jsonb_array_elements(s.payload->'nodes') n WHERE s.revision=$1 AND s.sha256=$2 AND (n->>'context')::boolean=false),
        places AS (SELECT r.id,r.revision,c.id container_place_id,NULL::uuid boulder_id FROM roots r JOIN rockdev.development_place_containers c ON c.id=r.id
            WHERE c.tombstoned_at IS NULL AND c.lifecycle::text=ANY($4::text[]) AND NOT rockdev.product_place_is_quarantined(c.id,NULL)
          UNION ALL SELECT r.id,r.revision,NULL,b.id FROM roots r JOIN rockdev.boulders b ON b.id=r.id
            WHERE b.place_epoch=2 AND b.tombstoned_at IS NULL AND b.archived_at IS NULL AND b.standalone_lifecycle::text=ANY($4::text[]) AND NOT rockdev.product_place_is_quarantined(NULL,b.id)),
        inserted AS (INSERT INTO rockdev.place_publication_readiness(place_id,container_place_id,boulder_id,state,approval_id,approved_revision,approved_at,origin,revision)
          SELECT id,container_place_id,boulder_id,'APPROVED',gen_random_uuid(),revision,clock_timestamp(),'V1_MIGRATION',1 FROM places ON CONFLICT(place_id) DO NOTHING
          RETURNING place_id,approval_id,approved_revision)
      INSERT INTO rockdev.place_publication_events(id,place_id,revision,action,approval_id,approved_revision,origin,cutover_id)
        SELECT gen_random_uuid(),place_id,1,'APPROVED',approval_id,approved_revision,'V1_MIGRATION',$3 FROM inserted RETURNING place_id`,
      [s.confirmed_revision,s.confirmed_sha256,s.cutover_id,ACTIVE_LIFECYCLES])).rows;
    if(!(await c.query('SELECT 1 FROM rockdev.catalog_projection_snapshots WHERE revision=$1 AND sha256=$2',[s.confirmed_revision,s.confirmed_sha256])).rowCount)
      throw new ProjectionCutoverError('projection_cutover_head_unknown');
    backfilled=rows.length;
  }
  const superseded=(await c.query(`UPDATE rockdev.catalog_projection_outbox SET superseded_at=clock_timestamp(),superseded_by_cutover=$1
    WHERE delivered_at IS NULL AND superseded_at IS NULL`,[s.cutover_id])).rowCount??0;
  await c.query(`UPDATE rockdev.catalog_projection_state SET contract_mode='V2',cutover_completed_at=clock_timestamp(),last_content_sha256=NULL,generation=generation+1 WHERE singleton`);
  return summary(c,backfilled,superseded);
});}
export async function runCutover(pool:DatabasePool,endpoint:Endpoint):Promise<CutoverSummary>{await requestCutover(pool,endpoint);return completeCutover(pool);}
