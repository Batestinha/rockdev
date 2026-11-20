import {createHash} from 'node:crypto';
import {automaticPathName} from './automatic-path-name.js';
import type {PoolClient} from 'pg';
import * as C from '@topomare/rockdev-contracts';
import {pathNetworkHead,retainNetworkHead,refreshPathOwners} from './path-network-service.js';
import {pathPromotionStates} from './path-promotion-service.js';
/** A section confirmed in OpenStreetMap is OSM's: its geometry and tags change only through an OSM edit. */
export async function assertNotOsmOwned(db:Pick<PoolClient,'query'>,ids:string[]){
  if(!ids.length)return;const states=await pathPromotionStates(db,ids);
  if(ids.some(id=>states.get(id)?.backing==='OSM'))throw new C.RockdevTrailError('osm_owned_section','This path is now part of OpenStreetMap. Propose the change as an OpenStreetMap edit instead.');
}
export const pathDigest=(value:unknown)=>createHash('sha256').update(C.canonicalJson(value)).digest('hex');
const sourceKey=(s:C.PathSource)=>`${s.sourceId}:${s.edition}`;
/** Runs inside the owning mutation: a receipt cannot acknowledge half a path. */
export async function retainPathSections(client:PoolClient,actor:string,mutationId:string,sections:C.ApproachSection[],
  owner:{kind:'TRAIL'|'APPROACH';id:string;revision:number}|null,materializeTrail=owner?.kind==='APPROACH'||owner===null){
  const authored=sections.flatMap(s=>s.mode==='FREE'?[s]:s.connectors).filter(s=>s.path)
    .sort((a,b)=>a.path!.segmentId.localeCompare(b.path!.segmentId)||a.path!.revision-b.path!.revision);
  if(authored.length)await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:path-authoring',0))");
  const changed:string[]=[],fresh=new Set<string>();
  for(const section of authored){const metadata=section.path!,{segmentId,revision}=metadata;
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rockdev:path:${segmentId}`]);
    const rows=(await client.query<{revision:string;payload:C.PathSegmentRecord}>(`SELECT revision::text,payload FROM rockdev.path_segment_revisions WHERE segment_id=$1 ORDER BY revision DESC LIMIT 1`,[segmentId])).rows;
    const head=rows[0],retained=Number(head?.revision)===revision?head:(await client.query<{revision:string;payload:C.PathSegmentRecord}>(
      'SELECT revision::text,payload FROM rockdev.path_segment_revisions WHERE segment_id=$1 AND revision=$2',[segmentId,revision])).rows[0];
    if(retained){
      const record=C.PathSegmentRecordSchema.parse(retained.payload);
      if(C.canonicalJson(metadata)!==C.canonicalJson(record.metadata)||C.canonicalJson(section.coordinates)!==C.canonicalJson(
        section.traversal?C.traversePath(record.coordinates,section.traversal,(await pathNetworkHead(client,segmentId))?.record.topology.nodeIds):record.coordinates))
        throw new C.RockdevTrailError('revision_conflict','This shared section revision is immutable. Save a new revision or restore its pinned geometry.');
    }else{
      if(section.traversal||revision!==(head?Number(head.revision)+1:1))throw new C.RockdevTrailError('revision_conflict','Refresh this shared section before saving a new revision.');
      if(head)await assertNotOsmOwned(client,[segmentId]);
      if(head&&head.payload.metadata.sources.some(s=>!metadata.sources.some(v=>sourceKey(s)===sourceKey(v)&&
        (s.permission!=='BLOCKED'||v.permission==='BLOCKED'))))throw new C.RockdevTrailError('revision_conflict','Source history must be retained when editing geometry.');
      if(head&&head.payload.metadata.derivedFrom.some(parent=>!metadata.derivedFrom.some(p=>p.segmentId===parent.segmentId&&p.revision===parent.revision)))
        throw new C.RockdevTrailError('revision_conflict','Geometry ancestry must be retained when editing a shared section.');
      const value={metadata,coordinates:section.coordinates},sha256=pathDigest(value);
      const record=C.PathSegmentRecordSchema.parse({...value,sha256,actorUserId:actor,createdAt:new Date().toISOString()});
      await client.query(`INSERT INTO rockdev.path_segment_revisions(segment_id,revision,payload,payload_sha256,actor_user_id,mutation_id) VALUES($1,$2,$3::jsonb,$4,$5,$6)`,
        [segmentId,revision,C.canonicalJson(record),sha256,actor,mutationId]);
      await retainNetworkHead(client,record,section.topology);changed.push(segmentId);
      if(materializeTrail&&metadata.classification!=='OFF_PATH'&&!(await client.query(`SELECT 1 FROM rockdev.path_segment_uses
        WHERE owner_kind='TRAIL' AND segment_id=$1 LIMIT 1`,[segmentId])).rowCount)fresh.add(segmentId);
    }
    if(owner)await client.query(`INSERT INTO rockdev.path_segment_uses(owner_kind,owner_id,owner_revision,segment_id,segment_revision) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [owner.kind,owner.id,owner.revision,segmentId,revision]);
  }
  if(fresh.size){
    // New approach sections become trails per continuous run, in approach order, not one trail per section.
    const runs:C.ApproachSection[][]=[];
    for(const section of sections){
      if(section.mode!=='FREE'||!section.path||!fresh.has(section.path.segmentId)){runs.push([]);continue;}
      const run=runs.at(-1),end=run?.at(-1)?.coordinates.at(-1),start=section.coordinates[0]!;
      if(run&&end&&end[0]===start[0]&&end[1]===start[1])run.push(section);else runs.push([section]);
    }
    for(const run of runs)if(run.length)await attachTrailRun(client,actor,mutationId,run);
  }
  if(changed.length)await refreshPathOwners(client,actor,mutationId,changed,owner??undefined);
}

