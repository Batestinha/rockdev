import {retainPathSections} from './path-section-service.js';
import {lockPathNetwork,normalizePathTopology} from './path-network-service.js';
import {decorateTrailOsm,trailFullyPromoted} from './path-promotion-service.js';
import {automaticPathName,retainedAutomaticName} from './automatic-path-name.js';
import type {ApproachNetworkService} from './approach-network-service.js';
import {createHash} from 'node:crypto';
import * as C from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {PoolClient} from 'pg';
import type {z} from 'zod';

const digest=(value:unknown)=>createHash('sha256').update(C.canonicalJson(value)).digest('hex');
type Action='CREATE'|'UPDATE'|'RETIRE';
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
      if(sections){const geometry='geometry' in request?request.geometry:undefined;
        if(!geometry||C.canonicalJson(C.trailGeometryFromSections(sections))!==C.canonicalJson(geometry))throw Error('Trail sections must match its complete geometry.');
        if(!C.trailSectionsConnected(sections))throw new C.RockdevTrailError('trail_disconnected','Every branch of a trail must connect to the rest of it. Save separate pieces as separate trails.');
        for(const section of sections)if(section.mode==='FOLLOW'){if(!this.network)throw Error('Mapped path validation is unavailable.');await this.network.validate(section);}}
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
