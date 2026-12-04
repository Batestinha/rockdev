import {createHash} from 'node:crypto';
import type {Pool,PoolClient} from 'pg';
import {z} from 'zod';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import {OpportunityKindSchema} from '@topomare/rockexplorer/climbing/place-domain';
import {retainOpportunityConsumption} from './opportunity-consumption.js';

const Sequence=z.string().regex(/^\d{1,19}$/u);
export const CreationSnapshotSchema=z.object({contract:z.literal('rockexplorer.discovery-creations.v1'),
  before:z.string().datetime({offset:true}),through:Sequence,examined:z.number().int().min(0).max(10000),
  entries:z.array(z.object({record:ClimbingRecordSchema,createdAt:z.string().datetime({offset:true}),sequence:Sequence,
    originalSha256:z.string().regex(/^[a-f0-9]{64}$/u)}).strict()).max(10000)}).strict().superRefine((s,ctx)=>{
  if(new Set(s.entries.map(e=>e.record.id)).size!==s.entries.length||s.entries.length>s.examined)
    ctx.addIssue({code:'custom',message:'Duplicate or excess creation entries'});
  for(const e of s.entries)if(Date.parse(e.createdAt)>Date.parse(s.before)||BigInt(e.sequence)>BigInt(s.through)||
    !['BOULDER','CLIFF'].includes(e.record.kind)||e.record.stage==='ARCHIVED'||!e.record.spatial.point)
    ctx.addIssue({code:'custom',message:'Invalid creation evidence'});
});
export type CreationSnapshot=z.infer<typeof CreationSnapshotSchema>;
type Entry=CreationSnapshot['entries'][number];
export const backfillDigest=(value:unknown)=>createHash('sha256').update(canonicalValue(value)).digest('hex');
const uuid=(value:string)=>{const h=createHash('sha256').update(value).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;};

/** Select, without writing, both historically covered and still eligible leads.
 * Current geometry must not manufacture a past find. The latest retained candidate
 * at creation supplies the evidence and source hash; later imports cannot qualify.
 * The current cache supplies availability only, never the historical position. */
export async function historicalAreaMatches(c:PoolClient,entries:Entry[],snapshotSha256:string){
  if(entries.length>50)throw Error('Backfill page exceeds 50 creations');
  const input=entries.map(e=>({id:e.record.id,kind:e.record.kind,created_at:e.createdAt,point:e.record.spatial.point}));
  const rows=(await c.query(`WITH places AS MATERIALIZED (
      SELECT p.*,ST_SetSRID(ST_GeomFromGeoJSON(p.point),4326) geom
      FROM jsonb_to_recordset($1::jsonb) p(id text,kind text,created_at timestamptz,point jsonb)
      JOIN rockdev.climbing_cache cache ON cache.id=p.id
      WHERE p.kind='BOULDER' AND cache.available AND cache.record->>'kind'=p.kind
        AND cache.record->>'stage'<>'ARCHIVED'
    ), nearby AS MATERIALIZED (
      SELECT DISTINCT raw.object_id FROM places p JOIN rockdev.discovery_candidates raw
        ON raw.footprint && p.geom AND raw.created_at<=p.created_at
      WHERE raw.kind IN ('SCOUTING_AREA','CLIFF_TO_APRON')
    ) SELECT p.id place_id,h.id,h.object_id,h.kind,h.payload,h.source_sha256,h.created_at,
      ST_AsGeoJSON(h.location)::jsonb location,ST_AsGeoJSON(h.footprint)::jsonb footprint
    FROM rockdev.discovery_effective_candidate_read(ARRAY(SELECT object_id FROM nearby)) current
    JOIN places p ON current.footprint && p.geom AND ST_Covers(current.footprint,p.geom)
    JOIN LATERAL (SELECT raw.* FROM rockdev.discovery_candidates raw WHERE raw.object_id=current.object_id
      AND raw.created_at<=p.created_at ORDER BY raw.created_at DESC,raw.id DESC LIMIT 1) h ON true
    WHERE current.kind IN ('SCOUTING_AREA','CLIFF_TO_APRON') AND NOT current.excluded
      AND h.kind IN ('SCOUTING_AREA','CLIFF_TO_APRON') AND NOT h.excluded AND ST_Covers(h.footprint,p.geom)
      AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_removals r WHERE r.object_id=h.object_id)
      AND NOT EXISTS(SELECT 1 FROM rockdev.opportunity_consumptions consumed WHERE consumed.object_id=h.object_id
        AND NOT(consumed.outcome='SUCCEEDED' AND consumed.scope='AREA' AND p.created_at<=consumed.consumed_at))
    ORDER BY p.created_at,p.id,h.object_id LIMIT 1001`,[JSON.stringify(input)])).rows;
  if(rows.length>1000)throw Error('Backfill page exceeds 1000 matches');
  const byId=new Map(entries.map(e=>[e.record.id,e]));
  return rows.map(row=>{
    const entry=byId.get(row.place_id)!;
    return {placeId:entry.record.id,createdAt:entry.createdAt,candidate:{candidateId:row.id as string,objectId:row.object_id as string,
      candidateKind:OpportunityKindSchema.parse(row.kind),location:row.location,footprint:row.footprint,
      pipeline:row.payload.pipeline,origin:row.payload.origin,sourceEvidence:row.payload,
      backfill:{contract:'rockdev.opportunity-backfill.v1',snapshotSha256,creationSequence:entry.sequence,
        creationSha256:entry.originalSha256,createdAt:entry.createdAt,point:entry.record.spatial.point}}};
  });
}
export type BackfillMatch=Awaited<ReturnType<typeof historicalAreaMatches>>[number];

