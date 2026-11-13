import {randomUUID} from 'node:crypto';
import {CandidateImportRecordSchema,CandidateImportSnapshotSchema,CandidateImportSourceSchema,CandidatePipelineSettingsSchema,CandidatePipelineUpdateSchema,
  type CandidateImportRecord,type ImportedCandidatePipeline} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import {assessDiscoveryCandidate,matchDiscoveryObject} from './discovery-candidate-support.js';
import {discoveryFail,discoveryTransaction,discoveryUuid,type DiscoveryDatabase} from './discovery-support.js';
import {allowedImportCountryKeys} from './import-country-scope.js';

/** Direct records closer than this to an existing object of the same kind are the same physical lead. */
const POINT_MATCH_METRES=15;
/** A record that keeps its key but moves further than this is re-identified spatially. */
const RECORD_MOVE_METRES=50;
const MAX_DIRECT_AREA_SQUARE_METRES=100_000;
const MAX_AREA_SQUARE_METRES=2_000_000;
/** A mapped cliff stretch (at most 250 m) widened 10 m on each side: its outline for matching, exclusion and geology. */
const CLIFF_HALF_WIDTH_METRES=10;
const MAX_CLIFF_AREA_SQUARE_METRES=20_000;

/** Records written per staging transaction. Each batch commits on its own. */
const STAGING_BATCH=200;
/** Places requeued per transaction. A national footprint join must not stay open. */
const REQUEUE_BATCH=200;
const importLock=(pipeline:ImportedCandidatePipeline)=>`SELECT pg_advisory_xact_lock(hashtextextended('rockdev:candidate-import:${pipeline}',0))`;
/** Serializes requeues with each other. This is not the physical-place lock. */
const requeueLock="SELECT pg_advisory_lock(hashtextextended('rockdev:candidate-requeue',0))";
const requeueUnlock="SELECT pg_advisory_unlock(hashtextextended('rockdev:candidate-requeue',0))";

export type CandidateImportResult={snapshotId:string;created:boolean;resumed:boolean;candidates:number;newObjects:number;excluded:number;
  skipped:number;skippedRecords:string[]};

/**
 * Publish one immutable snapshot of an external dataset as candidates and make it current.
 *
 * Staging writes the snapshot in short batches under a per-pipeline lock. Staged
 * candidates stay invisible, because readers only see a pipeline's activated
 * snapshot. Activation commits one row that makes the snapshot current.
 * Covered places are then queued in short batches. None of this takes
 * rockdev:physical-place-groups, so place creation and editing are not blocked.
 * A place created during the import queues itself. An interrupted import
 * resumes from its committed batches. Re-publishing the same source bytes is
 * idempotent, and a resumed activation queues any places the first attempt missed.
 */
