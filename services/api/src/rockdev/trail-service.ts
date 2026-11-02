import {retainPathSections} from './path-section-service.js';
import {lockPathNetwork,normalizePathTopology,pathNetworkHead} from './path-network-service.js';
import {decorateTrailOsm,pathPromotionStates,trailFullyPromoted} from './path-promotion-service.js';
import {automaticPathName,retainedAutomaticName} from './automatic-path-name.js';
import type {ApproachNetworkService} from './approach-network-service.js';
import {createHash} from 'node:crypto';
import * as C from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {PoolClient} from 'pg';
import type {z} from 'zod';

const digest=(value:unknown)=>createHash('sha256').update(C.canonicalJson(value)).digest('hex');
type Action='CREATE'|'UPDATE'|'RETIRE';
type Db=Pick<PoolClient,'query'>;
/** Insert junctions where trail sections touch; a saved line that gains a vertex becomes its next revision. */
async function joinSections(db:Db,sections:C.ApproachSection[]){
  // Lines confirmed in OSM never receive a RockDev junction.
  const states=await pathPromotionStates(db,sections.flatMap(s=>s.mode==='FREE'&&s.path?[s.path.segmentId]:[]));
  for(const [i,s] of sections.entries())if(s.mode==='FREE'&&s.path&&states.get(s.path.segmentId)?.backing==='OSM')sections[i]={...s,backing:'OSM'};
  const changed=C.joinTrailSections(sections);
  for(const [i,s] of sections.entries())if(s.mode==='FREE'&&s.backing){const {backing:_backing,...rest}=s;sections[i]=rest;}
  for(const id of changed){
    const index=sections.findIndex(s=>s.mode==='FREE'&&s.path?.segmentId===id),section=sections[index] as Extract<C.ApproachSection,{mode:'FREE'}>;
    const head=await pathNetworkHead(db,id);
    if(head&&head.record.metadata.revision===section.path!.revision)sections[index]={...section,path:{...section.path!,revision:section.path!.revision+1}};
  }
}
async function writeTrail(db:Db,actor:string,mutationId:string,record:C.TrailRecord,created=false){
  if(created)await db.query(`INSERT INTO rockdev.authored_trails(id,revision,geometry,payload) VALUES($1,$2,ST_SetSRID(ST_GeomFromGeoJSON($3),4326),$4::jsonb)`,
    [record.trailId,record.revision,JSON.stringify(record.geometry),C.canonicalJson(record)]);
  else await db.query(`UPDATE rockdev.authored_trails SET revision=$2,geometry=ST_SetSRID(ST_GeomFromGeoJSON($3),4326),payload=$4::jsonb,retired_at=$5 WHERE id=$1`,
    [record.trailId,record.revision,JSON.stringify(record.geometry),C.canonicalJson(record),record.retiredAt]);
  await db.query(`INSERT INTO rockdev.authored_trail_revisions(trail_id,revision,actor_user_id,mutation_id,payload,payload_sha256) VALUES($1,$2,$3,$4,$5::jsonb,$6)`,
    [record.trailId,record.revision,actor,mutationId,C.canonicalJson(record),digest(record)]);
}
export class RockdevTrailService{
  constructor(private readonly pool:DatabasePool,private readonly network?:ApproachNetworkService){}
  async get(trailId:string,client:Pick<PoolClient,'query'>=this.pool,presentation=true){
    C.UuidSchema.parse(trailId);
    const row=(await client.query<{payload:unknown}>('SELECT payload FROM rockdev.authored_trails WHERE id=$1',[trailId])).rows[0];
    if(!row)throw new C.RockdevTrailError('trail_not_found','This trail was not found.');
    const record=C.TrailRecordSchema.parse(row.payload);if(!presentation)return record;
    record.name??=await retainedAutomaticName(client,'TRAIL',record.trailId)??null;return decorateTrailOsm(client,record);
  }
  async list(raw:unknown){
    const query=C.TrailQuerySchema.parse(raw),b=query.bbox;
    const result=await this.pool.query<{payload:unknown;candidate_count:string;total_count:string}>(`WITH candidates AS (
      SELECT id,payload FROM rockdev.authored_trails WHERE retired_at IS NULL
        AND ($1::uuid IS NULL OR id>$1) AND ($2::text IS NULL OR strpos(lower(coalesce(payload->>'name',(SELECT generated_name FROM rockdev.automatic_path_names WHERE kind='TRAIL' AND record_id=id))),lower($2))>0)
        AND ($3::float8 IS NULL OR ST_Intersects(geometry,ST_MakeEnvelope($3,$4,$5,$6,4326))) ORDER BY id LIMIT $7
      ), bounded AS (SELECT *,sum(octet_length(payload::text)) OVER(ORDER BY id) total_bytes,count(*) OVER() candidate_count FROM candidates)
      SELECT payload,candidate_count FROM bounded WHERE total_bytes<=8388608 ORDER BY id`,
      [query.cursor??null,query.search??null,...(b??[null,null,null,null]),query.limit+1]);
    const all=result.rows.map(row=>C.TrailRecordSchema.parse(row.payload)),records=all.slice(0,query.limit);
    // A cursor after a byte-limited page may yield an empty final page. It must
    // never skip an unseen trail or silently report a partial viewport complete.
    const visible=(await Promise.all(records.map(async r=>{r.name??=await retainedAutomaticName(this.pool,'TRAIL',r.trailId)??null;return decorateTrailOsm(this.pool,r);}))).filter(r=>!trailFullyPromoted(r));
    return C.TrailListSchema.parse({records:visible,nextCursor:records.length>0&&(all.length>query.limit||Number(result.rows[0]?.candidate_count)>records.length)?
      records.at(-1)!.trailId:null});
  }
  async snapshot(rawIds:unknown){
    const selectedIds=C.OfflineTrailSelectionSchema.parse(rawIds).sort(),records:C.TrailRecord[]=[];
    let bytes=0;const client=await this.pool.connect();
    try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query('SET LOCAL statement_timeout=8000');
      for(const id of selectedIds){const record=await this.get(id,client);bytes+=Buffer.byteLength(JSON.stringify(record));
        if(bytes>16_000_000)throw new C.RockdevTrailError('trail_limit','Save fewer trails in this workspace.');records.push(record);}
      await client.query('COMMIT');return C.OfflineTrailContextSchema.parse({selectedIds,records});
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
  create(actor:string,raw:unknown,transaction?:PoolClient){const request=C.TrailCreateRequestSchema.parse(raw);
    return this.mutation(actor,'CREATE',request.trailId,request,transaction);}
  update(actor:string,trailId:string,raw:unknown,transaction?:PoolClient){return this.mutation(actor,'UPDATE',C.UuidSchema.parse(trailId),C.TrailUpdateRequestSchema.parse(raw),transaction);}
  retire(actor:string,trailId:string,raw:unknown,transaction?:PoolClient){return this.mutation(actor,'RETIRE',C.UuidSchema.parse(trailId),C.TrailRetireRequestSchema.parse(raw),transaction);}
  /** Join touching trails into the first one in a single transaction; the others retire with `mergedInto`. */
  merge(actor:string,raw:unknown){const request=C.TrailMergeRequestSchema.parse(raw);
    return this.compound(actor,'MERGE',request.trails.map(t=>t.trailId),request,C.TrailMergeResponseSchema,async(client,at)=>{
      const trails:C.TrailRecord[]=[];
      for(const {trailId,expectedRevision} of request.trails){const current=await this.get(trailId,client,false);
        if(current.retiredAt)throw new C.RockdevTrailError('trail_retired','One of these trails has been retired. Refresh and choose again.',current);
        if(current.revision!==expectedRevision)throw new C.RockdevTrailError('revision_conflict','One of these trails changed. Refresh and choose again.',current);
        if(!current.sections?.length)throw new C.RockdevTrailError('revision_conflict','Redraw this older trail before joining it: it has no path sections.',current);
        trails.push(current);}
      const [target,...others]=trails as [C.TrailRecord,...C.TrailRecord[]];
      // Retire the absorbed trails first so that shared-line refreshes do not revise them again.
      const retired=others.map(t=>C.TrailRecordSchema.parse({...C.updateTrailRecord(t,actor,t.revision,null,at),mergedInto:target.trailId}));
      for(const record of retired)await writeTrail(client,actor,request.mutationId,record);
      const sections=structuredClone(trails.flatMap(t=>t.sections!));
      await normalizePathTopology(client,sections);
      if(!C.trailSectionsConnected(sections))await joinSections(client,sections);
      const notes=trails.map(t=>t.notes.trim()).filter(Boolean).join('\n\n').slice(0,10_000);
      const record=C.updateTrailRecord(target,actor,target.revision,{...C.trailFields(target),notes,sections,
        difficulty:C.pathDifficulty(sections).difficulty,geometry:C.trailGeometryFromSections(sections)},at);
      await writeTrail(client,actor,request.mutationId,record);
      await retainPathSections(client,actor,request.mutationId,sections,{kind:'TRAIL',id:record.trailId,revision:record.revision});
      return {mutationId:request.mutationId,record,retired};
    });}
  /** Move the chosen sections into a new trail; both parts must stay connected. */
  split(actor:string,trailId:string,raw:unknown){const request=C.TrailSplitRequestSchema.parse(raw);C.UuidSchema.parse(trailId);
    return this.compound(actor,'SPLIT',[trailId,request.newTrailId],{trailId,...request},C.TrailSplitResponseSchema,async(client,at)=>{
      const current=await this.get(trailId,client,false);
      if(current.retiredAt)throw new C.RockdevTrailError('trail_retired','This trail has been retired.',current);
      if(current.revision!==request.expectedRevision)throw new C.RockdevTrailError('revision_conflict','This trail changed. Refresh before separating a branch.',current);
      if((await client.query('SELECT 1 FROM rockdev.authored_trails WHERE id=$1',[request.newTrailId])).rowCount)throw new C.RockdevTrailError('idempotency_conflict','Choose a new identity for the separated trail.');
      const chosen=(s:C.ApproachSection)=>s.mode==='FREE'&&!!s.path&&request.segmentIds.includes(s.path.segmentId);
      const moved=(current.sections??[]).filter(chosen),kept=(current.sections??[]).filter(s=>!chosen(s));
      if(moved.length!==request.segmentIds.length||!kept.length)throw new C.RockdevTrailError('revision_conflict','Choose part of this trail to separate, not all of it.',current);
      if(!C.trailSectionsConnected(moved)||!C.trailSectionsConnected(kept))
        throw new C.RockdevTrailError('trail_disconnected','Both parts must stay connected. Separate a whole branch at a junction.',current);
      const record=C.updateTrailRecord(current,actor,current.revision,{...C.trailFields(current),sections:kept,
        difficulty:C.pathDifficulty(kept).difficulty,geometry:C.trailGeometryFromSections(kept)},at);
      const geometry=C.trailGeometryFromSections(moved);
      const created=C.createTrailRecord(actor,request.newTrailId,{name:await automaticPathName(client,'TRAIL',request.newTrailId,[],C.trailMidpoint(geometry)),
        notes:'',sections:moved,difficulty:C.pathDifficulty(moved).difficulty,geometry},at);
      await writeTrail(client,actor,request.mutationId,record);await writeTrail(client,actor,request.mutationId,created,true);
      await retainPathSections(client,actor,request.mutationId,kept,{kind:'TRAIL',id:record.trailId,revision:record.revision});
      await retainPathSections(client,actor,request.mutationId,moved,{kind:'TRAIL',id:created.trailId,revision:created.revision});
      return {mutationId:request.mutationId,record,created};
    });}
  /** One idempotent transaction over several trails, locked in identity order. */
  private async compound<T extends {mutationId:string;record:C.TrailRecord}>(actor:string,action:'MERGE'|'SPLIT',trailIds:string[],
    request:{mutationId:string;observedAt:string;[key:string]:unknown},schema:z.ZodType<T,z.ZodTypeDef,unknown>,work:(client:PoolClient,at:string)=>Promise<T>):Promise<T>{
    const binding={action,request:structuredClone(request)},sha=digest(binding),client=await this.pool.connect();
    try{await client.query('BEGIN');await client.query('SET LOCAL statement_timeout=15000');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rockdev:trail:${actor}:${request.mutationId}`]);
      const prior=(await client.query<{request_sha256:string;response_payload:unknown}>(`SELECT request_sha256,response_payload
        FROM rockdev.authored_trail_mutations WHERE actor_user_id=$1 AND mutation_id=$2`,[actor,request.mutationId])).rows[0];
      if(prior){if(prior.request_sha256!==sha)throw new C.RockdevTrailError('idempotency_conflict','This save identity belongs to different trail changes.');
        await client.query('COMMIT');return schema.parse(prior.response_payload);}
      await lockPathNetwork(client);
      for(const id of [...trailIds].sort())await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rockdev:trail-record:${id}`]);
      const response=schema.parse(await work(client,new Date().toISOString()));
      await client.query(`INSERT INTO rockdev.authored_trail_mutations(actor_user_id,mutation_id,request_sha256,request_payload,response_payload)
        VALUES($1,$2,$3,$4::jsonb,$5::jsonb)`,[actor,request.mutationId,sha,C.canonicalJson(binding),C.canonicalJson(response)]);
      for(const id of trailIds)await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,$2,'rockdev.trail',$3,$4::jsonb)`,[actor,`rockdev.trail.${action.toLowerCase()}`,id,C.canonicalJson({mutationId:request.mutationId,observedAt:request.observedAt,trailIds})]);
      await client.query('COMMIT');return response;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
  private async mutation(actor:string,action:Action,trailId:string,
    request:z.infer<typeof C.TrailCreateRequestSchema>|z.infer<typeof C.TrailUpdateRequestSchema>|z.infer<typeof C.TrailRetireRequestSchema>,transaction?:PoolClient){
    const binding={action,trailId,request:structuredClone(request)},sha=digest(binding),client=transaction??await this.pool.connect();
    try{if(!transaction)await client.query('BEGIN');await client.query('SET LOCAL statement_timeout=8000');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rockdev:trail:${actor}:${request.mutationId}`]);
      const prior=(await client.query<{request_sha256:string;response_payload:unknown}>(`SELECT request_sha256,response_payload
        FROM rockdev.authored_trail_mutations WHERE actor_user_id=$1 AND mutation_id=$2`,[actor,request.mutationId])).rows[0];
      if(prior){if(prior.request_sha256!==sha)throw new C.RockdevTrailError('idempotency_conflict','This save identity belongs to different trail changes.');
        if(!transaction)await client.query('COMMIT');return C.TrailMutationResponseSchema.parse(prior.response_payload);}
      // Approach sections can materialize the same trail. Both writers take
      // this lock before any path or trail row lock, avoiding opposite order.
      await lockPathNetwork(client);
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rockdev:trail-record:${trailId}`]);
      const sections='sections' in request?request.sections:undefined;
      if(sections)await normalizePathTopology(client,sections);
      if(sections&&'geometry' in request){
        if(C.canonicalJson(C.trailGeometryFromSections(sections))!==C.canonicalJson(request.geometry))throw Error('Trail sections must match its complete geometry.');
        // A branch drawn from the middle of a line joins it there: the line gains the branch's first point.
        if(!C.trailSectionsConnected(sections)){await joinSections(client,sections);request.geometry=C.trailGeometryFromSections(sections);}
        const followed=sections.filter((section):section is C.ApproachFollowSection=>section.mode==='FOLLOW');
        if(followed.length){if(!this.network)throw Error('Mapped path validation is unavailable.');await this.network.validateAll(followed);}}
      const at=new Date().toISOString();let record:C.TrailRecord;
      if(action==='CREATE'){
        const existing=(await client.query<{payload:unknown}>('SELECT payload FROM rockdev.authored_trails WHERE id=$1',[trailId])).rows[0];
        if(existing)throw new C.RockdevTrailError('idempotency_conflict',
          'This trail was already saved. Compare your drawing with the saved trail before applying further changes.',C.TrailRecordSchema.parse(existing.payload));
        const fields=C.TrailCreateRequestSchema.parse(request);if(fields.sections)fields.difficulty=C.pathDifficulty(fields.sections).difficulty;
        fields.name??=await automaticPathName(client,'TRAIL',trailId,[],C.trailMidpoint(fields.geometry));
        record=C.createTrailRecord(actor,trailId,fields,at);
        await client.query(`INSERT INTO rockdev.authored_trails(id,revision,geometry,payload) VALUES($1,1,ST_SetSRID(ST_GeomFromGeoJSON($2),4326),$3::jsonb)`,
          [trailId,JSON.stringify(record.geometry),C.canonicalJson(record)]);
      }else{const current=await this.get(trailId,client,false),input=C.TrailRetireRequestSchema.parse({mutationId:request.mutationId,
          observedAt:request.observedAt,expectedRevision:'expectedRevision' in request?request.expectedRevision:0});
        const patch=action==='RETIRE'?null:C.TrailUpdateRequestSchema.parse(request);
        if(patch&&!patch.sections&&current.sections?.length){
          if(C.canonicalJson(patch.geometry)!==C.canonicalJson(current.geometry))throw new C.RockdevTrailError('revision_conflict','Keep this trail’s shared sections when changing geometry. Update RockDev and compare the retained drawing.');
          patch.sections=structuredClone(current.sections);
        }
        if(patch?.sections)patch.difficulty=C.pathDifficulty(patch.sections).difficulty;
        if(patch&&(patch.name===null||patch.name===undefined&&current.name===null))patch.name=await automaticPathName(client,'TRAIL',trailId,[],C.trailMidpoint(patch.geometry));
        if(patch&&current.sections&&!patch.sections){
          if(C.canonicalJson(patch.geometry)!==C.canonicalJson(current.geometry))throw new C.RockdevTrailError('revision_conflict','Update RockDev before editing this shared path. Its section and source evidence must be preserved.',current);
          patch.sections=current.sections;
        }
        record=C.updateTrailRecord(current,actor,input.expectedRevision,patch?{...patch,name:patch.name===undefined?current.name:patch.name}:null,at);
        await client.query(`UPDATE rockdev.authored_trails SET revision=$2,geometry=ST_SetSRID(ST_GeomFromGeoJSON($3),4326),payload=$4::jsonb,retired_at=$5 WHERE id=$1`,
          [trailId,record.revision,JSON.stringify(record.geometry),C.canonicalJson(record),record.retiredAt]);}
      if(record.sections)await retainPathSections(client,actor,request.mutationId,record.sections,{kind:'TRAIL',id:trailId,revision:record.revision});
      const response=C.TrailMutationResponseSchema.parse({mutationId:request.mutationId,record});
      await client.query(`INSERT INTO rockdev.authored_trail_revisions(trail_id,revision,actor_user_id,mutation_id,payload,payload_sha256)
        VALUES($1,$2,$3,$4,$5::jsonb,$6)`,[trailId,record.revision,actor,request.mutationId,C.canonicalJson(record),digest(record)]);
      await client.query(`INSERT INTO rockdev.authored_trail_mutations(actor_user_id,mutation_id,request_sha256,request_payload,response_payload)
        VALUES($1,$2,$3,$4::jsonb,$5::jsonb)`,[actor,request.mutationId,sha,C.canonicalJson(binding),C.canonicalJson(response)]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,$2,'rockdev.trail',$3,$4::jsonb)`,[actor,`rockdev.trail.${action.toLowerCase()}`,trailId,
        C.canonicalJson({mutationId:request.mutationId,revision:record.revision,observedAt:request.observedAt})]);
      if(!transaction)await client.query('COMMIT');return response;
    }catch(error){if(!transaction)await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{if(!transaction)client.release();}
  }
}
