import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {PoolClient} from 'pg';
import {opportunityDefinition,OpportunityKindSchema} from '@topomare/rockexplorer/climbing/place-domain';
import {DiscoveryOriginSchema} from '@topomare/rockexplorer/climbing/discovery-provenance';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import type {DiscoveryCandidate} from '@topomare/rockdev-contracts';

export const BustOpportunityRequestSchema=z.object({requestId:z.string().uuid(),outcome:z.literal('BUSTED'),
  expectedObservationRevision:z.number().int().nonnegative()}).strict();
export const OpportunityConsumptionReceiptSchema=z.object({contract:z.literal('rockdev.opportunity-consumption.v1'),
  objectId:z.string().uuid(),outcome:z.enum(['SUCCEEDED','BUSTED']),placeId:z.string().nullable(),replayed:z.boolean()}).strict();
const uuid=(value:string)=>{const h=createHash('sha256').update(value).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;};

export async function retainOpportunityConsumption(c:PoolClient,candidate:Pick<DiscoveryCandidate,'candidateId'|'objectId'|'candidateKind'|'pipeline'|'origin'>,outcome:'SUCCEEDED'|'BUSTED',placeId:string|null,actor:string,requestId:string,requestSha256?:string){
  const definition=opportunityDefinition(candidate.candidateKind);
  const signature=requestSha256??createHash('sha256').update(JSON.stringify([candidate.objectId,outcome,placeId,actor,requestId])).digest('hex');
  const inserted=await c.query(`INSERT INTO rockdev.opportunity_consumptions(object_id,candidate_id,outcome,scope,target_kind,place_id,request_id,actor_id,evidence,request_sha256)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(object_id) DO NOTHING RETURNING consumed_at`,
    [candidate.objectId,candidate.candidateId,outcome,definition.scope,definition.target,placeId,requestId,actor,JSON.stringify(candidate),signature]);
  const retained=inserted.rows[0]??(await c.query('SELECT * FROM rockdev.opportunity_consumptions WHERE object_id=$1',[candidate.objectId])).rows[0];
  if(!inserted.rowCount&&!(definition.scope==='AREA'&&outcome==='SUCCEEDED'&&retained.outcome==='SUCCEEDED'&&retained.scope==='AREA')&&(retained.outcome!==outcome||retained.place_id!==placeId||retained.request_sha256!==signature))throw Error('This opportunity is already consumed');
  if(outcome==='SUCCEEDED'){
    const source=(await c.query('SELECT source_sha256 FROM rockdev.discovery_candidates WHERE id=$1',[candidate.candidateId])).rows[0];
    const origin=DiscoveryOriginSchema.parse({leadId:candidate.objectId,leadKind:'OPPORTUNITY',...definition,outcome,sourceOwner:'ROCKDEV',
      consumedAt:new Date(retained.consumed_at).toISOString(),sourceCandidateId:candidate.candidateId,...(source?.source_sha256?{sourceSha256:source.source_sha256}:{}),
      ...(candidate.pipeline?{pipeline:candidate.pipeline}:{}),...(candidate.origin?{title:candidate.origin.label,url:candidate.origin.recordUrl}:{})});
    await c.query('INSERT INTO rockdev.opportunity_provenance_outbox(object_id,place_id,origin) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [candidate.objectId,placeId,JSON.stringify(origin)]);
  }
  return {contract:'rockdev.opportunity-consumption.v1' as const,objectId:candidate.objectId,outcome,placeId,replayed:!inserted.rowCount};
}

/** The owner replica covers editor and Rockingest creations alike. Only exact retained polygons consume area leads.
 * A partial/unlocated/archived record, or merely a new revision of an old place, is not a new find. */
export async function consumeAreaOpportunities(c:PoolClient,record:ClimbingRecord,created:boolean,available:boolean,createdAt?:string,progressive=false){
  if(!created||!createdAt||!available||!['BOULDER','CLIFF'].includes(record.kind)||record.stage==='ARCHIVED'||!record.spatial.point)return;
  if(progressive){await recordAreaDiscoveries(c,record,createdAt);return;}
  const rows=(await c.query(`WITH nearby AS MATERIALIZED (
      SELECT DISTINCT object_id FROM rockdev.discovery_candidates raw
      WHERE raw.kind IN ('SCOUTING_AREA','CLIFF_TO_APRON') AND $2='BOULDER' AND raw.created_at<=$3::timestamptz
        AND raw.footprint && ST_SetSRID(ST_GeomFromGeoJSON($1),4326)
        AND NOT EXISTS(SELECT 1 FROM rockdev.opportunity_consumptions consumed WHERE consumed.object_id=raw.object_id
          AND NOT(consumed.outcome='SUCCEEDED' AND consumed.scope='AREA' AND $3::timestamptz<=consumed.consumed_at))
    ) SELECT c.id,c.object_id,c.kind,c.source_sha256,c.payload,
      ST_AsGeoJSON(c.location)::jsonb location,ST_AsGeoJSON(c.footprint)::jsonb footprint
    FROM rockdev.discovery_effective_candidate_read(ARRAY(SELECT object_id FROM nearby)) c
    WHERE c.kind IN ('SCOUTING_AREA','CLIFF_TO_APRON') AND NOT c.excluded
      AND ST_Covers(c.footprint,ST_SetSRID(ST_GeomFromGeoJSON($1),4326))
      AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_removals removed WHERE removed.object_id=c.object_id)
    ORDER BY c.object_id LIMIT 1001`,[JSON.stringify(record.spatial.point),record.kind,createdAt])).rows;
  if(rows.length>1000)throw Error('Area opportunity consumption exceeds its transaction bound');
  for(const row of rows){
    const definition=opportunityDefinition(OpportunityKindSchema.parse(row.kind));if(definition.scope!=='AREA'||definition.target!==record.kind)continue;
    // Keep the source evidence in the receipt; no spatial association is an individual scanner label.
    const candidate={candidateId:row.id,objectId:row.object_id,candidateKind:row.kind,location:row.location,footprint:row.footprint,
      pipeline:row.payload.pipeline,origin:row.payload.origin,sourceEvidence:row.payload};
    await retainOpportunityConsumption(c,candidate,'SUCCEEDED',record.id,'service:climbing-replica',uuid('area-consumption:'+row.object_id+':'+record.id));
  }
}

/** Progressive exploration: every find inside an area that is open is a discovery of that area, and the area stays
 * open. No consumption is written. Completed and busted areas record nothing more; the outcome in force decides. */
export async function recordAreaDiscoveries(c:PoolClient,record:ClimbingRecord,createdAt:string){
  const rows=(await c.query(`WITH nearby AS MATERIALIZED (
      SELECT DISTINCT object_id FROM rockdev.discovery_candidates raw
      WHERE raw.kind IN ('SCOUTING_AREA','CLIFF_TO_APRON') AND $2='BOULDER' AND raw.created_at<=$3::timestamptz
        AND raw.footprint && ST_SetSRID(ST_GeomFromGeoJSON($1),4326)
        AND NOT EXISTS(SELECT 1 FROM rockdev.opportunity_outcomes decided WHERE decided.object_id=raw.object_id AND decided.outcome IS NOT NULL)
    ) SELECT c.id,c.object_id,c.kind,c.source_sha256,c.payload,
      ST_AsGeoJSON(c.location)::jsonb location,ST_AsGeoJSON(c.footprint)::jsonb footprint
    FROM rockdev.discovery_effective_candidate_read(ARRAY(SELECT object_id FROM nearby)) c
    WHERE c.kind IN ('SCOUTING_AREA','CLIFF_TO_APRON') AND NOT c.excluded
      AND ST_Covers(c.footprint,ST_SetSRID(ST_GeomFromGeoJSON($1),4326))
      AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_removals removed WHERE removed.object_id=c.object_id)
    ORDER BY c.object_id LIMIT 1001`,[JSON.stringify(record.spatial.point),record.kind,createdAt])).rows;
  if(rows.length>1000)throw Error('Area discovery exceeds its transaction bound');
  for(const row of rows){
    const kind=OpportunityKindSchema.parse(row.kind),definition=opportunityDefinition(kind);if(definition.scope!=='AREA'||definition.target!==record.kind)continue;
    const origin=DiscoveryOriginSchema.parse({leadId:row.object_id,leadKind:'OPPORTUNITY',...definition,outcome:'SUCCEEDED',sourceOwner:'ROCKDEV',
      consumedAt:new Date(createdAt).toISOString(),sourceCandidateId:row.id,...(row.source_sha256?{sourceSha256:row.source_sha256}:{}),
      ...(row.payload.pipeline?{pipeline:row.payload.pipeline}:{}),...(row.payload.origin?{title:row.payload.origin.label,url:row.payload.origin.recordUrl}:{})});
    // The evidence as it stood at the find stays with the discovery; no spatial association is an individual scanner label.
    await c.query(`INSERT INTO rockdev.area_discoveries(object_id,place_id,place_kind,candidate_id,origin,evidence,discovered_at)
      SELECT $1,$2,$3,$4,$5,$6,$7 WHERE NOT EXISTS(SELECT 1 FROM rockdev.opportunity_provenance_outbox earlier WHERE earlier.object_id=$1 AND earlier.place_id=$2)
      ON CONFLICT(object_id,place_id) DO NOTHING`,
      [row.object_id,record.id,record.kind,row.id,JSON.stringify(origin),JSON.stringify({candidateId:row.id,objectId:row.object_id,candidateKind:kind,
        location:row.location,footprint:row.footprint,pipeline:row.payload.pipeline,origin:row.payload.origin,sourceEvidence:row.payload}),createdAt]);
  }
}

export async function deliverOpportunityProvenance(c:Pick<PoolClient,'query'>,owner:ClimbingClient){
  const pending=(await c.query('SELECT object_id,place_id,origin FROM rockdev.opportunity_provenance_outbox WHERE delivered_at IS NULL ORDER BY object_id LIMIT 25')).rows;
  for(const row of pending){
    await owner.attachDiscoveryOrigins({placeId:row.place_id,origins:[row.origin]});
    await c.query('UPDATE rockdev.opportunity_provenance_outbox SET delivered_at=clock_timestamp() WHERE object_id=$1 AND place_id=$2 AND delivered_at IS NULL',[row.object_id,row.place_id]);
  }
  const discoveries=(await c.query('SELECT object_id,place_id,origin FROM rockdev.area_discoveries WHERE delivered_at IS NULL ORDER BY object_id LIMIT 25')).rows;
  for(const row of discoveries){
    await owner.attachDiscoveryOrigins({placeId:row.place_id,origins:[row.origin]});
    await c.query('UPDATE rockdev.area_discoveries SET delivered_at=clock_timestamp() WHERE object_id=$1 AND place_id=$2 AND delivered_at IS NULL',[row.object_id,row.place_id]);
  }
}
