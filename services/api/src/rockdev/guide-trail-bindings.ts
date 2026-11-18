import {createHash} from 'node:crypto';
import type {PoolClient} from 'pg';
import {canonicalJson,defaultPathTopology} from '@topomare/rockdev-contracts';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {isGuideSection} from '@topomare/rockexplorer/climbing/guide-access';
import {lockPathNetwork,normalizePathTopology,pathNetworkHead,resolveNetworkSections} from './path-network-service.js';
import {retainPathSections} from './path-section-service.js';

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
  if(!free.length||!record.traceComparisons?.length&&!free.some(isGuideSection)){await db.query('DELETE FROM rockdev.climbing_trail_bindings WHERE record_id=$1',[record.id]);return;}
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
