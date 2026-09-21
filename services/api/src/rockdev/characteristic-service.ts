import { createHash } from "node:crypto";
import {
  CharacteristicMutationValueSchema,
  CharacteristicPatchResponseSchema,
  CharacteristicPatchSchema,
  CharacteristicReadValueSchema,
  approachDistanceCharacteristic,
  assertCharacteristicPatchApplies,
  canonicalJson,
  type CharacteristicMutationValue,
  type CharacteristicPatch,
  type CharacteristicPatchResponse,
  type CharacteristicReadValue,
  type CharacteristicSubject,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { AccessService } from "../access-service.js";
import type { DatabasePool } from "../database.js";

export type CharacteristicErrorCode = "subject_not_found" | "subject_unavailable" |
  "revision_conflict" | "idempotency_conflict" | "no_change" | "inapplicable_characteristic" |
  "permission_denied";

export class RockdevCharacteristicError extends Error {
  constructor(readonly code: CharacteristicErrorCode, message: string) { super(message); }
}

interface CharacteristicRow {
  key: CharacteristicMutationValue["key"];
  value_schema_version: number;
  payload: unknown;
  observed_at: Date;
  status: "ACTIVE" | "STALE";
}

type LockedSubject = {
  databaseKind: "CONTAINER_PLACE" | "BOULDER" | "TOPO_LINE" | "APPROACH_ROUTE";
  subject: CharacteristicSubject;
  revision: number;
  geometryRevision?: number;
  ownerBoulderId?: string;
  distanceMetres?: number;
  canActorEdit?: boolean;
};

export class RockdevCharacteristicService {
  constructor(private readonly pool: DatabasePool, private readonly access: AccessService) {}

  patchPlace(actorUserId: string, placeId: string, input: CharacteristicPatch, source: "WEB" | "FIELD" = "WEB") {
    return this.patch(actorUserId, { kind: "PLACE", id: placeId }, input, source);
  }

  patchProblem(actorUserId: string, lineId: string, input: CharacteristicPatch, source: "WEB" | "FIELD" = "WEB") {
    return this.patch(actorUserId, { kind: "PROBLEM", id: lineId }, input, source);
  }

  patchApproachRoute(actorUserId: string, routeId: string, input: CharacteristicPatch, source: "WEB" | "FIELD" = "WEB") {
    return this.patch(actorUserId, { kind: "APPROACH_ROUTE", id: routeId }, input, source);
  }

  private async patch(
    actorUserId: string,
    target: { kind: "PLACE" | "PROBLEM" | "APPROACH_ROUTE"; id: string },
    input: CharacteristicPatch,
    source: "WEB" | "FIELD",
  ): Promise<CharacteristicPatchResponse> {
    const request = CharacteristicPatchSchema.parse(input);
    const requestSha256 = createHash("sha256").update(canonicalJson({ target, request, source })).digest("hex");
    const canCurate = target.kind === "PLACE" && (await this.access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: "rockdev.curate",
    })).allowed;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [`rockdev-characteristic:${actorUserId}:${request.mutationId}`]);
      const replay = (await client.query<{ request_sha256: string; response_snapshot: unknown }>(`
        SELECT request_sha256,response_snapshot FROM rockdev.characteristic_mutations
        WHERE actor_user_id=$1 AND mutation_id=$2`,[actorUserId,request.mutationId])).rows[0];
      if (replay) {
        if (replay.request_sha256 !== requestSha256) throw new RockdevCharacteristicError(
          "idempotency_conflict", "This mutation ID was already used for different characteristic values");
        const response = CharacteristicPatchResponseSchema.parse(replay.response_snapshot);
        await client.query("COMMIT");
        return { ...response, replayed: true };
      }

      const subject = await this.lockSubject(client,target,actorUserId);
      if (target.kind === "PLACE" && !canCurate && subject.canActorEdit !== true) {
        throw new RockdevCharacteristicError(
          "permission_denied",
          "Place characteristics require ownership, curation permission, or an active field assignment",
        );
      }
      try { assertCharacteristicPatchApplies(request,subject.subject); }
      catch (error) { throw new RockdevCharacteristicError("inapplicable_characteristic", String(error)); }
      if (subject.revision !== request.expectedRevision) throw new RockdevCharacteristicError(
        "revision_conflict", "The subject changed; reload before editing characteristics");

      const beforeRows = await this.rows(client,subject);
      const active = new Map(beforeRows.filter(row=>row.status==="ACTIVE").map(row=>[row.key,row]));
      let changed = false;
      for (const key of request.remove) if (active.has(key)) changed = true;
      for (const value of request.upsert) {
        const row = active.get(value.key);
        if (!row || row.value_schema_version !== value.valueSchemaVersion ||
            canonicalJson(row.payload) !== canonicalJson(value.value)) changed = true;
      }
      if (!changed) throw new RockdevCharacteristicError("no_change","Characteristic patch would not change current values");

      for (const key of request.remove) {
        await client.query(`DELETE FROM rockdev.subject_characteristics
          WHERE subject_kind=$1 AND subject_id=$2 AND key=$3`,[subject.databaseKind,target.id,key]);
      }
      for (const value of request.upsert) {
        await client.query(`DELETE FROM rockdev.subject_characteristics
          WHERE subject_kind=$1 AND subject_id=$2 AND key=$3`,[subject.databaseKind,target.id,value.key]);
        const columns = this.subjectColumns(subject.databaseKind,target.id);
        await client.query(`INSERT INTO rockdev.subject_characteristics
          (${columns.column},key,value_schema_version,payload,observer_user_id,observed_at,source,basis_geometry_revision,status)
          VALUES($1,$2,$3,$4::jsonb,$5,$6,$7,$8,'ACTIVE')`,[target.id,value.key,value.valueSchemaVersion,
          JSON.stringify(value.value),actorUserId,request.observedAt,source,
          subject.databaseKind==="APPROACH_ROUTE" ? subject.geometryRevision : null]);
      }

      const resultingRevision = await this.bumpSubject(client,subject);
      const afterRows = await this.rows(client,subject);
      const response = CharacteristicPatchResponseSchema.parse({
        subject:subject.subject,resultingRevision,
        characteristics:this.readValues(subject,afterRows.filter(row=>row.status==="ACTIVE"),true),
        stale:this.readValues(subject,afterRows.filter(row=>row.status==="STALE"),false),replayed:false,
      });
      await client.query(`INSERT INTO rockdev.characteristic_mutations
        (mutation_id,actor_user_id,subject_kind,subject_id,request_sha256,expected_revision,resulting_revision,
         observed_at,before_values,after_values,response_snapshot)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb)`,[
        request.mutationId,actorUserId,subject.databaseKind,target.id,requestSha256,request.expectedRevision,
        resultingRevision,request.observedAt,JSON.stringify(beforeRows),JSON.stringify(afterRows),JSON.stringify(response),
      ]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.characteristics.patched',$2,$3,$4::jsonb)`,[actorUserId,
        `rockdev.${subject.databaseKind.toLowerCase()}`,target.id,JSON.stringify({mutationId:request.mutationId,
          keys:[...request.upsert.map(value=>value.key),...request.remove],resultingRevision})]);
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(()=>undefined);
      throw error;
    } finally { client.release(); }
  }

  private async lockSubject(
    client: PoolClient,
    target: { kind: string; id: string },
    actorUserId: string,
  ): Promise<LockedSubject> {
    if (target.kind === "PLACE") {
      const container = (await client.query<{kind:"REGION"|"AREA"|"SECTOR"|"SEARCH_AREA";
        aggregate_revision:string;tombstoned_at:Date|null;lifecycle:string;can_actor_edit:boolean}>(`
        SELECT kind::text,aggregate_revision,tombstoned_at,lifecycle::text,
          (source_kind='DIRECT' AND created_by=$2::uuid) OR EXISTS(
            SELECT 1 FROM rockdev.place_field_assignments_v2 assignment
            WHERE assignment.container_place_id=development_place_containers.id
              AND assignment.actor_user_id=$2 AND assignment.revoked_at IS NULL
              AND (assignment.expires_at IS NULL OR assignment.expires_at>clock_timestamp())
          ) AS can_actor_edit
        FROM rockdev.development_place_containers WHERE id=$1 FOR UPDATE`,[target.id,actorUserId])).rows[0];
      if (container) {
        if (container.tombstoned_at || container.lifecycle==="ARCHIVED") throw new RockdevCharacteristicError(
          "subject_unavailable","Place is unavailable");
        return {databaseKind:"CONTAINER_PLACE",subject:{kind:"PLACE",subjectId:target.id,placeKind:container.kind},
          revision:Number(container.aggregate_revision),canActorEdit:container.can_actor_edit};
      }
      const boulder = (await client.query<{aggregate_revision:string;geometry_revision:string;
        archived_at:Date|null;tombstoned_at:Date|null;can_actor_edit:boolean}>(`
        SELECT aggregate_revision,geometry_revision,archived_at,tombstoned_at,
          (source_kind='DIRECT' AND creation_origin='DIRECT' AND created_by=$2::uuid) OR EXISTS(
            SELECT 1 FROM rockdev.place_field_assignments_v2 assignment
            WHERE assignment.boulder_id=boulders.id AND assignment.actor_user_id=$2
              AND assignment.revoked_at IS NULL
              AND (assignment.expires_at IS NULL OR assignment.expires_at>clock_timestamp())
          ) AS can_actor_edit
        FROM rockdev.boulders WHERE id=$1 AND place_epoch=2 FOR UPDATE`,[target.id,actorUserId])).rows[0];
      if (!boulder) throw new RockdevCharacteristicError("subject_not_found","Place was not found");
      if (boulder.archived_at || boulder.tombstoned_at) throw new RockdevCharacteristicError("subject_unavailable","Place is unavailable");
      return {databaseKind:"BOULDER",subject:{kind:"PLACE",subjectId:target.id,placeKind:"BOULDER"},
        revision:Number(boulder.aggregate_revision),geometryRevision:Number(boulder.geometry_revision),
        canActorEdit:boulder.can_actor_edit};
    }
    if (target.kind === "PROBLEM") {
      const row=(await client.query<{metadata_revision:string;state:string;boulder_id:string;
        document_state:string;photo_deleted_at:Date|null;archived_at:Date|null;tombstoned_at:Date|null}>(`
        SELECT line.metadata_revision,line.state,submission.boulder_id,document.state document_state,
          photo.deleted_at photo_deleted_at,boulder.archived_at,boulder.tombstoned_at
        FROM rockdev.topo_lines line
        JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
        JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
        JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
        JOIN rockdev.boulders boulder ON boulder.id=submission.boulder_id
        WHERE line.id=$1 FOR UPDATE OF line,boulder`,[target.id])).rows[0];
      if (!row) throw new RockdevCharacteristicError("subject_not_found","Problem was not found");
      if (row.state!=="ACTIVE" || !["PENDING_PROVISION","ACTIVE"].includes(row.document_state) ||
          row.photo_deleted_at || row.archived_at || row.tombstoned_at) throw new RockdevCharacteristicError(
            "subject_unavailable","Problem is unavailable");
      return {databaseKind:"TOPO_LINE",subject:{kind:"PROBLEM",subjectId:target.id},
        revision:Number(row.metadata_revision),ownerBoulderId:row.boulder_id};
    }
    const route=(await client.query<{aggregate_revision:string;geometry_revision:string;distance_metres:number;
      availability:string;tombstoned_at:Date|null}>(`
      SELECT aggregate_revision,geometry_revision,distance_metres,availability,tombstoned_at
      FROM rockdev.approach_routes WHERE id=$1 FOR UPDATE`,[target.id])).rows[0];
    if (!route) throw new RockdevCharacteristicError("subject_not_found","Approach route was not found");
    if (route.tombstoned_at || route.availability!=="AVAILABLE") throw new RockdevCharacteristicError(
      "subject_unavailable","Approach route needs repair or is retired");
    return {databaseKind:"APPROACH_ROUTE",subject:{kind:"APPROACH_ROUTE",subjectId:target.id},
      revision:Number(route.aggregate_revision),geometryRevision:Number(route.geometry_revision),distanceMetres:Number(route.distance_metres)};
  }

  private async rows(client:PoolClient,subject:LockedSubject):Promise<CharacteristicRow[]> {
    return (await client.query<CharacteristicRow>(`SELECT key::text,value_schema_version,payload,observed_at,status
      FROM rockdev.subject_characteristics WHERE subject_kind=$1 AND subject_id=$2 ORDER BY key`,
      [subject.databaseKind,subject.subject.subjectId])).rows;
  }

  private readValues(subject:LockedSubject,rows:CharacteristicRow[],includeDerivedDistance:boolean):CharacteristicReadValue[] {
    const sourceKind=subject.databaseKind==="TOPO_LINE"?"PROBLEM":subject.databaseKind==="APPROACH_ROUTE"?"APPROACH_ROUTE":"PLACE";
    const values=rows.map(row=>{
      const mutation=CharacteristicMutationValueSchema.parse({key:row.key,valueSchemaVersion:row.value_schema_version,value:row.payload});
      return CharacteristicReadValueSchema.parse({...mutation,resolution:"DIRECT",
        sourceSubject:{kind:sourceKind,subjectId:subject.subject.subjectId},observedAt:row.observed_at.toISOString()});
    });
    if (subject.databaseKind==="APPROACH_ROUTE" && includeDerivedDistance && subject.distanceMetres) {
      values.push(CharacteristicReadValueSchema.parse({key:"APPROACH_DISTANCE",valueSchemaVersion:1,
        resolution:"DERIVED",sourceSubject:{kind:"APPROACH_ROUTE",subjectId:subject.subject.subjectId},
        value:approachDistanceCharacteristic(subject.distanceMetres)}));
    }
    return values.sort((left,right)=>left.key.localeCompare(right.key));
  }

  private async bumpSubject(client:PoolClient,subject:LockedSubject):Promise<number> {
    if (subject.databaseKind==="CONTAINER_PLACE") await client.query(`UPDATE rockdev.development_place_containers
      SET aggregate_revision=aggregate_revision+1 WHERE id=$1`,[subject.subject.subjectId]);
    else if (subject.databaseKind==="BOULDER") await client.query(`UPDATE rockdev.boulders SET aggregate_revision=aggregate_revision+1
      WHERE id=$1`,[subject.subject.subjectId]);
    else if (subject.databaseKind==="APPROACH_ROUTE") await client.query(`UPDATE rockdev.approach_routes
      SET aggregate_revision=aggregate_revision+1 WHERE id=$1`,[subject.subject.subjectId]);
    else {
      await client.query(`UPDATE rockdev.topo_lines SET metadata_revision=metadata_revision+1 WHERE id=$1`,[subject.subject.subjectId]);
      await client.query(`UPDATE rockdev.boulders SET aggregate_revision=aggregate_revision+1 WHERE id=$1`,[subject.ownerBoulderId]);
    }
    return subject.revision+1;
  }

  private subjectColumns(kind:LockedSubject["databaseKind"],_id:string):{column:string} {
    return {column:kind==="CONTAINER_PLACE"?"container_place_id":kind==="BOULDER"?"boulder_id":
      kind==="TOPO_LINE"?"topo_line_id":"approach_route_id"};
  }
}
