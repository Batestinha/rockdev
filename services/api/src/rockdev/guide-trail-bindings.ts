import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {canonicalJson,defaultPathTopology} from '@topomare/rockdev-contracts';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {isGuideSection} from '@topomare/rockexplorer/climbing/guide-access';
import {lockPathNetwork,normalizePathTopology,pathNetworkHead,resolveNetworkSections} from './path-network-service.js';
import {retainPathSections} from './path-section-service.js';
import {RockdevTrailService} from './trail-service.js';

// UUID for the machine author of a source import in the existing immutable Trails ledger.
const importer='7a81c649-68ca-5b1a-a273-10c62b73a4ca';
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
    const ended=(await db.query<{segment_id:string}>('DELETE FROM rockdev.climbing_trail_bindings WHERE record_id=$1 RETURNING segment_id::text',[record.id])).rows;
    if(ended.length){await lockPathNetwork(db);await retireEnded(db,ended.map(row=>row.segment_id));}
    return;
  }
  await lockPathNetwork(db);
  const ids=[...new Set(free.map(s=>s.path!.segmentId))];
  const ended=(await db.query<{segment_id:string}>('DELETE FROM rockdev.climbing_trail_bindings WHERE record_id=$1 AND NOT(segment_id=ANY($2::uuid[])) RETURNING segment_id::text',[record.id,ids])).rows;
  if(ended.length)await retireEnded(db,ended.map(row=>row.segment_id));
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
      await retainPathSections(db,importer,mutationId([record.id,record.revision,path.segmentId]),[input],null);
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

/** The replica pass (also start-up's first pass) must never fail on a retirement: a failed one is rolled back on its
 * own, logged, and left for the next binding change or the operator step; the binding change itself still applies. */
async function retireEnded(db:PoolClient,segmentIds:readonly string[]){
  await db.query('SAVEPOINT retire_unbound_guide_trails');
  try{await retireUnboundGuideTrails(db,segmentIds);await db.query('RELEASE SAVEPOINT retire_unbound_guide_trails');}
  catch(error){await db.query('ROLLBACK TO SAVEPOINT retire_unbound_guide_trails');
    console.error(JSON.stringify({level:40,time:Date.now(),event:'guide-trail-retirement-retained-for-retry',segments:segmentIds.length,
      err:error instanceof Error?error.message.slice(0,300):String(error)}));}
}
export type UnboundGuideTrail={id:string;revision:number;name:string|null;metres:number};
/** A trail the guide import made, and no person has touched since, mirrors owner guide sections. Once no owner record
 * binds any of its sections, it shows a guide line the owner has replaced or withdrawn, so it is retired: a new
 * audited revision through the ordinary trail mutation, with every earlier revision and its sections kept, so it can be
 * restored. A person's trail, or an imported one a person has since edited, is never retired here, nor one whose
 * sections a withdrawn owner record still holds (it returns when its climb is complete).
 * Live 2026-11-19: 28 such trails, among them Azoia trails 3-6 drawn beside the Arribas Direitas approach.
 * segmentIds limits the check to trails using those sections (the bindings that just ended); apply=false previews. */
export async function retireUnboundGuideTrails(db:PoolClient,segmentIds?:readonly string[],apply=true):Promise<UnboundGuideTrail[]>{
  const rows=(await db.query<{id:string;revision:string;name:string|null;metres:number}>(`SELECT t.id::text,t.revision::text,t.payload->>'name' name,
      round(ST_Length(t.geometry::geography))::int metres FROM rockdev.authored_trails t
    WHERE t.retired_at IS NULL AND t.payload->>'createdBy'=$1 AND t.payload->>'updatedBy'=$1
      AND NOT EXISTS(SELECT 1 FROM rockdev.authored_trail_revisions r WHERE r.trail_id=t.id AND r.actor_user_id<>$1::uuid)
      AND EXISTS(SELECT 1 FROM rockdev.path_segment_uses u WHERE u.owner_kind='TRAIL' AND u.owner_id=t.id AND u.owner_revision=t.revision
        AND ($2::uuid[] IS NULL OR u.segment_id=ANY($2::uuid[])))
      AND NOT EXISTS(SELECT 1 FROM rockdev.path_segment_uses u JOIN rockdev.climbing_trail_bindings b ON b.segment_id=u.segment_id
        WHERE u.owner_kind='TRAIL' AND u.owner_id=t.id AND u.owner_revision=t.revision)
      -- A withdrawn walk (a climb waiting to be complete) keeps its sections in its record and returns with them; only a
      -- section no owner record holds at all, current or withdrawn, retires its trail.
      AND NOT EXISTS(SELECT 1 FROM rockdev.path_segment_uses u JOIN rockdev.climbing_cache c ON c.record->>'kind'='PATH_SEGMENT'
          AND position(u.segment_id::text IN c.record::text)>0
        WHERE u.owner_kind='TRAIL' AND u.owner_id=t.id AND u.owner_revision=t.revision)
    ORDER BY t.id FOR UPDATE OF t`,[importer,segmentIds?[...segmentIds]:null])).rows;
  const found=rows.map(row=>({id:row.id,revision:Number(row.revision),name:row.name,metres:Number(row.metres)}));
  if(!apply||!found.length)return found;
  // The trail mutation sets its own statement timeout; keep the caller's for the rest of its transaction.
  const timeout=(await db.query<{statement_timeout:string}>('SHOW statement_timeout')).rows[0]!.statement_timeout;
  try{
    const trails=new RockdevTrailService(undefined as never);
    for(const trail of found)await trails.retire(importer,trail.id,{mutationId:mutationId(['retire-unbound-guide-trail',trail.id,trail.revision]),
      observedAt:new Date().toISOString(),expectedRevision:trail.revision},db);
  }finally{await db.query(`SELECT set_config('statement_timeout',$1,true)`,[timeout]);}
  return found;
}
