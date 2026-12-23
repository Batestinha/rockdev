import type { PoolClient } from 'pg';
import type { DatabasePool } from '../database.js';
import { DiscoveryStoredObservationSchema, type RockdevPlaceLifecycle } from '@topomare/rockdev-contracts';
import { discoveryDigest, discoveryUuid } from './discovery-support.js';
import { DiscoveryLearningService } from './discovery-learning-service.js';
import { refreshDiscoveryContexts } from './discovery-context-service.js';
import {associatePhysicalPlace} from './discovery-place-matching.js';
import {areaLearningSupport} from '@topomare/rockexplorer/climbing/learning';
import type {EstablishmentEvidence} from '@topomare/rockexplorer/climbing/model';
import {writeAreaLearningEvidence} from './discovery-area-learning.js';

/** Retain the supplied accuracy with the geometry revision that it describes.
 * An edit without accuracy stays unknown; no inherited precision is invented. */
export async function recordPhysicalPosition(client:PoolClient,actor:string,placeId:string,mutationId:string,
  accuracyMetres:number|null){
  await client.query(`INSERT INTO rockdev.physical_place_position_evidence(place_id,geometry_revision,mutation_id,actor_user_id,location,horizontal_uncertainty_metres)
    SELECT id,geometry_revision,$2,$3,location,$4 FROM rockdev.boulders WHERE id=$1
    ON CONFLICT(place_id,geometry_revision) DO NOTHING`,[placeId,mutationId,actor,accuracyMetres]);
}

/** Persist an explicit stage decision even for an unlocated physical record.
 * Located records also expose that decision through the discovery observation history. */
export async function recordPhysicalStage(client:PoolClient,pool:DatabasePool,actor:string,placeId:string,mutationId:string,linkedObjectId?:string) {
  const place=(await client.query<{feature_kind:'BOULDER';lifecycle:RockdevPlaceLifecycle|'ARCHIVED';location:{type:'Point';coordinates:[number,number]}|null;uncertainty:number|null}>(
    `SELECT place.feature_kind,place.standalone_lifecycle lifecycle,ST_AsGeoJSON(place.location)::jsonb location,
      position.horizontal_uncertainty_metres uncertainty FROM rockdev.boulders place
      LEFT JOIN rockdev.physical_place_position_evidence position ON position.place_id=place.id
        AND position.geometry_revision=place.geometry_revision AND ST_Equals(position.location,place.location)
      WHERE place.id=$1 AND place.place_epoch=2`,[placeId])).rows[0]!;
  if(place.lifecycle==='ARCHIVED')return;
  const id=discoveryUuid(`place-stage:${placeId}:${mutationId}`),presence=place.lifecycle==='BUSTED'?'ABSENT':'PRESENT';
  await client.query(`INSERT INTO rockdev.physical_place_stage_decisions(id,place_id,mutation_id,actor_user_id,lifecycle,presence)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(place_id,mutation_id) DO NOTHING RETURNING id`,[id,placeId,mutationId,actor,place.lifecycle,presence]);
  // This legacy path reads the curated source polygon, never a derived display
  // outline. Keep its training geometry tied to that retained evidence revision.
  const area=(await client.query<{id:string;revision:number;footprint:EstablishmentEvidence['containingArea']}>(`SELECT parent.id,parent.geometry_revision revision,ST_AsGeoJSON(parent.footprint)::jsonb footprint
    FROM rockdev.boulders place JOIN rockdev.development_place_containers parent ON parent.id=place.parent_place_id
    WHERE place.id=$1 AND parent.kind='SECTOR' AND parent.footprint_mode='CURATED' AND parent.tombstoned_at IS NULL`,[placeId])).rows[0];
  await writeAreaLearningEvidence(client,placeId,'development-stage',areaLearningSupport({kind:place.feature_kind,stage:place.lifecycle==='POTENTIAL_UNVISITED'?'DEVELOPMENT_STARTED':place.lifecycle,
    spatial:{point:place.location,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:place.uncertainty,evidenceIds:[id]},
    establishment:[{id,origin:'DEVELOPMENT',independent:true,scannerDerived:false,uncertain:false,withdrawn:false,presence,
      position:place.location,horizontalUncertaintyMetres:place.uncertainty,containingArea:area?.footprint??null,
      citationId:area?`${id}:sector:${area.id}:geometry:${area.revision}`:id,revision:1}],
  }));
  if(!place.location)return;
  if(!linkedObjectId)await associatePhysicalPlace(client,placeId);
  let objectId=linkedObjectId ?? (await client.query<{object_id:string}>(`SELECT object_id FROM rockdev.discovery_reviewed_objects WHERE place_id=$1 AND place_kind='BOULDER'
    UNION ALL SELECT object_id FROM rockdev.discovery_boulder_links WHERE boulder_id=$1
    UNION ALL SELECT id FROM rockdev.discovery_objects WHERE boulder_id=$1 LIMIT 1`,[placeId])).rows[0]?.object_id;
  if(!objectId){
    objectId=discoveryUuid(`physical-place:${placeId}`);
    await client.query(`INSERT INTO rockdev.discovery_objects(id,boulder_id,initial_kind,location,footprint)
      SELECT $1,$2,feature_kind,location,ST_Buffer(location::geography,2)::geometry FROM rockdev.boulders WHERE id=$2`,[objectId,placeId]);
  }
  const objects=(await client.query<{object_id:string}>(`SELECT $2::uuid object_id
    UNION SELECT object_id FROM rockdev.discovery_reviewed_objects WHERE place_id=$1 AND place_kind='BOULDER'
    UNION SELECT object_id FROM rockdev.discovery_boulder_links WHERE boulder_id=$1
    UNION SELECT id FROM rockdev.discovery_objects WHERE boulder_id=$1 ORDER BY object_id`,[placeId,objectId])).rows;
  const sourceStage=(await client.query<{created_at:Date}>('SELECT created_at FROM rockdev.physical_place_stage_decisions WHERE id=$1',[id])).rows[0]!;
  const changed:string[]=[];
  for(const {object_id:target} of objects){
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`discovery-observation:${target}`]);
    const current=(await client.query<{presence:string;method:string;observation:{kind:string;location:unknown;lifecycle?:string;horizontalUncertaintyMetres?:number|null}}>("SELECT presence,method,observation FROM rockdev.discovery_effective_observations WHERE object_id=$1",[target])).rows[0];
    if(current?.presence===presence&&current.observation.kind===place.feature_kind&&discoveryDigest(current.observation.location)===discoveryDigest(place.location)&&
      (current.method!=='PLACE_STAGE'||current.observation.lifecycle===place.lifecycle&&
        (current.observation.horizontalUncertaintyMetres??null)===place.uncertainty))continue;
    const revision=Number((await client.query<{revision:number}>("SELECT coalesce(max(revision),0)::int revision FROM rockdev.discovery_observations WHERE object_id=$1",[target])).rows[0]!.revision);
    const observationId=discoveryUuid(`place-stage:${placeId}:${mutationId}:${target}`);
    const observation=DiscoveryStoredObservationSchema.parse({requestId:observationId,objectId:target,placeId,expectedRevision:revision,method:'PLACE_STAGE',
      sourceStageDecisionId:id,presence,kind:place.feature_kind,location:place.location,lifecycle:place.lifecycle,
      horizontalUncertaintyMetres:place.uncertainty,observedAt:sourceStage.created_at.toISOString()});
    await client.query(`INSERT INTO rockdev.discovery_observations(id,object_id,revision,actor_user_id,request_sha256,observation,presence,method,observed_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,'PLACE_STAGE',$8) ON CONFLICT(id) DO NOTHING`,[observationId,target,revision+1,actor,discoveryDigest({actor,observation}),JSON.stringify(observation),presence,observation.observedAt]);
    changed.push(target);
  }
  if(changed.length){
    await new DiscoveryLearningService(pool).invalidateStale(client,'Physical place stage changed');
    await refreshDiscoveryContexts(client,{objectIds:changed});
  }
}

