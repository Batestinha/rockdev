import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { CharacteristicMutationValueSchema, RockdevLineColorSchema, IsoDateTimeSchema, UuidSchema, canonicalJson } from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { keepPublishedParentForDeletion } from "./field-deletion-parent.js";
import type { DatabasePool } from "../database.js";
import {ServiceProjectionSnapshotV6Schema,serviceProjectionMarkerBytes} from "./service-projection-v6.js";
import {ClimbingClient,ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import {ClimbingEditorFields,cachedClimbingFieldRecord,climbingCacheConfigured} from './climbing-editor-fields.js';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {fieldValue} from '@topomare/rockexplorer/climbing/fields';

const Kind = z.enum(["PLACE", "PROBLEM"]);
const Key = z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/u);
const Target = z.object({ recordKind: Kind, recordId: UuidSchema, fieldKey: Key }).strict();
export const FieldMutationSchema = z.object({
  mutationId: UuidSchema,
  leaseId: UuidSchema,
  expectedFieldRevision: z.number().int().positive().safe(),
  value: z.unknown(),
}).strict();
export const OfflineFieldMutationSchema = FieldMutationSchema.omit({leaseId:true}).extend({
  recordKind:Kind,recordId:UuidSchema,fieldKey:Key,observedAt:IsoDateTimeSchema.optional(),
}).strict();
export const FieldLeaseSchema = z.object({ leaseId: UuidSchema.optional() }).strict();
export type FieldTarget = z.infer<typeof Target>;

const problemFields = new Set(["PROBLEM_NAME", "GRADE_VALUE", "DESCRIPTION", "LINE_COLOR",
  "CHARACTERISTIC_LANDING", "CHARACTERISTIC_HIGHBALL", "CHARACTERISTIC_TIDE_DEPENDENT"]);
const placeFields = new Set(["NAME", "CHARACTERISTIC_TIDE_DEPENDENT"]);

/** The field package's code for a problem without a drawn topo line (R### like every topo line, from the
 * same allocator). Allocated on first projection and kept, so the problem keeps its code on every device. */
async function retainedFieldProblemCode(client:PoolClient,problemId:string):Promise<string>{
  await client.query('INSERT INTO rockdev.field_problem_codes(problem_id) VALUES($1) ON CONFLICT (problem_id) DO NOTHING',[problemId]);
  return (await client.query<{stable_code:string}>('SELECT stable_code FROM rockdev.field_problem_codes WHERE problem_id=$1',[problemId])).rows[0]!.stable_code;
}

export class CollaborationError extends Error {
  constructor(readonly code: "record_not_found" | "field_invalid" | "field_locked" | "lease_expired" |
    "field_stale" | "idempotency_conflict" | "no_change", message: string,
    readonly current?: unknown) { super(message); }
}

type Located = { placeId: string; subject: "CONTAINER_PLACE" | "BOULDER" | "TOPO_LINE";
  placeKind?:string; undrawn?:boolean;ownerRecord?:ClimbingRecord;legacy?:boolean };
type LeaseRow = { lease_id: string; actor_user_id: string; expires_at: Date; active:boolean };
type CommitResponse = {placeId:string;fieldRevision:number;sequence:number;value:unknown;
  replayed:boolean;projection:"PENDING"};

const PROJECTED_KINDS=new Set(['REGION','AREA','SECTOR','SEARCH_AREA','BOULDER','LOW_CLIFF','PROBLEM']);

export class CollaborationService {
  private readonly ownerFields:ClimbingEditorFields|undefined;
  constructor(private readonly pool: DatabasePool,owner?:ClimbingClient) {
    this.ownerFields=owner?new ClimbingEditorFields(owner,pool):undefined;
  }

  private validate(targetInput: unknown): FieldTarget {
    const target = Target.parse(targetInput);
    if (!(target.recordKind === "PLACE" ? placeFields : problemFields).has(target.fieldKey))
      throw new CollaborationError("field_invalid", "This field is not editable through the collaboration protocol");
    return target;
  }

  private async locate(client: PoolClient, target: FieldTarget): Promise<Located> {
    if(this.ownerFields){
      const record=await this.ownerFields.cached(client,target),physical=['BOULDER','LOW_CLIFF'].includes(record.kind);
      const legacy=(await client.query(`SELECT EXISTS(SELECT 1 FROM rockdev.boulders WHERE id=$1)
        OR EXISTS(SELECT 1 FROM rockdev.development_place_containers WHERE id=$1)
        OR EXISTS(SELECT 1 FROM rockdev.topo_lines WHERE id=$1) AS present`,[target.recordId])).rows[0].present;
      if(!this.ownerFields.supports(target)&&!legacy)throw new CollaborationError('record_not_found','Native drawing layer was not found');
      return {placeId:record.kind==='PROBLEM'?record.parentId!:record.id,
        subject:record.kind==='PROBLEM'?'TOPO_LINE':physical?'BOULDER':'CONTAINER_PLACE',placeKind:record.kind,
        ownerRecord:record,legacy};
    }
    if (target.recordKind === "PLACE") {
      const place = (await client.query<{ id: string;kind:string }>(
        "SELECT id,kind FROM rockdev.development_place_containers WHERE id=$1 AND tombstoned_at IS NULL",
        [target.recordId])).rows[0];
      if (place) {
        if(target.fieldKey==="CHARACTERISTIC_TIDE_DEPENDENT"&& !["AREA","SECTOR"].includes(place.kind))
          throw new CollaborationError("field_invalid","Tide dependence applies only to an Area, Sector or Boulder");
        return { placeId: place.id, subject: "CONTAINER_PLACE",placeKind:place.kind };
      }
      const boulder = (await client.query<{ id: string }>(
        "SELECT id FROM rockdev.boulders WHERE id=$1 AND place_epoch=2 AND tombstoned_at IS NULL",
        [target.recordId])).rows[0];
      if (boulder) return { placeId: boulder.id, subject: "BOULDER" };
    } else {
      const problem = (await client.query<{ boulder_id: string }>(`
        SELECT submission.boulder_id FROM rockdev.topo_lines line
        JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
        JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
        JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
        JOIN rockdev.boulders boulder ON boulder.id=submission.boulder_id
        WHERE line.id=$1 AND line.state='ACTIVE' AND line.archived_at IS NULL
          AND document.state IN ('PENDING_PROVISION','ACTIVE') AND photo.deleted_at IS NULL
          AND boulder.tombstoned_at IS NULL AND boulder.archived_at IS NULL
        FOR UPDATE OF line`,
      [target.recordId])).rows[0];
      if (problem) return { placeId: problem.boulder_id, subject: "TOPO_LINE" };
      const undrawn=(await client.query(`SELECT coalesce(boulder_id,container_place_id,id) place_id
        FROM rockdev.undrawn_problems WHERE id=$1 AND archived_at IS NULL AND drawing_document_id IS NULL FOR UPDATE`,[target.recordId])).rows[0];
      if(undrawn){
        if(!['PROBLEM_NAME','GRADE_VALUE','DESCRIPTION'].includes(target.fieldKey))
          throw new CollaborationError('field_invalid','This problem has no drawing yet');
        return {placeId:undrawn.place_id,subject:'TOPO_LINE',undrawn:true};
      }
    }
    throw new CollaborationError("record_not_found", "The active record was not found");
  }

