import {createHash} from 'node:crypto';
import {automaticPathName} from './automatic-path-name.js';
import type {PoolClient} from 'pg';
import * as C from '@topomare/rockdev-contracts';
import {pathNetworkHead,retainNetworkHead,refreshPathOwners} from './path-network-service.js';
export const pathDigest=(value:unknown)=>createHash('sha256').update(C.canonicalJson(value)).digest('hex');
const sourceKey=(s:C.PathSource)=>`${s.sourceId}:${s.edition}`;
/** Runs inside the owning mutation: a receipt cannot acknowledge half a path. */
export async function retainPathSections(client:PoolClient,actor:string,mutationId:string,sections:C.ApproachSection[],
  owner:{kind:'TRAIL'|'APPROACH';id:string;revision:number},materializeTrail=owner.kind==='APPROACH'){
  const authored=sections.flatMap(s=>s.mode==='FREE'?[s]:s.connectors).filter(s=>s.path)
    .sort((a,b)=>a.path!.segmentId.localeCompare(b.path!.segmentId)||a.path!.revision-b.path!.revision);
  if(authored.length)await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:path-authoring',0))");
  const changed:string[]=[];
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
      if(head&&head.payload.metadata.sources.some(s=>!metadata.sources.some(v=>sourceKey(s)===sourceKey(v)&&
        (s.permission!=='BLOCKED'||v.permission==='BLOCKED'))))throw new C.RockdevTrailError('revision_conflict','Source history must be retained when editing geometry.');
      if(head&&head.payload.metadata.derivedFrom.some(parent=>!metadata.derivedFrom.some(p=>p.segmentId===parent.segmentId&&p.revision===parent.revision)))
        throw new C.RockdevTrailError('revision_conflict','Geometry ancestry must be retained when editing a shared section.');
      const value={metadata,coordinates:section.coordinates},sha256=pathDigest(value);
      const record=C.PathSegmentRecordSchema.parse({...value,sha256,actorUserId:actor,createdAt:new Date().toISOString()});
      await client.query(`INSERT INTO rockdev.path_segment_revisions(segment_id,revision,payload,payload_sha256,actor_user_id,mutation_id) VALUES($1,$2,$3::jsonb,$4,$5,$6)`,
        [segmentId,revision,C.canonicalJson(record),sha256,actor,mutationId]);
      await retainNetworkHead(client,record,section.topology);changed.push(segmentId);
      if(materializeTrail&&metadata.classification!=='OFF_PATH'){
        // Stable section identity makes retries and reuse converge on one trail.
        const existing=(await client.query<{payload:C.TrailRecord}>('SELECT payload FROM rockdev.authored_trails WHERE id=$1 FOR UPDATE',[segmentId])).rows[0];
        const fields:C.TrailFields={name:existing?.payload.name??await automaticPathName(client,'TRAIL',segmentId,[],section.coordinates[Math.floor(section.coordinates.length/2)]),notes:metadata.evidence.notes,difficulty:C.pathDifficulty([{mode:'FREE',path:metadata,coordinates:section.coordinates}]).difficulty,
          geometry:{type:'LineString',coordinates:section.coordinates},sections:[section]};
        const trail=existing?C.updateTrailRecord(existing.payload,actor,existing.payload.revision,fields,record.createdAt):C.createTrailRecord(actor,segmentId,fields,record.createdAt);
        if(existing)await client.query(`UPDATE rockdev.authored_trails SET revision=$2,geometry=ST_SetSRID(ST_GeomFromGeoJSON($3),4326),payload=$4::jsonb WHERE id=$1`,
          [segmentId,trail.revision,JSON.stringify(trail.geometry),C.canonicalJson(trail)]);
        else await client.query(`INSERT INTO rockdev.authored_trails(id,revision,geometry,payload) VALUES($1,1,ST_SetSRID(ST_GeomFromGeoJSON($2),4326),$3::jsonb)`,[segmentId,JSON.stringify(trail.geometry),C.canonicalJson(trail)]);
        await client.query(`INSERT INTO rockdev.authored_trail_revisions(trail_id,revision,actor_user_id,mutation_id,payload,payload_sha256) VALUES($1,$2,$3,$4,$5::jsonb,$6)`,
          [segmentId,trail.revision,actor,mutationId,C.canonicalJson(trail),pathDigest(trail)]);
        await client.query(`INSERT INTO rockdev.path_segment_uses(owner_kind,owner_id,owner_revision,segment_id,segment_revision) VALUES('TRAIL',$1,$2,$1,$3) ON CONFLICT DO NOTHING`,[segmentId,trail.revision,revision]);
      }
    }
    await client.query(`INSERT INTO rockdev.path_segment_uses(owner_kind,owner_id,owner_revision,segment_id,segment_revision) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
      [owner.kind,owner.id,owner.revision,segmentId,revision]);
  }
  if(changed.length)await refreshPathOwners(client,actor,mutationId,changed,owner);
}
