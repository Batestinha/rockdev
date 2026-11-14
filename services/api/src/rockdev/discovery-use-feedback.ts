import {randomUUID} from 'node:crypto';
import {DiscoveryFeedbackPolicySchema,DiscoveryFeedbackSettingsSchema,DiscoveryFeedbackSettingsRequestSchema,
  type DiscoveryLearningScene} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import {discoveryFail,discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';
import {capturePointFeedback} from './discovery-point-learning.js';
import type {DiscoveryLearningService} from './discovery-learning-service.js';
import {stageLearningEvidence} from '@topomare/rockexplorer/climbing/learning';

export async function discoveryFeedbackPolicy(db:DiscoveryDatabase) {
  return DiscoveryFeedbackPolicySchema.parse((await db.query<{policy:unknown}>('SELECT policy FROM rockdev.discovery_feedback_policy WHERE singleton')).rows[0]!.policy);
}
export async function discoveryFeedbackSettings(db:DiscoveryDatabase) {
  const row=(await db.query<{revision:number;policy:unknown}>('SELECT revision,policy FROM rockdev.discovery_feedback_policy WHERE singleton')).rows[0]!;
  const counts=await db.query<{state:string;count:number}>(`SELECT state,count(*)::int count FROM rockdev.discovery_use_feedback
    WHERE NOT rockdev.discovery_object_is_product_quarantined(object_id) GROUP BY state`);
  return DiscoveryFeedbackSettingsSchema.parse({...row,feedback:Object.fromEntries(counts.rows.map(r=>[r.state,r.count]))});
}
export async function updateDiscoveryFeedbackSettings(pool:DatabasePool,actor:string,raw:unknown) {
  const request=DiscoveryFeedbackSettingsRequestSchema.parse(raw);
  return discoveryTransaction(pool,async c=>{
    const result=await c.query(`UPDATE rockdev.discovery_feedback_policy SET policy=$2,revision=revision+1,updated_by=$3,updated_at=clock_timestamp()
      WHERE singleton AND revision=$1 RETURNING revision`,[request.expectedRevision,JSON.stringify(request.policy),actor]);
    if(!result.rowCount)discoveryFail('feedback_policy_revision','Feedback settings changed; reload before saving');
    await c.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
      VALUES($1,'rockdev.discovery.feedback.configured','rockdev.discovery',$2,$3)`,[actor,randomUUID(),JSON.stringify(request)]);
    await c.query("UPDATE rockdev.discovery_use_feedback SET state='QUEUED',updated_at=clock_timestamp() WHERE state='NEAR_CANDIDATE'");
    await c.query("UPDATE rockdev.discovery_learning_control SET scheduler_retry_after=clock_timestamp()");
    return discoveryFeedbackSettings(c);
  });
}

/** Look only at bounded neighboring identities, then apply the current detector
 * policy. A radius alone cannot prove two adjacent blocks are the same object. */
export async function nearbyDirectCandidates(db:DiscoveryDatabase,location:unknown,distance:number,kind:string,except?:string) {
  return (await db.query<{object_id:string;contains:boolean;linked:boolean}>(`WITH point AS (SELECT ST_GeomFromGeoJSON($1) g), ids AS (
      SELECT DISTINCT c.object_id FROM rockdev.discovery_candidates c,point p WHERE rockdev.current_physical_kind(c.kind)=$3 AND c.object_id IS DISTINCT FROM $4::uuid
        AND (ST_DWithin(c.location::geography,p.g::geography,$2) OR ST_Covers(c.footprint,p.g)))
    SELECT c.object_id,ST_Covers(c.footprint,p.g) contains,
      EXISTS(SELECT 1 FROM rockdev.discovery_reviewed_objects WHERE object_id=c.object_id)
        OR EXISTS(SELECT 1 FROM rockdev.discovery_boulder_links WHERE object_id=c.object_id)
        OR EXISTS(SELECT 1 FROM rockdev.discovery_objects WHERE id=c.object_id AND boulder_id IS NOT NULL) linked
    FROM rockdev.discovery_candidate_base_read(ARRAY(SELECT object_id FROM ids)) c,point p
    WHERE rockdev.current_physical_kind(c.kind)=$3 AND c.object_id IS DISTINCT FROM $4::uuid AND NOT c.excluded
      AND (ST_DWithin(c.location::geography,p.g::geography,$2) OR ST_Covers(c.footprint,p.g))
    ORDER BY c.object_id LIMIT 20`,[JSON.stringify(location),distance,kind,except??null])).rows;
}

export async function pendingUseFeedback(db:DiscoveryDatabase) {
  return Boolean((await db.query("SELECT 1 FROM rockdev.discovery_use_feedback WHERE state='QUEUED' LIMIT 1")).rowCount);
}

export async function admitRockfallArea(db:DiscoveryDatabase,location:unknown,jobId:string,policy:Awaited<ReturnType<typeof discoveryFeedbackPolicy>>) {
  const result=await db.query<{admit:boolean}>(`WITH point AS (SELECT ST_GeomFromGeoJSON($1) g),ids AS (
    SELECT DISTINCT c.object_id FROM rockdev.discovery_candidates c,point p
    WHERE c.kind IN ('BOULDER','CLIFF_TO_APRON') AND ST_DWithin(c.location::geography,p.g::geography,$2)),
  nearby AS (SELECT c.kind,c.location,c.excluded FROM rockdev.discovery_candidate_base_read(ARRAY(SELECT object_id FROM ids)) c
    -- Unreviewed evidence from this same terrain cell will cease to be current
    -- when the new scan completes. It cannot suppress its own replacement.
    WHERE c.kind<>'CLIFF_TO_APRON' OR EXISTS(SELECT 1 FROM rockdev.discovery_reviewed_objects WHERE object_id=c.object_id)
      OR EXISTS(SELECT 1 FROM rockdev.discovery_observations WHERE object_id=c.object_id)
      OR NOT EXISTS(SELECT 1 FROM rockdev.discovery_jobs previous,rockdev.discovery_jobs replacement
        WHERE previous.id=c.job_id AND replacement.id=$3 AND previous.id<>replacement.id
          AND previous.payload->'terrain'->'source'->>'sourceId'=replacement.payload->'terrain'->'source'->>'sourceId'
          AND previous.payload->'terrain'->'source'->>'nativeCrs'=replacement.payload->'terrain'->'source'->>'nativeCrs'
          AND previous.payload->'terrain'->'cell'->'bounds'=replacement.payload->'terrain'->'cell'->'bounds')
    UNION ALL SELECT kind,location,excluded FROM rockdev.discovery_candidates WHERE job_id=$3)
  SELECT NOT EXISTS(SELECT 1 FROM nearby c,point p WHERE NOT c.excluded AND
    ((c.kind='BOULDER' AND ST_DWithin(c.location::geography,p.g::geography,$4)) OR
     (c.kind='CLIFF_TO_APRON' AND ST_DWithin(c.location::geography,p.g::geography,$5)))) admit`,
  [JSON.stringify(location),Math.max(policy.rockfallDirectExclusionMetres,policy.rockfallSpacingMetres),jobId,policy.rockfallDirectExclusionMetres,policy.rockfallSpacingMetres]);
  return result.rows[0]!.admit;
}

/** Append source-bound partial labels; missing source and ambiguous identity are
 * recorded delivery outcomes, never errors in the user's place transaction. */
export async function applyUseFeedback(c:PoolClient,learning:DiscoveryLearningService,limit=32) {
  const policy=await discoveryFeedbackPolicy(c);
  const pointCloud=Boolean((await c.query("SELECT 1 FROM rockdev.discovery_processing_policy WHERE engine='POINT_CLOUD_V1'")).rowCount);
  const rows=await c.query<{object_id:string;observation_id:string}>(`SELECT object_id,observation_id FROM rockdev.discovery_use_feedback
    WHERE state='QUEUED' ORDER BY updated_at,object_id FOR UPDATE SKIP LOCKED LIMIT $1`,[limit]);
  for(const row of rows.rows) {
    const finish=async(state:string,detail:string)=>c.query(`UPDATE rockdev.discovery_use_feedback SET state=$2,detail=$3,updated_at=clock_timestamp() WHERE object_id=$1`,[row.object_id,state,detail]);
    if((await c.query('SELECT 1 WHERE rockdev.discovery_object_is_product_quarantined($1)',[row.object_id])).rowCount){
      await finish('UNUSABLE','Product-quarantined fixture evidence is retained but excluded from learning');continue;
    }
    const truth=(await c.query<{id:string;revision:number;actor_user_id:string;presence:string;method:string;observation:{kind:'BOULDER';location:unknown;footprint?:unknown;lifecycle?:string;horizontalUncertaintyMetres?:number|null}}>(
      `SELECT id,revision,actor_user_id,presence,method,
        observation||jsonb_build_object('kind',rockdev.current_physical_kind(observation->>'kind')) observation
        FROM rockdev.discovery_effective_observations WHERE object_id=$1 AND id=$2`,[row.object_id,row.observation_id])).rows[0];
    if(!truth||!['PRESENT','ABSENT'].includes(truth.presence)||!truth.observation.location){await finish('UNUSABLE','No current located presence decision');continue;}
    if(truth.method==='PLACE_STAGE'&&!stageLearningEvidence(truth.observation.lifecycle??'',truth.presence,truth.observation.horizontalUncertaintyMetres??null)){
      await finish('UNUSABLE','Object labels need established development and documented position accuracy; bounded coarse positions remain area evidence');continue;
    }
    const objectEvidence=await c.query('SELECT 1 FROM rockdev.discovery_candidates WHERE object_id=$1 LIMIT 1',[row.object_id]);
    if(['PLACE_STAGE','CATALOG_SOURCE'].includes(truth.method)&&truth.presence==='PRESENT'&&!objectEvidence.rowCount&&
      (await nearbyDirectCandidates(c,truth.observation.location,policy.manualMatchDistanceMetres,truth.observation.kind,row.object_id)).length) {
      await finish('NEAR_CANDIDATE','Nearby direct evidence needs an explicit object association; no duplicate missed-positive label');continue;
    }
    // Established guidebook observations use the same point-cloud and missed
    // detection path as independently confirmed development places.
    const labels=truth.method==='CATALOG_SOURCE'?'SCANNER':(await c.query<{policy:'SCANNER'|'PRESENCE_VIA_SCANNER'|'NONE'}>('SELECT rockdev.discovery_object_label_policy($1) policy',[row.object_id])).rows[0]!.policy;
    if(labels==='NONE'||(labels==='PRESENCE_VIA_SCANNER'&&truth.presence!=='PRESENT')){
      await finish('UNUSABLE','Imported lead decisions do not teach the scanner without its own positive scanner evidence');continue;
    }
    if(labels==='PRESENCE_VIA_SCANNER'&&!pointCloud){await finish('UNUSABLE','Imported lead presence is used only with point-cloud scanner evidence');continue;}
    if(truth.method==='CATALOG_SOURCE'&&!pointCloud){await finish('WAITING_SOURCE','Reviewed source presence awaits point-cloud evidence');continue;}
    if(pointCloud){const outcome=await capturePointFeedback(c,row.object_id,row.observation_id,{missedDetections:labels==='SCANNER'});await finish(outcome.state,outcome.detail);continue;}
    const scenes=await c.query<{id:string}>(`SELECT id FROM rockdev.discovery_scenes WHERE ST_Covers(bounds,ST_GeomFromGeoJSON($1))
      ORDER BY (partition='TRAIN') DESC,created_at DESC,id LIMIT 16`,[JSON.stringify(truth.observation.location)]);
    let applied=0,heldOut=false;
    for(const item of scenes.rows) {
      const scene=await learning.scene(item.id,c);if(!scene)continue;
      // Geographic partitions are fixed independently of user feedback. A
      // held-out area's observations evaluate models and never update weights.
      if((await c.query(`SELECT 1 FROM rockdev.discovery_scene_annotations a JOIN rockdev.discovery_scenes s ON s.id=a.scene_id
        WHERE s.partition<>$2 AND a.annotations->'annotations' @> $1::jsonb LIMIT 1`,[JSON.stringify([{objectId:row.object_id}]),scene.scene.partition])).rowCount){heldOut=true;continue;}
      const previous=scene.scene.annotations.find(a=>a.objectId===row.object_id);
      if(previous?.observationId===truth.id){applied++;continue;}
      const native=(await c.query<{x:number;y:number}>(`SELECT ST_X(g) x,ST_Y(g) y FROM
        (SELECT ST_Transform(ST_GeomFromGeoJSON($1),$2::int) g) q`,[JSON.stringify(truth.observation.location),Number(scene.nativeCrs.slice(5))])).rows[0]!;
      const [a,b,cc,d,e,f]=scene.transform,det=a*e-b*d;
      const x=((native.x-cc)*e-b*(native.y-f))/det-scene.scene.window.column;
      const y=(a*(native.y-f)-d*(native.x-cc))/det-scene.scene.window.row;
      const {width,height}=scene.scene.window;
      if(!Number.isFinite(x+y)||x<0||y<0||x>=width||y>=height)continue;
      // Only a human-measured footprint is a box target. Accepting a predicted
      // object verifies its presence; it does not verify the predicted extent.
      let geometry:'POINT'|'BOX'='POINT';
      let box:[number,number,number,number]=[Math.max(0,x-.5),Math.max(0,y-.5),Math.min(width,x+.5),Math.min(height,y+.5)];
      if(truth.observation.footprint&&['IMAGERY','TERRAIN'].includes(truth.method)){
        const points=(await c.query<{x:number;y:number}>(`SELECT ST_X((p).geom) x,ST_Y((p).geom) y FROM
          (SELECT ST_DumpPoints(ST_Transform(ST_GeomFromGeoJSON($1),$2::int)) p) q`,[JSON.stringify(truth.observation.footprint),Number(scene.nativeCrs.slice(5))])).rows;
        const pixels=points.map(p=>[((p.x-cc)*e-b*(p.y-f))/det-scene.scene.window.column,(a*(p.y-f)-d*(p.x-cc))/det-scene.scene.window.row]);
        const bounds:[number,number,number,number]=[Math.min(...pixels.map(p=>p[0]!)),Math.min(...pixels.map(p=>p[1]!)),Math.max(...pixels.map(p=>p[0]!)),Math.max(...pixels.map(p=>p[1]!))];
        if(bounds[0]>=0&&bounds[1]>=0&&bounds[2]<=width&&bounds[3]<=height&&bounds[2]>bounds[0]&&bounds[3]>bounds[1]){box=bounds;geometry='BOX';}
      }
      const annotation:DiscoveryLearningScene['annotations'][number]={objectId:row.object_id,observationId:truth.id,revision:truth.revision,
        kind:truth.observation.kind,presence:truth.presence==='PRESENT',box,geometry,origin:'PLACE_FEEDBACK'};
      let retained=scene.scene.annotations.filter(a=>a.objectId!==row.object_id);
      // Do not copy stale annotations for other objects into a new revision.
      const current=await c.query<{id:string}>('SELECT id FROM rockdev.discovery_effective_observations WHERE id=ANY($1::uuid[])',[retained.map(a=>a.observationId)]);
      const currentIds=new Set(current.rows.map(r=>r.id));
      retained=retained.filter(a=>currentIds.has(a.observationId));
      if(retained.length>=1999)continue;
      await learning.annotate(truth.actor_user_id,item.id,{requestId:randomUUID(),expectedRevision:scene.revision,
        fullyReviewed:false,reviewedRegions:[],annotations:[...retained,annotation]},c);
      applied++;
    }
    await finish(applied?'APPLIED':heldOut?'HELD_OUT':'WAITING_SOURCE',applied?`${applied} source windows`:
      heldOut?'Physical object already belongs to another geographic partition':'Waiting for usable source windows');
  }
  return rows.rowCount;
}
