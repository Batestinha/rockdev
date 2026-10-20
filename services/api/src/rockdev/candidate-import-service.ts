import {randomUUID} from 'node:crypto';
import {CandidateImportSnapshotSchema,CandidatePipelineSettingsSchema,CandidatePipelineUpdateSchema,
  type CandidateImportRecord,type ImportedCandidatePipeline} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import {assessDiscoveryCandidate,matchDiscoveryObject} from './discovery-candidate-support.js';
import {discoveryFail,discoveryTransaction,discoveryUuid,type DiscoveryDatabase} from './discovery-support.js';

/** Direct records closer than this to an existing object of the same kind are the same physical lead. */
const POINT_MATCH_METRES=15;
/** A record that keeps its key but moves further than this is re-identified spatially. */
const RECORD_MOVE_METRES=50;
const MAX_DIRECT_AREA_SQUARE_METRES=100_000;
const MAX_AREA_SQUARE_METRES=2_000_000;

/**
 * Publish one immutable snapshot of an external dataset as candidates and
 * make it current. Re-publishing the same source bytes is idempotent.
 */
export async function publishCandidateImport(pool:DatabasePool,raw:unknown,actor:string|null=null,client?:PoolClient) {
  const snapshot=CandidateImportSnapshotSchema.parse(raw);
  return discoveryTransaction(pool,async c=>{
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
    const pipeline=(await c.query<{default_score:number;label:string;attribution:string|null}>(
      'SELECT default_score,label,attribution FROM rockdev.candidate_pipelines WHERE key=$1 FOR UPDATE',[snapshot.pipeline])).rows[0];
    if(!pipeline)discoveryFail('candidate_pipeline_missing','Unknown candidate pipeline');
    const existing=(await c.query<{id:string}>('SELECT id FROM rockdev.candidate_import_snapshots WHERE pipeline=$1 AND source_sha256=$2',
      [snapshot.pipeline,snapshot.sourceSha256])).rows[0];
    if(existing){await activate(c,snapshot.pipeline,existing.id);return {snapshotId:existing.id,created:false,candidates:0,newObjects:0,excluded:0};}
    const previous=(await c.query<{snapshot_id:string}>(`SELECT snapshot_id FROM rockdev.candidate_import_activations
      WHERE pipeline=$1 ORDER BY id DESC LIMIT 1`,[snapshot.pipeline])).rows[0]?.snapshot_id??null;
    const snapshotId=randomUUID();
    await c.query(`INSERT INTO rockdev.candidate_import_snapshots(id,pipeline,source_sha256,feature_count,receipt,created_by)
      VALUES($1,$2,$3,$4,$5,$6)`,[snapshotId,snapshot.pipeline,snapshot.sourceSha256,snapshot.records.length,
      JSON.stringify({contract:snapshot.contract,sourceUrl:snapshot.sourceUrl,fetchedAt:snapshot.fetchedAt}),actor]);
    let newObjects=0,excluded=0;
    for(const record of snapshot.records){
      const result=await publishRecord(c,{pipeline:snapshot.pipeline,snapshotId,previous,sourceSha256:snapshot.sourceSha256,
        defaultScore:pipeline.default_score,attribution:pipeline.attribution??pipeline.label,record});
      newObjects+=Number(result.newObject);excluded+=Number(result.excluded);
    }
    await activate(c,snapshot.pipeline,snapshotId);
    return {snapshotId,created:true,candidates:snapshot.records.length,newObjects,excluded};
  },client);
}

async function activate(c:PoolClient,pipeline:ImportedCandidatePipeline,snapshotId:string) {
  const current=(await c.query<{snapshot_id:string}>('SELECT snapshot_id FROM rockdev.candidate_import_activations WHERE pipeline=$1 ORDER BY id DESC LIMIT 1',[pipeline])).rows[0];
  if(current?.snapshot_id!==snapshotId)await c.query('INSERT INTO rockdev.candidate_import_activations(pipeline,snapshot_id) VALUES($1,$2)',[pipeline,snapshotId]);
}

async function publishRecord(c:PoolClient,input:{pipeline:ImportedCandidatePipeline;snapshotId:string;previous:string|null;sourceSha256:string;
  defaultScore:number;attribution:string;record:CandidateImportRecord}) {
  const {record}=input,kind=record.scope==='AREA'?'SCOUTING_AREA' as const:'BOULDER' as const;
  const areaType=record.scope==='AREA'?record.areaType:null,point=JSON.stringify(record.location);
  const shape=(await c.query<{footprint:string;valid:boolean}>(`WITH input AS (SELECT ST_GeomFromGeoJSON($1) p,
      CASE WHEN $2::text IS NULL THEN ST_Buffer(ST_GeomFromGeoJSON($1)::geography,$3)::geometry ELSE ST_GeomFromGeoJSON($2) END g)
    SELECT ST_AsGeoJSON(g,8) footprint,ST_IsValid(g) AND NOT ST_IsEmpty(g) AND GeometryType(g)='POLYGON' AND ST_Covers(ST_Buffer(g::geography,1)::geometry,p)
      AND ST_Area(g::geography) BETWEEN 1 AND $4 valid FROM input`,
    [point,record.footprint?JSON.stringify(record.footprint):null,record.scope==='DIRECT'?record.uncertaintyMetres:1,
      record.scope==='AREA'?MAX_AREA_SQUARE_METRES:MAX_DIRECT_AREA_SQUARE_METRES])).rows[0]!;
  if(!shape.valid)discoveryFail('candidate_import_geometry',`Record ${record.recordKey} has invalid or oversized geometry`);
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
  const {geology,exclusions}=await assessDiscoveryCandidate(c,{kind,footprint,location:record.location});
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
  return {newObject:!match,excluded:exclusions.length>0};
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
  return discoveryTransaction(pool,async c=>{
    const result=await c.query(`UPDATE rockdev.candidate_pipelines SET enabled=$3,revision=revision+1,updated_by=$4,updated_at=clock_timestamp()
      WHERE key=$1 AND revision=$2`,[request.key,request.expectedRevision,request.enabled,actor]);
    if(!result.rowCount)discoveryFail('candidate_pipeline_revision','Pipeline settings changed; reload before saving');
    await c.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
      VALUES($1,'rockdev.discovery.pipeline.configured','rockdev.discovery',$2,$3)`,[actor,randomUUID(),JSON.stringify(request)]);
    return candidatePipelineSettings(c);
  });
}