export async function importCandidateSnapshot(pool:DatabasePool,rawSource:unknown,records:Iterable<unknown>|AsyncIterable<unknown>,
  actor:string|null=null,options:{batchSize?:number;onProgress?:(processed:number,total:number)=>void;onQueued?:()=>void|Promise<void>;stageOnly?:boolean;signal?:AbortSignal}={}):Promise<CandidateImportResult> {
  const source=CandidateImportSourceSchema.parse(rawSource),batchSize=options.batchSize??STAGING_BATCH;
  const opened=await discoveryTransaction(pool,async c=>{
    await c.query(importLock(source.pipeline));
    const pipeline=(await c.query<{default_score:number;label:string;attribution:string|null}>(
      'SELECT default_score,label,attribution FROM rockdev.candidate_pipelines WHERE key=$1',[source.pipeline])).rows[0];
    if(!pipeline)discoveryFail('candidate_pipeline_missing','Unknown candidate pipeline');
    const existing=(await c.query<{id:string;feature_count:number;activated:boolean}>(`SELECT s.id,s.feature_count,
        EXISTS(SELECT 1 FROM rockdev.candidate_import_activations a WHERE a.snapshot_id=s.id) activated
      FROM rockdev.candidate_import_snapshots s WHERE s.pipeline=$1 AND s.source_sha256=$2`,[source.pipeline,source.sourceSha256])).rows[0];
    if(existing&&existing.feature_count!==source.recordCount)discoveryFail('candidate_import_count','The same source bytes were staged with a different record count');
    const previous=(await c.query<{snapshot_id:string}>(`SELECT snapshot_id FROM rockdev.candidate_import_activations
      WHERE pipeline=$1 AND snapshot_id<>coalesce($2::uuid,'00000000-0000-0000-0000-000000000000') ORDER BY id DESC LIMIT 1`,
      [source.pipeline,existing?.id??null])).rows[0]?.snapshot_id??null;
    if(existing)return {pipeline,previous,snapshotId:existing.id,created:false,activated:existing.activated};
    const snapshotId=randomUUID();
    await c.query(`INSERT INTO rockdev.candidate_import_snapshots(id,pipeline,source_sha256,feature_count,receipt,created_by)
      VALUES($1,$2,$3,$4,$5,$6)`,[snapshotId,source.pipeline,source.sourceSha256,source.recordCount,
      JSON.stringify({contract:source.contract,sourceUrl:source.sourceUrl,fetchedAt:source.fetchedAt}),actor]);
    return {pipeline,previous,snapshotId,created:true,activated:false};
  });
  const {snapshotId}=opened;
  let newObjects=0,skipped=0,processed=0;const skippedRecords:string[]=[],keys=new Set<string>();
  // A snapshot that was activated before is complete; making it current again needs no staging.
  if(!opened.activated){
    let batch:CandidateImportRecord[]=[];
    const flush=async()=>{
      options.signal?.throwIfAborted();
      if(!batch.length)return;
      const records=batch;batch=[];
      const allowed=await allowedImportCountryKeys(source.pipeline,new Map(records.map(r=>[r.recordKey,r.location.coordinates])));
      await discoveryTransaction(pool,async c=>{
        await c.query(importLock(source.pipeline));
        const staged=new Set((await c.query<{key:string}>(`SELECT source_record_key key FROM rockdev.discovery_candidates
          WHERE import_snapshot_id=$1 AND source_record_key=ANY($2::text[])`,[snapshotId,records.map(r=>r.recordKey)])).rows.map(r=>r.key));
        for(const record of records){
          if(allowed&&!allowed.has(record.recordKey)){skipped++;if(skippedRecords.length<20)skippedRecords.push(record.recordKey);continue;}
          if(staged.has(record.recordKey))continue;
          const result=await publishRecord(c,{pipeline:source.pipeline,snapshotId,previous:opened.previous,sourceSha256:source.sourceSha256,
            defaultScore:opened.pipeline.default_score,attribution:opened.pipeline.attribution??opened.pipeline.label,record});
          if(result.skipped){skipped++;if(skippedRecords.length<20)skippedRecords.push(record.recordKey);}
          else newObjects+=Number(result.newObject);
        }
      });
      options.onProgress?.(processed,source.recordCount);
    };
    for await(const raw of records){
      options.signal?.throwIfAborted();
      const record=CandidateImportRecordSchema.parse(raw);
      if(keys.has(record.recordKey))discoveryFail('candidate_import_duplicate',`Record key ${record.recordKey} appears twice`);
      keys.add(record.recordKey);processed++;
      if(processed>source.recordCount)discoveryFail('candidate_import_count','The source supplied more records than it declared');
      batch.push(record);if(batch.length>=batchSize)await flush();
    }
    await flush();
    if(processed!==source.recordCount)discoveryFail('candidate_import_count','The source supplied fewer records than it declared');
  }
  const result=await discoveryTransaction(pool,async c=>{
    await c.query(importLock(source.pipeline));
    const counts=(await c.query<{candidates:number;excluded:number}>(`SELECT count(*)::int candidates,count(*) FILTER(WHERE excluded)::int excluded
      FROM rockdev.discovery_candidates WHERE import_snapshot_id=$1`,[snapshotId])).rows[0]!;
    await c.query(`INSERT INTO rockdev.discovery_import_staging(snapshot_id,record_count) VALUES($1,$2) ON CONFLICT DO NOTHING`,[snapshotId,counts.candidates]);
    if(!options.stageOnly)await activateCandidateSnapshot(c,source.pipeline,snapshotId);
    return {snapshotId,created:opened.created,resumed:!opened.created&&!opened.activated,...counts,newObjects,skipped,skippedRecords};
  });
  if(!options.stageOnly)await queueCoveredPlaces(pool,snapshotId,batchSize,options.onQueued);
  return result;
}

/** Publish a snapshot held in memory. Large datasets stream through importCandidateSnapshot instead. */
export async function publishCandidateImport(pool:DatabasePool,raw:unknown,actor:string|null=null) {
  const {records,...source}=CandidateImportSnapshotSchema.parse(raw);
  return importCandidateSnapshot(pool,{...source,recordCount:records.length},records,actor);
}

export async function activateCandidateSnapshot(c:PoolClient,pipeline:ImportedCandidatePipeline,snapshotId:string) {
  const current=(await c.query<{snapshot_id:string}>('SELECT snapshot_id FROM rockdev.candidate_import_activations WHERE pipeline=$1 ORDER BY id DESC LIMIT 1',[pipeline])).rows[0];
  if(current?.snapshot_id!==snapshotId)await c.query('INSERT INTO rockdev.candidate_import_activations(pipeline,snapshot_id) VALUES($1,$2)',[pipeline,snapshotId]);
}

