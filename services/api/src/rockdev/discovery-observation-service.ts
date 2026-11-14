import {linkedPhysicalPlace,correctedPhysicalStage} from "./physical-place-stage.js";
import { randomUUID } from "node:crypto";
import {
  DiscoveryObjectCreateSchema, DiscoveryObservationRequestSchema, type GeologicalAssessment,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import { verifiedObservationGeology } from "./discovery-observation-geology.js";
import { DiscoveryLearningService } from "./discovery-learning-service.js";
import { discoveryFieldTimeViolation } from "./discovery-evidence-service.js";
import { discoveryArtificialExclusions, discoveryGeology } from "./discovery-geology-service.js";
import { discoveryDigest, discoveryFail, discoveryTransaction, discoveryUuid } from "./discovery-support.js";
import { refreshDiscoveryContexts } from "./discovery-context-service.js";

async function verifyFootprint(client:PoolClient,location:unknown,footprint:unknown) {
  if(!footprint)return;
  const row=(await client.query<{valid:boolean}>(`SELECT CASE WHEN ST_IsValid(g) AND NOT ST_IsEmpty(g)
    THEN ST_Covers(g,ST_GeomFromGeoJSON($2)) AND ST_Area(g::geography)>0 AND ST_Area(g::geography)<=100000
    ELSE false END valid FROM (SELECT ST_GeomFromGeoJSON($1) g) q`,[JSON.stringify(footprint),JSON.stringify(location)])).rows[0];
  if(!row?.valid)discoveryFail("observation_footprint","footprint must be valid, bounded and cover the observed object location");
}

export class DiscoveryObservationService {
  constructor(private readonly pool:DatabasePool,private readonly learning:DiscoveryLearningService,
    private readonly correctPlace?:(actor:string,client:PoolClient,objectId:string,presence:"PRESENT"|"ABSENT"|"UNCERTAIN",mutationId:string,kind:string)=>Promise<void>) {}
  async createObject(actor:string,raw:unknown,client?:PoolClient) {
    const request=DiscoveryObjectCreateSchema.parse(raw),id=discoveryUuid(`discovery-object:${actor}:${request.requestId}`);
    return discoveryTransaction(this.pool,async c=>{
      await verifyFootprint(c,request.location,request.footprint);
      if(request.boulderId) {
        const link=(await c.query<{object_id:string}>(`SELECT object_id FROM rockdev.discovery_reviewed_objects WHERE place_id=$1 AND place_kind='BOULDER'
          UNION ALL SELECT object_id FROM rockdev.discovery_boulder_links WHERE boulder_id=$1
          UNION ALL SELECT id FROM rockdev.discovery_objects WHERE boulder_id=$1 LIMIT 1`,[request.boulderId])).rows[0];
        if(link)return {objectId:link.object_id,replayed:true};
        const boulder=await c.query(`SELECT 1 FROM rockdev.boulders WHERE id=$1 AND place_epoch=2 AND tombstoned_at IS NULL
          AND ST_DWithin(location::geography,ST_GeomFromGeoJSON($2)::geography,50)`,[request.boulderId,JSON.stringify(request.location)]);
        if(!boulder.rowCount)discoveryFail("boulder_binding","human boulder record is unavailable or does not match this location");
      }
      const exists=(await c.query<{same:boolean}>(`SELECT rockdev.current_physical_kind(initial_kind)=$2 AND ST_Equals(location,ST_GeomFromGeoJSON($3)) AND boulder_id IS NOT DISTINCT FROM $4::uuid same
        FROM rockdev.discovery_objects WHERE id=$1`,[id,request.kind,JSON.stringify(request.location),request.boulderId??null])).rows[0];
      if(exists){if(!exists.same)discoveryFail("object_conflict","request ID already created a different object");return {objectId:id,replayed:true};}
      await c.query(`INSERT INTO rockdev.discovery_objects(id,boulder_id,initial_kind,location,footprint)
        SELECT $1,$2,$3,p,coalesce(ST_GeomFromGeoJSON($5),ST_Buffer(p::geography,2)::geometry)
        FROM (SELECT ST_GeomFromGeoJSON($4) p) q`,[id,request.boulderId??null,request.kind,JSON.stringify(request.location),request.footprint?JSON.stringify(request.footprint):null]);
      await c.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.discovery.object.created','rockdev.discovery',$2,$3)`,[actor,id,JSON.stringify({requestId:request.requestId,requestSha256:discoveryDigest(request)})]);
      return {objectId:id,replayed:false};
    },client);
  }
  async observe(actor:string,raw:unknown,client?:PoolClient) {
    const request=DiscoveryObservationRequestSchema.parse(raw),sha=discoveryDigest({actor,request});
    if(request.kind==="CLIFF_TO_APRON")discoveryFail("search_area_observation","Rockfall predictions identify search locations, not physical objects");
    if(!request.objectId)discoveryFail("object_required","create or select the physical object before recording its observation");
    return discoveryTransaction(this.pool,async c=>{
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`discovery-observation:${request.objectId}`]);
      const physical=(await c.query<{initial_kind:string}>("SELECT initial_kind FROM rockdev.discovery_objects WHERE id=$1",[request.objectId])).rows[0];
      if(physical?.initial_kind==='CLIFF_TO_APRON')discoveryFail("search_area_observation","Rockfall predictions cannot be labelled as individual boulders");
      const replay=(await c.query<{request_sha256:string;revision:number;object_id:string}>("SELECT request_sha256,revision,object_id FROM rockdev.discovery_observations WHERE id=$1",[request.requestId])).rows[0];
      if(replay) {if(replay.request_sha256!==sha)discoveryFail("observation_conflict","request ID is bound to a different immutable observation");return {objectId:replay.object_id,observationId:request.requestId,revision:replay.revision,replayed:true};}
      const object=(await c.query<{location:unknown;footprint:unknown;revision:number;distance:number}>(`SELECT ST_AsGeoJSON(coalesce(b.location,p.location))::jsonb location,
        ST_AsGeoJSON(coalesce(ST_Buffer(b.location::geography,2)::geometry,p.footprint))::jsonb footprint,coalesce((SELECT max(revision) FROM rockdev.discovery_observations WHERE object_id=p.id),0)::int revision,
        ST_Distance(coalesce(b.location,p.location)::geography,ST_GeomFromGeoJSON($2)::geography) distance FROM rockdev.discovery_objects p
        LEFT JOIN rockdev.discovery_boulder_links link ON link.object_id=p.id
        LEFT JOIN rockdev.discovery_reviewed_objects review ON review.object_id=p.id AND review.place_kind='BOULDER'
        LEFT JOIN rockdev.boulders b ON b.id=coalesce(p.boulder_id,link.boulder_id,review.place_id) AND b.tombstoned_at IS NULL WHERE p.id=$1`,
        [request.objectId,JSON.stringify(request.location)])).rows[0];
      if(!object)discoveryFail("object_missing","discovery object is unavailable");
      if(object.revision!==request.expectedRevision)discoveryFail("observation_revision","the object was reviewed; reload its current observation");
      if(object.distance>50)discoveryFail("observation_location","observation is more than50m from the selected physical object");
      await verifyFootprint(c,request.location,request.footprint);
      if(request.method==="FIELD") {
        const evidence=(await c.query<{captured_at:Date;distance:number}>(`SELECT e.captured_at,
          ST_Distance(ST_GeomFromGeoJSON($4)::geography,ST_GeomFromGeoJSON($5)::geography) distance
          FROM rockdev.detector_evidence_photos e WHERE id=$1 AND discovery_object_id=$2 AND uploader_user_id=$3`,
          [request.evidenceId,request.objectId,actor,JSON.stringify(request.location),JSON.stringify(request.gps!.location)])).rows[0];
        if(!evidence)discoveryFail("field_evidence_binding","field evidence must be verified, owned by this observer and bound to this object");
        const violation=discoveryFieldTimeViolation(new Date(),evidence.captured_at,new Date(request.gps!.observedAt));
        if(violation)discoveryFail(violation,"field observation needs a recent photo and current GPS");
        if(evidence.distance>50)discoveryFail("gps_distance","GPS observation is more than50m from the object");
        if(Math.abs(Date.parse(request.observedAt)-Date.parse(request.gps!.observedAt))>600000)discoveryFail("field_time","observation and GPS times must refer to the same visit");
      } else if(request.method!=="REVIEW") {
        const scene=await c.query(`SELECT 1 FROM rockdev.discovery_scenes WHERE id=$1 AND modality=$2
          AND ST_Covers(bounds,ST_GeomFromGeoJSON($3))`,[request.sceneId,request.method==="IMAGERY"?"VISUAL":"LIDAR",JSON.stringify(request.location)]);
        if(!scene.rowCount)discoveryFail("observation_source","remote observation must lie in its actual source scene");
      }
      if(Date.parse(request.observedAt)>Date.now()+60_000)discoveryFail("observation_future","observation timestamp cannot be in the future");
      await c.query(`INSERT INTO rockdev.discovery_observations(id,object_id,revision,actor_user_id,request_sha256,observation,presence,method,observed_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[request.requestId,request.objectId,object.revision+1,actor,sha,JSON.stringify(request),request.presence,request.method,request.observedAt]);
      if(!this.correctPlace){const linked=await linkedPhysicalPlace(c,request.objectId!);
        if(linked&&correctedPhysicalStage(linked.lifecycle,request.presence)!==linked.lifecycle)discoveryFail('place_stage_authorization_required','A linked physical correction requires stage authorization');}
      if(this.correctPlace)await this.correctPlace(actor,c,request.objectId!,request.presence,request.requestId,request.kind);
      const candidate=(await c.query<{payload:{sourceFace:unknown;base:unknown};footprint:unknown}>(`SELECT payload,ST_AsGeoJSON(footprint)::jsonb footprint
        FROM rockdev.discovery_current_evidence WHERE object_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1`,[request.objectId])).rows[0];
      const footprint=request.footprint??candidate?.footprint??object.footprint,sourceFace=candidate?.payload.sourceFace??null;
      const geology=await discoveryGeology(c,sourceFace??footprint,request.kind,await verifiedObservationGeology(c,actor,request));
      const exclusions=await discoveryArtificialExclusions(c,footprint,request.kind,sourceFace,candidate?.payload.base??null,request.location,
        {allowInferred:request.presence!=="PRESENT"});
      await c.query(`INSERT INTO rockdev.discovery_object_assessments(id,object_id,observation_id,geology,geological_gate,exclusion_reasons,excluded,score_adjustment)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[randomUUID(),request.objectId,request.requestId,JSON.stringify(geology.assessment),JSON.stringify(geology.gate),
          exclusions,exclusions.length>0,geology.rankingAdjustment]);
      await this.learning.invalidateStale(c,"Human observation corrected");
      await refreshDiscoveryContexts(c,{objectIds:[request.objectId!]});
      await c.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.discovery.observation.recorded','rockdev.discovery',$2,$3)`,[actor,request.objectId,JSON.stringify({observationId:request.requestId,revision:object.revision+1,presence:request.presence})]);
      return {objectId:request.objectId,observationId:request.requestId,revision:object.revision+1,replayed:false};
    },client);
  }
  async observations(objectId:string) {
    return {observations:(await this.pool.query(`SELECT id "observationId",revision,actor_user_id "actorUserId",observation,
      created_at "createdAt" FROM rockdev.discovery_observations WHERE object_id=$1 ORDER BY revision DESC LIMIT 100`,[objectId])).rows};
  }
}
