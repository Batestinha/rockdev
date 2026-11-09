import {pointDownloadPlan} from './incremental-source-service.js';
import {randomUUID} from "node:crypto";
import {z} from "zod";
import {RawScrubClaimSchema,RawScrubWorkSchema,RawScrubResultSchema,RawStorageRequestSchema,RawStorageResponseSchema,RawFileReadySchema,RawFileStatusRequestSchema,RawFileStatusSchema,NationalRawEvictionSchema,NationalRawReacquisitionSchema,DiscoveryRasterSourceSchema,DiscoverySourceWorkPayloadSchema} from "@topomare/rockdev-contracts";
import type {PoolClient} from "pg";
import type {DatabasePool} from "../database.js";
import {DiscoveryError,discoveryDigest} from "./discovery-support.js";
import {dgtPolicyForImage} from "./dgt-release-policy-service.js";
import {geodataBytesRequired,geodataStorageSettings,readVolumeSpace} from "./geodata-storage-floor.js";
// Include every source sharing the physical checksum. Completed evidence does not pin
// reacquirable bytes; unfinished acquisitions, scans and registration do. Build
// acquisition pins once, using the job/ordinal index instead of scanning all
// validation evidence separately for every cached object. A yielded job still
// owns its validated bytes even when its worker lease has expired.
// Needed acquisition inputs, set-based (2026-11-09): the pending selected cells are read once and each
// cell envelope is built once. Calling rockdev.dgt_acquisition_needed() per job and per inventory item
// rescanned every selection cell and rebuilt its envelope each time (~0.6-1 s on every admission probe
// and eviction pass). Same rows as the function: verified on live data (86 items, 3 jobs, md5 equal).
const acquisitionInputs=`WITH selected AS MATERIALIZED (
  SELECT DISTINCT b.inputs->>'acquisitionPlanId' plan_id,m.cell_x,m.cell_y FROM rockdev.scanning_selections s
  JOIN rockdev.scanning_selection_batches link ON link.selection_id=s.id AND link.active
  JOIN rockdev.scanning_manual_batches b ON b.id=link.batch_id
  JOIN rockdev.scanning_selection_cells m ON m.selection_id=s.id
  LEFT JOIN rockdev.scanning_manual_cells prepared ON prepared.request_id=b.id AND prepared.cell_x=m.cell_x AND prepared.cell_y=m.cell_y
  WHERE s.state IN('QUEUED','PAUSED') AND coalesce(prepared.state,'PENDING') IN('PENDING','BLOCKED')
    AND NOT coalesce((prepared.mask->>'fullyExcluded')::boolean,false)
),origins AS MATERIALIZED (
  SELECT a.job_id,a.plan_id,a.cell_x,a.cell_y,coalesce(p.configuration->>'engine','RASTER_V1')=policy.engine engine_matches
  FROM rockdev.dgt_acquisition_origins a JOIN rockdev.national_acquisition_plans p ON p.id=a.plan_id
  JOIN rockdev.discovery_processing_policy policy ON policy.singleton
),automatic AS MATERIALIZED (
  SELECT DISTINCT r.inputs->>'acquisitionPlanId' plan_id FROM rockdev.scanning_control c
  JOIN rockdev.scanning_plan_revisions r ON r.revision=c.revision WHERE c.execution_id IS NOT NULL AND rockdev.discovery_automatic_scanning()
),origin_cells AS MATERIALIZED (
  SELECT DISTINCT o.job_id,s.cell_x,s.cell_y FROM origins o JOIN selected s ON s.plan_id=o.plan_id::text
  WHERE o.engine_matches AND o.cell_x*8000<(s.cell_x+1)*512+256 AND (o.cell_x+1)*8000>s.cell_x*512-256
    AND o.cell_y*8000<(s.cell_y+1)*512+256 AND (o.cell_y+1)*8000>s.cell_y*512-256
),needed_jobs AS MATERIALIZED (
  SELECT job.id,job.preview_id,NOT EXISTS(SELECT 1 FROM origins o WHERE o.job_id=job.id)
      OR EXISTS(SELECT 1 FROM origins o JOIN automatic x ON x.plan_id=o.plan_id::text WHERE o.job_id=job.id AND o.engine_matches) all_items
  FROM rockdev.dgt_acquisition_jobs job
  JOIN LATERAL(SELECT state FROM rockdev.dgt_acquisition_job_events WHERE job_id=job.id
    ORDER BY occurred_at DESC,recorded_at DESC,id DESC LIMIT 1)latest ON true
  WHERE (NOT EXISTS(SELECT 1 FROM origins o WHERE o.job_id=job.id) OR EXISTS(SELECT 1 FROM origin_cells c WHERE c.job_id=job.id)
      OR EXISTS(SELECT 1 FROM origins o JOIN automatic x ON x.plan_id=o.plan_id::text WHERE o.job_id=job.id AND o.engine_matches))
    AND (latest.state IN('QUEUED','DOWNLOADING','VALIDATING','PUBLISHING','CANCEL_REQUESTED')
      OR latest.state='COMPLETED' AND EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_origins a WHERE a.job_id=job.id))
),cell_envelopes AS MATERIALIZED (
  SELECT c.job_id,ST_Transform(ST_Segmentize(ST_MakeEnvelope(c.cell_x*512-256,c.cell_y*512-256,(c.cell_x+1)*512+256,(c.cell_y+1)*512+256,3763),64),4326) g
  FROM origin_cells c JOIN needed_jobs j ON j.id=c.job_id AND NOT j.all_items
),needed_items AS MATERIALIZED(
  SELECT i.collection_id,i.item_id,i.asset_key,i.stable_metadata_sha256 FROM needed_jobs j
  JOIN rockdev.dgt_acquisition_inventory i ON i.preview_id=j.preview_id
  WHERE j.all_items OR EXISTS(SELECT 1 FROM cell_envelopes e WHERE e.job_id=j.id AND i.footprint && e.g AND ST_Intersects(i.footprint,e.g))
),acquisition_inputs AS MATERIALIZED (
  SELECT DISTINCT v.content_sha256 sha256 FROM needed_items needed
  JOIN rockdev.dgt_acquisition_inventory i USING(collection_id,item_id,asset_key,stable_metadata_sha256)
  JOIN rockdev.dgt_acquisition_jobs j ON j.preview_id=i.preview_id
  JOIN rockdev.dgt_acquisition_item_validation_evidence v ON v.job_id=j.id AND v.item_ordinal=i.ordinal)`;
