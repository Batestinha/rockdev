import {randomUUID} from "node:crypto";
import {z} from "zod";
import {NationalRawEvictionSchema,NationalRawReacquisitionSchema,NationalDetectorSourceSchema} from "@topomare/rockdev-contracts";
import type {PoolClient} from "pg";
import type {DatabasePool} from "../database.js";
import {NationalDetectorError,nationalDigest} from "./national-detector-service.js";
import {RockdevDgtAcquisitionService} from "./dgt-acquisition-service.js";
// Include every source sharing the physical checksum. Completed evidence does not pin
// reacquirable bytes; current scan/manual leases and pending acquisition registration do.
const pinned=`EXISTS(SELECT 1 FROM rockdev.national_detector_jobs j
  JOIN rockdev.national_source_releases s USING(source_id,source_version)
  WHERE j.lease_until>clock_timestamp() AND s.manifest->'assets' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256)))
  OR EXISTS(SELECT 1 FROM rockdev.national_manual_feature_jobs j JOIN rockdev.national_detector_profiles p ON p.id=j.profile_id
    JOIN rockdev.national_source_releases s ON s.manifest_sha256=p.source_manifest_sha256
    WHERE j.lease_until>clock_timestamp() AND s.manifest->'assets' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256)))`;
export class NationalRawAssetsService {
  constructor(private readonly pool:DatabasePool) {}
  private async tx<T>(fn:(c:PoolClient)=>Promise<T>) {const c=await this.pool.connect();try{await c.query('BEGIN');const v=await fn(c);await c.query('COMMIT');return v;}
    catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
  private async event(c:PoolClient,sha:string,id:string,event:string,evidence:unknown) {
    await c.query(`INSERT INTO rockdev.national_raw_events(id,sha256,operation_id,event,evidence,evidence_sha256) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(operation_id,event) DO NOTHING`,
      [randomUUID(),sha,id,event,JSON.stringify(evidence),nationalDigest(evidence)]);
    const retained=(await c.query<{sha256:string;evidence_sha256:string}>(
      'SELECT sha256,evidence_sha256 FROM rockdev.national_raw_events WHERE operation_id=$1 AND event=$2',[id,event])).rows[0];
    if(retained?.sha256!==sha||retained.evidence_sha256!==nationalDigest(evidence))
      throw new NationalDetectorError('raw_event_conflict','operation already binds different retained evidence');
  }
  async register(sourceSha:string,client?:PoolClient) {
    const register=async(c:PoolClient)=>{
      const row=(await c.query<{manifest:unknown;acquisition_job_id:string}>(`SELECT s.manifest,a.acquisition_job_id FROM rockdev.national_source_releases s
        JOIN rockdev.national_source_acquisitions a ON a.source_manifest_sha256=s.manifest_sha256 WHERE s.manifest_sha256=$1`,[sourceSha])).rows[0];
      if(!row)return;
      const source=NationalDetectorSourceSchema.parse(row.manifest);
      for(const asset of source.assets) {
        const result=await c.query(`INSERT INTO rockdev.national_raw_cache(sha256,byte_size,acquisition_job_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,[asset.sha256,asset.byteSize,row.acquisition_job_id]);
        if(result.rowCount)await this.event(c,asset.sha256,randomUUID(),'REGISTERED',{sourceManifestSha256:sourceSha,byteSize:asset.byteSize,acquisitionJobId:row.acquisition_job_id});
      }
    };
    return client?register(client):this.tx(register);
  }
  async touch(sourceSha:string,names:string[]) {
    const r=(await this.pool.query<{manifest:unknown}>('SELECT manifest FROM rockdev.national_source_releases WHERE manifest_sha256=$1',[sourceSha])).rows[0];
    if(!r)throw new NationalDetectorError('source_missing','source manifest is not registered');
    const source=NationalDetectorSourceSchema.parse(r.manifest),assets=source.assets.filter(a=>names.includes(a.fileName)&&a.acquisitionObjectKey);
    await this.pool.query('UPDATE rockdev.national_raw_cache SET last_used_at=clock_timestamp() WHERE sha256=ANY($1::text[])',[assets.map(a=>a.sha256)]);
  }
  async missing(sourceSha:string,fileName:string) {
    await this.register(sourceSha);
    return this.tx(async c=>{
      const row=(await c.query<{manifest:unknown}>('SELECT manifest FROM rockdev.national_source_releases WHERE manifest_sha256=$1',[sourceSha])).rows[0];
      const asset=row?NationalDetectorSourceSchema.parse(row.manifest).assets.find(a=>a.fileName===fileName):undefined;
      if(!asset?.acquisitionObjectKey)throw new NationalDetectorError('asset_pinned','this source has no verified reacquisition receipt');
      const raw=(await c.query<{reacquisition_id:string|null;eviction_id:string|null}>('SELECT reacquisition_id,eviction_id FROM rockdev.national_raw_cache WHERE sha256=$1 FOR UPDATE',[asset.sha256])).rows[0];
      if(!raw)throw new NationalDetectorError('asset_pinned','this source has no verified reacquisition receipt');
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
  async pending() {return (await this.pool.query<{pending:boolean}>(`SELECT EXISTS(SELECT 1 FROM rockdev.national_raw_cache WHERE
    (EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND NOT paused) AND reacquisition_id IS NOT NULL AND retry_after<=clock_timestamp() AND (lease_until IS NULL OR lease_until<clock_timestamp())) OR eviction_id IS NOT NULL) pending`)).rows[0]!.pending;}
  async evict(recoverOnly=false) {
    return this.tx(async c=>{
      const rows=await c.query<{sha256:string;byte_size:string;eviction_id:string|null}>(`SELECT raw.sha256,raw.byte_size,raw.eviction_id FROM rockdev.national_raw_cache raw
        WHERE raw.present AND raw.reacquisition_id IS NULL AND NOT (${pinned}) AND (NOT $1::boolean OR raw.eviction_id IS NOT NULL)
        ORDER BY (raw.eviction_id IS NULL),raw.last_used_at,raw.sha256 FOR UPDATE OF raw SKIP LOCKED LIMIT 16`,[recoverOnly]);
      const output=[];
      for(const row of rows.rows) {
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
      if(!r.rowCount&&!prior.rowCount)throw new NationalDetectorError('retention_conflict','raw removal differs from its authorization');
      await this.event(c,item.sha256,item.operationId,'REMOVED',item);
    });return {recorded:true};
  }
  async claim() {
    return this.tx(async c=>{
      const row=(await c.query<{sha256:string;byte_size:string;acquisition_job_id:string;reacquisition_id:string}>(`SELECT * FROM rockdev.national_raw_cache
        WHERE EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND NOT paused) AND reacquisition_id IS NOT NULL AND retry_after<=clock_timestamp() AND (lease_until IS NULL OR lease_until<clock_timestamp())
        ORDER BY retry_after,last_used_at FOR UPDATE SKIP LOCKED LIMIT 1`)).rows[0];
      if(!row)return;
      const inventory=(await c.query<{ordinal:number;collection_id:string;item_id:string;asset_key:string;stable_metadata_sha256:string;footprint:unknown;policy_id:string}>(`
        SELECT i.ordinal,i.collection_id,i.item_id,i.asset_key,i.stable_metadata_sha256,ST_AsGeoJSON(i.footprint)::jsonb footprint,collection.matched_policy_id policy_id
        FROM rockdev.dgt_acquisition_jobs job JOIN rockdev.dgt_acquisition_previews preview ON preview.id=job.preview_id
        JOIN rockdev.dgt_acquisition_inventory i ON i.preview_id=preview.id
        JOIN rockdev.dgt_acquisition_item_validation_evidence v ON v.job_id=job.id AND v.item_ordinal=i.ordinal
        JOIN rockdev.dgt_collection_snapshots collection ON collection.catalog_snapshot_id=preview.catalog_snapshot_id AND collection.provider_collection_id=i.collection_id
        WHERE job.id=$1 AND v.content_sha256=$2 ORDER BY i.ordinal LIMIT 1`,[row.acquisition_job_id,row.sha256])).rows[0];
      if(!inventory)throw new NationalDetectorError('raw_source_missing','original DGT inventory is unavailable');
      const policy=await new RockdevDgtAcquisitionService(this.pool).retainedPolicy(inventory.policy_id,c);
      if(!policy)throw new NationalDetectorError('raw_policy_missing','the frozen source policy needs explicit review for the current reader');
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
      if(!r.rowCount&&!prior.rowCount)throw new NationalDetectorError('raw_receipt_conflict','reacquisition differs from its requested source bytes');
      await this.event(c,item.sha256,item.operationId,'REACQUIRED',item);
    });return {recorded:true};
  }
  async failed(input:unknown) {
    const b=z.object({sha256:z.string().regex(/^[a-f0-9]{64}$/u),operationId:z.string().uuid()}).strict().parse(input);
    await this.pool.query("UPDATE rockdev.national_raw_cache SET lease_until=NULL,retry_after=clock_timestamp()+interval '15 minutes' WHERE sha256=$1 AND reacquisition_id=$2",[b.sha256,b.operationId]);
    return {recorded:true};
  }
}