export async function linkedPhysicalPlace(client:PoolClient,objectId:string) {
  return (await client.query<{id:string;lifecycle:RockdevPlaceLifecycle;source_kind:'DIRECT'|'MERGIN'}>(`SELECT b.id,b.standalone_lifecycle lifecycle,b.source_kind
    FROM rockdev.boulders b WHERE b.id IN (
      SELECT place_id FROM rockdev.discovery_reviewed_objects WHERE object_id=$1 AND place_kind='BOULDER'
      UNION ALL SELECT boulder_id FROM rockdev.discovery_boulder_links WHERE object_id=$1
      UNION ALL SELECT boulder_id FROM rockdev.discovery_objects WHERE id=$1)
    AND b.place_epoch=2 AND b.tombstoned_at IS NULL FOR UPDATE`,[objectId])).rows[0];
}
export function correctedPhysicalStage(current:RockdevPlaceLifecycle,presence:'PRESENT'|'ABSENT'|'UNCERTAIN'):RockdevPlaceLifecycle {
  return presence==='ABSENT'?'BUSTED':presence==='PRESENT'&&current==='BUSTED'?'DEVELOPMENT_STARTED':current;
}

/** Retryable delivery of spatial associations, including records predating the
 * feature. Reuse a retained human stage decision; never invent a user action. */
export async function reconcilePhysicalPlaceMatches(client:PoolClient,pool:DatabasePool,limit=32) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
  const rows=(await client.query<{boulder_id:string}>(`SELECT boulder_id FROM rockdev.discovery_place_match_queue
    WHERE state='QUEUED' ORDER BY updated_at,boulder_id FOR UPDATE SKIP LOCKED LIMIT $1`,[limit])).rows;
  for(const {boulder_id:id} of rows){
    await associatePhysicalPlace(client,id);
    const stage=(await client.query<{actor_user_id:string;mutation_id:string}>(`SELECT s.actor_user_id,s.mutation_id
      FROM rockdev.physical_place_stage_decisions s JOIN rockdev.boulders b ON b.id=s.place_id
      WHERE s.place_id=$1 AND s.lifecycle=b.standalone_lifecycle AND b.tombstoned_at IS NULL AND b.standalone_lifecycle<>'ARCHIVED'
      ORDER BY s.created_at DESC,s.id DESC LIMIT 1`,[id])).rows[0];
    if(stage)await recordPhysicalStage(client,pool,stage.actor_user_id,id,stage.mutation_id);
  }
  return rows.length;
}
