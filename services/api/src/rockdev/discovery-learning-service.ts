import { randomUUID } from "node:crypto";
import {
  DiscoveryLearningSceneSchema, DiscoveryModelArtifactSchema, DiscoverySceneAnnotationRequestSchema,
  DiscoverySceneRegistrationSchema, DiscoveryTrainingSnapshotSchema, DiscoveryTrainingPayloadSchema,
  DiscoveryTrainingReceiptSchema, DiscoveryEvaluationPayloadSchema, DiscoveryEvaluationReceiptSchema, DiscoveryLearningHistorySchema,
  DiscoveryLearningEvidenceV1Schema, ROCKDEV_DISCOVERY_LEARNING_EVIDENCE_V1_CONTRACT,
  isDiscoveryTrainingScene,currentDiscoveryTrainingSnapshot,currentDiscoveryAnnotations,
  RetainedDiscoveryTrainingSnapshotSchema,RetainedDiscoveryTrainingPayloadSchema,RetainedDiscoveryEvaluationPayloadSchema,
  type DiscoveryLearningScene, type DiscoveryModelArtifact, type DiscoveryTrainingSnapshot,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import { DiscoveryArtifactStore } from "./discovery-artifact-store.js";
import { evaluateDiscoveryReceipt, learningEvidenceCounts, learningSceneCounts } from "./discovery-evaluation.js";
import { discoveryDigest, discoveryFail, discoveryTransaction, discoveryUuid, type DiscoveryDatabase } from "./discovery-support.js";
import { freezeDiscoveryObjectContexts } from "./discovery-training-contexts.js";
import {discoveryFeedbackPolicy} from "./discovery-use-feedback.js";
import {pointLearningStatus,pointLearningPending,trainPointCommunity,pointLearningEvidence} from './discovery-point-learning.js';
import { discoverySceneMetricBounds } from "./discovery-scene-geometry.js";

type Modality="LIDAR"|"VISUAL";
type SceneRegistration=ReturnType<typeof DiscoverySceneRegistrationSchema.parse>;
type SceneRow={id:string;registration:SceneRegistration;annotations:unknown;revision:number|null};
function classReadiness(scenes:DiscoveryLearningScene[]) {
  return (["BOULDER"] as const).map(kind=>{
    const counts=learningSceneCounts(scenes.map(scene=>({...scene,annotations:scene.annotations.filter(a=>a.kind===kind)})));
    return {kind,...counts,ready:counts.positives>=50&&counts.negatives>=50&&counts.trainingAreas>=3};
  });
}
function changedExamples(current:DiscoveryLearningScene[],previous:DiscoveryLearningScene[]) {
  const summarize=(scenes:DiscoveryLearningScene[])=>{
    const result=new Map<string,string[]>();
    for(const scene of scenes) {
      for(const a of scene.annotations)result.set(a.objectId,[...(result.get(a.objectId)??[]),discoveryDigest({scene:scene.sceneId,annotation:a})]);
      if(scene.fullyReviewed)result.set(`background:${scene.sceneId}`,[scene.annotationSha256]);
    }
    return new Map([...result].map(([id,values])=>[id,discoveryDigest(values.sort())]));
  };
  const now=summarize(current),prior=summarize(previous);
  return [...new Set([...now.keys(),...prior.keys()])].filter(id=>now.get(id)!==prior.get(id)).length;
}
const emptyAnnotations={fullyReviewed:false,reviewedRegions:[],annotations:[]};

export class DiscoveryLearningService {
  readonly artifacts=new DiscoveryArtifactStore();
  private nextScheduleAt=0;
  constructor(private readonly pool:DatabasePool) {}
  async registerScene(raw:unknown,client?:PoolClient,skipUnavailableWindows=false) {
    const parsed=DiscoverySceneRegistrationSchema.parse(raw);
    if(parsed.scene.modality!=="LIDAR")discoveryFail("scanner_retired","Only LiDAR learning scenes can be registered");
    if(parsed.scene.annotations.length||parsed.scene.fullyReviewed||parsed.scene.reviewedRegions.length)
      discoveryFail("scene_truth_boundary","source generation cannot create human annotations");
    const run=async(c:PoolClient)=>{
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[parsed.scene.raster.key]);
      // Content-addressed bytes can be regenerated after a completed deletion.
      // Only an unfinished removal owns this key; keep its lock through byte
      // verification and registration so cleanup cannot retire a newly pinned scene.
      if((await c.query(`SELECT 1 FROM rockdev.discovery_storage_retention_events a WHERE a.scope='TEMPORARY_SCAN_ARTIFACT'
        AND a.object_key=$1 AND a.action='AUTHORIZED' AND NOT EXISTS(
          SELECT 1 FROM rockdev.discovery_storage_retention_events r WHERE r.operation_id=a.operation_id
            AND r.scope=a.scope AND r.object_key=a.object_key AND r.action='REMOVED') LIMIT 1`,[parsed.scene.raster.key])).rowCount)
        discoveryFail('scene_raster_retired','This temporary analysis raster has a removal in progress; retry after it completes');
      await this.artifacts.verify(parsed.scene.raster);
      if(parsed.preview)await this.artifacts.verify(parsed.preview);
      const source=(await c.query<{source_id:string;native_crs:string;resolution:number}>(`SELECT source_id,
        manifest->>'nativeCrs' native_crs,(manifest->>'resolutionMetres')::double precision resolution
        FROM rockdev.discovery_sources WHERE manifest_sha256=$1 AND modality=$2`,
        [parsed.scene.sourceSha256,parsed.scene.modality])).rows[0];
      if(!source||source.source_id!==parsed.scene.sourceId||source.native_crs!==parsed.nativeCrs)
        discoveryFail("scene_source_binding","scene identity or coordinate system differs from its registered analysis source");
      const metric=discoverySceneMetricBounds(parsed,source.resolution);
      const geometry=(await c.query<{binding_valid:boolean;covered:boolean}>(`WITH shape AS (SELECT ST_GeomFromGeoJSON($2) g)
        SELECT CASE WHEN ST_IsValid(g) AND NOT ST_IsEmpty(g) AND ST_NumInteriorRings(g)=0 AND ST_NPoints(g)=5
          THEN ST_HausdorffDistance(ST_Transform(g,$3::int),ST_MakeEnvelope($4,$5,$6,$7,$3::int))<=0.01 ELSE false END binding_valid,
          CASE WHEN ST_IsValid(g) AND NOT ST_IsEmpty(g) THEN ST_Covers(s.geography,g) ELSE false END covered
        FROM rockdev.discovery_sources s CROSS JOIN shape WHERE s.manifest_sha256=$1`,
        [parsed.scene.sourceSha256,JSON.stringify(parsed.bounds),Number(parsed.nativeCrs.slice(5)),...metric])).rows[0]!;
      // One centimetre accommodates numeric reprojection/GeoJSON rounding, not
      // a shifted pixel. Never repair or skip an incorrectly located window.
      if(!geometry.binding_valid)discoveryFail("scene_geometry_binding","scene boundary differs from its retained pixel transform and window");
      if(!geometry.covered&&skipUnavailableWindows)return {sceneId:parsed.scene.sceneId,skipped:true,reason:"SOURCE_COVERAGE_EDGE"};
      if(!geometry.covered)discoveryFail("scene_source_binding","scene is not covered by its registered analysis source");
      const spatialGroup=`${parsed.nativeCrs}:${Math.floor((metric[0]+metric[2])/10_000)}:${Math.floor((metric[1]+metric[3])/10_000)}`;
      const bucket=parseInt(discoveryDigest(spatialGroup).slice(0,8),16)%100;
      const partition=bucket<70?"TRAIN":bucket<85?"VALIDATION":"TEST";
      const scene=DiscoveryLearningSceneSchema.parse({...parsed.scene,spatialGroup,areaId:spatialGroup,partition,
        ...emptyAnnotations,annotationSha256:discoveryDigest(emptyAnnotations)});
      const registration={...parsed,scene},sha=discoveryDigest(registration);
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('discovery-scene-registration',0))");
      const overlap=await c.query(`SELECT 1 FROM rockdev.discovery_scenes WHERE partition<>$1
        AND ST_DWithin(bounds::geography,ST_GeomFromGeoJSON($2)::geography,100) LIMIT 1`,[partition,JSON.stringify(parsed.bounds)]);
      if(overlap.rowCount&&skipUnavailableWindows)return {sceneId:parsed.scene.sceneId,skipped:true,reason:"HELD_OUT_SEPARATION"};
      if(overlap.rowCount)discoveryFail("spatial_partition_conflict","this window overlaps the100m separation around another held-out partition");
      await c.query(`INSERT INTO rockdev.discovery_scenes(id,source_sha256,modality,spatial_group,partition,registration,registration_sha256,bounds)
        VALUES($1,$2,$3,$4,$5,$6,$7,ST_GeomFromGeoJSON($8)) ON CONFLICT DO NOTHING`,
        [scene.sceneId,scene.sourceSha256,scene.modality,spatialGroup,partition,JSON.stringify(registration),sha,JSON.stringify(parsed.bounds)]);
      if((await c.query<{registration_sha256:string}>("SELECT registration_sha256 FROM rockdev.discovery_scenes WHERE id=$1",[scene.sceneId])).rows[0]?.registration_sha256!==sha)
        discoveryFail("scene_conflict","scene ID already binds a different immutable source window");
      return {sceneId:scene.sceneId,spatialGroup,partition};
    };
    return client?run(client):discoveryTransaction(this.pool,run);
  }
  async scenes(bounds:{west:number;south:number;east:number;north:number},modality?:Modality) {
    const rows=await this.pool.query<SceneRow>(`SELECT s.id,s.registration,a.annotations,a.revision FROM rockdev.discovery_scenes s
      LEFT JOIN LATERAL(SELECT annotations,revision FROM rockdev.discovery_scene_annotations WHERE scene_id=s.id ORDER BY revision DESC LIMIT 1) a ON true
      WHERE bounds && ST_MakeEnvelope($1,$2,$3,$4,4326) AND ($5::text IS NULL OR modality=$5) ORDER BY s.id LIMIT 200`,
      [bounds.west,bounds.south,bounds.east,bounds.north,modality??null]);
    return {scenes:rows.rows.map(row=>({sceneId:row.id,modality:row.registration.scene.modality,sourceId:row.registration.scene.sourceId,
      bounds:row.registration.bounds,preview:row.registration.preview??null,partition:row.registration.scene.partition,revision:row.revision??0,
      fullyReviewed:row.annotations?(row.annotations as {fullyReviewed:boolean}).fullyReviewed:false}))};
  }
  async scene(id:string,db:DiscoveryDatabase=this.pool) {
    const row=(await db.query<SceneRow>(`SELECT s.id,s.registration,a.annotations,a.revision FROM rockdev.discovery_scenes s
      LEFT JOIN LATERAL(SELECT annotations,revision FROM rockdev.discovery_scene_annotations WHERE scene_id=s.id ORDER BY revision DESC LIMIT 1) a ON true WHERE s.id=$1`,[id])).rows[0];
    if(!row)return;
    return {...row.registration,scene:this.effectiveScene(row),revision:row.revision??0};
  }
  private effectiveScene(row:SceneRow):DiscoveryLearningScene {
    const a=currentDiscoveryAnnotations(row.annotations??emptyAnnotations);
    return DiscoveryLearningSceneSchema.parse({...row.registration.scene,...a as object,annotationSha256:discoveryDigest(a)});
  }
  async annotate(actor:string,id:string,raw:unknown,client?:PoolClient) {
    const request=DiscoverySceneAnnotationRequestSchema.parse(raw),sha=discoveryDigest({actor,id,request});
    return discoveryTransaction(this.pool,async c=>{
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`discovery-annotation:${id}`]);
      const prior=(await c.query<{request_sha256:string}>("SELECT request_sha256 FROM rockdev.discovery_scene_annotations WHERE id=$1",[request.requestId])).rows[0];
      if(prior){if(prior.request_sha256!==sha)discoveryFail("annotation_conflict","request ID already identifies a different annotation");return {recorded:true,replayed:true};}
      const row=(await c.query<{registration:SceneRegistration;revision:number}>(`SELECT s.registration,
        coalesce((SELECT max(revision) FROM rockdev.discovery_scene_annotations WHERE scene_id=s.id),0)::int revision
        FROM rockdev.discovery_scenes s WHERE s.id=$1`,[id])).rows[0];
      if(!row)discoveryFail("scene_missing","source scene is unavailable");
      if(row.revision!==request.expectedRevision)discoveryFail("annotation_revision","scene was edited; reload its current annotations");
      const annotation={fullyReviewed:request.fullyReviewed,reviewedRegions:request.reviewedRegions,annotations:request.annotations};
      DiscoveryLearningSceneSchema.parse({...row.registration.scene,...annotation,annotationSha256:discoveryDigest(annotation)});
      for(const a of request.annotations) {
        const truth=(await c.query<{valid:boolean}>(`SELECT o.id=$1 AND o.revision=$3 AND
          o.presence=CASE WHEN $4 THEN 'PRESENT' ELSE 'ABSENT' END AND rockdev.current_physical_kind(o.observation->>'kind')=$5 valid
          FROM rockdev.discovery_effective_observations o WHERE o.object_id=$2`,[a.observationId,a.objectId,a.revision,a.presence,a.kind])).rows[0];
        if(!truth?.valid)discoveryFail("annotation_truth_binding","each annotation must match the object's current human observation");
        // The object must belong to this source window and cannot migrate across held-out partitions.
        const outside=(await c.query<{outside:boolean}>(`SELECT NOT ST_Covers(s.bounds,coalesce(
          ST_GeomFromGeoJSON(o.observation->'location'),p.location)) outside FROM rockdev.discovery_scenes s
          CROSS JOIN rockdev.discovery_objects p JOIN rockdev.discovery_effective_observations o ON o.object_id=p.id
          WHERE s.id=$1 AND p.id=$2`,[id,a.objectId])).rows[0];
        if(outside?.outside)discoveryFail("annotation_location","observed object is outside this source scene");
        const [ax,bx,cx,ay,by,cy]=row.registration.transform;
        const xy=(x:number,y:number)=>{
          const column=x+row.registration.scene.window.column,line=y+row.registration.scene.window.row;
          return [ax*column+bx*line+cx,ay*column+by*line+cy];
        };
        const box={type:"Polygon",coordinates:[[xy(a.box[0],a.box[1]),xy(a.box[2],a.box[1]),
          xy(a.box[2],a.box[3]),xy(a.box[0],a.box[3]),xy(a.box[0],a.box[1])]]};
        const binding=(await c.query<{valid:boolean}>(`WITH box AS (
          SELECT ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($1),$2::int),4326) g), observed AS (
          SELECT ST_GeomFromGeoJSON(o.observation->'location') p,
            coalesce(ST_GeomFromGeoJSON(o.observation->'footprint'),p.footprint) g
          FROM rockdev.discovery_effective_observations o JOIN rockdev.discovery_objects p ON p.id=o.object_id WHERE o.object_id=$3)
          SELECT ST_DWithin(box.g::geography,observed.p::geography,3) OR
            CASE WHEN ST_Intersects(box.g,observed.g) THEN
              ST_Area(ST_Intersection(box.g,observed.g)::geography)/greatest(.01,ST_Area(ST_Union(box.g,observed.g)::geography))>=.15
            ELSE false END valid FROM box,observed`,[JSON.stringify(box),Number(row.registration.nativeCrs.slice(5)),a.objectId])).rows[0];
        if(!binding?.valid)discoveryFail("annotation_object_geometry","box does not overlap the selected physical object; correct its location or select the matching object");
        const other=await c.query(`SELECT 1 FROM rockdev.discovery_scene_annotations a JOIN rockdev.discovery_scenes s ON s.id=a.scene_id
          WHERE s.partition<>$1 AND a.annotations->'annotations' @> $2::jsonb LIMIT 1`,
          [row.registration.scene.partition,JSON.stringify([{objectId:a.objectId}])]);
        if(other.rowCount)discoveryFail("object_partition_conflict","a physical object cannot cross training and held-out partitions");
      }
      await c.query(`INSERT INTO rockdev.discovery_scene_annotations(id,scene_id,revision,request_sha256,annotations,actor_user_id)
        VALUES($1,$2,$3,$4,$5,$6)`,[request.requestId,id,row.revision+1,sha,JSON.stringify(annotation),actor]);
      await this.invalidateStale(c,"Human annotations changed");
      return {recorded:true,replayed:false,revision:row.revision+1};
    },client);
  }
  private async eligibleScenes(db:DiscoveryDatabase,modality:Modality) {
    // Bound each frozen snapshot while rotating in recent reviews across independent areas.
    // Geographic partitions are assigned once at registration and never changed by sampling.
    const rows=await db.query<SceneRow>(`WITH eligible AS (
      SELECT s.id,s.registration,a.annotations,a.revision,s.partition,s.spatial_group,a.created_at,
        row_number() OVER(PARTITION BY s.partition,s.spatial_group ORDER BY a.created_at DESC,s.id) area_position
      FROM rockdev.discovery_scenes s
      JOIN LATERAL(SELECT annotations,revision,created_at FROM rockdev.discovery_scene_annotations WHERE scene_id=s.id ORDER BY revision DESC LIMIT 1) a ON true
      WHERE modality=$1 AND s.modality='LIDAR' AND ((a.annotations->>'fullyReviewed')::boolean OR jsonb_array_length(a.annotations->'annotations')>0)
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(a.annotations->'annotations') item
        WHERE rockdev.discovery_object_is_product_quarantined((item->>'objectId')::uuid))
      AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(a.annotations->'annotations') item
        WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_effective_observations current
          WHERE current.object_id=(item->>'objectId')::uuid AND current.id=(item->>'observationId')::uuid AND current.revision=(item->>'revision')::int))
    ), ranked AS (
      SELECT *,row_number() OVER(PARTITION BY partition ORDER BY area_position,created_at DESC,spatial_group,id) partition_position FROM eligible
    ) SELECT id,registration,annotations,revision FROM ranked
      WHERE partition_position<=CASE partition WHEN 'TRAIN' THEN 1400 ELSE 300 END ORDER BY partition,partition_position`,[modality]);
    return rows.rows.map(row=>this.effectiveScene(row));
  }
  async isStale(raw:unknown,db:DiscoveryDatabase=this.pool) {
    const snapshot=RetainedDiscoveryTrainingSnapshotSchema.parse(raw);
    const sceneRows=await db.query<{id:string;annotations:unknown}>(`SELECT s.id,a.annotations FROM rockdev.discovery_scenes s
      JOIN LATERAL(SELECT annotations FROM rockdev.discovery_scene_annotations WHERE scene_id=s.id ORDER BY revision DESC LIMIT 1) a ON true
      WHERE s.id=ANY($1::text[])`,[snapshot.scenes.map(scene=>scene.sceneId)]);
    const annotations=new Map(sceneRows.rows.map(row=>[row.id,row.annotations]));
    const objectIds=[...new Set(snapshot.scenes.flatMap(scene=>scene.annotations.map(a=>a.objectId)))];
    if(objectIds.length&&(await db.query(`SELECT 1 FROM unnest($1::uuid[]) object(id)
      WHERE rockdev.discovery_object_is_product_quarantined(object.id) LIMIT 1`,[objectIds])).rowCount)return true;
    const observations=await db.query<{object_id:string;id:string;revision:number}>(`SELECT object_id,id,revision FROM rockdev.discovery_effective_observations
      WHERE object_id=ANY($1::uuid[])`,[objectIds]);
    const truth=new Map(observations.rows.map(row=>[row.object_id,row]));
    for(const scene of snapshot.scenes) {
      const current=annotations.get(scene.sceneId);
      if(!current||discoveryDigest(currentDiscoveryAnnotations(current))!==discoveryDigest(currentDiscoveryAnnotations({fullyReviewed:scene.fullyReviewed,reviewedRegions:scene.reviewedRegions,annotations:scene.annotations})))return true;
      for(const a of scene.annotations)if(truth.get(a.objectId)?.id!==a.observationId||truth.get(a.objectId)?.revision!==a.revision)return true;
    }
    return false;
  }
  async invalidateStale(c:PoolClient,reason:string) {
    const current=await c.query<{modality:Modality;model_sha256:string|null;snapshot:unknown}>(`SELECT a.modality,a.model_sha256,s.snapshot
      FROM (SELECT DISTINCT ON(modality) * FROM rockdev.discovery_model_activations ORDER BY modality,created_at DESC,id DESC) a
      JOIN rockdev.discovery_models m ON m.model_sha256=a.model_sha256 JOIN rockdev.discovery_training_snapshots s ON s.id=m.snapshot_id`);
    for(const row of current.rows)if(await this.isStale(row.snapshot,c))await c.query(`INSERT INTO rockdev.discovery_model_activations(id,modality,reason)
      VALUES($1,$2,$3)`,[randomUUID(),row.modality,`STALE_EVIDENCE: ${reason}`]);
  }
  async activeArtifacts(db:DiscoveryDatabase=this.pool):Promise<{lidar?:DiscoveryModelArtifact}> {
    const rows=await db.query<{modality:Modality;artifact:unknown}>(`SELECT a.modality,m.artifact FROM
      (SELECT DISTINCT ON(modality) * FROM rockdev.discovery_model_activations WHERE modality='LIDAR' ORDER BY modality,created_at DESC,id DESC) a
      JOIN rockdev.discovery_models m ON m.model_sha256=a.model_sha256`);
    const result:{lidar?:DiscoveryModelArtifact}={};
    for(const row of rows.rows)result.lidar=DiscoveryModelArtifactSchema.parse(row.artifact);
    return result;
  }
  async history() {
    const evaluations=await this.pool.query(`SELECT e.id,e.model_sha256 "modelSha256",m.modality,e.created_at "createdAt",
      e.gate_passed "gatePassed",e.reason_codes "reasonCodes",(e.metrics->>'sceneCount')::int "sceneCount",
      e.metrics->'current' current,e.metrics->'baseline' baseline
      FROM rockdev.discovery_evaluations e JOIN rockdev.discovery_models m USING(model_sha256)
      ORDER BY e.created_at DESC,e.id DESC LIMIT 50`);
    const activations=await this.pool.query(`SELECT id,modality,model_sha256 "modelSha256",created_at "createdAt",reason
      FROM rockdev.discovery_model_activations ORDER BY created_at DESC,id DESC LIMIT 50`);
    const point=await this.pool.query(`SELECT m.sha256,rockdev.current_physical_kind(m.kind) kind,m.created_at "createdAt",
      (m.model->>'accepted')::boolean accepted,coalesce(a.model_sha256=m.sha256 AND NOT a.invalidated,false) active,
      coalesce(a.model_sha256=m.sha256 AND a.invalidated,false) invalidated,m.model->'metrics' metrics,m.model->'reasonCodes' "reasonCodes"
      FROM rockdev.discovery_point_rank_models m LEFT JOIN rockdev.discovery_point_rank_active a ON a.kind=m.kind
      ORDER BY m.created_at DESC,m.sha256 LIMIT 50`);
    const result=DiscoveryLearningHistorySchema.parse({pointEvaluations:point.rows.map(row=>({...row,createdAt:row.createdAt.toISOString()})),evaluations:evaluations.rows.map(row=>({...row,createdAt:row.createdAt.toISOString()})),
      activations:activations.rows.map(row=>({...row,createdAt:row.createdAt.toISOString()}))});
    // Compatible readers deploy before the web/policy cutover. Old clients use
    // strict schemas and must not receive new fields during that interval.
    if(!(await this.pool.query("SELECT 1 FROM rockdev.discovery_processing_policy WHERE engine='POINT_CLOUD_V1'")).rowCount){
      const {pointEvaluations:_point,...legacy}=result;return legacy;
    }
    return result;
  }
  async status() {
    const pointCloud=Boolean((await this.pool.query("SELECT 1 FROM rockdev.discovery_processing_policy WHERE engine='POINT_CLOUD_V1'")).rowCount);
    if(pointCloud)return [await pointLearningStatus(this.pool)];
    const result=[];
    for(const modality of ["LIDAR"] as const) {
      const scenes=await this.eligibleScenes(this.pool,modality),counts=learningSceneCounts(scenes);
      const row=(await this.pool.query<{paused:boolean;last_training_at:Date|null;changed_examples:number;pending_jobs:number;active_model:string|null}>(`SELECT l.paused,
        (SELECT max(created_at) FROM rockdev.discovery_training_snapshots WHERE modality=$1) last_training_at,
        (SELECT count(*)::int FROM rockdev.discovery_scene_annotations a JOIN rockdev.discovery_scenes s ON s.id=a.scene_id
          WHERE s.modality=$1 AND a.created_at>coalesce((SELECT max(created_at) FROM rockdev.discovery_training_snapshots WHERE modality=$1),'epoch')) changed_examples,
        (SELECT count(*)::int FROM rockdev.discovery_jobs WHERE kind IN ('TRAIN','EVALUATE') AND state IN ('QUEUED','RUNNING') AND payload->'snapshot'->>'modality'=$1) pending_jobs,
        (SELECT model_sha256 FROM rockdev.discovery_model_activations WHERE modality=$1 ORDER BY created_at DESC,id DESC LIMIT 1) active_model
        FROM rockdev.discovery_learning_control l WHERE modality=$1`,[modality])).rows[0]!;
      const classes=classReadiness(scenes),ready=classes.some(item=>item.ready);
      const previous=(await this.pool.query<{snapshot:unknown}>("SELECT snapshot FROM rockdev.discovery_training_snapshots WHERE modality=$1 ORDER BY created_at DESC,id DESC LIMIT 1",[modality])).rows[0];
      const changes=changedExamples(scenes,previous?currentDiscoveryTrainingSnapshot(previous.snapshot).scenes:[]);
      result.push({modality,paused:row.paused,...counts,changedExamples:changes,ready:ready,classes,activeModel:row.active_model,
        lastTrainingAt:row.last_training_at?.toISOString()??null,pendingJobs:row.pending_jobs,
        message:row.paused?"Automatic learning is paused.":!ready?"Collecting accepted and busted objects across at least 3 training areas (50 positives and 50 negatives per kind).":
          row.pending_jobs?"Training or independent evaluation is queued.":"Ready; new usable feedback schedules training after the configured cooldown. Promotion requires independent held-out quality checks."});
    }
    return result;
  }
  async evidence() {
    const scenes=await this.eligibleScenes(this.pool,"LIDAR"),counts=learningEvidenceCounts(scenes);
    const delivery=await this.pool.query<{state:"APPLIED"|"WAITING_SOURCE"|"NEAR_CANDIDATE"|"HELD_OUT"|"UNUSABLE";count:number}>(`SELECT feedback.state,count(*)::int count
      FROM rockdev.discovery_use_feedback feedback
      WHERE feedback.state=ANY($1::text[])
        AND NOT rockdev.discovery_object_is_product_quarantined(feedback.object_id)
      GROUP BY feedback.state`,[["APPLIED","WAITING_SOURCE","NEAR_CANDIDATE","HELD_OUT","UNUSABLE"]]);
    const delivered={APPLIED:0,WAITING_SOURCE:0,NEAR_CANDIDATE:0,HELD_OUT:0,UNUSABLE:0};
    for(const row of delivery.rows)delivered[row.state]=row.count;
    const pointCloud=Boolean((await this.pool.query("SELECT 1 FROM rockdev.discovery_processing_policy WHERE engine='POINT_CLOUD_V1'")).rowCount);
    return DiscoveryLearningEvidenceV1Schema.parse({
      schemaVersion:1,contract:ROCKDEV_DISCOVERY_LEARNING_EVIDENCE_V1_CONTRACT,
      generatedAt:new Date().toISOString(),modality:"LIDAR",
      requirements:{positiveObjects:50,negativeObjects:50,trainingAreas:3},
      classes:pointCloud?await pointLearningEvidence(this.pool):(["BOULDER"] as const).map(kind=>({kind,partitions:counts[kind],
        ready:counts[kind].TRAIN.positiveObjects>=50&&counts[kind].TRAIN.negativeObjects>=50&&counts[kind].TRAIN.geographicAreas>=3})),
      delivery:delivered,
    });
  }
  async pending() {
    if((await this.pool.query("SELECT 1 FROM rockdev.discovery_processing_policy WHERE engine='POINT_CLOUD_V1'")).rowCount)return pointLearningPending(this.pool);
    // Admission is read-only; exact per-class readiness is checked again before freezing a snapshot.
    const result=await this.pool.query<{pending:boolean}>(`WITH latest AS (
      SELECT s.modality,s.spatial_group,s.id,a.annotations,a.created_at FROM rockdev.discovery_scenes s
      JOIN LATERAL(SELECT annotations,created_at FROM rockdev.discovery_scene_annotations WHERE scene_id=s.id ORDER BY revision DESC LIMIT 1) a ON true
      WHERE s.partition='TRAIN' AND s.modality='LIDAR'
        AND ((a.annotations->>'fullyReviewed')::boolean OR jsonb_array_length(a.annotations->'annotations')>0)
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(a.annotations->'annotations') item
          WHERE rockdev.discovery_object_is_product_quarantined((item->>'objectId')::uuid))
    ), readiness AS (
      SELECT modality,target.kind,count(DISTINCT spatial_group) areas,
        sum((SELECT count(*) FROM jsonb_array_elements(annotations->'annotations') item WHERE item->>'kind'=target.kind AND (item->>'presence')::boolean)) positives,
        sum((SELECT count(*) FROM jsonb_array_elements(annotations->'annotations') item WHERE item->>'kind'=target.kind AND NOT (item->>'presence')::boolean)
          +CASE WHEN (annotations->>'fullyReviewed')::boolean AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(annotations->'annotations') item WHERE item->>'kind'=target.kind AND (item->>'presence')::boolean) THEN 1 ELSE 0 END) negatives
      FROM latest CROSS JOIN (VALUES('BOULDER')) target(kind) GROUP BY modality,target.kind
    ) SELECT EXISTS(SELECT 1 FROM readiness r JOIN rockdev.discovery_learning_control control USING(modality)
      WHERE NOT control.paused AND control.scheduler_retry_after<=clock_timestamp() AND r.areas>=3 AND r.positives>=50 AND r.negatives>=50
      AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_jobs j WHERE j.kind IN ('TRAIN','EVALUATE') AND j.state IN ('QUEUED','RUNNING') AND j.payload->'snapshot'->>'modality'=r.modality)
      AND (NOT EXISTS(SELECT 1 FROM rockdev.discovery_training_snapshots snap WHERE snap.modality=r.modality)
        OR ((SELECT max(created_at) FROM rockdev.discovery_training_snapshots snap WHERE snap.modality=r.modality)<clock_timestamp()-make_interval(mins=>(SELECT (policy->>'trainingCooldownMinutes')::int FROM rockdev.discovery_feedback_policy WHERE singleton))
          AND EXISTS(SELECT 1 FROM latest changed WHERE changed.modality=r.modality AND changed.created_at>
            (SELECT max(created_at) FROM rockdev.discovery_training_snapshots snap WHERE snap.modality=r.modality))))) pending`);
    return result.rows[0]!.pending;
  }
  async schedule() {
    if(Date.now()<this.nextScheduleAt)return;this.nextScheduleAt=Date.now()+60_000;
    if((await this.pool.query("SELECT 1 FROM rockdev.discovery_processing_policy WHERE engine='POINT_CLOUD_V1'")).rowCount){
      await discoveryTransaction(this.pool,trainPointCommunity);return;
    }
    const status=await this.status(),policy=await discoveryFeedbackPolicy(this.pool);
    await this.pool.query("UPDATE rockdev.discovery_learning_control SET scheduler_retry_after=clock_timestamp()+interval '1 minute' WHERE modality='LIDAR'");
    for(const row of status)if(!row.paused&&row.ready&&!row.pendingJobs&&(!row.lastTrainingAt||
      (Date.now()-Date.parse(row.lastTrainingAt)>=policy.trainingCooldownMinutes*60_000&&row.changedExamples>=1)))await this.freeze(row.modality,null);
  }
  async freeze(modality:Modality,actor:string|null) {
    if((await this.pool.query("SELECT 1 FROM rockdev.discovery_processing_policy WHERE engine='POINT_CLOUD_V1'")).rowCount)
      discoveryFail('point_cloud_policy','Point-cloud community ranking trains automatically from ordinary place feedback; raster-model training is retired');
    if(modality!=="LIDAR")discoveryFail("scanner_retired","Image learning has been retired");
    return discoveryTransaction(this.pool,async c=>{
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`discovery-freeze:${modality}`]);
      if((await c.query("SELECT 1 FROM rockdev.discovery_jobs WHERE kind IN ('TRAIN','EVALUATE') AND state IN ('QUEUED','RUNNING') AND payload->'snapshot'->>'modality'=$1 LIMIT 1",[modality])).rowCount)
        return {queued:false,reason:"WORK_ALREADY_PENDING"};
      const scenes=await this.eligibleScenes(c,modality),counts=learningSceneCounts(scenes);
      if(counts.positives<50||counts.negatives<50||counts.trainingAreas<3)discoveryFail("learning_not_ready","training needs50 positives,50 negatives and3 training areas per modality");
      const candidateKinds=classReadiness(scenes).filter(item=>item.ready).map(item=>item.kind);
      if(!candidateKinds.length)discoveryFail("learning_class_not_ready","each model class needs its own reviewed positive and negative coverage");
      // Retain every visible object: excluding an underrepresented class must not invent background negatives.
      const objectIds=[...new Set(scenes.flatMap(scene=>scene.annotations.map(a=>a.objectId)))];
      const contextsByObject=await freezeDiscoveryObjectContexts(c,objectIds);
      const snapshot:DiscoveryTrainingSnapshot=DiscoveryTrainingSnapshotSchema.parse({schemaVersion:1,contract:"topomare.rockdev.discovery-training-snapshot.v1",
        snapshotId:randomUUID(),cutoffAt:new Date().toISOString(),modality,candidateKinds,scenes,contextsByObject});
      const snapshotSha=discoveryDigest(snapshot),base=await this.activeArtifacts(c),model=base.lidar;
      const compatibleBase=model&&model.candidateKinds.length===candidateKinds.length&&model.candidateKinds.every(kind=>candidateKinds.includes(kind as 'BOULDER'));
      const payload=DiscoveryTrainingPayloadSchema.parse({snapshot,snapshotSha256:snapshotSha,...(compatibleBase?{baseModel:model}:{}),
        configuration:{epochs:20,learningRate:.001,seed:parseInt(snapshotSha.slice(0,8),16),maxSeconds:840,maxStepsPerRun:500}});
      await c.query("INSERT INTO rockdev.discovery_training_snapshots(id,modality,snapshot_sha256,snapshot) VALUES($1,$2,$3,$4)",[snapshot.snapshotId,modality,snapshotSha,JSON.stringify(snapshot)]);
      await this.queue(c,"TRAIN",payload,80);
      return {queued:true,snapshotId:snapshot.snapshotId,sourceScenes:snapshot.scenes.length,actor};
    });
  }
  private async queue(c:PoolClient,kind:"TRAIN"|"EVALUATE",payload:unknown,priority:number) {
    const sha=discoveryDigest({kind,payload});
    await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
      VALUES($1,$2,$3,$4,$2,'MAINLAND',$5) ON CONFLICT(job_key) DO NOTHING`,[discoveryUuid(sha),sha,kind,JSON.stringify(payload),priority]);
  }
  async publish(c:PoolClient,kind:"TRAIN"|"EVALUATE",payloadInput:unknown,receiptInput:unknown,receiptId:string) {
    if((payloadInput as {snapshot:{modality:string}}).snapshot.modality!=="LIDAR")discoveryFail("scanner_retired","Image learning has been retired");
    if(kind==="TRAIN") {
      const payload=RetainedDiscoveryTrainingPayloadSchema.parse(payloadInput),receipt=DiscoveryTrainingReceiptSchema.parse(receiptInput);
      const current=currentDiscoveryTrainingSnapshot(payload.snapshot);
      const expected=current.scenes.filter(scene=>isDiscoveryTrainingScene(scene,current.candidateKinds)).map(scene=>scene.sceneId).sort();
      if(receipt.snapshotId!==payload.snapshot.snapshotId||receipt.snapshotSha256!==payload.snapshotSha256||receipt.modality!==payload.snapshot.modality||
        discoveryDigest([...receipt.trainingSceneIds].sort())!==discoveryDigest(expected)||receipt.completedEpochs>payload.configuration.epochs)
        discoveryFail("training_binding","training receipt differs from its frozen eligible scenes or configuration");
      if(await this.isStale(payload.snapshot,c))discoveryFail("stale_training_evidence","human corrections invalidate this training snapshot");
      await this.artifacts.verify(receipt.checkpoint);
      if(receipt.status==="CHECKPOINT")return;
      if(receipt.initialParameterSha256===receipt.parameterSha256||receipt.optimizerSteps<1||receipt.completedEpochs!==payload.configuration.epochs||receipt.trainingLoss===null)
        discoveryFail("training_not_performed","completed training must demonstrate parameter updates and completed epochs");
      const model=receipt.model!;
      if(model.snapshotSha256!==payload.snapshotSha256||discoveryDigest(model.candidateKinds)!==discoveryDigest(current.candidateKinds)||
        model.architecture!==("TERRAIN_FCN_V1"))discoveryFail("model_binding","model metadata differs from its training snapshot");
      await this.artifacts.verify(model);
      await c.query(`INSERT INTO rockdev.discovery_models(model_sha256,snapshot_id,modality,artifact,receipt_id) VALUES($1,$2,$3,$4,$5)`,
        [model.sha256,payload.snapshot.snapshotId,payload.snapshot.modality,JSON.stringify(model),receiptId]);
      if(payload.snapshot.scenes.some(s=>s.partition==="TEST"&&s.annotations.length>0)) {
        const active=await this.activeArtifacts(c),baseline=active.lidar;
        const evaluation=RetainedDiscoveryEvaluationPayloadSchema.parse({snapshot:payload.snapshot,snapshotSha256:payload.snapshotSha256,model,
          ...(baseline?{baselineModel:baseline}:{baselineEngine:"GEOMETRY"}),
          partition:"TEST",scoreThreshold:.35,baselineScoreThreshold:.35,iouThreshold:.5,maxSeconds:840});
        await this.queue(c,"EVALUATE",evaluation,85);
      }
      return;
    }
    const payload=RetainedDiscoveryEvaluationPayloadSchema.parse(payloadInput),receipt=DiscoveryEvaluationReceiptSchema.parse(receiptInput);
    if(receipt.snapshotSha256!==payload.snapshotSha256||receipt.modelSha256!==payload.model.sha256)discoveryFail("evaluation_binding","evaluation checkpoint has different inputs");
    if(await this.isStale(payload.snapshot,c))discoveryFail("stale_evaluation_evidence","human corrections invalidate this evaluation snapshot");
    await this.artifacts.verify(receipt.checkpoint);
    if(receipt.status==="CHECKPOINT")return;
    const evaluated=evaluateDiscoveryReceipt({...payload,snapshot:currentDiscoveryTrainingSnapshot(payload.snapshot)},receipt),evaluationId=discoveryUuid(`evaluation:${receiptId}`);
    await c.query(`INSERT INTO rockdev.discovery_evaluations(id,model_sha256,snapshot_id,receipt_id,metrics,gate_passed,reason_codes)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[evaluationId,payload.model.sha256,payload.snapshot.snapshotId,receiptId,JSON.stringify(evaluated.metrics),evaluated.gatePassed,evaluated.reasonCodes]);
    if(evaluated.gatePassed) {
      const current=await this.activeArtifacts(c),baseline=current.lidar;
      if(baseline?.sha256!==payload.baselineModel?.sha256)discoveryFail("baseline_changed","active model changed during evaluation; compare against the current incumbent");
      await c.query(`INSERT INTO rockdev.discovery_model_activations(id,modality,model_sha256,evaluation_id,reason)
        VALUES($1,$2,$3,$4,'AUTOMATIC_QUALITY_GATE_PASSED')`,[randomUUID(),payload.snapshot.modality,payload.model.sha256,evaluationId]);
    }
  }
  async control(actor:string,modality:Modality,paused:boolean) {
    if(modality!=="LIDAR")discoveryFail("scanner_retired","Image learning has been retired");
    await this.pool.query("UPDATE rockdev.discovery_learning_control SET paused=$2,updated_by=$3,updated_at=clock_timestamp() WHERE modality=$1",[modality,paused,actor]);
    return {modality,paused};
  }
  async rollback(actor:string,modality:Modality) {
    if(modality!=="LIDAR")discoveryFail("scanner_retired","Image learning has been retired");
    return discoveryTransaction(this.pool,async c=>{
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:point-community-learning',0))");
      if((await c.query("SELECT 1 FROM rockdev.discovery_processing_policy WHERE engine='POINT_CLOUD_V1'")).rowCount){
        await c.query('UPDATE rockdev.discovery_point_rank_active SET invalidated=true');
        await c.query("UPDATE rockdev.discovery_learning_control SET paused=true,updated_by=$1,updated_at=clock_timestamp() WHERE modality='LIDAR'",[actor]);
        await c.query("INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail) VALUES($1,'rockdev.discovery.point-ranking.rollback','rockdev.discovery',$2,'{}')",[actor,randomUUID()]);
        return {modality,activeModel:null,paused:true};
      }
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`discovery-activation:${modality}`]);
      const current=(await c.query<{model_sha256:string|null}>("SELECT model_sha256 FROM rockdev.discovery_model_activations WHERE modality=$1 ORDER BY created_at DESC,id DESC LIMIT 1",[modality])).rows[0];
      const prior=(await c.query<{model_sha256:string;evaluation_id:string;snapshot:unknown}>(`SELECT a.model_sha256,a.evaluation_id,s.snapshot
        FROM rockdev.discovery_model_activations a JOIN rockdev.discovery_models m ON m.model_sha256=a.model_sha256
        JOIN rockdev.discovery_training_snapshots s ON s.id=m.snapshot_id WHERE a.modality=$1 AND a.model_sha256 IS DISTINCT FROM $2
        ORDER BY a.created_at DESC,a.id DESC LIMIT 20`,[modality,current?.model_sha256??null])).rows;
      let selected:typeof prior[number]|undefined;
      for(const row of prior)if(!await this.isStale(row.snapshot,c)){selected=row;break;}
      await c.query(`INSERT INTO rockdev.discovery_model_activations(id,modality,model_sha256,evaluation_id,actor_user_id,reason)
        VALUES($1,$2,$3,$4,$5,'HUMAN_ROLLBACK')`,[randomUUID(),modality,selected?.model_sha256??null,selected?.evaluation_id??null,actor]);
      await c.query("UPDATE rockdev.discovery_learning_control SET paused=true,updated_by=$2,updated_at=clock_timestamp() WHERE modality=$1",[modality,actor]);
      return {modality,activeModel:selected?.model_sha256??null,paused:true};
    });
  }
}
