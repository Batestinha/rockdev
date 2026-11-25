import type {PoolClient} from 'pg';
import {ClimbingClient,ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import {FieldEditSchema,fieldValue,type FieldEdit,type FieldTarget as OwnerTarget} from '@topomare/rockexplorer/climbing/fields';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import type {FieldTarget} from './collaboration-service.js';
import type {DatabasePool} from '../database.js';

export type OwnerFieldBasis={fieldRevision:number;canonicalId:string;canonicalRevision:number;value:unknown};
export type OwnerFieldIntent={request_sha256:string;canonical_id:string;command:FieldEdit};
const key=(target:FieldTarget)=>[target.recordKind,target.recordId,target.fieldKey];
export async function climbingCacheConfigured(c:Pick<PoolClient,'query'>){
  if(!(await c.query("SELECT to_regclass('rockdev.climbing_cache_state') present")).rows[0]?.present)return false;
  return Boolean((await c.query('SELECT configured FROM rockdev.climbing_cache_state WHERE singleton')).rows[0]?.configured);
}

/** The specialist publisher reads the same verified replica as the editor.
 * Possessing it never authorizes a human read or a canonical write. */
export async function cachedClimbingFieldRecord(c:PoolClient,target:FieldTarget,includeArchived=false){
  const row=(await c.query(`SELECT core.record,core.available FROM rockdev.climbing_cache core
    CROSS JOIN rockdev.climbing_cache_state state
    WHERE state.singleton AND state.configured AND state.ready
      AND state.refreshed_at>clock_timestamp()-interval '60 seconds'
      AND (core.id=coalesce((SELECT canonical_problem_id FROM rockdev.topo_lines WHERE id=$1),$1::text)
        OR $1::text=ANY(core.aliases)) LIMIT 1`,[target.recordId])).rows[0];
  if(!row)throw new ClimbingTransportError(503,'climbing_replica_pending');
  const record=ClimbingRecordSchema.parse(row.record);
  if(!includeArchived&&(record.stage==='ARCHIVED'||record.review!=='PENDING'&&!row.available))throw new ClimbingTransportError(404,'climbing_unavailable');
  if((target.recordKind==='PROBLEM')!==(record.kind==='PROBLEM'))throw new ClimbingTransportError(409,'climbing_record_kind_changed');
  return record;
}

/** Mechanical compatibility for retained field drafts. Leases and Mergin
 * projections stay in Rockdev; only the owner decides and commits the value. */
export class ClimbingEditorFields{
  constructor(private readonly owner:ClimbingClient,private readonly pool?:DatabasePool){}
  supports(target:FieldTarget){return target.fieldKey!=='LINE_COLOR';}
  async cached(c:PoolClient,target:FieldTarget,includeArchived=false){
    return cachedClimbingFieldRecord(c,target,includeArchived);
  }
  private credential(value:string|undefined){
    if(!value)throw new ClimbingTransportError(401,'authorization_required');return value;
  }
  target(target:FieldTarget):OwnerTarget{
    if(target.fieldKey==='NAME'||target.fieldKey==='PROBLEM_NAME')return {field:'NAME'};
    if(target.fieldKey==='GRADE_VALUE')return {field:'GRADE'};
    if(target.fieldKey==='DESCRIPTION')return {field:'DESCRIPTION'};
    if(['CHARACTERISTIC_LANDING','CHARACTERISTIC_HIGHBALL','CHARACTERISTIC_TIDE_DEPENDENT'].includes(target.fieldKey))
      return {field:'CHARACTERISTIC',key:target.fieldKey.slice(15) as 'LANDING'|'HIGHBALL'|'TIDE_DEPENDENT'};
    throw new ClimbingTransportError(400,'invalid_climbing_field');
  }
  nativeValue(target:FieldTarget,value:unknown):unknown{
    return target.fieldKey==='GRADE_VALUE'?(value as ClimbingRecord['grade'])?.value??null:value;
  }
  private ownerValue(target:FieldTarget,value:unknown,basis?:OwnerFieldBasis):unknown{
    if(target.fieldKey==='GRADE_VALUE')return value===null?null:{system:(basis?.value as ClimbingRecord['grade'])?.system??'Font',value};
    if(target.fieldKey==='DESCRIPTION')return value??'';return value;
  }
  async authorize(target:FieldTarget,credential:string|undefined){
    const binding=target.recordKind==='PROBLEM'&&this.pool?(await this.pool.query<{canonical_problem_id:string|null}>(
      'SELECT canonical_problem_id FROM rockdev.topo_lines WHERE id=$1',[target.recordId])).rows[0]?.canonical_problem_id:undefined;
    const record=await this.owner.record(this.credential(credential),binding??target.recordId);
    if((target.recordKind==='PROBLEM')!==(record.kind==='PROBLEM'))throw new ClimbingTransportError(409,'climbing_record_kind_changed');
    return record;
  }
  async record(target:FieldTarget,credential:string|undefined){
    const record=await this.authorize(target,credential);fieldValue(record,this.target(target));return record;
  }
  /** Caller holds the existing collaboration structure lock and revision row. */
  async bind(c:PoolClient,target:FieldTarget,revision:number,legacyValue:unknown,record:ClimbingRecord):Promise<OwnerFieldBasis>{
    const old=(await c.query<{canonical_id:string;canonical_revision:string;value:unknown}>(`
      SELECT canonical_id,canonical_revision,value FROM rockdev.climbing_field_bases
      WHERE record_kind=$1 AND record_id=$2 AND field_key=$3 AND field_revision=$4`,[...key(target),revision])).rows[0];
    const value=fieldValue(record,this.target(target));
    if(old&&old.canonical_id===record.id&&canonicalValue(old.value)===canonicalValue(value))
      return {fieldRevision:revision,canonicalId:old.canonical_id,canonicalRevision:Number(old.canonical_revision),value:old.value};
    if(old&&old.canonical_id===record.id&&Number(old.canonical_revision)>record.revision)
      throw new ClimbingTransportError(503,'climbing_revision_regressed');
    // A pre-cutover draft can use its old revision only if the retained native
    // value and the current owner value agree exactly.
    if(old||canonicalValue(this.ownerValue(target,legacyValue))!==canonicalValue(value)){
      revision=Number((await c.query(`UPDATE rockdev.collaboration_field_revisions SET revision=revision+1
        WHERE record_kind=$1 AND record_id=$2 AND field_key=$3 RETURNING revision`,key(target))).rows[0].revision);
    }
    await c.query(`INSERT INTO rockdev.climbing_field_bases
      (record_kind,record_id,field_key,field_revision,canonical_id,canonical_revision,value) VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [...key(target),revision,record.id,record.revision,JSON.stringify(value)]);
    return {fieldRevision:revision,canonicalId:record.id,canonicalRevision:record.revision,value};
  }
  async intent(c:PoolClient,actor:string,mutationId:string):Promise<OwnerFieldIntent|undefined>{
    const row=(await c.query<OwnerFieldIntent>(`SELECT request_sha256,canonical_id,command
      FROM rockdev.climbing_field_intents WHERE actor_user_id=$1 AND mutation_id=$2`,[actor,mutationId])).rows[0];
    return row?{...row,command:FieldEditSchema.parse(row.command)}:undefined;
  }
  async prepare(c:PoolClient,target:FieldTarget,actor:string,mutationId:string,digest:string,value:unknown,basis:OwnerFieldBasis){
    const command=FieldEditSchema.parse({...this.target(target),mutationId,expectedRevision:basis.canonicalRevision,
      value:this.ownerValue(target,value,basis)});
    await c.query(`INSERT INTO rockdev.climbing_field_intents
      (actor_user_id,mutation_id,request_sha256,record_kind,record_id,field_key,canonical_id,command)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[actor,mutationId,digest,...key(target),basis.canonicalId,JSON.stringify(command)]);
    return {request_sha256:digest,canonical_id:basis.canonicalId,command};
  }
  execute(intent:OwnerFieldIntent,credential:string|undefined){
    return this.owner.field(this.credential(credential),intent.canonical_id,intent.command);
  }
}