const ordered=(snapshot:CreationSnapshot)=>[...snapshot.entries].sort((a,b)=>
  Date.parse(a.createdAt)-Date.parse(b.createdAt)||(BigInt(a.sequence)<BigInt(b.sequence)?-1:BigInt(a.sequence)>BigInt(b.sequence)?1:0)||a.record.id.localeCompare(b.record.id));

export async function planOpportunityBackfill(c:PoolClient,snapshot:CreationSnapshot,snapshotSha256:string){
  const entries=ordered(snapshot),matches:BackfillMatch[]=[];
  for(let i=0;i<entries.length;i+=50){
    matches.push(...await historicalAreaMatches(c,entries.slice(i,i+50),snapshotSha256));
    if(matches.length>10000)throw Error('Backfill exceeds 10000 matches');
  }
  matches.sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt)||a.placeId.localeCompare(b.placeId)||a.candidate.objectId.localeCompare(b.candidate.objectId));
  const plan={contract:'rockdev.opportunity-backfill-plan.v1',snapshotSha256,matches};
  return {...plan,planSha256:backfillDigest(plan),places:new Set(matches.map(m=>m.placeId)).size,
    opportunities:new Set(matches.map(m=>m.candidate.objectId)).size};
}
export type BackfillPlan=Awaited<ReturnType<typeof planOpportunityBackfill>>;

/** Short, restartable transactions. Recheck each page and use the same immutable
 * receipt/outbox writer as the live consumer. Never reset its cache or cursor. */
export async function applyOpportunityBackfill(pool:Pick<Pool,'connect'>,snapshot:CreationSnapshot,plan:BackfillPlan,expectedPlanSha256:string){
  if(plan.planSha256!==expectedPlanSha256)throw Error('Backfill plan changed; preview again');
  const entries=ordered(snapshot).filter(e=>plan.matches.some(m=>m.placeId===e.record.id));
  let written=0,replayed=0;
  for(let i=0;i<entries.length;i+=20){
    const page=entries.slice(i,i+20),ids=new Set(page.map(e=>e.record.id));
    const expected=plan.matches.filter(m=>ids.has(m.placeId));
    const c=await pool.connect();
    try{
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await c.query("SET LOCAL statement_timeout='10s'");await c.query("SET LOCAL lock_timeout='2s'");
      for(const id of [...new Set(expected.map(m=>m.candidate.objectId))].sort())
        await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['opportunity:'+id]);
      const actual=await historicalAreaMatches(c,page,plan.snapshotSha256);
      if(backfillDigest(actual)!==backfillDigest(expected))throw Error('Backfill evidence changed; preview again');
      let pageWritten=0,pageReplayed=0;
      for(const match of actual){
        const receipt=await retainOpportunityConsumption(c,match.candidate,'SUCCEEDED',match.placeId,
          'service:opportunity-backfill',uuid('area-consumption:'+match.candidate.objectId+':'+match.placeId));
        if(receipt.replayed)pageReplayed++;else pageWritten++;
      }
      await c.query('COMMIT');written+=pageWritten;replayed+=pageReplayed;
    }catch(error){await c.query('ROLLBACK');throw error;}finally{c.release();}
  }
  return {contract:'rockdev.opportunity-backfill-receipt.v1',planSha256:plan.planSha256,
    opportunitiesCreated:written,existingOpportunityMatches:replayed,places:plan.places,matches:plan.matches.length};
}

export async function backfillProvenance(c:PoolClient,plan:BackfillPlan){
  const byPlace=new Map<string,{placeId:string;origins:unknown[]}>();let pending=0;
  for(let i=0;i<plan.matches.length;i+=100){
    const wanted=plan.matches.slice(i,i+100).map(m=>({object_id:m.candidate.objectId,place_id:m.placeId}));
    const rows=(await c.query(`SELECT o.place_id,o.origin,o.delivered_at FROM
      jsonb_to_recordset($1::jsonb) p(object_id uuid,place_id text)
      JOIN rockdev.opportunity_provenance_outbox o USING(object_id,place_id)`,[JSON.stringify(wanted)])).rows;
    if(rows.length!==wanted.length)throw Error('Missing provenance outbox entry');
    for(const row of rows){
      const entry:{placeId:string;origins:unknown[]}=byPlace.get(row.place_id)??{placeId:row.place_id,origins:[]};
      entry.origins.push(row.origin);byPlace.set(row.place_id,entry);if(!row.delivered_at)pending++;
    }
  }
  return {pending,manifest:{contract:'rockdev.opportunity-backfill-provenance.v1',entries:[...byPlace.values()]}};
}
