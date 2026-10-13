import type { PoolClient } from 'pg';
import type { DatabasePool } from '../database.js';
import { DiscoveryStoredObservationSchema, type RockdevPlaceLifecycle } from '@topomare/rockdev-contracts';
import { discoveryDigest, discoveryUuid } from './discovery-support.js';
import { DiscoveryLearningService } from './discovery-learning-service.js';
import { refreshDiscoveryContexts } from './discovery-context-service.js';
import {associatePhysicalPlace} from './discovery-place-matching.js';

/** Persist an explicit stage decision even for an unlocated physical record.
 * Located records also expose that decision through the discovery observation history. */
export async function recordPhysicalStage(client:PoolClient,pool:DatabasePool,actor:string,placeId:string,mutationId:string,linkedObjectId?:string) {
  const place=(await client.query<{feature_kind:'BOULDER'|'LOW_CLIFF';lifecycle:RockdevPlaceLifecycle|'ARCHIVED';location:{type:'Point';coordinates:[number,number]}|null}>(
    `SELECT feature_kind,standalone_lifecycle lifecycle,ST_AsGeoJSON(location)::jsonb location FROM rockdev.boulders WHERE id=$1 AND place_epoch=2`,[placeId])).rows[0]!;
  if(place.lifecycle==='ARCHIVED')return;
  const id=discoveryUuid(`place-stage:${placeId}:${mutationId}`),presence=place.lifecycle==='BUSTED'?'ABSENT':'PRESENT';
  await client.query(`INSERT INTO rockdev.physical_place_stage_decisions(id,place_id,mutation_id,actor_user_id,lifecycle,presence)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(place_id,mutation_id) DO NOTHING RETURNING id`,[id,placeId,mutationId,actor,place.lifecycle,presence]);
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
    const current=(await client.query<{presence:string;observation:{kind:string;location:unknown}}>("SELECT presence,observation FROM rockdev.discovery_effective_observations WHERE object_id=$1",[target])).rows[0];
    if(current?.presence===presence&&current.observation.kind===place.feature_kind&&discoveryDigest(current.observation.location)===discoveryDigest(place.location))continue;
    const revision=Number((await client.query<{revision:number}>("SELECT coalesce(max(revision),0)::int revision FROM rockdev.discovery_observations WHERE object_id=$1",[target])).rows[0]!.revision);
    const observationId=discoveryUuid(`place-stage:${placeId}:${mutationId}:${target}`);
    const observation=DiscoveryStoredObservationSchema.parse({requestId:observationId,objectId:target,placeId,expectedRevision:revision,method:'PLACE_STAGE',
      sourceStageDecisionId:id,presence,kind:place.feature_kind,location:place.location,lifecycle:place.lifecycle,observedAt:sourceStage.created_at.toISOString()});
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
  return presence==='ABSENT'?'BUSTED':presence==='PRESENT'&&current==='BUSTED'?'POTENTIAL_UNVISITED':current;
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
