import {bindGuideTrails,deliverGuideTrailUpdates,reconcileGuideTrailsSafely} from './guide-trail-bindings.js';
import type {PoolClient} from 'pg';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingReplicaSchema,type ClimbingReplica} from '@topomare/rockexplorer/climbing/replica';
import {areaLearningSupport} from '@topomare/rockexplorer/climbing/learning';
import type {DatabasePool} from '../database.js';
import {discoveryDigest} from './discovery-support.js';
import {consumeAreaOpportunities,deliverOpportunityProvenance} from './opportunity-consumption.js';
import {deliverLeadOrigins} from './lead-service.js';
import {writeCorePointEvidence} from './discovery-core-learning.js';

/** The cursor and every derived learning input commit together. A retry cannot
 * make an earlier record revision current, or retain an archived area's label. */
export async function applyClimbingReplica(c:PoolClient,after:string,raw:ClimbingReplica,reconcileAllGuideTrails=false,progressiveAreas=false){
  const page=ClimbingReplicaSchema.parse(raw);
  // Guide trails follow the owner's shown walks: any changed approach or path segment re-evaluates all of them.
  let accessChanged=reconcileAllGuideTrails;
  if(page.consumer!=='rockdev-cache'||BigInt(page.through)<BigInt(after)||page.hasMore&&page.through===after)
    throw Error('Invalid climbing cache page');
  for(const entry of page.entries){
    const prior=(await c.query('SELECT revision FROM rockdev.climbing_cache WHERE id=$1',[entry.id])).rows[0];
    const result=await c.query(`INSERT INTO rockdev.climbing_cache(id,revision,available,aliases,record,owner_provenance) VALUES($1,$2,$3,$4,$5,$6)
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,available=excluded.available,aliases=excluded.aliases,
        record=excluded.record,owner_provenance=excluded.owner_provenance,updated_at=clock_timestamp() WHERE rockdev.climbing_cache.revision<excluded.revision RETURNING id`,
      [entry.id,entry.revision,entry.available,entry.aliases,JSON.stringify(entry.record),entry.provenance?JSON.stringify(entry.provenance):null]);
    if(!result.rowCount){
      const current=(await c.query('SELECT revision,record,available,aliases FROM rockdev.climbing_cache WHERE id=$1',[entry.id])).rows[0];
      if(Number(current?.revision)!==entry.revision)continue;
      if(discoveryDigest(current.record)!==discoveryDigest(entry.record)||current.available!==entry.available||
        discoveryDigest([...current.aliases].sort())!==discoveryDigest([...entry.aliases].sort()))throw Error('A climbing revision changed its contents');
      if(entry.provenance)await c.query(`UPDATE rockdev.climbing_cache SET owner_provenance=$3
        WHERE id=$1 AND revision=$2 AND owner_provenance IS NULL`,[entry.id,entry.revision,JSON.stringify(entry.provenance)]);
    }
    if(result.rowCount){await bindGuideTrails(c,entry.record,entry.available);
      if(entry.record.kind==='APPROACH'||entry.record.kind==='PATH_SEGMENT')accessChanged=true;}
    await consumeAreaOpportunities(c,entry.record,!prior,entry.available,entry.createdAt,progressiveAreas);
    await writeCorePointEvidence(c,entry.record,entry.available);
    if(!['BOULDER','AREA','SECTOR'].includes(entry.record.kind)){
      await c.query(`UPDATE rockdev.discovery_area_learning_evidence SET active=false,updated_at=clock_timestamp()
        WHERE owner='ROCKEXPLORER' AND place_id=$1 AND active`,[entry.id]);continue;
    }
    const support=areaLearningSupport(entry.record),region=support.eligible?support.region:null;
    await c.query(`INSERT INTO rockdev.discovery_area_learning_evidence(place_id,evidence_key,evidence_sha256,kind,active,region,support,owner)
      SELECT $1,'climbing-owner',$2,$3,$4,CASE WHEN $5::jsonb IS NULL THEN NULL
        WHEN $5->>'type'='STATED_AREA' THEN ST_SetSRID(ST_GeomFromGeoJSON($5->'polygon'),4326)
        ELSE ST_Buffer(ST_SetSRID(ST_GeomFromGeoJSON($5->'point'),4326)::geography,($5->>'radiusMetres')::float)::geometry END,$6,'ROCKEXPLORER'
      ON CONFLICT(place_id,evidence_key) DO UPDATE SET evidence_sha256=excluded.evidence_sha256,kind=excluded.kind,
        active=excluded.active,region=excluded.region,support=excluded.support,updated_at=clock_timestamp()`,
      [entry.id,discoveryDigest({support,available:entry.available}),entry.record.kind,entry.available&&support.eligible,
        region?JSON.stringify(region):null,JSON.stringify(support)]);
  }
  if(accessChanged)await reconcileGuideTrailsSafely(c);
  const updated=await c.query(`UPDATE rockdev.climbing_cache_state SET through=$2,ready=NOT $3,
    refreshed_at=CASE WHEN NOT $3 THEN clock_timestamp() ELSE refreshed_at END WHERE singleton AND through=$1`,[after,page.through,page.hasMore]);
  if(updated.rowCount!==1)throw Error('Climbing cache cursor changed');
}

