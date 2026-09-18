import type { PoolClient } from 'pg';
import type { DatabasePool } from '../database.js';
import { DiscoveryStoredObservationSchema, type RockdevPlaceLifecycle } from '@topomare/rockdev-contracts';
import { discoveryDigest, discoveryUuid } from './discovery-support.js';
import { DiscoveryLearningService } from './discovery-learning-service.js';
import { refreshDiscoveryContexts } from './discovery-context-service.js';
import {discoveryFeedbackPolicy,nearbyDirectCandidates} from './discovery-use-feedback.js';

/** Persist an explicit stage decision even for an unlocated physical record.
 * Located records also expose that decision through the discovery observation history. */
export async function recordPhysicalStage(client:PoolClient,pool:DatabasePool,actor:string,placeId:string,mutationId:string,linkedObjectId?:string) {
  const place=(await client.query<{feature_kind:'BOULDER'|'LOW_CLIFF';lifecycle:RockdevPlaceLifecycle;location:{type:'Point';coordinates:[number,number]}|null}>(
    `SELECT feature_kind,standalone_lifecycle lifecycle,ST_AsGeoJSON(location)::jsonb location FROM rockdev.boulders WHERE id=$1 AND place_epoch=2`,[placeId])).rows[0]!;
  const id=discoveryUuid(`place-stage:${placeId}:${mutationId}`),presence=place.lifecycle==='BUSTED'?'ABSENT':'PRESENT';
  const decision=await client.query(`INSERT INTO rockdev.physical_place_stage_decisions(id,place_id,mutation_id,actor_user_id,lifecycle,presence)
    VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(place_id,mutation_id) DO NOTHING RETURNING id`,[id,placeId,mutationId,actor,place.lifecycle,presence]);
  if(!decision.rowCount||!place.location)return;
  let objectId=linkedObjectId ?? (await client.query<{object_id:string}>(`SELECT object_id FROM rockdev.discovery_reviewed_objects WHERE place_id=$1 AND place_kind='BOULDER'
    UNION ALL SELECT object_id FROM rockdev.discovery_boulder_links WHERE boulder_id=$1
    UNION ALL SELECT id FROM rockdev.discovery_objects WHERE boulder_id=$1 LIMIT 1`,[placeId])).rows[0]?.object_id;
  if(!objectId){
    const policy=await discoveryFeedbackPolicy(client);
    const nearby=await nearbyDirectCandidates(client,place.location,policy.manualMatchDistanceMetres,place.feature_kind);
    // Only one unclaimed footprint containing the point can establish identity.
    // A nearby distinct block remains its own physical record.
    const match=nearby.length===1&&nearby[0]!.contains&&!nearby[0]!.linked?nearby[0]:undefined;
    if(match){
      objectId=match.object_id;
      await client.query(`INSERT INTO rockdev.discovery_boulder_links(boulder_id,object_id,actor_user_id) VALUES($1,$2,$3)`,[placeId,objectId,actor]);
    }
  }
  if(!objectId){
    objectId=discoveryUuid(`physical-place:${placeId}`);
    await client.query(`INSERT INTO rockdev.discovery_objects(id,boulder_id,initial_kind,location,footprint)
      SELECT $1,$2,feature_kind,location,ST_Buffer(location::geography,2)::geometry FROM rockdev.boulders WHERE id=$2`,[objectId,placeId]);
  }
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`discovery-observation:${objectId}`]);
  const current=(await client.query<{presence:string;observation:{kind:string;location:unknown}}>("SELECT presence,observation FROM rockdev.discovery_effective_observations WHERE object_id=$1",[objectId])).rows[0];
  if(current?.presence===presence&&current.observation.kind===place.feature_kind&&discoveryDigest(current.observation.location)===discoveryDigest(place.location))return;
  const revision=Number((await client.query<{revision:number}>("SELECT coalesce(max(revision),0)::int revision FROM rockdev.discovery_observations WHERE object_id=$1",[objectId])).rows[0]!.revision);
  const observation=DiscoveryStoredObservationSchema.parse({requestId:id,objectId,placeId,expectedRevision:revision,method:'PLACE_STAGE',
    presence,kind:place.feature_kind,location:place.location,lifecycle:place.lifecycle,observedAt:new Date().toISOString()});
  await client.query(`INSERT INTO rockdev.discovery_observations(id,object_id,revision,actor_user_id,request_sha256,observation,presence,method,observed_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,'PLACE_STAGE',$8)`,[id,objectId,revision+1,actor,discoveryDigest({actor,observation}),JSON.stringify(observation),presence,observation.observedAt]);
  await new DiscoveryLearningService(pool).invalidateStale(client,'Physical place stage changed');
  await refreshDiscoveryContexts(client,{objectIds:[objectId]});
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
