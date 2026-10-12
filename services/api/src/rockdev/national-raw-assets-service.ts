import {randomUUID} from "node:crypto";
import {z} from "zod";
import {NationalRawEvictionSchema,NationalRawReacquisitionSchema,DiscoveryRasterSourceSchema,DiscoverySourceWorkPayloadSchema} from "@topomare/rockdev-contracts";
import type {PoolClient} from "pg";
import type {DatabasePool} from "../database.js";
import {DiscoveryError,discoveryDigest} from "./discovery-support.js";
import {dgtPolicyForImage} from "./dgt-release-policy-service.js";
// Include every source sharing the physical checksum. Completed evidence does not pin
// reacquirable bytes; unfinished acquisitions, scans and registration do. Build
// acquisition pins once, using the job/ordinal index instead of scanning all
// validation evidence separately for every cached object. A yielded job still
// owns its validated bytes even when its worker lease has expired.
const acquisitionInputs=`WITH acquisition_inputs AS MATERIALIZED (
  SELECT validation.content_sha256 AS sha256
  FROM rockdev.dgt_acquisition_jobs job
  JOIN LATERAL (SELECT state FROM rockdev.dgt_acquisition_job_events
    WHERE job_id=job.id ORDER BY occurred_at DESC,recorded_at DESC,id DESC LIMIT 1) latest
    ON latest.state IN ('QUEUED','DOWNLOADING','VALIDATING','PUBLISHING','CANCEL_REQUESTED')
  JOIN rockdev.dgt_acquisition_item_validation_evidence validation ON validation.job_id=job.id
  WHERE NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_receipts receipt WHERE receipt.job_id=job.id))`;
const pinned=`EXISTS(SELECT 1 FROM rockdev.discovery_jobs j
  WHERE (j.state='RUNNING' OR (j.kind IN ('SCAN','REGISTER_SOURCE') AND j.state='QUEUED' AND rockdev.discovery_scanner_job_active(j))) AND
    (j.payload->'terrain'->'source'->'assets' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256)) OR
     j.payload->'imagery'->'source'->'assets' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256)) OR
     j.payload->'receipt'->'objects' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256))))
 OR EXISTS(SELECT 1 FROM rockdev.discovery_polygon_replacement_requests r JOIN rockdev.discovery_jobs j ON j.id=r.job_id
   WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_polygon_replacements p WHERE p.job_id=r.job_id)
     AND j.payload->'terrain'->'source'->'assets' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256)))
 OR EXISTS(SELECT 1 FROM acquisition_inputs acquisition WHERE acquisition.sha256=raw.sha256)
 OR EXISTS(SELECT 1 FROM rockdev.national_raw_holds h WHERE h.sha256=raw.sha256 AND h.released_at IS NULL AND (h.expires_at IS NULL OR h.expires_at>clock_timestamp()))`;
// Verified raw terrain and imagery are temporary inputs. Release a terrain
// object only after analysis acknowledged completion, and after all issued work
// for every source sharing its physical checksum has finished.
// Registration durably records every reacquirable source identity. From then
// on, exact admitted job dependencies and explicit holds own the physical file.
// Unselected files have no dependency; completed scans release theirs only
// after the result receipt and terminal state commit in one transaction.
const finishedInputs=`${acquisitionInputs}, finished_inputs AS MATERIALIZED(
  SELECT DISTINCT a->>'sha256' sha256 FROM rockdev.discovery_sources s
    CROSS JOIN LATERAL jsonb_array_elements(s.manifest->'assets') a
    WHERE EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions acquisition
      WHERE acquisition.manifest_sha256=s.manifest_sha256))`;
