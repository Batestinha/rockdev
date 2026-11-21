import {createHash,randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import * as C from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {OsmClient} from './osm-client.js';
import {bindApproachSectors} from './approach-endpoint-service.js';
import {assertNotOsmOwned} from './path-section-service.js';
import {GUIDE_IMPORTER} from './guide-importer.js';
import {ApproachTrailRequestSchema,ApproachTrailProofSchema,APPROACH_TRAIL_READ_METRES} from '@topomare/rockexplorer/climbing/approach-network';
type Db=Pick<PoolClient,'query'>;
const sha=(v:unknown)=>createHash('sha256').update(C.canonicalJson(v)).digest('hex');
const conflict=(message:string):never=>{throw new C.RockdevTrailError('revision_conflict',message);};
export async function lockPathNetwork(db:Db){
  // Same ordering as approach writes; trail writes take these before row locks.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('shared-approach-write.v3',0))");
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:path-authoring',0))");
}
export async function pathNetworkHead(db:Db,id:string){
  const row=(await db.query<{payload:unknown;superseded_by:string[]}>('SELECT payload,superseded_by FROM rockdev.path_network_sections WHERE segment_id=$1',[C.UuidSchema.parse(id)])).rows[0];
  return row?{record:C.PathNetworkSectionSchema.parse(row.payload),children:row.superseded_by}:undefined;
}
export async function pathNetworkLeaves(db:Db,id:string,seen=new Set<string>()):Promise<C.PathNetworkSection[]>{
  if(seen.has(id)||seen.size>=128)throw Error('Shared path replacement exceeds its bounded ancestry');seen.add(id);
  const head=await pathNetworkHead(db,id);if(!head)return [];
  if(!head.children.length)return [head.record];
  const result:C.PathNetworkSection[]=[];for(const child of head.children)result.push(...await pathNetworkLeaves(db,child,seen));return result;
}
/** Approaches are ordered routes and must stay connected end to end; trails may branch (`ordered=false`). */
export async function resolveNetworkSections(db:Db,sections:C.ApproachSection[],ordered=true):Promise<C.ApproachSection[]>{
  const resolved:C.ApproachSection[]=[];
  for(const section of sections){
    // A FOLLOW section's connectors are separate pieces (one per snapped point), not one ordered line.
    if(section.mode==='FOLLOW'){resolved.push({...section,connectors:(await resolveNetworkSections(db,section.connectors,false)).filter((s):s is Extract<C.ApproachSection,{mode:'FREE'}>=>s.mode==='FREE')});continue;}
    if(!section.path){resolved.push(section);continue;}
    const leaves=await pathNetworkLeaves(db,section.path.segmentId);
    if(!leaves.length){resolved.push(section);continue;}
    try{resolved.push(...C.resolvePathTraversal(section,leaves));}
    catch(error){throw Error(`${error instanceof Error?error.message:String(error)} (path section ${section.path.segmentId})`);}
  }
  if(ordered)C.joinApproachCoordinates(resolved.map(s=>s.coordinates));return resolved;
}
/** Called in the owner's transaction. Immutable path metadata stays independent
 * of the node projection; a topology-only migration never rewrites receipts. */
export async function retainNetworkHead(db:Db,record:C.PathSegmentRecord,topology?:C.PathTopology,editingIds:string[]=[]){
  const previous=await pathNetworkHead(db,record.metadata.segmentId);
  if(previous?.children.length)conflict('This section has been split. Refresh the path before editing it.');
  const effective=topology??previous?.record.topology??C.defaultPathTopology(record.metadata.segmentId,record.coordinates);
  if(effective.nodeIds.length!==record.coordinates.length)conflict('Path vertices and shared node references differ.');
  const value=C.PathNetworkSectionSchema.parse({...record,topology:effective});
  const positions=new Map<string,string>();for(const [index,id] of effective.nodeIds.entries()){
    const point=C.canonicalJson(record.coordinates[index]);if(positions.has(id)&&positions.get(id)!==point)conflict('Every occurrence of a shared node must have the same position.');positions.set(id,point);
  }
  if(previous&&record.metadata.revision<previous.record.metadata.revision)return previous.record;
  for(const [i,nodeId] of effective.nodeIds.entries()){
    const coordinate=record.coordinates[i]!,old=(await db.query<{coordinate:C.ApproachCoordinate}>('SELECT coordinate FROM rockdev.path_network_nodes WHERE node_id=$1',[nodeId])).rows[0];
    if(old&&C.canonicalJson(old.coordinate)!==C.canonicalJson(coordinate)){
      const users=(await db.query<{segment_id:string}>(`SELECT segment_id FROM rockdev.path_network_sections WHERE superseded_by='{}' AND segment_id<>$1 AND NOT(segment_id=ANY($3::uuid[])) AND payload->'topology'->'nodeIds' ? $2 LIMIT 1`,[record.metadata.segmentId,nodeId,editingIds])).rows;
      if(users.length)conflict('This is a shared junction. Keep it connected and edit the adjoining physical paths together.');
      await db.query('UPDATE rockdev.path_network_nodes SET coordinate=$2::jsonb,revision=revision+1 WHERE node_id=$1',[nodeId,JSON.stringify(coordinate)]);
    }else if(!old)await db.query('INSERT INTO rockdev.path_network_nodes(node_id,coordinate) VALUES($1,$2::jsonb)',[nodeId,JSON.stringify(coordinate)]);
  }
  await db.query(`INSERT INTO rockdev.path_network_sections(segment_id,revision,payload,geometry) VALUES($1,$2,$3::jsonb,ST_SetSRID(ST_GeomFromGeoJSON($4),4326))
    ON CONFLICT(segment_id) DO UPDATE SET revision=$2,payload=$3::jsonb,geometry=ST_SetSRID(ST_GeomFromGeoJSON($4),4326)`,
    [record.metadata.segmentId,record.metadata.revision,C.canonicalJson(value),JSON.stringify({type:'LineString',coordinates:record.coordinates})]);
  return value;
}
export async function normalizePathTopology(db:Db,sections:C.ApproachSection[]){
  let last:{id:string;coordinate:C.ApproachCoordinate;section:Extract<C.ApproachSection,{mode:'FREE'}>;existing:boolean}|undefined;
  for(const s of sections){if(s.mode==='FOLLOW'){await normalizePathTopology(db,s.connectors);last=undefined;continue;}
    delete s.backing;delete s.networkIssue;
    if(!s.path){last=undefined;continue;}
    const old=await pathNetworkHead(db,s.path.segmentId);
    if(old&&!old.children.length&&s.path.revision===old.record.metadata.revision){
      if(s.traversal&&'fromFraction' in s.traversal&&s.traversal.anchors){
        const [partial]=C.resolvePathTraversal(s,[old.record]);
        if(partial?.mode!=='FREE'||!partial.traversal||partial.coordinates.length!==s.coordinates.length||
          partial.coordinates.some((p,i)=>C.approachLength([p,s.coordinates[i]!])>.01))
          conflict('Refresh the saved traversal of this shared path.');
        // The two endpoints can lie inside physical edges. Their source junctions and fractions are the topology.
        if(partial?.mode==='FREE'&&partial.traversal){s.traversal=partial.traversal;s.coordinates=partial.coordinates;}
        delete s.topology;last=undefined;continue;
      }
      const expected=s.traversal?C.resolvePathTraversal(s,[old.record])[0]:{mode:'FREE' as const,topology:old.record.topology};
      if(expected?.mode!=='FREE'||!expected.topology)throw new C.RockdevTrailError('revision_conflict','Refresh this shared path before using it.');
      if(s.topology&&C.canonicalJson(s.topology.nodeIds)!==C.canonicalJson(expected.topology.nodeIds))conflict('A retained path revision cannot change its junction identities.');
      s.topology=structuredClone(expected.topology);
    }
    if(!s.topology&&old&&s.traversal){
      const resolved=C.resolvePathTraversal(s,[old.record]);if(resolved.length===1&&resolved[0]!.mode==='FREE')s.topology=resolved[0]!.topology;
    }
    s.topology??=old?.record.topology??C.defaultPathTopology(s.path.segmentId,s.coordinates);
    // Only an explicit consecutive join in this saved path shares a new node.
    if(!old&&last&&C.canonicalJson(last.coordinate)===C.canonicalJson(s.coordinates[0]!))s.topology.nodeIds[0]=last.id;
    if(old&&last&&!last.existing&&C.canonicalJson(last.coordinate)===C.canonicalJson(s.coordinates[0]!))last.section.topology!.nodeIds[last.section.topology!.nodeIds.length-1]=s.topology.nodeIds[0]!;
    last={id:s.topology.nodeIds.at(-1)!,coordinate:s.coordinates.at(-1)!,section:s,existing:!!old};
  }
}
async function retainOwnerUses(db:Db,kind:string,id:string,revision:number,sections:C.ApproachSection[]){
  for(const s of sections.flatMap(s=>s.mode==='FREE'?[s]:s.connectors))if(s.path)await db.query(`INSERT INTO rockdev.path_segment_uses(owner_kind,owner_id,owner_revision,segment_id,segment_revision)
   VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[kind,id,revision,s.path.segmentId,s.path.revision]);
}
/** Automatic propagation appends owner history and preserves memberships and notes. */
export async function refreshPathOwners(db:Db,actor:string,mutationId:string,ids:string[],skip?:{kind:string;id:string}){
  const owners=(await db.query<{owner_kind:string;owner_id:string}>(`SELECT DISTINCT owner_kind,owner_id FROM rockdev.path_segment_uses
    WHERE segment_id=ANY($1::uuid[]) ORDER BY owner_kind,owner_id LIMIT 4097`,[ids])).rows;
  if(owners.length>4096)throw Error('This edit affects more than 4096 saved paths; use a bounded network maintenance operation.');
  for(const owner of owners){if(skip?.kind===owner.owner_kind&&skip.id===owner.owner_id)continue;
   try{
    if(owner.owner_kind==='TRAIL'){
      const row=(await db.query<{payload:C.TrailRecord}>('SELECT payload FROM rockdev.authored_trails WHERE id=$1 AND retired_at IS NULL FOR UPDATE',[owner.owner_id])).rows[0];if(!row?.payload.sections)continue;
      const sections=await resolveNetworkSections(db,row.payload.sections,false);if(C.canonicalJson(sections)===C.canonicalJson(row.payload.sections))continue;
      const current=C.TrailRecordSchema.parse(row.payload);
      const record=C.updateTrailRecord(current,actor,current.revision,{...C.trailFields(current),sections,difficulty:C.pathDifficulty(sections).difficulty,geometry:C.trailGeometryFromSections(sections)},new Date().toISOString());
      await db.query(`UPDATE rockdev.authored_trails SET revision=$2,payload=$3::jsonb,geometry=ST_SetSRID(ST_GeomFromGeoJSON($4),4326) WHERE id=$1`,[record.trailId,record.revision,C.canonicalJson(record),JSON.stringify(record.geometry)]);
      await db.query('INSERT INTO rockdev.authored_trail_revisions(trail_id,revision,actor_user_id,mutation_id,payload,payload_sha256) VALUES($1,$2,$3,$4,$5::jsonb,$6)',[record.trailId,record.revision,actor,mutationId,C.canonicalJson(record),sha(record)]);
      await retainOwnerUses(db,'TRAIL',record.trailId,record.revision,sections);
    }else{
      const row=(await db.query<{payload:C.ApproachRecordV3;record_revision:string}>(`SELECT payload,record_revision::text FROM rockdev.shared_approaches WHERE id=$1 AND retired_at IS NULL AND access_schema_version=3 FOR UPDATE`,[owner.owner_id])).rows[0];if(!row)continue;
      const record=C.ApproachRecordV3Schema.parse(row.payload),changed=new Set<string>();
      for(const segment of record.segments){const sections=await resolveNetworkSections(db,segment.sections);
        if(C.canonicalJson(sections)!==C.canonicalJson(segment.sections)){segment.sections=sections;segment.revision++;changed.add(segment.segmentId);}}
      if(!changed.size)continue;
      const component=async(kind:string,id:string,revision:number,payload:unknown)=>db.query(`INSERT INTO rockdev.shared_approach_component_revisions
       (approach_id,component_kind,component_id,revision,representation_version,payload,payload_sha256,actor_user_id,mutation_id)
       VALUES($1,$2,$3,$4,3,$5::jsonb,$6,$7,$8)`,[record.approachId,kind,id,revision,C.canonicalJson(payload),sha(payload),actor,mutationId]);
      for(const segment of record.segments)if(changed.has(segment.segmentId))await component('SEGMENT',segment.segmentId,segment.revision,{sections:segment.sections});
      for(const path of record.paths)if(path.segmentIds.some(id=>changed.has(id))){
        const coordinates=C.joinApproachCoordinates(path.segmentIds.map(id=>C.joinApproachCoordinates(record.segments.find(s=>s.segmentId===id)!.sections.map(s=>s.coordinates))));
        if(record.parkingId&&C.canonicalJson(coordinates[0])!==C.canonicalJson(path.coordinates[0]))conflict('Keep the exact parking start when editing a shared path.');
        path.coordinates=coordinates;path.distanceMetres=C.approachLength(coordinates);path.geometryRevision++;
        path.characteristics=path.characteristics.map(c=>({...c,status:'NEEDS_REVIEW'}));
        await component('GEOMETRY',path.pathId,path.geometryRevision,{segmentIds:path.segmentIds,segments:path.segmentIds.map(id=>({segmentId:id,revision:record.segments.find(s=>s.segmentId===id)!.revision})),coordinates,distanceMetres:path.distanceMetres});
      }
      await bindApproachSectors(db,record,row.payload);
      C.ApproachRecordV3Schema.parse(record);const revision=Number(row.record_revision)+1;
      await db.query('UPDATE rockdev.shared_approaches SET payload=$2::jsonb,record_revision=$3 WHERE id=$1',[record.approachId,C.canonicalJson(record),revision]);
      await db.query('INSERT INTO rockdev.shared_approach_revisions(approach_id,record_revision,actor_user_id,mutation_id,payload,payload_sha256) VALUES($1,$2,$3,$4,$5::jsonb,$6)',[record.approachId,revision,actor,mutationId,C.canonicalJson(record),sha(record)]);
      await retainOwnerUses(db,'APPROACH',record.approachId,revision,record.segments.flatMap(s=>s.sections));
      await db.query('UPDATE rockdev.development_place_containers SET aggregate_revision=aggregate_revision+1,updated_at=clock_timestamp() WHERE id=ANY($1::uuid[])',[[...new Set(record.owners.map(o=>o.sectorId))]]);
    }
   }catch(error){
    // Another saved trail or approach shares the edited sections; say which one could not follow instead of a bare 500.
    if(error instanceof C.RockdevTrailError)throw error;
    const name=(await db.query<{name:string|null}>(owner.owner_kind==='TRAIL'?"SELECT payload->>'name' name FROM rockdev.authored_trails WHERE id=$1":
      "SELECT payload->>'name' name FROM rockdev.shared_approaches WHERE id=$1",[owner.owner_id])).rows[0]?.name;
    conflict(`The saved ${owner.owner_kind==='TRAIL'?'trail':'approach'} ${name??owner.owner_id.slice(0,8)} could not follow this change (${error instanceof Error?error.message:String(error)}). Edit it first, or keep this edit off its path.`);
   }
  }
}
/** Live trails and approaches using each section, named by their own name or retained automatic name; trails first. */
async function pathNetworkOwners(db:DatabasePool,ids:readonly string[]):Promise<C.PathNetworkOwners>{
 if(!ids.length)return {};
 const rows=(await db.query<{segment_id:string;kind:'TRAIL'|'APPROACH';id:string;name:string|null}>(`SELECT DISTINCT used.segment_id,used.owner_kind kind,used.owner_id id,
   coalesce(nullif(btrim(coalesce(trail.payload->>'name',approach.payload->>'name')),''),automatic.generated_name) name
  FROM rockdev.path_segment_uses used
  LEFT JOIN rockdev.authored_trails trail ON used.owner_kind='TRAIL' AND trail.id=used.owner_id AND trail.revision=used.owner_revision AND trail.retired_at IS NULL
  LEFT JOIN rockdev.shared_approaches approach ON used.owner_kind='APPROACH' AND approach.id=used.owner_id AND approach.record_revision=used.owner_revision AND approach.retired_at IS NULL
  LEFT JOIN rockdev.automatic_path_names automatic ON automatic.kind=used.owner_kind AND automatic.record_id=used.owner_id
  WHERE used.segment_id=ANY($1::uuid[]) AND (trail.id IS NOT NULL OR approach.id IS NOT NULL)
  ORDER BY used.segment_id,kind DESC,name`,[ids])).rows;
 const owners:C.PathNetworkOwners={};
 for(const row of rows){const list=owners[row.segment_id]??=[];if(list.length<16)list.push({kind:row.kind,id:row.id,name:row.name});}
 return owners;
}

export class PathNetworkService{
 constructor(private pool:DatabasePool,private osm:OsmClient){}
 /** The climbing owner reads the same current network as the editor. Never publish a truncated
  * selection as an empty network: that would turn a temporary read failure into an off-path shortcut. */
 async approachTrails(raw:unknown){
  const request=ApproachTrailRequestSchema.parse(raw),[x,y]=request.point,dy=APPROACH_TRAIL_READ_METRES/111_000,
   dx=dy/Math.max(.08,Math.cos(y*Math.PI/180)),xs=[x,...request.trace?.map(p=>p[0])??[]],ys=[y,...request.trace?.map(p=>p[1])??[]],
   selection=await this.list({bbox:[Math.max(-180,Math.min(...xs)-dx),Math.max(-85,Math.min(...ys)-dy),Math.min(180,Math.max(...xs)+dx),Math.min(85,Math.max(...ys)+dy)],limit:128});
  if(selection.nextCursor)throw Object.assign(Error('Authored trail selection exceeds its bound'),{statusCode:413});
  const issuedAt=new Date().toISOString(),proof={schemaVersion:1 as const,request,issuedAt,
   expiresAt:new Date(Date.parse(issuedAt)+60_000).toISOString(),sections:selection.sections.map(s=>({mode:'FREE' as const,
    path:s.metadata,topology:s.topology,coordinates:s.coordinates,backing:'ROCKDEV' as const}))};
  if(Buffer.byteLength(JSON.stringify(proof))>4*1024*1024-1024)throw Object.assign(Error('Authored trail selection exceeds its byte bound'),{statusCode:413});
  return ApproachTrailProofSchema.parse({...proof,proofSha256:sha(proof)});
 }
 async get(id:string){const record=await pathNetworkHead(this.pool,id);if(!record)throw Error('Shared path not found');
  return {...record.record,children:record.children,owners:(await pathNetworkOwners(this.pool,[id]))[id]??[]};}
 async list(raw:unknown={}){
  // Keep unowned sections and sections with a current live owner available.
  // Retired-only sections retain their history but leave nearby join choices.
  // A section whose current revision a guide import wrote is never offered (user 11-21): it stays with its walk for survey
  // updates, but no one draws, joins or routes on an import's reading. A person's edit of it (a survey) makes it theirs.
  const q=C.PathNetworkQuerySchema.parse(raw),b=q.bbox??[null,null,null,null];
  const rows=(await this.pool.query<{payload:unknown}>(`SELECT payload FROM rockdev.path_network_sections network WHERE superseded_by='{}'
   AND NOT EXISTS(SELECT 1 FROM rockdev.path_segment_revisions written WHERE written.segment_id=network.segment_id
    AND written.revision=network.revision AND written.actor_user_id=$8::uuid)
   AND (NOT EXISTS(SELECT 1 FROM rockdev.path_segment_uses used WHERE used.segment_id=network.segment_id)
    OR EXISTS(SELECT 1 FROM rockdev.path_segment_uses used
     LEFT JOIN rockdev.authored_trails trail ON used.owner_kind='TRAIL' AND trail.id=used.owner_id
      AND trail.revision=used.owner_revision AND trail.retired_at IS NULL
     LEFT JOIN rockdev.shared_approaches approach ON used.owner_kind='APPROACH' AND approach.id=used.owner_id
      AND approach.record_revision=used.owner_revision AND approach.retired_at IS NULL
     WHERE used.segment_id=network.segment_id AND (trail.id IS NOT NULL OR approach.id IS NOT NULL)))
   AND ($1::uuid IS NULL OR segment_id>$1) AND ($2::text IS NULL OR strpos(lower(coalesce(payload->'metadata'->'attributes'->>'realName',payload->'metadata'->'attributes'->'tags'->>'name','')),lower($2))>0)
   AND ($3::float8 IS NULL OR ST_Intersects(geometry,ST_MakeEnvelope($3,$4,$5,$6,4326))) ORDER BY segment_id LIMIT $7`,[q.cursor??null,q.search??null,...b,q.limit+1,GUIDE_IMPORTER])).rows;
  const values=rows.map(r=>C.PathNetworkSectionSchema.parse(r.payload)),sections=values.slice(0,q.limit);
  return {sections,owners:await pathNetworkOwners(this.pool,sections.map(s=>s.metadata.segmentId)),nextCursor:values.length>q.limit?values[q.limit-1]!.metadata.segmentId:null};
 }
 async edit(actor:string,raw:unknown){const input=C.PathNetworkEditSchema.parse(raw),db=await this.pool.connect();
  try{await db.query('BEGIN');await db.query("SET LOCAL statement_timeout='30s'");await lockPathNetwork(db);
   const prior=(await db.query<{actor_user_id:string;request_sha256:string;response:unknown}>('SELECT actor_user_id,request_sha256,response FROM rockdev.path_network_mutations WHERE mutation_id=$1',[input.mutationId])).rows[0];
   if(prior){if(prior.actor_user_id!==actor||prior.request_sha256!==sha(input))conflict('This edit identity belongs to different changes');await db.query('COMMIT');return prior.response;}
   const records:C.PathNetworkSection[]=[],editingIds=input.upserts.map(s=>s.metadata.segmentId),positions=new Map<string,string>();
   for(const value of input.upserts)for(const [i,id] of value.topology.nodeIds.entries()){
    const coordinate=C.canonicalJson(value.coordinates[i]);if(positions.has(id)&&positions.get(id)!==coordinate)conflict('Connected sections must agree on every shared junction');positions.set(id,coordinate);
   }
   await assertNotOsmOwned(db,[...input.upserts.map(u=>u.metadata.segmentId),...input.replacements.map(r=>r.segmentId)]);
   for(const value of input.upserts){const old=await pathNetworkHead(db,value.metadata.segmentId);
    if((old?.record.metadata.revision??0)!==value.expectedRevision||old?.children.length)conflict('The shared section changed. Compare the current path with your draft.');
    if(value.metadata.revision!==value.expectedRevision+1)conflict('A physical path edit must advance its revision once');
    if(old&&old.record.metadata.sources.some(s=>!value.metadata.sources.some(v=>v.sourceId===s.sourceId&&v.edition===s.edition&&(s.permission!=='BLOCKED'||v.permission==='BLOCKED'))))conflict('Keep the complete source history when editing a shared path');
    if(old&&old.record.metadata.derivedFrom.some(s=>!value.metadata.derivedFrom.some(v=>v.segmentId===s.segmentId&&v.revision===s.revision)))conflict('Keep the complete ancestry when editing a shared path');
    const {metadata,coordinates}=value,record=C.PathSegmentRecordSchema.parse({metadata,coordinates,sha256:sha({metadata,coordinates}),actorUserId:actor,createdAt:input.observedAt});
    await db.query('INSERT INTO rockdev.path_segment_revisions(segment_id,revision,payload,payload_sha256,actor_user_id,mutation_id) VALUES($1,$2,$3::jsonb,$4,$5,$6)',[metadata.segmentId,metadata.revision,C.canonicalJson(record),record.sha256,actor,input.mutationId]);
    records.push(await retainNetworkHead(db,record,value.topology,editingIds));
   }
   for(const replacement of input.replacements){const parent=await pathNetworkHead(db,replacement.segmentId);
    if(!parent||parent.children.length||parent.record.metadata.revision!==replacement.expectedRevision)conflict('The section changed before it could be split');
    const children=replacement.children.map(id=>records.find(r=>r.metadata.segmentId===id));if(children.some(c=>!c))throw Error('A split must supply every replacement section');
    C.validatePathReplacement(parent!.record,children as C.PathNetworkSection[]);
    for(const child of children)if(!child!.metadata.derivedFrom.some(p=>p.segmentId===replacement.segmentId&&p.revision===replacement.expectedRevision))throw Error('Split sections must retain their source ancestry');
    await db.query('UPDATE rockdev.path_network_sections SET superseded_by=$2::uuid[] WHERE segment_id=$1',[replacement.segmentId,replacement.children]);
   }
   await refreshPathOwners(db,actor,input.mutationId,[...records.map(r=>r.metadata.segmentId),...input.replacements.map(r=>r.segmentId)]);
   const response={mutationId:input.mutationId,sections:records};await db.query('INSERT INTO rockdev.path_network_mutations(mutation_id,actor_user_id,request_sha256,request,response) VALUES($1,$2,$3,$4::jsonb,$5::jsonb)',[input.mutationId,actor,sha(input),C.canonicalJson(input),C.canonicalJson(response)]);
   await db.query("INSERT INTO rockdev.path_network_events(mutation_id,actor_user_id,action,payload) VALUES($1,$2,'EDIT',$3::jsonb)",[input.mutationId,actor,C.canonicalJson(response)]);
   await db.query('COMMIT');return response;
  }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
 }
 async importOsm(actor:string,raw:unknown){const input=C.PathNetworkImportSchema.parse(raw);if(input.origin!==this.osm.origin)throw Error('Choose the active OSM server');
  const elements=C.OsmElementSchema.array().max(10000).parse(JSON.parse(await this.osm.request(`/api/0.6/way/${input.wayId}/full.json`)).elements),way=elements.find(e=>e.type==='way'&&e.id===input.wayId);
  if(!way||way.type!=='way'||!way.tags?.highway||way.tags.area==='yes')throw Error('Choose an existing linear path or road');
  const id=C.osmPathIdentity(input.origin,'way',way.id),existing=await pathNetworkHead(this.pool,id);
  if(existing)return existing.record;
  const nodes=way.nodes.map(id=>{const n=elements.find(e=>e.type==='node'&&e.id===id);if(!n||n.type!=='node')throw Error('OSM omitted a required node');return n;});
  const metadata:C.PathSectionMetadata={schemaVersion:1,segmentId:id,revision:1,classification:'PHYSICAL_PATH',
   sources:[{sourceId:'openstreetmap',edition:input.origin,kind:'OSM',permission:'ALLOWED',permissionReference:'https://www.openstreetmap.org/copyright',recordedAt:input.observedAt}],
   evidence:{method:'UNKNOWN',notes:'',photoIds:[]},attributes:{tags:way.tags},derivedFrom:[]};
  await this.edit(actor,{mutationId:input.mutationId,observedAt:input.observedAt,replacements:[],upserts:[{expectedRevision:0,metadata,
   coordinates:nodes.map(n=>[n.lon,n.lat]),topology:{nodeIds:nodes.map(n=>C.osmPathIdentity(input.origin,'node',n.id)),osm:{origin:input.origin,wayId:way.id,version:way.version,nodeIds:way.nodes}}}]});
  return (await pathNetworkHead(this.pool,id))!.record;
 }
 async nearbyOsm(raw:unknown){
  const input=C.PathNetworkQuerySchema.parse(raw),b=input.bbox;if(!b||b[2]<=b[0]||b[3]<=b[1]||(b[2]-b[0])*(b[3]-b[1])>.0004)throw Error('Zoom in to choose a nearby OSM path');
  const elements=C.OsmElementSchema.array().max(10000).parse(JSON.parse(await this.osm.request('/api/0.6/map.json?bbox='+b.join(','))).elements);
  return {origin:this.osm.origin,ways:elements.filter(e=>e.type==='way'&&C.pedestrianDirection(e.tags??{})).slice(0,100).map(way=>({id:way.id,tags:way.tags??{}}))};
 }
}