/**
 * Queue places a snapshot covers, a few hundred footprints at a time.
 * Each batch commits, so a national join never holds queue-row locks open.
 * The requeue lock is not the physical-place lock: place edits proceed, and
 * two imports cannot deadlock each other on the queue.
 */
export async function queueCoveredPlaces(pool:DatabasePool,snapshotId:string,batchSize:number,onQueued?:()=>void|Promise<void>) {
  const c=await pool.connect();
  let locked=false;
  try {
    await c.query(requeueLock);locked=true;
    let after='00000000-0000-0000-0000-000000000000';
    for(;;){
      await c.query('BEGIN');
      try {
        const page=await c.query<{id:string|null}>(`WITH page AS (
            SELECT id,footprint,kind FROM rockdev.discovery_candidates
            WHERE import_snapshot_id=$1 AND id>$2::uuid ORDER BY id LIMIT $3),
          queued AS (
            INSERT INTO rockdev.discovery_place_match_queue(boulder_id)
            SELECT DISTINCT b.id FROM page c JOIN rockdev.boulders b ON b.location && c.footprint AND ST_Covers(c.footprint,b.location)
            WHERE c.kind=b.feature_kind AND b.place_epoch=2 AND b.tombstoned_at IS NULL
              AND NOT rockdev.product_place_is_quarantined(NULL,b.id)
            ON CONFLICT(boulder_id) DO UPDATE SET state='QUEUED',updated_at=clock_timestamp()
            RETURNING boulder_id)
          SELECT page.id::text id FROM page
          WHERE (SELECT count(*) FROM queued)>=0
          ORDER BY page.id DESC LIMIT 1`,[snapshotId,after,batchSize]);
        await c.query('COMMIT');
        const next=page.rows[0]?.id;
        if(!next)break;
        after=next;
        if(onQueued)await onQueued();
      } catch(error) { await c.query('ROLLBACK').catch(()=>undefined); throw error; }
    }
  } finally {
    if(locked)await c.query(requeueUnlock).catch(()=>undefined);
    c.release();
  }
}

async function publishRecord(c:PoolClient,input:{pipeline:ImportedCandidatePipeline;snapshotId:string;previous:string|null;sourceSha256:string;
  defaultScore:number;attribution:string;record:CandidateImportRecord}) {
  const {record}=input,kind=record.scope==='AREA'?'SCOUTING_AREA' as const:record.scope==='CLIFF'?'POTENTIAL_CLIFF' as const:'BOULDER' as const;
  const areaType=record.scope==='AREA'?record.areaType:null;
  let point=JSON.stringify(record.location);
  // A cliff stretch's outline is its mapped line widened on both sides; its point lies on the line.
  const shape=(await c.query<{footprint:string;location:string;valid:boolean}>(`WITH input AS (SELECT ST_GeomFromGeoJSON($1) p,
      CASE WHEN $6::text IS NOT NULL THEN ST_Buffer(ST_GeomFromGeoJSON($6)::geography,$7)::geometry
        WHEN $2::text IS NULL THEN ST_Buffer(ST_GeomFromGeoJSON($1)::geography,$3)::geometry ELSE ST_GeomFromGeoJSON($2) END g)
    SELECT ST_AsGeoJSON(g,8) footprint,ST_AsGeoJSON(CASE WHEN $5 THEN ST_PointOnSurface(g) ELSE p END,8) location,
      ST_IsValid(g) AND NOT ST_IsEmpty(g) AND GeometryType(g)='POLYGON' AND ST_Covers(ST_Buffer(g::geography,1)::geometry,p)
      AND ST_Area(g::geography) BETWEEN 1 AND $4 valid FROM input`,
    [point,record.scope!=='CLIFF'&&record.footprint?JSON.stringify(record.footprint):null,record.scope==='DIRECT'?record.uncertaintyMetres:1,
      record.scope==='AREA'?MAX_AREA_SQUARE_METRES:record.scope==='CLIFF'?MAX_CLIFF_AREA_SQUARE_METRES:MAX_DIRECT_AREA_SQUARE_METRES,record.scope==='AREA',
      record.scope==='CLIFF'?JSON.stringify(record.line):null,CLIFF_HALF_WIDTH_METRES])).rows[0]!;
  // One malformed record of a national dataset is reported, not allowed to abort the rest.
  if(!shape.valid)return {skipped:true as const,newObject:false,excluded:false};
  point=shape.location;
  // A record keeps its physical identity across snapshots unless it moved.
  const kept=input.previous?(await c.query<{object_id:string}>(`SELECT c.object_id FROM rockdev.discovery_candidates c
    WHERE c.import_snapshot_id=$1 AND c.source_record_key=$2 AND ST_DWithin(c.location::geography,ST_GeomFromGeoJSON($3)::geography,$4)`,
    [input.previous,record.recordKey,point,RECORD_MOVE_METRES])).rows[0]:undefined;
  const match=kept?{id:kept.object_id}:await matchDiscoveryObject(c,{kind,areaType,footprint:shape.footprint,location:point,
    ...(record.scope==='DIRECT'?{pointMatchMetres:POINT_MATCH_METRES}:{})});
  const candidateId=discoveryUuid(`import:${input.snapshotId}:${record.recordKey}`);
  const objectId=match?.id??discoveryUuid(`object:${input.pipeline}:${record.recordKey}:${input.snapshotId}`);
  if(!match)await c.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint) VALUES($1,$2,ST_GeomFromGeoJSON($3),ST_GeomFromGeoJSON($4))`,
    [objectId,kind,point,shape.footprint]);
  const footprint=JSON.parse(shape.footprint) as unknown;
  const {geology,exclusions}=await assessDiscoveryCandidate(c,{kind,footprint,location:JSON.parse(point)});
  const score=Math.max(0,Math.min(1,input.defaultScore+record.scoreAdjustment+geology.rankingAdjustment));
  const payload={score,metrics:null,base:null,sourceFace:null,reasonCodes:[`IMPORTED:${input.pipeline}`],reviewFlags:[],
    ...(areaType?{areaType}:{}),
    origin:{pipeline:input.pipeline,label:record.label,recordUrl:record.recordUrl,attribution:input.attribution,details:record.details},
    geology:geology.assessment,geologicalGate:geology.gate,exclusionReasons:exclusions};
  await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,
      location,footprint,score,payload,excluded,pipeline,import_snapshot_id,source_record_key)
    VALUES($1,$2,NULL,$3,$4,'EXTERNAL',$5,$6,$7,ST_GeomFromGeoJSON($8),ST_GeomFromGeoJSON($9),$10,$11,$12,$5,$13,$3)`,
    [candidateId,objectId,record.recordKey,kind,input.pipeline,record.recordUrl??record.recordKey,input.sourceSha256,point,shape.footprint,
      score,JSON.stringify(payload),exclusions.length>0,input.snapshotId]);
  return {skipped:false as const,newObject:!match,excluded:exclusions.length>0};
}