export const DELIVERY_LOG_INTERVAL_MS=10*60_000;
const logDelivery=(error:unknown,failures:number)=>console.error(JSON.stringify({level:50,time:Date.now(),
  event:'climbing-owner-delivery-retained-for-retry',failures,err:error instanceof Error?{message:error.message,code:(error as {code?:unknown}).code}:String(error)}));
export class ClimbingCache{
  private deliveryFailures=0;private deliveryLoggedAt=-Infinity;private guideTrailsReconciled=false;
  constructor(private readonly pool:DatabasePool,private readonly client:ClimbingClient,
    private readonly onDeliveryError:(error:unknown,failures:number)=>void=logDelivery,private readonly progressiveAreas=false){}
  /** Owner deliveries never hold the replica cursor, the start-up bootstrap or each other: a rejected delivery stays
   * queued and is retried on the next pass (live 2026-11-19: a rejected trail update stopped rockdev-api starting). */
  private async deliver(work:()=>Promise<void>,now=Date.now()){
    try{await work();}catch(error){this.deliveryFailures++;
      if(now-this.deliveryLoggedAt>=DELIVERY_LOG_INTERVAL_MS){this.deliveryLoggedAt=now;this.onDeliveryError(error,this.deliveryFailures);}}
  }
  async poll(){const c=await this.pool.connect();try{
    await c.query('BEGIN');await c.query("SET LOCAL statement_timeout='30s'");
    if(!(await c.query("SELECT pg_try_advisory_xact_lock(hashtextextended('rockdev:climbing-cache',0)) locked")).rows[0].locked){await c.query('ROLLBACK');return false;}
    const state=(await c.query('SELECT through::text FROM rockdev.climbing_cache_state WHERE singleton FOR UPDATE')).rows[0];
    await c.query('UPDATE rockdev.climbing_cache_state SET configured=true WHERE singleton');
    const page=await this.client.replica('rockdev-cache',{after:state.through,limit:100});
    await applyClimbingReplica(c,state.through,page,!this.guideTrailsReconciled,this.progressiveAreas);await c.query('COMMIT');this.guideTrailsReconciled=true;
    await this.deliver(()=>deliverGuideTrailUpdates(c,this.client));
    await this.deliver(()=>deliverOpportunityProvenance(c,this.client));await this.deliver(()=>deliverLeadOrigins(c,this.client));return page.hasMore;
  }catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}}
}
export function startClimbingCache(service:ClimbingCache,onError:(error:unknown)=>void){
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,pending:Promise<void>|undefined;
  const run=async()=>{let more=false;try{more=await service.poll();}catch(error){onError(error);}
    if(!stopped){timer=setTimeout(()=>{pending=run();},more?100:5000);timer.unref();}};
  pending=run();return async()=>{stopped=true;if(timer)clearTimeout(timer);await pending;};
}
