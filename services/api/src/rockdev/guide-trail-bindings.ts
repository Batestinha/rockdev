import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {canonicalJson,defaultPathTopology} from '@topomare/rockdev-contracts';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {isGuideSection} from '@topomare/rockexplorer/climbing/guide-access';
import {lockPathNetwork,normalizePathTopology,pathNetworkHead,resolveNetworkSections} from './path-network-service.js';
import {retainPathSections} from './path-section-service.js';
import {RockdevTrailService} from './trail-service.js';

import {GUIDE_IMPORTER} from './guide-importer.js';
export {GUIDE_IMPORTER};
// The machine author of a source import in the existing immutable Trails ledger.
const importer=GUIDE_IMPORTER;
function mutationId(value:unknown){
  const h=createHash('sha256').update(canonicalJson(value)).digest('hex');
  return h.slice(0,8)+'-'+h.slice(8,12)+'-5'+h.slice(13,16)+'-a'+h.slice(17,20)+'-'+h.slice(20,32);
}
export async function bindGuideTrails(db:PoolClient,record:ClimbingRecord,available:boolean){
  if(record.kind!=='PATH_SEGMENT')return;
  const sections=available&&record.stage!=='ARCHIVED'&&record.sources.length?record.pathSections??[]:[];
  const free=sections.flatMap(s=>s.mode==='FREE'?[s]:s.connectors).filter(s=>s.path&&(
    !isGuideSection(s)||s.path.classification!=='UNVERIFIED'||record.traceComparisons?.length));
  // A guide trace awaiting comparison remains visible in the owner record.
  // Materialize it once the comparison has selected the actual physical section.
  if(!free.length||!record.traceComparisons?.length&&!free.some(isGuideSection)){
    await db.query('DELETE FROM rockdev.climbing_trail_bindings WHERE record_id=$1',[record.id]);
    return;
  }
  await lockPathNetwork(db);
  const ids=[...new Set(free.map(s=>s.path!.segmentId))];
  await db.query('DELETE FROM rockdev.climbing_trail_bindings WHERE record_id=$1 AND NOT(segment_id=ANY($2::uuid[]))',[record.id,ids]);
  let behind=false;
  for(const section of free){
    const path=section.path!,head=await pathNetworkHead(db,path.segmentId);
    if(!head||head.record.metadata.revision<path.revision){
      if(!isGuideSection(section)||section.traversal)throw Error('Unavailable physical trail revision');
      const input=structuredClone(section);
      if(head){
        const prior=head.record,known=new Map(prior.coordinates.map((p,i)=>[canonicalJson(p),prior.topology.nodeIds[i]!]));
        // Preserve established junctions. New interior vertices get revision-specific identities.
        const topology=defaultPathTopology(mutationId([path.segmentId,path.revision]),input.coordinates);
        topology.nodeIds=topology.nodeIds.map((id,i)=>known.get(canonicalJson(input.coordinates[i]))??
          (i===0?prior.topology.nodeIds[0]!:i===input.coordinates.length-1?prior.topology.nodeIds.at(-1)!:id));
        input.topology=topology;
      }
      await normalizePathTopology(db,[input]);
      // The section joins the path network, and no trail is made from it (user 11-21: "clear out all invented trails from
      // imports"): an imported walk is shown by its own geometry, with its unverified ends dashed, never by a "<place> trail N".
      await retainPathSections(db,importer,mutationId([record.id,record.revision,path.segmentId]),[input],null,false);
    }else if(head.children.length||head.record.metadata.revision>path.revision)behind=true;
    await db.query('INSERT INTO rockdev.climbing_trail_bindings(record_id,segment_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[record.id,path.segmentId]);
  }
  if(behind)await db.query('INSERT INTO rockdev.climbing_trail_updates(record_id) VALUES($1) ON CONFLICT(record_id) DO UPDATE SET generation=rockdev.climbing_trail_updates.generation+1',[record.id]);
}

export async function deliverGuideTrailUpdates(db:PoolClient,owner:ClimbingClient){
  const rows=(await db.query<{record_id:string;generation:string;record:ClimbingRecord}>(`SELECT event.record_id,event.generation::text,c.record
    FROM rockdev.climbing_trail_updates event JOIN rockdev.climbing_cache c ON c.id=event.record_id
    ORDER BY event.record_id LIMIT 12`)).rows;
  for(const row of rows){
    const source=row.record.pathSections??[],resolved=await resolveNetworkSections(db,source);
    if(canonicalJson(source)!==canonicalJson(resolved)&&row.record.stage!=='ARCHIVED'){
      const binding=mutationId([row.record_id,row.record.revision,resolved]);
      const reply=await owner.updateTrailSections({mutationId:binding,recordId:row.record_id,expectedRevision:row.record.revision,sections:resolved});
      if(reply.status==='STALE')continue;
    }
    await db.query('DELETE FROM rockdev.climbing_trail_updates WHERE record_id=$1 AND generation=$2',[row.record_id,row.generation]);
  }
}

/** The replica pass (also start-up's first pass) must never fail on guide trail reconciliation: a failed one is rolled
 * back on its own, logged, and left for the next pass that changes an approach or path segment; the pass itself applies. */
export async function reconcileGuideTrailsSafely(db:PoolClient){
  await db.query('SAVEPOINT reconcile_guide_trails');
  try{const changed=await reconcileGuideTrails(db);await db.query('RELEASE SAVEPOINT reconcile_guide_trails');return changed;}
  catch(error){await db.query('ROLLBACK TO SAVEPOINT reconcile_guide_trails');
    console.error(JSON.stringify({level:40,time:Date.now(),event:'guide-trail-reconciliation-retained-for-retry',
      err:error instanceof Error?error.message.slice(0,300):String(error)}));return undefined;}
}
export type UnboundGuideTrail={id:string;revision:number;name:string|null;metres:number};

// The owner sections a shown holder uses: an owner PATH_SEGMENT (available, not archived, with a source) used by an approach
// that is drawn (available, not archived, its stored terminal does not start inside the sector; an obsolete one counts).
const SHOWN_SECTIONS=`WITH shown_approach AS (
    SELECT jsonb_array_elements_text(c.record->'segmentIds') holder FROM rockdev.climbing_cache c
    WHERE c.record->>'kind'='APPROACH' AND c.available AND c.record->>'stage'<>'ARCHIVED'
      AND coalesce(c.record->'approachTerminal'->>'outcome','')<>'STARTS_INSIDE'),
  holder AS (
    SELECT DISTINCT c.id,c.record FROM rockdev.climbing_cache c JOIN shown_approach a ON a.holder=c.id
    WHERE c.record->>'kind'='PATH_SEGMENT' AND c.available AND c.record->>'stage'<>'ARCHIVED'
      AND jsonb_array_length(coalesce(c.record->'sources','[]'::jsonb))>0),
  section AS (
    SELECT s value FROM holder h,LATERAL jsonb_path_query(h.record,'$.pathSections[*] ? (@.mode == "FREE")') s
    UNION ALL SELECT s FROM holder h,LATERAL jsonb_path_query(h.record,'$.pathSections[*].connectors[*]') s)
  SELECT DISTINCT ON (value#>>'{path,segmentId}') value#>>'{path,segmentId}' segment_id,value section FROM section
  WHERE value ? 'path' ORDER BY value#>>'{path,segmentId}',(value#>>'{path,revision}')::bigint DESC`;
// A trail the guide import made and no person has touched since.
const GUIDE_ONLY=`t.payload->>'createdBy'=$1 AND t.payload->>'updatedBy'=$1
  AND NOT EXISTS(SELECT 1 FROM rockdev.authored_trail_revisions r WHERE r.trail_id=t.id AND r.actor_user_id<>$1::uuid)`;

/** Guide trails follow the owner's SHOWN walks (user 2026-11-20 at Ponta Atlântica: "retire erroneous rockexplorer trails";
 * Azoia trail 43 served only a walk that starts inside its sector). A guide-made trail no person has touched is kept while a
 * shown holder (SHOWN_SECTIONS) uses one of its sections; otherwise it is retired through the ordinary audited trail mutation,
 * with every revision and section kept. A withdrawn holder no longer counts. A retired one never comes back (user 11-21:
 * imports make no trails at all, so a walk delivered again is shown by its own geometry). A person's trail, or one a person
 * edited, is never retired here. Every replica pass that changed an approach or path segment (and the first pass after
 * start-up) evaluates ALL guide trails. apply=false previews: nothing is written. */
export async function reconcileGuideTrails(db:PoolClient,apply=true):Promise<{retire:UnboundGuideTrail[]}>{
  const shown=new Set((await db.query<{segment_id:string}>(SHOWN_SECTIONS)).rows.map(row=>row.segment_id));
  const retire=(await importedGuideTrails(db)).filter(t=>t.segments.length&&!t.segments.some(id=>shown.has(id))).map(plain);
  if(apply&&retire.length)await retireGuideTrails(db,retire,'retire-unshown-guide-trail');
  return {retire};
}
const plain=(t:UnboundGuideTrail):UnboundGuideTrail=>({id:t.id,revision:t.revision,name:t.name,metres:t.metres});
/** Every live trail the guide import made that no person has touched, with the sections it uses. */
export async function importedGuideTrails(db:PoolClient):Promise<(UnboundGuideTrail&{segments:string[]})[]>{
  return (await db.query<{id:string;revision:string;name:string|null;metres:number;segments:string[]}>(`SELECT t.id::text,t.revision::text,
      t.payload->>'name' name,round(ST_Length(t.geometry::geography))::int metres,
      ARRAY(SELECT u.segment_id::text FROM rockdev.path_segment_uses u WHERE u.owner_kind='TRAIL' AND u.owner_id=t.id AND u.owner_revision=t.revision) segments
    FROM rockdev.authored_trails t WHERE t.retired_at IS NULL AND ${GUIDE_ONLY} ORDER BY t.id`,[importer])).rows
    .map(t=>({id:t.id,revision:Number(t.revision),name:t.name,metres:Number(t.metres),segments:t.segments}));
}
/** The one-off clearing (user 11-21: "clear out all invented trails from imports before resending"): retires exactly the
 * listed trails, each still a live guide-made trail no person touched at its listed revision, or nothing at all. */
export async function retireImportedGuideTrails(db:PoolClient,listed:readonly {id:string;revision:number}[],apply=true):Promise<UnboundGuideTrail[]>{
  const current=new Map((await importedGuideTrails(db)).map(t=>[t.id,t]));
  const missing=listed.filter(t=>current.get(t.id)?.revision!==t.revision);
  if(missing.length)throw Error(`Not live guide-only trails at the listed revision (nothing retired): ${missing.map(t=>t.id).join(', ')}`);
  const retire=listed.map(t=>plain(current.get(t.id)!));
  if(apply&&retire.length&&await retireGuideTrails(db,retire,'retire-imported-guide-trail')!==retire.length)
    throw Error('A listed trail changed while it was being retired; nothing retired');
  return retire;
}
async function retireGuideTrails(db:PoolClient,retire:readonly UnboundGuideTrail[],reason:string):Promise<number>{
  await lockPathNetwork(db);let retired=0;
  // The trail mutation sets its own statement timeout; keep the caller's for the rest of its transaction.
  const timeout=(await db.query<{statement_timeout:string}>('SHOW statement_timeout')).rows[0]!.statement_timeout;
  try{
    const trails=new RockdevTrailService(undefined as never);
    for(const trail of retire){
      const current=(await db.query<{revision:string}>('SELECT revision::text FROM rockdev.authored_trails WHERE id=$1 AND retired_at IS NULL FOR UPDATE',[trail.id])).rows[0];
      if(Number(current?.revision)!==trail.revision)continue;
      await trails.retire(importer,trail.id,{mutationId:mutationId([reason,trail.id,trail.revision]),
        observedAt:new Date().toISOString(),expectedRevision:trail.revision},db);retired++;
    }
  }finally{await db.query(`SELECT set_config('statement_timeout',$1,true)`,[timeout]);}
  return retired;
}
/** The operator preview/apply (retire-unbound-guide-trails-main.ts) and older callers: the trails reconciliation retires. */
export async function retireUnboundGuideTrails(db:PoolClient,_segmentIds?:readonly string[],apply=true):Promise<UnboundGuideTrail[]>{
  return (await reconcileGuideTrails(db,apply)).retire;
}