  private async locateProjection(client:PoolClient,target:FieldTarget):Promise<Located>{
    if(this.ownerFields||await climbingCacheConfigured(client)){
      const record=await cachedClimbingFieldRecord(client,target,true);
      return {placeId:record.kind==='PROBLEM'?record.parentId!:record.id,
        subject:record.kind==='PROBLEM'?'TOPO_LINE':['BOULDER','LOW_CLIFF'].includes(record.kind)?'BOULDER':'CONTAINER_PLACE',
        placeKind:record.kind,ownerRecord:record};
    }
    if(target.recordKind==="PLACE"){
      const container=(await client.query<{id:string;kind:string}>(
        "SELECT id,kind FROM rockdev.development_place_containers WHERE id=$1",[target.recordId])).rows[0];
      if(container)return {placeId:container.id,subject:"CONTAINER_PLACE",placeKind:container.kind};
      const boulder=(await client.query<{id:string}>(
        "SELECT id FROM rockdev.boulders WHERE id=$1 AND place_epoch=2",[target.recordId])).rows[0];
      if(boulder)return {placeId:boulder.id,subject:"BOULDER"};
    }else{
      const problem=(await client.query<{boulder_id:string}>(`SELECT submission.boulder_id
        FROM rockdev.topo_lines line
        JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
        JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
        JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
        WHERE line.id=$1`,[target.recordId])).rows[0];
      if(problem)return {placeId:problem.boulder_id,subject:"TOPO_LINE"};
    }
    throw new CollaborationError("record_not_found","Projection subject was not found");
  }