export async function candidatePipelineSettings(db:DiscoveryDatabase) {
  const rows=(await db.query<{key:string;label:string;label_policy:string;default_score:number;attribution:string|null;enabled:boolean;revision:number;
    snapshot_id:string|null;source_sha256:string|null;feature_count:number|null;activated_at:Date|null}>(`SELECT p.*,s.id snapshot_id,s.source_sha256,s.feature_count,a.activated_at
    FROM rockdev.candidate_pipelines p
    LEFT JOIN LATERAL(SELECT * FROM rockdev.candidate_import_activations WHERE pipeline=p.key ORDER BY id DESC LIMIT 1) a ON true
    LEFT JOIN rockdev.candidate_import_snapshots s ON s.id=a.snapshot_id ORDER BY p.key='LIDAR_SCANNER' DESC,p.key`)).rows;
  return CandidatePipelineSettingsSchema.parse({pipelines:rows.map(r=>({key:r.key,label:r.label,labelPolicy:r.label_policy,defaultScore:r.default_score,
    attribution:r.attribution,enabled:r.enabled,revision:r.revision,
    activeSnapshot:r.snapshot_id?{id:r.snapshot_id,sourceSha256:r.source_sha256,featureCount:r.feature_count,activatedAt:r.activated_at!.toISOString()}:null}))});
}

export async function updateCandidatePipeline(pool:DatabasePool,actor:string,raw:unknown) {
  const request=CandidatePipelineUpdateSchema.parse(raw);
  // The settings row commits before the spatial requeue. Readers then see the
  // new enabled flag while places are queued in short batches, still without
  // the physical-place lock. A retried save queues any places still missed.
  const active=await discoveryTransaction(pool,async c=>{
    const result=await c.query(`UPDATE rockdev.candidate_pipelines SET enabled=$3,revision=revision+1,updated_by=$4,updated_at=clock_timestamp()
      WHERE key=$1 AND revision=$2`,[request.key,request.expectedRevision,request.enabled,actor]);
    if(!result.rowCount)discoveryFail('candidate_pipeline_revision','Pipeline settings changed; reload before saving');
    const snapshot=(await c.query<{snapshot_id:string}>('SELECT snapshot_id FROM rockdev.candidate_import_activations WHERE pipeline=$1 ORDER BY id DESC LIMIT 1',[request.key])).rows[0];
    await c.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
      VALUES($1,'rockdev.discovery.pipeline.configured','rockdev.discovery',$2,$3)`,[actor,randomUUID(),JSON.stringify(request)]);
    return snapshot?.snapshot_id??null;
  });
  if(active)await queueCoveredPlaces(pool,active,REQUEUE_BATCH);
  return candidatePipelineSettings(pool);
}