const pinned=`EXISTS(SELECT 1 FROM rockdev.discovery_jobs j
  WHERE NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='SCAN' AND r.job_id=j.id) AND (j.state='RUNNING' OR (j.kind IN ('SCAN','REGISTER_SOURCE') AND j.state='QUEUED' AND rockdev.discovery_scanner_job_active(j) AND rockdev.scanning_job_has_consumer(j))) AND
    (j.payload->'terrain'->'source'->'assets' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256)) OR
     j.payload->'imagery'->'source'->'assets' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256)) OR
     j.payload->'receipt'->'objects' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256))))
 OR EXISTS(SELECT 1 FROM rockdev.discovery_jobs j WHERE j.kind='EVALUATE' AND j.state IN('QUEUED','RUNNING')
   AND j.payload->>'contract'='rockdev.scanner-shadow-evaluation.v1'
   AND j.payload#>'{scan,terrain,source,assets}' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256)))
 OR EXISTS(SELECT 1 FROM rockdev.discovery_polygon_replacement_requests r JOIN rockdev.discovery_jobs j ON j.id=r.job_id
   WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_polygon_replacements p WHERE p.job_id=r.job_id)
     AND j.payload->'terrain'->'source'->'assets' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256)))
 OR EXISTS(SELECT 1 FROM acquisition_inputs acquisition WHERE acquisition.sha256=raw.sha256)
 OR EXISTS(SELECT 1 FROM rockdev.dgt_raw_scrubs s WHERE s.sha256=raw.sha256 AND s.lease_until>clock_timestamp())
 OR EXISTS(SELECT 1 FROM rockdev.dgt_frontier_pins p WHERE p.sha256=raw.sha256 AND p.expires_at>clock_timestamp())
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
const retiredInput=`EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='ACQUISITION' AND r.job_id=raw.acquisition_job_id)`;
const independentRecovery=`NOT EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_origins origin WHERE origin.job_id=raw.acquisition_job_id)
 AND EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND NOT paused)`;
// Source registration can already own a missing file before a native point
// download plan exists. Honour that exact selected dependency as well as the
// native frontier; an unrelated historical acquisition is still ineligible.
const selectedRecovery=`EXISTS(SELECT 1 FROM rockdev.discovery_jobs j
 WHERE j.kind IN ('SCAN','REGISTER_SOURCE') AND j.state IN ('QUEUED','RUNNING')
 AND rockdev.discovery_scanner_job_active(j) AND rockdev.scanning_job_selected(j)
 AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='SCAN' AND r.job_id=j.id)
 AND (j.payload#>'{terrain,source,assets}' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256))
   OR j.payload#>'{receipt,objects}' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256))))`;
const unconfirmedBytes=`raw.present OR NOT EXISTS(SELECT 1 FROM rockdev.national_raw_events e WHERE e.sha256=raw.sha256
 AND e.event='REMOVED' AND e.recorded_at>=raw.last_used_at)`;
export class NationalRawAssetsService {
  constructor(private readonly pool:DatabasePool,private readonly agentImageDigest?:string) {}
  async claimScrub(input:unknown){
    RawScrubClaimSchema.parse(input);
    return this.tx(async c=>{
      const row=(await c.query<{sha256:string;receipt_sha256:string;record:unknown;next_chunk:number}>(`${acquisitionInputs}
        SELECT raw.sha256,v.receipt_sha256,v.record,coalesce(scrub.next_chunk,0) next_chunk
        FROM rockdev.national_raw_cache raw
        JOIN LATERAL(SELECT receipt_sha256,record,recorded_at FROM rockdev.dgt_raw_verifications
          WHERE sha256=raw.sha256 ORDER BY recorded_at DESC LIMIT 1)v ON true
        LEFT JOIN rockdev.dgt_raw_scrubs scrub ON scrub.sha256=raw.sha256
        WHERE raw.present AND raw.eviction_id IS NULL AND raw.reacquisition_id IS NULL
          AND NOT (${pinned}) AND (scrub.lease_until IS NULL OR scrub.lease_until<clock_timestamp())
          AND coalesce(scrub.next_at,v.recorded_at+interval '30 days')<=clock_timestamp()
        ORDER BY coalesce(scrub.next_at,v.recorded_at),raw.sha256 FOR UPDATE OF raw SKIP LOCKED LIMIT 1`)).rows[0];
      if(!row)return;
      const lease=randomUUID();
      await c.query(`INSERT INTO rockdev.dgt_raw_scrubs(sha256,verification_sha256,next_chunk,next_at,lease_id,lease_until)
        VALUES($1,$2,0,clock_timestamp(),$3,clock_timestamp()+interval '15 minutes')
        ON CONFLICT(sha256) DO UPDATE SET verification_sha256=$2,
          next_chunk=CASE WHEN dgt_raw_scrubs.verification_sha256=$2 THEN dgt_raw_scrubs.next_chunk ELSE 0 END,
          lease_id=$3,lease_until=clock_timestamp()+interval '15 minutes'`,[row.sha256,row.receipt_sha256,lease]);
      const cursor=(await c.query<{next_chunk:number}>('SELECT next_chunk FROM rockdev.dgt_raw_scrubs WHERE sha256=$1',[row.sha256])).rows[0]!.next_chunk;
      return RawScrubWorkSchema.parse({contract:'topomare.rockdev.raw-scrub.v1',leaseId:lease,record:row.record,nextChunk:cursor});
    });
  }
  async scrubbed(input:unknown){
    const result=RawScrubResultSchema.parse(input);
    return this.tx(async c=>{
      const row=(await c.query<{record:{chunks:string[]};next_chunk:number}>(`SELECT v.record,s.next_chunk FROM rockdev.dgt_raw_scrubs s
        JOIN rockdev.dgt_raw_verifications v ON v.receipt_sha256=s.verification_sha256
        WHERE s.sha256=$1 AND s.lease_id=$2 AND s.lease_until>clock_timestamp() FOR UPDATE OF s`,[result.sha256,result.leaseId])).rows[0];
      if(!row||result.nextChunk<row.next_chunk||result.nextChunk>Math.min(row.record.chunks.length,row.next_chunk+4)||
        result.outcome==='VERIFIED'&&result.nextChunk!==row.record.chunks.length)
        throw new DiscoveryError('scrub_binding','Scrub result differs from its bounded lease');
      await c.query(`INSERT INTO rockdev.dgt_raw_scrub_receipts(id,sha256,evidence) VALUES($1,$2,$3)`,[result.leaseId,result.sha256,JSON.stringify(result)]);
      await c.query(`UPDATE rockdev.dgt_raw_scrubs SET lease_id=NULL,lease_until=NULL,
        next_chunk=CASE WHEN $3='CHECKPOINT' THEN $4 ELSE 0 END,
        next_at=clock_timestamp()+CASE WHEN $3='CHECKPOINT' THEN interval '1 minute' ELSE interval '30 days' END,
        outcome=CASE WHEN $3='CHECKPOINT' THEN NULL ELSE $3 END WHERE sha256=$1 AND lease_id=$2`,
        [result.sha256,result.leaseId,result.outcome,result.nextChunk]);
      if(result.outcome==='CORRUPT'){
        await c.query('UPDATE rockdev.national_raw_cache SET present=false WHERE sha256=$1',[result.sha256]);
        await this.requireCachedAsset(c,result.sha256,{reason:'RAW_SCRUB_CORRUPTION',scrubLeaseId:result.leaseId});
      }
      return {recorded:true};
    });
  }
  async reserveFile(input:unknown){
    const request=RawStorageRequestSchema.parse(input);
    return this.tx(async c=>{
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:managed-geodata',0))");
      const item=(await c.query<{estimated_bytes:string;reserved:boolean}>(`SELECT i.estimated_bytes,
        EXISTS(SELECT 1 FROM rockdev.dgt_staging_reservations r WHERE r.job_id=$1 AND r.item_ordinal=$2) reserved
        FROM rockdev.dgt_acquisition_jobs j JOIN rockdev.dgt_acquisition_inventory i ON i.preview_id=j.preview_id
        WHERE j.id=$1 AND i.ordinal=$2`,[request.jobId,request.itemOrdinal])).rows[0];
      if(!item)throw new DiscoveryError('raw_inventory_missing','Storage reservations require a frozen inventory item');
      const accounted=Number((await c.query<{n:string}>('SELECT rockdev.managed_geodata_accounted_bytes() n')).rows[0]!.n);
      const incoming=item.reserved?0:Number(item.estimated_bytes);
      // An item already reserved was admitted under the floor and keeps its place; a new one must leave the
      // floor intact after itself and every reservation still being written.
      const pending=incoming?Number((await c.query<{n:string}>('SELECT coalesce(sum(byte_size),0) n FROM rockdev.dgt_staging_reservations')).rows[0]!.n):0;
      const settings=geodataStorageSettings();
      const required=geodataBytesRequired({accountedBytes:accounted,incomingBytes:incoming,pendingBytes:pending,
        space:incoming?await readVolumeSpace(settings.path):null,settings});
      if(!required)await c.query('INSERT INTO rockdev.dgt_staging_reservations(job_id,item_ordinal,byte_size) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
        [request.jobId,request.itemOrdinal,item.estimated_bytes]);
      return RawStorageResponseSchema.parse({contract:request.contract,admitted:!required,accountedBytes:accounted+(!required?incoming:0),requiredBytes:Math.min(64*1024**3,required)});
    });
  }
  async fileReady(input:unknown){
    const value=RawFileReadySchema.parse(input),record=value.record;
    return this.tx(async c=>{
      const binding=(await c.query<{content_sha256:string;byte_size:string;gdal_evidence_sha256:string;gdal_profile:string}>(`
        SELECT p.content_sha256,p.byte_size,v.gdal_evidence_sha256,v.gdal_profile
        FROM rockdev.dgt_acquisition_publication_intents p
        JOIN rockdev.dgt_acquisition_item_validation_evidence v ON v.id=p.validation_evidence_id
        WHERE p.id=$1 AND p.job_id=$2 AND p.item_ordinal=$3
        `,
        [value.publicationIntentId,value.jobId,value.itemOrdinal])).rows[0];
      if(!binding||binding.content_sha256!==record.sha256||Number(binding.byte_size)!==record.byteSize||
        binding.gdal_profile!==record.native!.profile||binding.gdal_evidence_sha256!==record.native!.metadataSha256)
        throw new DiscoveryError('raw_publication_binding','File readiness must bind the retained publication and native validation');
      const receipt={contract:'topomare.rockdev.raw-publication.v1',jobId:value.jobId,itemOrdinal:value.itemOrdinal,
        publicationIntentId:value.publicationIntentId,sha256:record.sha256,byteSize:record.byteSize,native:record.native};
      const hash=discoveryDigest(receipt);
      await c.query(`INSERT INTO rockdev.dgt_raw_publications(job_id,item_ordinal,publication_intent_id,sha256,byte_size,native,receipt_sha256)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
        [value.jobId,value.itemOrdinal,value.publicationIntentId,record.sha256,record.byteSize,JSON.stringify(record.native),hash]);
      const previous=(await c.query<{receipt_sha256:string}>(`SELECT receipt_sha256 FROM rockdev.dgt_raw_publications WHERE job_id=$1 AND item_ordinal=$2`,[value.jobId,value.itemOrdinal])).rows[0];
      if(previous?.receipt_sha256!==hash)throw new DiscoveryError('raw_publication_conflict','The published file already binds different evidence');
      const inserted=await c.query(`INSERT INTO rockdev.national_raw_cache(sha256,byte_size,acquisition_job_id,present)
        VALUES($1,$2,$3,true) ON CONFLICT DO NOTHING`,[record.sha256,record.byteSize,value.jobId]);
      if(inserted.rowCount)await this.event(c,record.sha256,randomUUID(),'REGISTERED',{publicationReceiptSha256:hash});
      // An in-flight eviction retains ownership until acknowledged. Readiness
      // does not race it by cancelling its lease or rewriting its history.
      await c.query(`UPDATE rockdev.national_raw_cache SET present=true,last_used_at=clock_timestamp()
        WHERE sha256=$1 AND eviction_id IS NULL AND reacquisition_id IS NULL`,[record.sha256]);
      await c.query(`INSERT INTO rockdev.dgt_raw_verifications(receipt_sha256,sha256,record) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,
        [discoveryDigest(record),record.sha256,JSON.stringify(record)]);
      await c.query('DELETE FROM rockdev.dgt_staging_reservations WHERE job_id=$1 AND item_ordinal=$2',[value.jobId,value.itemOrdinal]);
      return {recorded:true,receiptSha256:hash};
    });
  }
  async acquisitionStatus(input:unknown){
    const value=RawFileStatusRequestSchema.parse(input);
    const row=(await this.pool.query<{state:string;active:boolean;paused:boolean}>(`
      SELECT latest.state,rockdev.dgt_claim_live(claim.id) AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='ACQUISITION' AND r.job_id=claim.job_id) active,
        (EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused) OR
         EXISTS(SELECT 1 FROM rockdev.dgt_acquisition_origins origin,rockdev.scanning_selection_control control WHERE origin.job_id=claim.job_id AND control.paused) OR
         NOT rockdev.dgt_acquisition_needed(claim.job_id)) paused
      FROM rockdev.dgt_acquisition_claims claim
      LEFT JOIN LATERAL(SELECT max(lease_expires_at) expires FROM rockdev.dgt_acquisition_claim_heartbeats WHERE claim_id=claim.id) heartbeat ON true
      JOIN LATERAL(SELECT state FROM rockdev.dgt_acquisition_job_events WHERE job_id=claim.job_id
        ORDER BY occurred_at DESC,recorded_at DESC,id DESC LIMIT 1) latest ON true
      WHERE claim.id=$1 AND claim.job_id=$2 AND claim.worker_instance_id=$3`,[value.claimId,value.jobId,value.workerInstanceId])).rows[0];
    return RawFileStatusSchema.parse({contract:value.contract,state:row?.state==='CANCEL_REQUESTED'?'CANCEL':
      !row||!row.active||row.paused||!['QUEUED','DOWNLOADING','VALIDATING','PUBLISHING'].includes(row.state)?'YIELD':'CONTINUE'});
  }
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
  async prepareFrontier(hashes:string[],c:PoolClient){
    for(const sha of hashes){
      // A retained publication intent can predate the raw cache. Register its
      // exact immutable identity before recovery; absence is not corruption.
      const inserted=await c.query(`INSERT INTO rockdev.national_raw_cache(sha256,byte_size,acquisition_job_id,present)
        SELECT p.content_sha256,p.byte_size,p.job_id,false FROM rockdev.dgt_acquisition_publication_intents p
        JOIN rockdev.dgt_acquisition_item_validation_evidence v ON v.id=p.validation_evidence_id
          AND v.content_sha256=p.content_sha256 AND v.byte_size=p.byte_size
        WHERE p.content_sha256=$1 ORDER BY p.job_id,p.item_ordinal LIMIT 1 ON CONFLICT DO NOTHING`,[sha]);
      if(inserted.rowCount)await this.event(c,sha,randomUUID(),'REGISTERED',{reason:'FRONTIER_RETAINED_PUBLICATION'});
      await this.requireCachedAsset(c,sha,{reason:'FRONTIER_INPUT'},true);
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
  async pending() {
    const plan=await pointDownloadPlan(this.pool);
    // PostgreSQL evaluates an OR's terms in written order: test the plain columns before any per-row
    // subquery, or every cached file pays for the recovery and pin lookups (~270 ms for 1,582 rows).
    return (await this.pool.query<{pending:boolean}>(`${acquisitionInputs} SELECT EXISTS(SELECT 1 FROM rockdev.national_raw_cache raw WHERE
      (reacquisition_id IS NOT NULL AND retry_after<=clock_timestamp() AND (lease_until IS NULL OR lease_until<clock_timestamp()) AND (sha256=ANY($1::text[]) OR (${independentRecovery}) OR (${selectedRecovery})))
      OR eviction_id IS NOT NULL OR ((lease_until IS NULL OR lease_until<=clock_timestamp()) AND (${retiredInput}) AND ((${unconfirmedBytes}) OR reacquisition_id IS NOT NULL) AND NOT (${pinned}))) pending`,[plan.missing])).rows[0]!.pending;
  }
  async evict(recoverOnly=false,requiredBytes=0) {
    return this.tx(async c=>{
      const abandoned=(await c.query<{sha256:string;reacquisition_id:string}>(`${acquisitionInputs}
       SELECT raw.sha256,raw.reacquisition_id FROM rockdev.national_raw_cache raw WHERE raw.reacquisition_id IS NOT NULL
        AND (raw.lease_until IS NULL OR raw.lease_until<=clock_timestamp()) AND (${retiredInput}) AND NOT (${pinned})
       ORDER BY raw.last_used_at,raw.sha256 FOR UPDATE OF raw SKIP LOCKED LIMIT 16`)).rows;
      for(const row of abandoned){
       if((await c.query(`${acquisitionInputs} SELECT 1 FROM rockdev.national_raw_cache raw WHERE raw.sha256=$1 AND (${pinned})`,[row.sha256])).rowCount)continue;
       await this.event(c,row.sha256,row.reacquisition_id,'REACQUISITION_RETIRED',{reason:'no_current_consumer'});
       await c.query('UPDATE rockdev.national_raw_cache SET reacquisition_id=NULL,lease_until=NULL WHERE sha256=$1',[row.sha256]);
      }
      const rows=await c.query<{sha256:string;byte_size:string;eviction_id:string|null;retired:boolean}>(`${finishedInputs} SELECT raw.sha256,raw.byte_size,raw.eviction_id,(${retiredInput}) retired FROM rockdev.national_raw_cache raw
        WHERE (raw.present OR (${retiredInput}) AND (${unconfirmedBytes})) AND raw.reacquisition_id IS NULL AND NOT (${pinned}) AND (NOT $1::boolean OR raw.eviction_id IS NOT NULL OR (${retiredInput}))
        ORDER BY (raw.eviction_id IS NULL),raw.last_used_at,raw.sha256 FOR UPDATE OF raw SKIP LOCKED LIMIT 16`,[recoverOnly||requiredBytes===0]);
      const output=[];let authorizedBytes=0;
      for(const row of rows.rows) {
        if(!row.eviction_id&&!row.retired&&authorizedBytes>=requiredBytes)continue;
        // The row lock may have waited for hold/job admission. Re-read pins in
        // a fresh READ COMMITTED snapshot before authorizing physical deletion.
        if((await c.query(`${acquisitionInputs} SELECT 1 FROM rockdev.national_raw_cache raw
          WHERE raw.sha256=$1 AND (${pinned})`,[row.sha256])).rowCount)continue;
        const id=row.eviction_id??randomUUID(),item=NationalRawEvictionSchema.parse({operationId:id,sha256:row.sha256,byteSize:Number(row.byte_size),objectKey:`sha256/${row.sha256.slice(0,2)}/${row.sha256}`});
        await c.query('UPDATE rockdev.national_raw_cache SET eviction_id=$2 WHERE sha256=$1',[row.sha256,id]);
        await this.event(c,row.sha256,id,'EVICTION_AUTHORIZED',item);output.push(item);authorizedBytes+=item.byteSize;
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
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:dgt:global-network-job',0))");
      const plan=await pointDownloadPlan(c);
      const row=(await c.query<{sha256:string;byte_size:string;acquisition_job_id:string;reacquisition_id:string}>(`SELECT raw.* FROM rockdev.national_raw_cache raw
        WHERE (sha256=ANY($1::text[]) OR (${independentRecovery}) OR (${selectedRecovery})) AND EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND NOT paused) AND NOT EXISTS(SELECT 1 FROM rockdev.dgt_staging_purge_leases purge WHERE purge.job_id=raw.acquisition_job_id AND purge.expires_at>clock_timestamp()) AND reacquisition_id IS NOT NULL AND retry_after<=clock_timestamp() AND (lease_until IS NULL OR lease_until<clock_timestamp())
        ORDER BY EXISTS(SELECT 1 FROM rockdev.discovery_jobs j WHERE j.state IN ('QUEUED','RUNNING')
          AND rockdev.discovery_manual_job(j) AND
          (j.payload->'receipt'->'objects' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256)) OR
           j.payload->'terrain'->'source'->'assets' @> jsonb_build_array(jsonb_build_object('sha256',raw.sha256)))) DESC,
          retry_after,last_used_at FOR UPDATE SKIP LOCKED LIMIT 1`,[plan.missing])).rows[0];
      if(!row)return;
      const inventory=(await c.query<{ordinal:number;collection_id:string;item_id:string;asset_key:string;stable_metadata_sha256:string;footprint:unknown;policy_id:string;publication_intent_id:string|null}>(`
        SELECT i.ordinal,i.collection_id,i.item_id,i.asset_key,i.stable_metadata_sha256,ST_AsGeoJSON(i.footprint,17)::jsonb footprint,collection.matched_policy_id policy_id,publication.id publication_intent_id
        FROM rockdev.dgt_acquisition_jobs job JOIN rockdev.dgt_acquisition_previews preview ON preview.id=job.preview_id
        JOIN rockdev.dgt_acquisition_inventory i ON i.preview_id=preview.id
        JOIN rockdev.dgt_acquisition_item_validation_evidence v ON v.job_id=job.id AND v.item_ordinal=i.ordinal
        LEFT JOIN rockdev.dgt_acquisition_publication_intents publication ON publication.validation_evidence_id=v.id
        JOIN rockdev.dgt_collection_snapshots collection ON collection.catalog_snapshot_id=preview.catalog_snapshot_id AND collection.provider_collection_id=i.collection_id
        WHERE job.id=$1 AND v.content_sha256=$2 ORDER BY i.ordinal LIMIT 1`,[row.acquisition_job_id,row.sha256])).rows[0];
      if(!inventory)throw new DiscoveryError('raw_source_missing','original DGT inventory is unavailable');
      const policy=await dgtPolicyForImage(this.pool,inventory.policy_id,this.agentImageDigest,c);
      if(!policy)throw new DiscoveryError('raw_policy_missing','the frozen source policy needs explicit review for the current reader');
      await c.query("UPDATE rockdev.national_raw_cache SET lease_until=clock_timestamp()+interval '30 minutes' WHERE sha256=$1",[row.sha256]);
      return NationalRawReacquisitionSchema.parse({operationId:row.reacquisition_id,sha256:row.sha256,byteSize:Number(row.byte_size),
        objectKey:`sha256/${row.sha256.slice(0,2)}/${row.sha256}`,acquisitionJobId:row.acquisition_job_id,policy,...(inventory.publication_intent_id?{publicationIntentId:inventory.publication_intent_id}:{}),
        inventory:{ordinal:inventory.ordinal,collectionId:inventory.collection_id,itemId:inventory.item_id,assetKey:inventory.asset_key,
          stableMetadataSha256:inventory.stable_metadata_sha256,footprint:inventory.footprint,estimatedBytes:Number(row.byte_size)}});
    });
  }
  async reacquired(input:unknown) {
    if(input&&typeof input==='object'&&'contract' in input&&input.contract==='topomare.rockdev.raw-file-ready.v1')return this.fileReady(input);
    const item=NationalRawEvictionSchema.parse(input);
    await this.tx(async c=>{
      const r=await c.query(`UPDATE rockdev.national_raw_cache SET present=true,reacquisition_id=NULL,lease_until=NULL,last_used_at=clock_timestamp()
        WHERE sha256=$1 AND reacquisition_id=$2 AND byte_size=$3`,[item.sha256,item.operationId,item.byteSize]);
      const prior=await c.query("SELECT id FROM rockdev.national_raw_events WHERE operation_id=$1 AND event='REACQUIRED'",[item.operationId]);
      if(!r.rowCount&&!prior.rowCount)throw new DiscoveryError('raw_receipt_conflict','reacquisition differs from its requested source bytes');
      await this.event(c,item.sha256,item.operationId,'REACQUIRED',item);
      await c.query(`DELETE FROM rockdev.dgt_staging_reservations r USING rockdev.dgt_acquisition_item_validation_evidence v
        WHERE r.job_id=v.job_id AND r.item_ordinal=v.item_ordinal AND v.content_sha256=$1`,[item.sha256]);
    });return {recorded:true};
  }
  async failed(input:unknown) {
    const b=z.object({sha256:z.string().regex(/^[a-f0-9]{64}$/u),operationId:z.string().uuid(),reason:z.enum(["YIELD"]).optional()}).strict().parse(input);
    await this.pool.query("UPDATE rockdev.national_raw_cache SET lease_until=NULL,retry_after=clock_timestamp()+CASE WHEN $3='YIELD' THEN interval '30 seconds' ELSE interval '15 minutes' END WHERE sha256=$1 AND reacquisition_id=$2",[b.sha256,b.operationId,b.reason??null]);
    return {recorded:true};
  }
}