  private async event(client: PoolClient, placeId: string, target: FieldTarget,
    kind: "FOCUS" | "BLUR" | "COMMIT", actorId: string, revision?: number, mutationId?: string) {
    const sequence = (await client.query<{ last_sequence: string }>(`
      INSERT INTO rockdev.collaboration_place_sequences(place_id,last_sequence) VALUES($1,1)
      ON CONFLICT(place_id) DO UPDATE SET last_sequence=rockdev.collaboration_place_sequences.last_sequence+1
      RETURNING last_sequence`, [placeId])).rows[0]!.last_sequence;
    await client.query(`INSERT INTO rockdev.collaboration_events
      (place_id,sequence,event_kind,record_kind,record_id,field_key,actor_user_id,revision,mutation_id)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [placeId,sequence,kind,target.recordKind,target.recordId,target.fieldKey,actorId,revision ?? null,mutationId ?? null]);
    await client.query("SELECT pg_notify('rockdev_collaboration', $1)", [placeId]);
    return Number(sequence);
  }

  private async presenceEvent(client:PoolClient,placeId:string,actorId:string):Promise<void>{
    const sequence=(await client.query<{last_sequence:string}>(`
      INSERT INTO rockdev.collaboration_place_sequences(place_id,last_sequence) VALUES($1,1)
      ON CONFLICT(place_id) DO UPDATE SET last_sequence=rockdev.collaboration_place_sequences.last_sequence+1
      RETURNING last_sequence`,[placeId])).rows[0]!.last_sequence;
    await client.query(`INSERT INTO rockdev.collaboration_events
      (place_id,sequence,event_kind,record_kind,record_id,actor_user_id)
      VALUES($1,$2,'PRESENCE','PLACE',$1,$3)`,[placeId,sequence,actorId]);
    await client.query("SELECT pg_notify('rockdev_collaboration',$1)",[placeId]);
  }

  async joinPresence(placeId:string,actorId:string,connectionId:string):Promise<void>{
    UuidSchema.parse(placeId);UuidSchema.parse(actorId);UuidSchema.parse(connectionId);
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      await client.query(`INSERT INTO rockdev.collaboration_presence
        (connection_id,place_id,actor_user_id) VALUES($1,$2,$3)`,
      [connectionId,placeId,actorId]);
      await this.presenceEvent(client,placeId,actorId);
      await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  async touchPresence(placeId:string,connectionId:string):Promise<boolean>{
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const expired=await client.query<{actor_user_id:string}>(`
        DELETE FROM rockdev.collaboration_presence
        WHERE place_id=$1 AND expires_at<=clock_timestamp()
        RETURNING actor_user_id`,[placeId]);
      for(const actor of new Set(expired.rows.map(row=>row.actor_user_id)))
        await this.presenceEvent(client,placeId,actor);
      const refreshed=await client.query(`UPDATE rockdev.collaboration_presence
        SET expires_at=clock_timestamp()+interval '65 seconds'
        WHERE connection_id=$1 AND place_id=$2`,[connectionId,placeId]);
      await client.query("COMMIT");
      return refreshed.rowCount===1;
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  async leavePresence(connectionId:string):Promise<void>{
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const removed=(await client.query<{place_id:string;actor_user_id:string}>(`
        DELETE FROM rockdev.collaboration_presence WHERE connection_id=$1
        RETURNING place_id,actor_user_id`,[connectionId])).rows[0];
      if(removed)await this.presenceEvent(client,removed.place_id,removed.actor_user_id);
      await client.query("COMMIT");
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  private async revision(client: PoolClient, target: FieldTarget) {
    return Number((await client.query<{ revision: string }>(`
      INSERT INTO rockdev.collaboration_field_revisions(record_kind,record_id,field_key)
      VALUES($1,$2,$3) ON CONFLICT(record_kind,record_id,field_key) DO UPDATE
      SET revision=rockdev.collaboration_field_revisions.revision RETURNING revision`,
    [target.recordKind,target.recordId,target.fieldKey])).rows[0]!.revision);
  }

  async acquire(actorId: string, targetInput: unknown, leaseInput: unknown,credential?:string) {
    const target = this.validate(targetInput), { leaseId } = FieldLeaseSchema.parse(leaseInput);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [`rockdev:collaboration-structure:${target.recordId}`]);
      const located = await this.locate(client,target);
      if(located.placeId!==target.recordId){
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [`rockdev:collaboration-structure:${located.placeId}`]);
        await this.locate(client,target);
      }
      const old = (await client.query<LeaseRow>(`SELECT lease_id,actor_user_id,expires_at,
        expires_at>clock_timestamp() AS active
        FROM rockdev.collaboration_field_leases WHERE record_kind=$1 AND record_id=$2 AND field_key=$3 FOR UPDATE`,
      [target.recordKind,target.recordId,target.fieldKey])).rows[0];
      if (old?.active &&
        (old.actor_user_id !== actorId || old.lease_id !== leaseId))
        throw new CollaborationError("field_locked", "Another editor holds this field", {
          actorUserId: old.actor_user_id, expiresAt: old.expires_at.toISOString() });
      const id = old?.actor_user_id === actorId && old?.lease_id === leaseId ? leaseId! : randomUUID();
      const row = (await client.query<{ expires_at: Date }>(`
        INSERT INTO rockdev.collaboration_field_leases
          (record_kind,record_id,field_key,place_id,lease_id,actor_user_id,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+interval '45 seconds')
        ON CONFLICT(record_kind,record_id,field_key) DO UPDATE
        SET lease_id=excluded.lease_id,actor_user_id=excluded.actor_user_id,
          acquired_at=clock_timestamp(),expires_at=clock_timestamp()+interval '45 seconds'
        WHERE rockdev.collaboration_field_leases.expires_at<=clock_timestamp()
          OR (rockdev.collaboration_field_leases.actor_user_id=excluded.actor_user_id
            AND rockdev.collaboration_field_leases.lease_id=excluded.lease_id)
        RETURNING expires_at`,
      [target.recordKind,target.recordId,target.fieldKey,located.placeId,id,actorId])).rows[0];
      if (!row) throw new CollaborationError("field_locked","Another editor holds this field");
      if (!old?.active || old.lease_id !== id) await this.event(client,located.placeId,target,"FOCUS",actorId);
      let fieldRevision = await this.revision(client,target);
      if(this.ownerFields?.supports(target)){
        const record=await this.ownerFields.record(target,credential);
        fieldRevision=(await this.ownerFields.bind(client,target,fieldRevision,
          await this.currentValue(client,target,located),record)).fieldRevision;
      }else if(this.ownerFields)await this.ownerFields.authorize(target,credential);
      await client.query("COMMIT");
      return { leaseId:id, expiresAt:row.expires_at.toISOString(), fieldRevision };
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async release(actorId: string, targetInput: unknown, leaseIdInput: unknown) {
    const target = this.validate(targetInput), leaseId = UuidSchema.parse(leaseIdInput);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const removed = (await client.query<{ place_id: string }>(`
        DELETE FROM rockdev.collaboration_field_leases
        WHERE record_kind=$1 AND record_id=$2 AND field_key=$3 AND lease_id=$4 AND actor_user_id=$5
        RETURNING place_id`, [target.recordKind,target.recordId,target.fieldKey,leaseId,actorId])).rows[0];
      if (removed) await this.event(client,removed.place_id,target,"BLUR",actorId);
      await client.query("COMMIT");
      return { released: Boolean(removed) };
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  private validateValue(target: FieldTarget, value: unknown): unknown {
    if (target.fieldKey.startsWith("CHARACTERISTIC_")) {
      if (value === null) return null;
      const parsed = CharacteristicMutationValueSchema.parse(value);
      if (`CHARACTERISTIC_${parsed.key}` !== target.fieldKey)
        throw new CollaborationError("field_invalid", "Characteristic key does not match the leased field");
      return parsed;
    }
    if (target.fieldKey === "LINE_COLOR") return RockdevLineColorSchema.parse(value);
    if (target.fieldKey === "PROBLEM_NAME") return z.string().trim().min(1).max(240).nullable().parse(value);
    if (target.fieldKey === "GRADE_VALUE") return z.string().trim().min(1).max(50).nullable().parse(value);
    if (target.fieldKey === "NAME") return z.string().trim().min(1).max(240).parse(value);
    return z.string().trim().min(1).max(10_000).parse(value);
  }

  private async currentValue(client: PoolClient, target: FieldTarget, located: Located): Promise<unknown> {
    if(this.ownerFields?.supports(target)&&located.ownerRecord&&!located.legacy)
      return this.ownerFields.nativeValue(target,fieldValue(located.ownerRecord,this.ownerFields.target(target)));
    if (target.fieldKey.startsWith("CHARACTERISTIC_")) {
      const row = (await client.query<{ value_schema_version: number; payload: unknown }>(`
        SELECT value_schema_version,payload FROM rockdev.subject_characteristics
        WHERE subject_kind=$1 AND subject_id=$2 AND key=$3 AND status='ACTIVE'`,
      [located.subject,target.recordId,target.fieldKey.slice(15)])).rows[0];
      return row ? { key:target.fieldKey.slice(15),valueSchemaVersion:row.value_schema_version,value:row.payload } : null;
    }
    if(located.undrawn){
      const column=({PROBLEM_NAME:'name',GRADE_VALUE:'grade',DESCRIPTION:'description'} as Record<string,string>)[target.fieldKey]!;
      return (await client.query(`SELECT ${column} value FROM rockdev.undrawn_problems WHERE id=$1`,[target.recordId])).rows[0]?.value;
    }
    const table = target.recordKind === "PROBLEM" ? "rockdev.topo_lines"
      : located.subject === "BOULDER" ? "rockdev.boulders" : "rockdev.development_place_containers";
    const column = ({ NAME:"name", PROBLEM_NAME:"problem_name", GRADE_VALUE:"grade_value",
      DESCRIPTION:"description", LINE_COLOR:"line_color" } as Record<string,string>)[target.fieldKey];
    return (await client.query<{ value: unknown }>(`SELECT ${column} AS value FROM ${table} WHERE id=$1`,
      [target.recordId])).rows[0]?.value;
  }

  private async writeValue(client: PoolClient, target: FieldTarget, located: Located, value: unknown, actorId: string,gradeSystem='Font') {
    if(this.ownerFields){
      if(this.ownerFields.supports(target))return;
      // Color belongs to the native drawing. It must not advance or rewrite
      // the owner's problem metadata revision.
      await client.query('UPDATE rockdev.topo_lines SET line_color=$2 WHERE id=$1',[target.recordId,value]);
      await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        SELECT 'drawing.revision.reconcile',drawing_document_id,jsonb_build_object('drawingDocumentId',drawing_document_id,
          'requestedBy',$2::uuid,'reason','METADATA_CHANGED','idempotencyKey','drawing-color:'||$3::text)
        FROM rockdev.topo_lines WHERE id=$1`,[target.recordId,actorId,randomUUID()]);
      return;
    }
    if(located.undrawn){
      const column=({PROBLEM_NAME:'name',GRADE_VALUE:'grade',DESCRIPTION:'description'} as Record<string,string>)[target.fieldKey]!;
      if(target.fieldKey==='PROBLEM_NAME'&&value===null)throw new CollaborationError('field_invalid','A problem needs a name');
      await client.query(`UPDATE rockdev.undrawn_problems SET ${column}=$2,revision=revision+1,
        local_edit_at=clock_timestamp(),last_editor_id=$3,updated_at=clock_timestamp() WHERE id=$1`,[target.recordId,value,actorId]);
      return;
    }
    if (target.fieldKey.startsWith("CHARACTERISTIC_")) {
      const key = target.fieldKey.slice(15);
      await client.query("DELETE FROM rockdev.subject_characteristics WHERE subject_kind=$1 AND subject_id=$2 AND key=$3",
        [located.subject,target.recordId,key]);
      if (value !== null) {
        const parsed = CharacteristicMutationValueSchema.parse(value);
        const column = located.subject === "TOPO_LINE" ? "topo_line_id" : located.subject === "BOULDER" ? "boulder_id" : "container_place_id";
        await client.query(`INSERT INTO rockdev.subject_characteristics
          (${column},key,value_schema_version,payload,observer_user_id,observed_at,source)
          VALUES($1,$2,$3,$4::jsonb,$5,clock_timestamp(),'WEB')`,
        [target.recordId,key,parsed.valueSchemaVersion,JSON.stringify(parsed.value),actorId]);
      }
      if (located.subject !== "TOPO_LINE") {
        const table = located.subject === "BOULDER" ? "rockdev.boulders" : "rockdev.development_place_containers";
        await client.query(`UPDATE ${table} SET aggregate_revision=aggregate_revision+1 WHERE id=$1`,[target.recordId]);
      }
    } else if (target.recordKind === "PROBLEM") {
      if(target.fieldKey==="GRADE_VALUE")await client.query(`UPDATE rockdev.topo_lines
        SET grade_system=CASE WHEN $2::text IS NULL THEN NULL ELSE $3 END,
          grade_value=$2,metadata_revision=metadata_revision+1 WHERE id=$1`,[target.recordId,value,gradeSystem]);
      else {
        const column=target.fieldKey==="PROBLEM_NAME"?"problem_name":target.fieldKey==="LINE_COLOR"?"line_color":"description";
        await client.query(`UPDATE rockdev.topo_lines SET ${column}=$2,metadata_revision=metadata_revision+1
          WHERE id=$1`,[target.recordId,value]);
      }
    } else {
      const table = located.subject === "BOULDER" ? "rockdev.boulders" : "rockdev.development_place_containers";
      await client.query(`UPDATE ${table} SET name=$2,aggregate_revision=aggregate_revision+1 WHERE id=$1`,
        [target.recordId,value]);
    }
    if (located.subject === "TOPO_LINE") {
      if (target.fieldKey.startsWith("CHARACTERISTIC_")) await client.query(
        "UPDATE rockdev.topo_lines SET metadata_revision=metadata_revision+1 WHERE id=$1",[target.recordId]);
      await client.query("UPDATE rockdev.boulders SET aggregate_revision=aggregate_revision+1 WHERE id=$1",[located.placeId]);
      await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        SELECT 'drawing.revision.reconcile',line.drawing_document_id,jsonb_build_object(
          'drawingDocumentId',line.drawing_document_id,'requestedBy',$2::uuid,'reason','METADATA_CHANGED',
          'idempotencyKey','drawing-revision:'||line.drawing_document_id::text||':metadata:'||line.id::text||':'||line.metadata_revision::text)
        FROM rockdev.topo_lines line WHERE line.id=$1
          AND NOT EXISTS(SELECT 1 FROM rockdev.topo_editor_leases lease
            WHERE lease.drawing_document_id=line.drawing_document_id AND lease.released_at IS NULL)
          AND NOT EXISTS(SELECT 1 FROM rockdev.outbox pending
            WHERE pending.topic='drawing.revision.reconcile'
              AND pending.aggregate_id=line.drawing_document_id AND pending.delivered_at IS NULL AND pending.settled_at IS NULL)`,
      [target.recordId,actorId]);
    }
  }

  private async projectionSnapshot(client:PoolClient,target:FieldTarget,located:Located,actorId:string|null,
    mutationId:string,fieldRevision:number){
    const subject=located.subject;
    let record:Record<string,unknown>,ownerChange:unknown;
    if(located.ownerRecord){
      const core=located.ownerRecord,physical=['BOULDER','LOW_CLIFF'].includes(core.kind);
      const retained=(await client.query('SELECT available,owner_provenance FROM rockdev.climbing_cache WHERE id=$1 AND revision=$2',[core.id,core.revision])).rows[0];
      ownerChange=retained?.owner_provenance??undefined;
      const featureRows=(await client.query<{id:string;feature_id:string}>(`SELECT core.id,coalesce(native.feature_id,core.id) feature_id
        FROM rockdev.climbing_cache core LEFT JOIN LATERAL(
          SELECT source_feature_id::text feature_id,id::text native_id FROM rockdev.development_place_containers
            WHERE (id::text=core.id OR id::text=ANY(core.aliases)) AND source_feature_id IS NOT NULL
          UNION ALL SELECT source_feature_id::text,id::text FROM rockdev.boulders
            WHERE (id::text=core.id OR id::text=ANY(core.aliases)) AND source_feature_id IS NOT NULL
          ORDER BY native_id LIMIT 1) native ON true WHERE core.id=ANY($1::text[])`,[[core.id,core.parentId].filter(Boolean)])).rows;
      const feature=new Map(featureRows.map(row=>[row.id,row.feature_id]));
      const depth=Number((await client.query(`WITH RECURSIVE ancestors AS(
        SELECT record->>'parentId' parent,0 depth FROM rockdev.climbing_cache WHERE id=$1
        UNION ALL SELECT parent.record->>'parentId',ancestors.depth+1 FROM ancestors
          JOIN rockdev.climbing_cache parent ON parent.id=ancestors.parent WHERE ancestors.depth<34)
        SELECT max(depth) depth FROM ancestors`,[core.id])).rows[0]?.depth??0);
      record={id:target.recordId,name:core.name,description:core.description,...(!physical&&core.kind!=='PROBLEM'?{kind:core.kind}:{}),
        parent_id:core.parentId,parent_feature_id:core.parentId?feature.get(core.parentId)??core.parentId:null,
        source_feature_id:feature.get(core.id)??core.id,source_kind:'ROCKEXPLORER',depth,
        lifecycle:core.stage,aggregate_revision:core.revision,geometry_revision:core.revision,
        location:core.spatial.point,updated_at:new Date().toISOString(),deleted:core.stage==='ARCHIVED'||retained?.available===false,
        ...(physical?{notes:core.description,feature_kind:core.kind}:{}),
        ...(core.kind==='PROBLEM'?{stable_code:(await client.query('SELECT stable_code FROM rockdev.topo_lines WHERE id=$1',[target.recordId])).rows[0]?.stable_code??await retainedFieldProblemCode(client,core.id),
          problem_name:core.name,grade_system:core.grade?.system??null,grade_value:core.grade?.value??null,
          metadata_revision:core.revision,boulder_id:core.parentId,boulder_source_feature_id:feature.get(core.parentId!)??core.parentId}:{})};
    }else if(located.undrawn){
      record=(await client.query(`SELECT problem.id,$2::text stable_code,problem.name problem_name,
        CASE WHEN problem.grade IS NULL THEN NULL ELSE 'Font' END grade_system,problem.grade grade_value,
        problem.description,problem.revision metadata_revision,coalesce(boulder.source_feature_id,boulder.id) boulder_source_feature_id,
        problem.updated_at,(problem.archived_at IS NOT NULL) deleted FROM rockdev.undrawn_problems problem
        LEFT JOIN rockdev.boulders boulder ON boulder.id=problem.boulder_id WHERE problem.id=$1`,[target.recordId,await retainedFieldProblemCode(client,target.recordId)])).rows[0]!;
    }else if(subject==="CONTAINER_PLACE"){
      record=(await client.query<Record<string,unknown>>(`SELECT place.id,place.kind,place.parent_id,
        coalesce(parent.source_feature_id,parent.id) AS parent_feature_id,place.name,place.lifecycle,
        place.aggregate_revision,place.geometry_revision,place.source_kind,place.source_project_id,place.source_feature_id,
        ST_AsGeoJSON(place.label_point,9,0)::jsonb AS location,place.updated_at,
        (place.tombstoned_at IS NOT NULL OR place.lifecycle='ARCHIVED') AS deleted
        FROM rockdev.development_place_containers place
        LEFT JOIN rockdev.development_place_containers parent ON parent.id=place.parent_id
        WHERE place.id=$1`,[target.recordId])).rows[0]!;
    }else if(subject==="BOULDER"){
      record=(await client.query<Record<string,unknown>>(`SELECT boulder.id,boulder.parent_place_id AS parent_id,
        coalesce(parent.source_feature_id,parent.id) AS parent_feature_id,
        boulder.name,boulder.notes,boulder.feature_kind,boulder.standalone_lifecycle AS lifecycle,boulder.aggregate_revision,
        boulder.geometry_revision,boulder.creation_origin AS source_kind,boulder.source_project_id,boulder.source_feature_id,
        CASE WHEN boulder.location IS NULL THEN NULL ELSE ST_AsGeoJSON(boulder.location,9,0)::jsonb END AS location,
        boulder.updated_at,(boulder.tombstoned_at IS NOT NULL OR boulder.archived_at IS NOT NULL) AS deleted
        FROM rockdev.boulders boulder
        LEFT JOIN rockdev.development_place_containers parent ON parent.id=boulder.parent_place_id
        WHERE boulder.id=$1`,[target.recordId])).rows[0]!;
    }else{
      record=(await client.query<Record<string,unknown>>(`SELECT line.id,line.stable_code,line.problem_name,
        line.grade_system,line.grade_value,line.description,line.metadata_revision,
        submission.boulder_id,boulder.source_project_id,
        coalesce(boulder.source_feature_id,boulder.id) AS boulder_source_feature_id,
        line.created_at AS updated_at,
        (line.state<>'ACTIVE' OR line.archived_at IS NOT NULL OR photo.deleted_at IS NOT NULL) AS deleted
        FROM rockdev.topo_lines line
        JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
        JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
        JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
        JOIN rockdev.boulders boulder ON boulder.id=submission.boulder_id
        WHERE line.id=$1`,[target.recordId])).rows[0]!;
    }
    const characteristics=located.ownerRecord?.characteristics??(await client.query<{key:string;value_schema_version:number;payload:unknown}>(`
      SELECT key,value_schema_version,payload FROM rockdev.subject_characteristics
      WHERE subject_kind=$1 AND subject_id=$2 AND status='ACTIVE' ORDER BY key`,
    [subject,target.recordId])).rows.map(row=>({key:row.key,valueSchemaVersion:row.value_schema_version,value:row.payload}));
    const projectId=(await client.query<{project_id:string}>(`SELECT route.project_id
      FROM rockdev.current_field_project_route route
      JOIN rockdev.mergin_projects project ON project.id=route.project_id
      WHERE route.accepts_new_work AND project.enabled
        AND project.field_schema_version='rockdev-field-v5'
      ORDER BY route.occurred_at DESC,route.id DESC LIMIT 1`)).rows[0]?.project_id??null;
    const snapshot={schemaVersion:6,contract:"topomare.rockdev.service-projection.v6",mutationId,
      recordKind:target.recordKind,recordId:target.recordId,placeId:located.placeId,
      fieldKey:target.fieldKey,fieldRevision,subjectKind:subject,record,characteristics,
      actorUserId:actorId,...(ownerChange?{ownerChange}:{})};
    return {snapshot,projectId,aggregateRevision:Number(record.aggregate_revision??record.metadata_revision)};
  }

  async mutate(actorId: string, targetInput: unknown, mutationInput: unknown,credential?:string) {
    return this.commit(actorId,targetInput,FieldMutationSchema.parse(mutationInput),false,credential);
  }

  async mutateOffline(actorId: string, mutationInput: unknown,credential?:string) {
    const request = OfflineFieldMutationSchema.parse(mutationInput);
    return this.commit(actorId,{recordKind:request.recordKind,recordId:request.recordId,
      fieldKey:request.fieldKey},request,true,credential);
  }

  offlineMutationDigest(mutationInput:unknown):string{
    const request=OfflineFieldMutationSchema.parse(mutationInput);
    const target=this.validate({recordKind:request.recordKind,recordId:request.recordId,
      fieldKey:request.fieldKey});
    return this.normalizedMutation(target,request).digest;
  }

  /** Enqueue one current record for the service-author baseline. The caller
   * freezes old publishers and writes before walking the hierarchy. */
  async enqueueBaseline(recordKind:"PLACE"|"PROBLEM",recordId:string,projectId:string,
    registrarUserId:string):Promise<boolean>{
    const target=this.validate({recordKind,recordId,
      fieldKey:recordKind==="PLACE"?"NAME":"PROBLEM_NAME"});
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [`rockdev:collaboration-structure:${recordId}`]);
      const located=await this.locateProjection(client,target);
      const revision=await this.revision(client,target);
      const mutationId=randomUUID();
      const {snapshot,aggregateRevision}=await this.projectionSnapshot(client,target,located,
        registrarUserId,mutationId,revision);
      const exists=(await client.query<{present:boolean}>(`SELECT EXISTS(SELECT 1
        FROM rockdev.service_projection_ledger_v6 WHERE record_kind=$1 AND record_id=$2
          AND target_project_id=$3 AND aggregate_revision=$4 AND state<>'FAILED') AS present`,
      [recordKind,recordId,projectId,aggregateRevision])).rows[0]?.present;
      if(exists){await client.query("COMMIT");return false;}
      const normalized=ServiceProjectionSnapshotV6Schema.parse(snapshot);
      await client.query(`INSERT INTO rockdev.service_projection_ledger_v6
        (mutation_id,record_kind,record_id,place_id,target_project_id,aggregate_revision,
          actor_user_id,origin,snapshot,snapshot_sha256,marker,marker_sha256)
        VALUES($1,$2,$3,$4,$5,$6,$7,'BASELINE',$8::jsonb,$9,$10,$11)`,
      [mutationId,recordKind,recordId,located.placeId,projectId,aggregateRevision,
        registrarUserId,JSON.stringify(normalized),
        createHash("sha256").update(canonicalJson(normalized)).digest("hex"),
        `rockdev-v6:${mutationId}`,
        createHash("sha256").update(serviceProjectionMarkerBytes(normalized)).digest("hex")]);
      await client.query("COMMIT");
      return true;
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  async enqueueNextStructuralProjection():Promise<boolean>{
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      const dirty=(await client.query<{record_kind:"PLACE"|"PROBLEM";record_id:string;
        place_id:string;actor_user_id:string|null}>(`SELECT dirty.record_kind,dirty.record_id,
          dirty.place_id,dirty.actor_user_id
        FROM rockdev.service_projection_dirty_v6 dirty
        LEFT JOIN rockdev.development_place_containers container
          ON dirty.record_kind='PLACE' AND container.id=dirty.record_id
        LEFT JOIN rockdev.boulders boulder
          ON dirty.record_kind='PLACE' AND boulder.id=dirty.record_id
        WHERE dirty.processed_at IS NULL
        ORDER BY CASE WHEN container.id IS NOT NULL THEN 0
          WHEN boulder.id IS NOT NULL THEN 1 ELSE 2 END,
          container.depth NULLS LAST,dirty.changed_at,dirty.record_id
        FOR UPDATE OF dirty SKIP LOCKED LIMIT 1`)).rows[0];
      if(!dirty){await client.query("COMMIT");return false;}
      const project=(await client.query<{project_id:string}>(`SELECT route.project_id
        FROM rockdev.current_field_project_route route
        JOIN rockdev.mergin_projects project ON project.id=route.project_id
        WHERE route.accepts_new_work AND project.enabled AND project.field_schema_version='rockdev-field-v5'
        ORDER BY route.occurred_at DESC,route.id DESC LIMIT 1`)).rows[0];
      if(!project){await client.query("COMMIT");return false;}
      const target:FieldTarget={recordKind:dirty.record_kind,recordId:dirty.record_id,
        fieldKey:"STRUCTURAL"};
      let subject:Located["subject"];
      if(dirty.record_kind==="PROBLEM")subject="TOPO_LINE";
      else subject=(await client.query<{container:boolean}>(`
        SELECT EXISTS(SELECT 1 FROM rockdev.development_place_containers WHERE id=$1) AS container`,
      [dirty.record_id])).rows[0]?.container?"CONTAINER_PLACE":"BOULDER";
      const undrawn=dirty.record_kind==='PROBLEM'&&Boolean((await client.query('SELECT 1 FROM rockdev.undrawn_problems WHERE id=$1 AND drawing_document_id IS NULL',[dirty.record_id])).rowCount);
      const ownerConfigured=await climbingCacheConfigured(client);
      let located:Located=ownerConfigured?await this.locateProjection(client,target):{placeId:dirty.place_id,subject,...(undrawn?{undrawn:true}:{})};
      if(located.ownerRecord&&!PROJECTED_KINDS.has(located.ownerRecord.kind)){
        // The field package holds regions, areas, sectors, search areas, rocks and problems.
        // A landmark or parking the owner keeps is listed, not published.
        await client.query(`UPDATE rockdev.service_projection_dirty_v6 SET processed_at=clock_timestamp()
          WHERE record_kind=$1 AND record_id=$2`,[dirty.record_kind,dirty.record_id]);
        await client.query("COMMIT");return true;
      }
      if(dirty.record_kind==='PROBLEM'&&located.ownerRecord&&!located.ownerRecord.parentId){
        // The field package only holds a problem on a boulder. Without one the
        // problem leaves the boulder it was last published on, or needs nothing.
        const previous=(await client.query<{place_id:string}>(`SELECT place_id FROM rockdev.service_projection_ledger_v6
          WHERE record_kind='PROBLEM' AND record_id=$1 AND state='VERIFIED' ORDER BY enqueue_order DESC LIMIT 1`,
        [dirty.record_id])).rows[0];
        if(!previous){
          await client.query(`UPDATE rockdev.service_projection_dirty_v6 SET processed_at=clock_timestamp()
            WHERE record_kind=$1 AND record_id=$2`,[dirty.record_kind,dirty.record_id]);
          await client.query("COMMIT");return true;
        }
        located={...located,placeId:previous.place_id,ownerRecord:{...located.ownerRecord,parentId:previous.place_id,stage:'ARCHIVED'}};
      }
      const mutationId=randomUUID();
      const {snapshot,aggregateRevision}=await this.projectionSnapshot(client,target,located,
        dirty.actor_user_id,mutationId,1);
      // Archiving or restoring a problem does not move its metadata revision, so "already queued"
      // compares the latest live entry's revision and existence, not just any entry at this revision
      // (2026-11-09: 317 archived problems never left field devices).
      const existing=(await client.query<{present:boolean}>(`SELECT coalesce((SELECT latest.aggregate_revision=$4
          AND coalesce(latest.snapshot->'record'->>'deleted','false')=$5
        FROM rockdev.service_projection_ledger_v6 latest WHERE latest.record_kind=$1 AND latest.record_id=$2
          AND (latest.target_project_id=$3 OR latest.target_project_id IS NULL) AND latest.state<>'FAILED'
        ORDER BY latest.enqueue_order DESC LIMIT 1),false) AS present`,
      [dirty.record_kind,dirty.record_id,project.project_id,aggregateRevision,
        String((snapshot.record as {deleted?:unknown}).deleted===true)])).rows[0]?.present;
      const normalized=ServiceProjectionSnapshotV6Schema.parse(
        await keepPublishedParentForDeletion(client,dirty.record_kind,dirty.record_id,project.project_id,snapshot));
      // A deleted record the field package never held needs nothing published. Deleted E2E test
      // places under never-published sectors otherwise failed the GeoPackage foreign key on every
      // attempt (2026-11-09).
      const unpublishedDeletion=(normalized.record as {deleted?:unknown}).deleted===true&&
        !(await client.query(`SELECT 1 FROM rockdev.service_projection_ledger_v6 WHERE record_kind=$1
          AND record_id=$2 AND target_project_id=$3 AND state='VERIFIED' LIMIT 1`,
        [dirty.record_kind,dirty.record_id,project.project_id])).rows.length;
      if(!existing&&!unpublishedDeletion){
        await client.query(`INSERT INTO rockdev.service_projection_ledger_v6
          (mutation_id,record_kind,record_id,place_id,target_project_id,aggregate_revision,
            actor_user_id,origin,snapshot,snapshot_sha256,marker,marker_sha256)
          VALUES($1,$2,$3,$4,$5,$6,$7,'STRUCTURAL',$8::jsonb,$9,$10,$11)`,
        [mutationId,dirty.record_kind,dirty.record_id,dirty.place_id,project.project_id,
          aggregateRevision,dirty.actor_user_id,JSON.stringify(normalized),
          createHash("sha256").update(canonicalJson(normalized)).digest("hex"),
          `rockdev-v6:${mutationId}`,
          createHash("sha256").update(serviceProjectionMarkerBytes(normalized)).digest("hex")]);
      }
      await client.query(`UPDATE rockdev.service_projection_dirty_v6 SET processed_at=clock_timestamp()
        WHERE record_kind=$1 AND record_id=$2`,[dirty.record_kind,dirty.record_id]);
      await client.query("COMMIT");
      return true;
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  private normalizedMutation(target:FieldTarget,
    request:{expectedFieldRevision:number;value?:unknown}){
    if (!Object.hasOwn(request,"value")) throw new CollaborationError("field_invalid","A field value is required");
    const value=this.validateValue(target,request.value);
    const digest=createHash("sha256").update(canonicalJson({target,
      expectedFieldRevision:request.expectedFieldRevision,value})).digest("hex");
    return {value,digest};
  }

  private async commit(actorId: string, targetInput: unknown,
    request: {mutationId:string;leaseId?:string;expectedFieldRevision:number;value?:unknown}, offline:boolean,credential?:string):Promise<CommitResponse> {
    const target = this.validate(targetInput);
    const normalized=this.normalizedMutation(target,request);
    let value=normalized.value;
    const digest=normalized.digest;
    const owner=this.ownerFields?.supports(target)?this.ownerFields:undefined;
    let gradeSystem='Font';
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`collaboration:${actorId}:${request.mutationId}`]);
      if(this.ownerFields&&!owner)await this.ownerFields.authorize(target,credential);
      let intent=owner?await owner.intent(client,actorId,request.mutationId):undefined;
      if(intent&&intent.request_sha256!==digest)throw new CollaborationError('idempotency_conflict','Mutation ID has different content');
      const replay = (await client.query<{ request_sha256:string;response_snapshot:unknown }>(`
        SELECT request_sha256,response_snapshot FROM rockdev.collaboration_mutations
        WHERE actor_user_id=$1 AND mutation_id=$2`,[actorId,request.mutationId])).rows[0];
      if (replay) {
        if (replay.request_sha256 !== digest) throw new CollaborationError("idempotency_conflict","Mutation ID has different content");
        // Replays still require the original credential and the owner's current
        // scope/grant checks. An old local receipt is never a new owner command.
        if(owner){if(intent)await owner.execute(intent,credential);else await owner.record(target,credential);}
        await client.query("COMMIT");
        return { ...replay.response_snapshot as CommitResponse,replayed:true };
      }
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [`rockdev:collaboration-structure:${target.recordId}`]);
      const located = await this.locate(client,target);
      if(located.placeId!==target.recordId){
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [`rockdev:collaboration-structure:${located.placeId}`]);
        await this.locate(client,target);
      }
      const lease = (await client.query<LeaseRow>(`SELECT lease_id,actor_user_id,expires_at,
        expires_at>clock_timestamp() AS active
        FROM rockdev.collaboration_field_leases WHERE record_kind=$1 AND record_id=$2 AND field_key=$3 FOR UPDATE`,
      [target.recordKind,target.recordId,target.fieldKey])).rows[0];
      if (!intent&&offline) {
        if (lease?.active)
          throw new CollaborationError("field_locked","The field is currently being edited",{
            actorUserId:lease.actor_user_id,expiresAt:lease.expires_at.toISOString()});
      } else if (!intent&&(!lease?.active || lease.actor_user_id !== actorId || lease.lease_id !== request.leaseId))
          throw new CollaborationError("lease_expired","Focus this field again before saving");
      let revision = await this.revision(client,target);
      const before = await this.currentValue(client,target,located);
      let observed=before;
      if(owner){
        const basis=await owner.bind(client,target,revision,before,await owner.record(target,credential));
        revision=basis.fieldRevision;observed=owner.nativeValue(target,basis.value);
        if(!intent){
          if(revision!==request.expectedFieldRevision)throw new CollaborationError('field_stale',
            'This field changed after the draft began',{value:observed});
          if(canonicalJson(observed)===canonicalJson(value))throw new CollaborationError('no_change','The field already has this value');
          intent=await owner.prepare(client,target,actorId,request.mutationId,digest,value,basis);
          // Retain the exact command before crossing the network. A lost reply
          // can be retried with a fresh credential after the original lease ends.
          await client.query('COMMIT');await client.query('BEGIN');
          await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`collaboration:${actorId}:${request.mutationId}`]);
          await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rockdev:collaboration-structure:${target.recordId}`]);
          if(located.placeId!==target.recordId)await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rockdev:collaboration-structure:${located.placeId}`]);
          await this.locate(client,target);
          // Another retry may have completed while the prepared intent became
          // durable. Re-enter through the ordinary immutable-receipt check.
          const completed=(await client.query('SELECT response_snapshot FROM rockdev.collaboration_mutations WHERE actor_user_id=$1 AND mutation_id=$2',[actorId,request.mutationId])).rows[0];
          if(completed){await owner.execute(intent,credential);await client.query('COMMIT');return {...completed.response_snapshot,replayed:true};}
        }
        try{await owner.execute(intent,credential);}catch(error){
          if(error instanceof ClimbingTransportError&&error.status===409)throw new CollaborationError('field_stale','This field changed after the draft began');
          throw error;
        }
        // Refresh after the accepted command: the local tables are a specialist
        // projection, including when a source changed the field meanwhile.
        const current=await owner.record(target,credential);
        located.ownerRecord=current;
        gradeSystem=current.grade?.system??'Font';
        const bound=await owner.bind(client,target,await this.revision(client,target),
          await this.currentValue(client,target,located),current);
        revision=bound.fieldRevision;value=owner.nativeValue(target,bound.value);
      }
      if (!owner&&revision !== request.expectedFieldRevision) throw new CollaborationError("field_stale",
        "This field changed after the draft began", { fieldRevision:revision,
          value:await this.currentValue(client,target,located) });
      if (!owner&&canonicalJson(before) === canonicalJson(value)) throw new CollaborationError("no_change","The field already has this value");
      await client.query("SELECT set_config('rockdev.human_actor_id',$1,true)",[actorId]);
      await client.query("SELECT set_config('rockdev.collaboration_field_mutation','on',true)");
      await this.writeValue(client,target,located,value,actorId,gradeSystem);
      const after = owner?{revision:String(revision)}:(await client.query<{ revision:string }>(`
        UPDATE rockdev.collaboration_field_revisions SET revision=revision+1
        WHERE record_kind=$1 AND record_id=$2 AND field_key=$3 RETURNING revision`,
      [target.recordKind,target.recordId,target.fieldKey])).rows[0]!;
      const fieldRevision = Number(after.revision);
      const sequence = await this.event(client,located.placeId,target,"COMMIT",actorId,fieldRevision,request.mutationId);
      const response = { placeId:located.placeId, fieldRevision, sequence, value, replayed:false,
        projection:"PENDING" as const };
      await client.query(`INSERT INTO rockdev.collaboration_mutations
        (actor_user_id,mutation_id,request_sha256,response_snapshot) VALUES($1,$2,$3,$4::jsonb)`,
      [actorId,request.mutationId,digest,JSON.stringify(response)]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.collaboration.field_committed',$2,$3,$4::jsonb)`,
      [actorId,target.recordKind==="PLACE"?"rockdev.place":"rockdev.problem",target.recordId,JSON.stringify({fieldKey:target.fieldKey,
        before,after:value,fieldRevision,mutationId:request.mutationId,sequence})]);
      // Unattached metadata is retained locally. Its normal field projection is
      // queued when it receives a real Boulder parent; never invent a parent.
      const canProject=!located.undrawn||Boolean((await client.query('SELECT boulder_id FROM rockdev.undrawn_problems WHERE id=$1',[target.recordId])).rows[0]?.boulder_id);
      if(canProject){
      const {snapshot:projectionSnapshot,projectId,aggregateRevision}=await this.projectionSnapshot(
        client,target,located,actorId,request.mutationId,fieldRevision);
      // pg returns bigint revisions as strings. Normalize before hashing and
      // persisting so the worker verifies exactly the bytes represented by JSONB.
      const normalizedProjection=ServiceProjectionSnapshotV6Schema.parse(projectionSnapshot);
      await client.query(`INSERT INTO rockdev.service_projection_ledger_v6
        (mutation_id,record_kind,record_id,place_id,target_project_id,aggregate_revision,
          actor_user_id,snapshot,snapshot_sha256,marker,marker_sha256)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11)`,
      [request.mutationId,target.recordKind,target.recordId,located.placeId,projectId,aggregateRevision,
        actorId,JSON.stringify(normalizedProjection),
        createHash("sha256").update(canonicalJson(normalizedProjection)).digest("hex"),
        `rockdev-v6:${request.mutationId}`,
        createHash("sha256").update(serviceProjectionMarkerBytes(normalizedProjection)).digest("hex")]);
      }
      if(located.subject==="TOPO_LINE"&&!located.undrawn&&!this.ownerFields){
        // A problem metadata edit also advances its Boulder aggregate revision.
        // The field-mutation guard suppresses the structural trigger in this
        // transaction, so retain that parent projection explicitly.
        const parentMutationId=randomUUID();
        const parentTarget:FieldTarget={recordKind:"PLACE",recordId:located.placeId,
          fieldKey:"STRUCTURAL"};
        const parentLocated:Located={placeId:located.placeId,subject:"BOULDER"};
        const parent=await this.projectionSnapshot(client,parentTarget,parentLocated,actorId,
          parentMutationId,1);
        const normalizedParent=ServiceProjectionSnapshotV6Schema.parse(parent.snapshot);
        await client.query(`INSERT INTO rockdev.service_projection_ledger_v6
          (mutation_id,record_kind,record_id,place_id,target_project_id,aggregate_revision,
            actor_user_id,origin,snapshot,snapshot_sha256,marker,marker_sha256)
          VALUES($1,'PLACE',$2,$2,$3,$4,$5,'STRUCTURAL',$6::jsonb,$7,$8,$9)`,
        [parentMutationId,located.placeId,parent.projectId,parent.aggregateRevision,actorId,
          JSON.stringify(normalizedParent),
          createHash("sha256").update(canonicalJson(normalizedParent)).digest("hex"),
          `rockdev-v6:${parentMutationId}`,
          createHash("sha256").update(serviceProjectionMarkerBytes(normalizedParent)).digest("hex")]);
      }
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if(owner&&error instanceof CollaborationError&&error.code==='field_stale'){
        // Persist the replacement draft reference separately from the rejected
        // command; the conflict response must never advertise a rolled-back ID.
        let current:{fieldRevision:number;value:unknown};
        try{
          await client.query('BEGIN');
          await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rockdev:collaboration-structure:${target.recordId}`]);
          const located=await this.locate(client,target);
          const basis=await owner.bind(client,target,await this.revision(client,target),
            await this.currentValue(client,target,located),await owner.record(target,credential));
          current={fieldRevision:basis.fieldRevision,value:owner.nativeValue(target,basis.value)};
          await client.query('COMMIT');
        }catch(refreshError){await client.query('ROLLBACK').catch(()=>undefined);throw refreshError;}
        throw new CollaborationError('field_stale',error.message,current);
      }
      throw error;
    }
    finally { client.release(); }
  }

  async snapshot(placeId: string) {
    UuidSchema.parse(placeId);
    const leases=await this.pool.query(`SELECT record_kind,record_id,field_key,actor_user_id,expires_at
        FROM rockdev.collaboration_field_leases WHERE place_id=$1 AND expires_at>clock_timestamp()`,[placeId]);
    const revisions=await this.pool.query(`SELECT record_kind,record_id,field_key,revision
        FROM rockdev.collaboration_field_revisions WHERE record_id=$1 OR
        (record_kind='PROBLEM' AND record_id IN (SELECT line.id FROM rockdev.topo_lines line
          JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
          JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
          JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
          WHERE submission.boulder_id=$1 UNION SELECT id FROM rockdev.undrawn_problems WHERE boulder_id=$1 OR container_place_id=$1))`,[placeId]);
    const sequence=await this.pool.query<{last_sequence:string}>(
      "SELECT last_sequence FROM rockdev.collaboration_place_sequences WHERE place_id=$1",[placeId]);
    const activity=await this.pool.query<{event_kind:string;field_key:string|null;actor_user_id:string|null;
        occurred_at:Date}>(`SELECT event_kind,field_key,actor_user_id,occurred_at
        FROM rockdev.collaboration_events WHERE place_id=$1
          AND event_kind IN ('COMMIT','STRUCTURAL','TOPO_STATUS')
        ORDER BY sequence DESC LIMIT 10`,[placeId]);
    const presence=await this.pool.query<{actor_user_id:string}>(`SELECT DISTINCT actor_user_id
        FROM rockdev.collaboration_presence WHERE place_id=$1 AND expires_at>clock_timestamp()`,[placeId]);
    return { sequence:Number(sequence.rows[0]?.last_sequence ?? 0), leases:leases.rows,
      revisions:revisions.rows,activity:activity.rows,presence:presence.rows };
  }

  async read(targetInput: unknown,credential?:string) {
    const target = this.validate(targetInput);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`rockdev:collaboration-structure:${target.recordId}`]);
      const located = await this.locate(client,target);
      const row = (await client.query<{revision:string}>(`
        SELECT revision FROM rockdev.collaboration_field_revisions
        WHERE record_kind=$1 AND record_id=$2 AND field_key=$3`,
      [target.recordKind,target.recordId,target.fieldKey])).rows[0];
      const aggregateTable=located.undrawn?"rockdev.undrawn_problems":target.recordKind==="PROBLEM"?"rockdev.topo_lines":
        located.subject==="BOULDER"?"rockdev.boulders":"rockdev.development_place_containers";
      const aggregateColumn=located.undrawn?"revision":target.recordKind==="PROBLEM"?"metadata_revision":"aggregate_revision";
      const aggregate=(await client.query<{revision:string}>(
        `SELECT ${aggregateColumn}::text revision FROM ${aggregateTable} WHERE id=$1`,
      [target.recordId])).rows[0];
      const projection=(await client.query<{state:"PENDING"|"PUBLISHING"|"VERIFIED"|"FAILED";
        aggregate_revision:string}>(`SELECT state,aggregate_revision FROM rockdev.service_projection_ledger_v6
        WHERE record_kind=$1 AND record_id=$2 ORDER BY enqueue_order DESC LIMIT 1`,
      [target.recordKind,target.recordId])).rows[0];
      const projectionState=projection&&aggregate&&
        Number(projection.aggregate_revision)===Number(aggregate.revision)?projection.state:"PENDING";
      let value=await this.currentValue(client,target,located),fieldRevision=Number(row?.revision??1);
      if(this.ownerFields?.supports(target)){
        const basis=await this.ownerFields.bind(client,target,await this.revision(client,target),value,
          await this.ownerFields.record(target,credential));
        fieldRevision=basis.fieldRevision;value=this.ownerFields.nativeValue(target,basis.value);
      }else if(this.ownerFields)await this.ownerFields.authorize(target,credential);
      await client.query('COMMIT');
      return { placeId:located.placeId,fieldRevision,value,projection:projectionState };
    } catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
    finally { client.release(); }
  }

  async events(placeId: string, after: number) {
    UuidSchema.parse(placeId);
    const result = await this.pool.query(`SELECT place_id,sequence,event_kind,record_kind,record_id,
      field_key,actor_user_id,revision,mutation_id,occurred_at
      FROM rockdev.collaboration_events WHERE place_id=$1 AND sequence>$2 ORDER BY sequence LIMIT 501`,
    [placeId,after]);
    return result.rows;
  }

  async latestSequence(placeId:string):Promise<number>{
    UuidSchema.parse(placeId);
    const row=(await this.pool.query<{last_sequence:string}>(
      "SELECT last_sequence FROM rockdev.collaboration_place_sequences WHERE place_id=$1",[placeId])).rows[0];
    return Number(row?.last_sequence??0);
  }
}