/** A run that touches an existing RockDev trail becomes a branch of it; otherwise it is one new trail, identified by its
 * first section (or `trailId`, for a guide trail restored over a section whose earlier trail was retired). */
export async function attachTrailRun(client:PoolClient,actor:string,mutationId:string,run:C.ApproachSection[],trailId?:string){
  const ends=[run[0]!.coordinates[0]!,run.at(-1)!.coordinates.at(-1)!],at=new Date().toISOString();
  const touching=(await client.query<{payload:C.TrailRecord}>(`SELECT payload FROM rockdev.authored_trails WHERE retired_at IS NULL
    AND payload ? 'sections' AND EXISTS(SELECT 1 FROM ST_DumpPoints(geometry) vertex WHERE ST_Equals(vertex.geom,ST_SetSRID(ST_MakePoint($1,$2),4326))
      OR ST_Equals(vertex.geom,ST_SetSRID(ST_MakePoint($3,$4),4326)))
    ORDER BY id LIMIT 1 FOR UPDATE`,[...ends[0]!,...ends[1]!])).rows[0];
  let trail:C.TrailRecord;
  if(touching){const current=C.TrailRecordSchema.parse(touching.payload),sections=[...current.sections!,...run];
    trail=C.updateTrailRecord(current,actor,current.revision,{...C.trailFields(current),sections,difficulty:C.pathDifficulty(sections).difficulty,
      geometry:C.trailGeometryFromSections(sections)},at);
    await client.query(`UPDATE rockdev.authored_trails SET revision=$2,geometry=ST_SetSRID(ST_GeomFromGeoJSON($3),4326),payload=$4::jsonb WHERE id=$1`,
      [trail.trailId,trail.revision,JSON.stringify(trail.geometry),C.canonicalJson(trail)]);
  }else{
    // The first section's identity keeps retries and replays converging on the same trail.
    const id=trailId??(run[0]!.mode==='FREE'?run[0]!.path!.segmentId:crypto.randomUUID()),geometry=C.trailGeometryFromSections(run);
    trail=C.createTrailRecord(actor,id,{name:await automaticPathName(client,'TRAIL',id,[],C.trailMidpoint(geometry)),
      notes:'',difficulty:C.pathDifficulty(run).difficulty,geometry,sections:run},at);
    await client.query(`INSERT INTO rockdev.authored_trails(id,revision,geometry,payload) VALUES($1,1,ST_SetSRID(ST_GeomFromGeoJSON($2),4326),$3::jsonb)`,
      [id,JSON.stringify(trail.geometry),C.canonicalJson(trail)]);
  }
  await client.query(`INSERT INTO rockdev.authored_trail_revisions(trail_id,revision,actor_user_id,mutation_id,payload,payload_sha256) VALUES($1,$2,$3,$4,$5::jsonb,$6)`,
    [trail.trailId,trail.revision,actor,mutationId,C.canonicalJson(trail),pathDigest(trail)]);
  for(const section of run)if(section.mode==='FREE'&&section.path)await client.query(`INSERT INTO rockdev.path_segment_uses(owner_kind,owner_id,owner_revision,segment_id,segment_revision)
    VALUES('TRAIL',$1,$2,$3,$4) ON CONFLICT DO NOTHING`,[trail.trailId,trail.revision,section.path.segmentId,section.path.revision]);
}