const disposableInput=`raw.sha256 IN (SELECT sha256 FROM finished_inputs)`;
export class NationalRawAssetsService {
  constructor(private readonly pool:DatabasePool,private readonly agentImageDigest?:string) {}
  private async tx<T>(fn:(c:PoolClient)=>Promise<T>) {const c=await this.pool.connect();try{await c.query('BEGIN');const v=await fn(c);await c.query('COMMIT');return v;}
    catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
  private async event(c:PoolClient,sha:string,id:string,event:string,evidence:unknown) {
    await c.query(`INSERT INTO rockdev.national_raw_events(id,sha256,operation_id,event,evidence,evidence_sha256) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(operation_id,event) DO NOTHING`,
      [randomUUID(),sha,id,event,JSON.stringify(evidence),discoveryDigest(evidence)]);
    const retained=(await c.query<{sha256:string;evidence_sha256:string}>(
      'SELECT sha256,evidence_sha256 FROM rockdev.national_raw_events WHERE operation_id=$1 AND event=$2',[id,event])).rows[0];
    if(retained?.sha256!==sha||retained.evidence_sha256!==discoveryDigest(evidence))
      throw new DiscoveryError('raw_event_conflict','operation already binds different retained evidence');
  }
  async register(sourceSha:string,client?:PoolClient) {
    const register=async(c:PoolClient)=>{
      const row=(await c.query<{manifest:unknown;acquisition_job_id:string}>(`SELECT s.manifest,a.acquisition_job_id FROM rockdev.discovery_sources s
        JOIN rockdev.discovery_source_acquisitions a ON a.manifest_sha256=s.manifest_sha256 WHERE s.manifest_sha256=$1`,[sourceSha])).rows[0];
      if(!row)return;
      const source=DiscoveryRasterSourceSchema.parse(row.manifest);
      for(const asset of source.assets) {
        const result=await c.query(`INSERT INTO rockdev.national_raw_cache(sha256,byte_size,acquisition_job_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,[asset.sha256,asset.byteSize,row.acquisition_job_id]);
        if(result.rowCount)await this.event(c,asset.sha256,randomUUID(),'REGISTERED',{sourceManifestSha256:sourceSha,byteSize:asset.byteSize,acquisitionJobId:row.acquisition_job_id});
      }
    };
    return client?register(client):this.tx(register);
  }
  private async requireCachedAsset(c:PoolClient,sha:string,evidence:unknown,verifyExisting=false){
    const raw=(await c.query<{present:boolean;reacquisition_id:string|null;eviction_id:string|null}>(
      'SELECT present,reacquisition_id,eviction_id FROM rockdev.national_raw_cache WHERE sha256=$1 FOR UPDATE',[sha])).rows[0];
    // A pending eviction must finish its retained acknowledgement first. removed()
    // then queues the newly pinned input, without cancelling an in-flight deletion.
    if(!raw||raw.reacquisition_id||raw.eviction_id||raw.present&&!verifyExisting)return;
    const id=randomUUID();
    await c.query(`UPDATE rockdev.national_raw_cache SET present=false,reacquisition_id=$2,retry_after='epoch',lease_until=NULL
      WHERE sha256=$1`,[sha,id]);
    await this.event(c,sha,id,'REACQUISITION_REQUESTED',evidence);
  }
  /** Validate retained download objects before giving them to the scanner.
   * The DGT worker reuses valid local bytes and downloads only missing objects. */
  async prepareRegistration(jobId:string,input:unknown,c:PoolClient){
    const work=DiscoverySourceWorkPayloadSchema.parse(input);
    const prepared=await c.query(`INSERT INTO rockdev.discovery_registration_input_preparations(job_id,work_sha256)
      SELECT id,work_sha256 FROM rockdev.discovery_jobs WHERE id=$1 AND kind='REGISTER_SOURCE'
      ON CONFLICT DO NOTHING RETURNING job_id`,[jobId]);
    if(!prepared.rowCount)return;
    for(const asset of work.receipt.objects.filter(a=>['DGT_MDT_50CM_GEOTIFF_V1','DGT_LAZ_14_V1'].includes(a.gdalProfile))){
      const inserted=await c.query(`INSERT INTO rockdev.national_raw_cache(sha256,byte_size,acquisition_job_id,present)
        VALUES($1,$2,$3,false) ON CONFLICT DO NOTHING`,[asset.sha256,asset.byteSize,work.receipt.jobId]);
      if(inserted.rowCount)await this.event(c,asset.sha256,randomUUID(),'REGISTERED',{
        registrationJobId:jobId,byteSize:asset.byteSize,acquisitionJobId:work.receipt.jobId});
      await this.requireCachedAsset(c,asset.sha256,{registrationJobId:jobId,reason:'REGISTRATION_INPUT_CHECK'},true);
    }
  }
  async prepareScan(jobId:string,hashes:string[],c:PoolClient){
    for(const sha of new Set(hashes))await this.requireCachedAsset(c,sha,{scanJobId:jobId,reason:'SELECTED_SCAN_INPUT'});
  }
  async touch(sourceSha:string,names:string[]) {
    const r=(await this.pool.query<{manifest:unknown}>('SELECT manifest FROM rockdev.discovery_sources WHERE manifest_sha256=$1',[sourceSha])).rows[0];
    if(!r)throw new DiscoveryError('source_missing','source manifest is not registered');
    const source=DiscoveryRasterSourceSchema.parse(r.manifest),assets=source.assets.filter(a=>names.includes(a.fileName)&&a.acquisitionObjectKey);
    await this.pool.query('UPDATE rockdev.national_raw_cache SET last_used_at=clock_timestamp() WHERE sha256=ANY($1::text[])',[assets.map(a=>a.sha256)]);
  }
  async missing(sourceSha:string,fileName:string) {
    await this.register(sourceSha);
    return this.tx(async c=>{
      const row=(await c.query<{manifest:unknown}>('SELECT manifest FROM rockdev.discovery_sources WHERE manifest_sha256=$1',[sourceSha])).rows[0];
      const asset=row?DiscoveryRasterSourceSchema.parse(row.manifest).assets.find(a=>a.fileName===fileName):undefined;
      if(!asset?.acquisitionObjectKey)throw new DiscoveryError('asset_pinned','this source has no verified reacquisition receipt');
      const raw=(await c.query<{reacquisition_id:string|null;eviction_id:string|null}>('SELECT reacquisition_id,eviction_id FROM rockdev.national_raw_cache WHERE sha256=$1 FOR UPDATE',[asset.sha256])).rows[0];
      if(!raw)throw new DiscoveryError('asset_pinned','this source has no verified reacquisition receipt');
      if(raw.eviction_id) {
        // A lost eviction acknowledgement is recoverable: the worker has observed ENOENT.
        await this.event(c,asset.sha256,raw.eviction_id,'REMOVED',{operationId:raw.eviction_id,sha256:asset.sha256,byteSize:asset.byteSize,objectKey:asset.acquisitionObjectKey});
      }
      const id=raw.reacquisition_id??randomUUID();
      await c.query(`UPDATE rockdev.national_raw_cache SET present=false,eviction_id=NULL,reacquisition_id=$2,
        retry_after=CASE WHEN reacquisition_id IS NULL THEN 'epoch' ELSE retry_after END WHERE sha256=$1`,[asset.sha256,id]);
      if(!raw.reacquisition_id)await this.event(c,asset.sha256,id,'REACQUISITION_REQUESTED',{sourceManifestSha256:sourceSha,fileName});
      return {queued:true};
    });
  }
  async pending() {return (await this.pool.query<{pending:boolean}>(`${finishedInputs} SELECT EXISTS(SELECT 1 FROM rockdev.national_raw_cache raw WHERE
    (EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND NOT paused) AND reacquisition_id IS NOT NULL AND retry_after<=clock_timestamp() AND (lease_until IS NULL OR lease_until<clock_timestamp())) OR eviction_id IS NOT NULL
    OR (raw.present AND raw.reacquisition_id IS NULL AND ${disposableInput} AND NOT (${pinned}))) pending`)).rows[0]!.pending;}
  async evict(recoverOnly=false) {
    return this.tx(async c=>{
      const rows=await c.query<{sha256:string;byte_size:string;eviction_id:string|null}>(`${finishedInputs} SELECT raw.sha256,raw.byte_size,raw.eviction_id FROM rockdev.national_raw_cache raw
        WHERE raw.present AND raw.reacquisition_id IS NULL AND NOT (${pinned}) AND (NOT $1::boolean OR raw.eviction_id IS NOT NULL OR ${disposableInput})
        ORDER BY (raw.eviction_id IS NULL),raw.last_used_at,raw.sha256 FOR UPDATE OF raw SKIP LOCKED LIMIT 16`,[recoverOnly]);
      const output=[];
      for(const row of rows.rows) {
        // The row lock may have waited for hold/job admission. Re-read pins in
        // a fresh READ COMMITTED snapshot before authorizing physical deletion.
        if((await c.query(`${acquisitionInputs} SELECT 1 FROM rockdev.national_raw_cache raw
          WHERE raw.sha256=$1 AND (${pinned})`,[row.sha256])).rowCount)continue;
        const id=row.eviction_id??randomUUID(),item=NationalRawEvictionSchema.parse({operationId:id,sha256:row.sha256,byteSize:Number(row.byte_size),objectKey:`sha256/${row.sha256.slice(0,2)}/${row.sha256}`});
        await c.query('UPDATE rockdev.national_raw_cache SET eviction_id=$2 WHERE sha256=$1',[row.sha256,id]);
        await this.event(c,row.sha256,id,'EVICTION_AUTHORIZED',item);output.push(item);
      }
      return {objects:output};
    });
  }
  async removed(input:unknown) {
    const item=NationalRawEvictionSchema.parse(input);
    await this.tx(async c=>{
      const r=await c.query('UPDATE rockdev.national_raw_cache SET present=false,eviction_id=NULL WHERE sha256=$1 AND eviction_id=$2 AND byte_size=$3',[item.sha256,item.operationId,item.byteSize]);
      const prior=await c.query("SELECT id FROM rockdev.national_raw_events WHERE operation_id=$1 AND event='REMOVED'",[item.operationId]);
      if(!r.rowCount&&!prior.rowCount)throw new DiscoveryError('retention_conflict','raw removal differs from its authorization');
      await this.event(c,item.sha256,item.operationId,'REMOVED',item);
      if((await c.query(`${acquisitionInputs} SELECT 1 FROM rockdev.national_raw_cache raw WHERE raw.sha256=$1 AND (${pinned})`,[item.sha256])).rowCount)
        await this.requireCachedAsset(c,item.sha256,{reason:'INPUT_REQUIRED_AFTER_EVICTION'});
    });return {recorded:true};
  }
  async claim() {
    return this.tx(async c=>{
      const row=(await c.query<{sha256:string;byte_size:string;acquisition_job_id:string;reacquisition_id:string}>(`SELECT * FROM rockdev.national_raw_cache
        WHERE EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND NOT paused) AND reacquisition_id IS NOT NULL AND retry_after<=clock_timestamp() AND (lease_until IS NULL OR lease_until<clock_timestamp())
        ORDER BY EXISTS(SELECT 1 FROM rockdev.discovery_jobs j WHERE j.state IN ('QUEUED','RUNNING')
          AND rockdev.discovery_manual_job(j) AND
          (j.payload->'receipt'->'objects' @> jsonb_build_array(jsonb_build_object('sha256',national_raw_cache.sha256)) OR
           j.payload->'terrain'->'source'->'assets' @> jsonb_build_array(jsonb_build_object('sha256',national_raw_cache.sha256)))) DESC,
          retry_after,last_used_at FOR UPDATE SKIP LOCKED LIMIT 1`)).rows[0];
      if(!row)return;
      const inventory=(await c.query<{ordinal:number;collection_id:string;item_id:string;asset_key:string;stable_metadata_sha256:string;footprint:unknown;policy_id:string}>(`
        SELECT i.ordinal,i.collection_id,i.item_id,i.asset_key,i.stable_metadata_sha256,ST_AsGeoJSON(i.footprint,17)::jsonb footprint,collection.matched_policy_id policy_id
        FROM rockdev.dgt_acquisition_jobs job JOIN rockdev.dgt_acquisition_previews preview ON preview.id=job.preview_id
        JOIN rockdev.dgt_acquisition_inventory i ON i.preview_id=preview.id
        JOIN rockdev.dgt_acquisition_item_validation_evidence v ON v.job_id=job.id AND v.item_ordinal=i.ordinal
        JOIN rockdev.dgt_collection_snapshots collection ON collection.catalog_snapshot_id=preview.catalog_snapshot_id AND collection.provider_collection_id=i.collection_id
        WHERE job.id=$1 AND v.content_sha256=$2 ORDER BY i.ordinal LIMIT 1`,[row.acquisition_job_id,row.sha256])).rows[0];
      if(!inventory)throw new DiscoveryError('raw_source_missing','original DGT inventory is unavailable');
      const policy=await dgtPolicyForImage(this.pool,inventory.policy_id,this.agentImageDigest,c);
      if(!policy)throw new DiscoveryError('raw_policy_missing','the frozen source policy needs explicit review for the current reader');
      await c.query("UPDATE rockdev.national_raw_cache SET lease_until=clock_timestamp()+interval '30 minutes' WHERE sha256=$1",[row.sha256]);
      return NationalRawReacquisitionSchema.parse({operationId:row.reacquisition_id,sha256:row.sha256,byteSize:Number(row.byte_size),
        objectKey:`sha256/${row.sha256.slice(0,2)}/${row.sha256}`,acquisitionJobId:row.acquisition_job_id,policy,
        inventory:{ordinal:inventory.ordinal,collectionId:inventory.collection_id,itemId:inventory.item_id,assetKey:inventory.asset_key,
          stableMetadataSha256:inventory.stable_metadata_sha256,footprint:inventory.footprint,estimatedBytes:Number(row.byte_size)}});
    });
  }
  async reacquired(input:unknown) {
    const item=NationalRawEvictionSchema.parse(input);
    await this.tx(async c=>{
      const r=await c.query(`UPDATE rockdev.national_raw_cache SET present=true,reacquisition_id=NULL,lease_until=NULL,last_used_at=clock_timestamp()
        WHERE sha256=$1 AND reacquisition_id=$2 AND byte_size=$3`,[item.sha256,item.operationId,item.byteSize]);
      const prior=await c.query("SELECT id FROM rockdev.national_raw_events WHERE operation_id=$1 AND event='REACQUIRED'",[item.operationId]);
      if(!r.rowCount&&!prior.rowCount)throw new DiscoveryError('raw_receipt_conflict','reacquisition differs from its requested source bytes');
      await this.event(c,item.sha256,item.operationId,'REACQUIRED',item);
    });return {recorded:true};
  }
  async failed(input:unknown) {
    const b=z.object({sha256:z.string().regex(/^[a-f0-9]{64}$/u),operationId:z.string().uuid()}).strict().parse(input);
    await this.pool.query("UPDATE rockdev.national_raw_cache SET lease_until=NULL,retry_after=clock_timestamp()+interval '15 minutes' WHERE sha256=$1 AND reacquisition_id=$2",[b.sha256,b.operationId]);
    return {recorded:true};
  }
}
