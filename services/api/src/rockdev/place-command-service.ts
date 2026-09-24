import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  canonicalJson, IsoDateTimeSchema, UuidSchema,
  RockdevPlaceActionCapabilitiesSchema, RockdevPlaceActionDetailSchema,
  RockdevPlaceMerginCommandListQuerySchema, RockdevPlaceMerginCommandListResponseSchema,
  RockdevPlaceMerginCommandRequestSchema, RockdevPlaceMerginCommandResponseSchema, RockdevPlaceMerginCommandSchema,
  type RockdevPermissionKey, type RockdevPlaceActionCapability, type RockdevPlaceActionCapabilities,
  type RockdevPlaceCommandBlockReason, type RockdevPlaceMerginCommand, type RockdevPlaceMerginCommandRequest,
  type RockdevPlaceMerginCommandResponse,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import type { AccessService } from "../access-service.js";

type Queryable = Pick<DatabasePool, "query">;
type Operation = RockdevPlaceMerginCommandRequest["operation"];
interface Target {
  id: string; kind: "REGION" | "AREA" | "SECTOR" | "BOULDER" | "SEARCH_AREA"; parent_id: string | null;
  source_kind: "DIRECT" | "MERGIN"; origin: string; source_project_id: string | null; source_feature_id: string | null;
  name: string; lifecycle: string; located: boolean; aggregate_revision: string; geometry_revision: string;
  created_by: string; deleted: boolean;
}
interface SourceState { available: boolean; source_version: string | null; assigned: boolean; pending_id: string | null; blocked_ancestor: boolean }
interface Permissions { curate: boolean; transition: boolean; position: boolean }
interface CommandRow {
  field_schema_version: string;
  id: string; place_id: string; place_kind: Target["kind"]; source_project_id: string; source_feature_id: string;
  actor_user_id: string; request: unknown; request_sha256: string; basis_sha256: string;
  created_at: Date; status: RockdevPlaceMerginCommand["status"]; revision: string; recorded_at: Date;
  source_project_version: string | null; failure_code: string | null;
}
const CursorSchema = z.object({ schemaVersion: z.literal(1), placeId: UuidSchema,
  createdAt: IsoDateTimeSchema, commandId: UuidSchema }).strict();
const commandSelect = `SELECT command.id,coalesce(command.container_place_id,command.boulder_id) AS place_id,
  command.field_schema_version,command.place_kind,command.source_project_id,command.source_feature_id,command.actor_user_id,command.request,
  command.request_sha256,command.basis_sha256,command.created_at,
  state.status,state.revision,state.recorded_at,state.source_project_version,state.failure_code
  FROM rockdev.place_mergin_commands command
  JOIN rockdev.current_place_mergin_command_status state ON state.command_id=command.id`;

export class RockdevPlaceCommandError extends Error {
  constructor(readonly code: RockdevPlaceCommandBlockReason | "place_not_found" | "command_not_found" |
    "command_preconditions_required" | "idempotency_conflict" | "revision_conflict" | "invalid_cursor" |
    "invalid_geometry" | "geometry_scope_too_large" | "no_change" | "command_retry_required",
    message: string) { super(message); }
}

/** Browser command admission and evidence reads; only native reconciliation applies a command. */
export class RockdevPlaceCommandService {
  private manualGroupsRetired():boolean{return true;}
  private readonly enabled: boolean;
  constructor(private readonly pool: DatabasePool, private readonly access: AccessService, options: { enabled?: boolean } = {}) {
    this.enabled = options.enabled === true;
  }

  async tryQueue(actorId: string, placeIdInput: string, input: unknown): Promise<RockdevPlaceMerginCommandResponse | undefined> {
    await this.requireView(actorId);
    const placeId = UuidSchema.parse(placeIdInput);
    const target = await this.target(this.pool,placeId);
    if (target.source_kind !== "MERGIN") return undefined;
    const parsed = RockdevPlaceMerginCommandRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new RockdevPlaceCommandError("command_preconditions_required",
        "Mergin changes require the current aggregate, geometry and source-project revisions, a reason, and an explicit operation");
    }
    return this.queue(actorId,placeId,parsed.data);
  }

  async queue(actorIdInput: string, placeIdInput: string, input: unknown, transaction?:PoolClient): Promise<RockdevPlaceMerginCommandResponse> {
    const actorId = UuidSchema.parse(actorIdInput), placeId = UuidSchema.parse(placeIdInput);
    const request = RockdevPlaceMerginCommandRequestSchema.parse(input);
    await this.requireView(actorId);
    if (this.access.currentActor().credentialKind === "MACHINE_DELEGATION") {
      throw new RockdevPlaceCommandError("permission_denied","place commands require the authenticated Platform user");
    }
    const permissions = await this.permissions(actorId);
    if (!await this.available(this.pool)) throw new RockdevPlaceCommandError("command_workflows_unavailable","place command migration is not available");
    const requestSha256 = digest(request);
    if (Buffer.byteLength(canonicalJson(request)) > 500*1024) throw new RockdevPlaceCommandError("invalid_geometry","command evidence exceeds its bounded envelope");
    const client = transaction ?? await this.pool.connect();
    try {
      if(!transaction)await client.query("BEGIN");
      await client.query("SET LOCAL statement_timeout='15s'");
      await client.query("SET LOCAL lock_timeout='5s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`rockdev:place-command-mutation:${actorId}:${request.mutationId}`]);
      const prior = await client.query<CommandRow>(`${commandSelect} WHERE command.actor_user_id=$1 AND command.mutation_id=$2`,[actorId,request.mutationId]);
      if (prior.rows[0]) {
        if (prior.rows[0].place_id !== placeId || prior.rows[0].request_sha256 !== requestSha256) {
          throw new RockdevPlaceCommandError("idempotency_conflict","mutation UUID already identifies different place command work");
        }
        const response = RockdevPlaceMerginCommandResponseSchema.parse({command:this.record(prior.rows[0]),replayed:true});
        if(!transaction)await client.query("COMMIT");
        return response;
      }
      if(this.manualGroupsRetired()&&request.operation==="CONTAINER_GEOMETRY")throw new RockdevPlaceCommandError(
        "command_preconditions_required","Manual group boundary edits are retired");
      // Pausing admission preserves exact retries and history for already retained work.
      if (!this.enabled) throw new RockdevPlaceCommandError("command_workflows_unavailable", "place command processing is disabled");
      let target = await this.target(client,placeId);
      if (target.source_kind !== "MERGIN" || !target.source_project_id || !target.source_feature_id) {
        throw new RockdevPlaceCommandError("source_not_mergin","this place does not have an immutable Mergin source binding");
      }
      // Acquire source/route locks before target row locks, matching the ledger's
      // admission order and avoiding a direct-edit lock inversion with intake.
      const locked = await client.query<{ allowed: boolean }>("SELECT rockdev.lock_place_command_source($1,$2,$3) AS allowed",
        [target.source_project_id,actorId,request.expectedSourceProjectVersion]);
      if (!locked.rows[0]?.allowed) throw new RockdevPlaceCommandError("mergin_source_unavailable","accepted field-v2 membership or source version changed");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`rockdev:place-mergin-command:${placeId}`]);
      const table = target.kind === "BOULDER" ? "boulders" : "development_place_containers";
      await client.query(`SELECT id FROM rockdev.${table} WHERE id=$1 FOR UPDATE`,[placeId]);
      target = await this.target(client,placeId);
      const state = await this.sourceState(client,target,actorId,true);
      const capability = this.capability(target,state,permissions,actorId,request.operation);
      if (capability.transport !== "MERGIN_COMMAND") {
        throw new RockdevPlaceCommandError(capability.transport === "BLOCKED" ? capability.reason : "source_not_mergin",
          "the requested place action is currently blocked");
      }
      if (Number(target.aggregate_revision) !== request.expectedAggregateRevision ||
          Number(target.geometry_revision) !== request.expectedGeometryRevision) {
        throw new RockdevPlaceCommandError("revision_conflict","place revisions changed before command admission");
      }
      if(target.kind==="BOULDER"&&request.operation==="LIFECYCLE"){
        const count=(await client.query<{count:number}>(
          "SELECT rockdev.active_boulder_problem_count($1) count",[placeId])).rows[0]!.count;
        if((count===0&&["DEVELOPMENT_STARTED","DEVELOPMENT_ADVANCED"].includes(request.lifecycle))||
          (count>0&&["POTENTIAL_UNVISITED","BUSTED"].includes(request.lifecycle)))throw new RockdevPlaceCommandError(
          "command_preconditions_required","Boulder stage must follow its active problems");
      }
      if ((request.operation === "RENAME" && request.name === target.name) ||
          (request.operation === "LIFECYCLE" && request.lifecycle === target.lifecycle)) {
        throw new RockdevPlaceCommandError("no_change","the requested value is already current");
      }
      if (request.operation === "CONTAINER_GEOMETRY") await this.validateCoverage(client,placeId,request);
      const commandId = randomUUID();
      await client.query(`WITH evidence AS (SELECT rockdev.place_mergin_command_basis($4,$5) AS basis)
        INSERT INTO rockdev.place_mergin_commands(id,mutation_id,actor_user_id,container_place_id,boulder_id,place_kind,
          source_project_id,source_feature_id,field_schema_version,expected_aggregate_revision,expected_geometry_revision,
          expected_source_project_version,operation,request,request_sha256,basis,basis_sha256)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,(SELECT field_schema_version FROM rockdev.mergin_projects WHERE id=$7),$9,$10,$11,$12,$13,$14,basis,rockdev.canonical_json_sha256(basis)
        FROM evidence`,[commandId,request.mutationId,actorId,target.kind === "BOULDER" ? null : placeId,
          target.kind === "BOULDER" ? placeId : null,target.kind,target.source_project_id,target.source_feature_id,
          request.expectedAggregateRevision,request.expectedGeometryRevision,request.expectedSourceProjectVersion,
          request.operation,request,requestSha256]);
      const row = (await client.query<CommandRow>(`${commandSelect} WHERE command.id=$1`,[commandId])).rows[0];
      if (!row) throw new Error("queued command and status were not retained atomically");
      if(request.reason){
      const detailId = randomUUID();
      const detail = RockdevPlaceActionDetailSchema.parse({schemaVersion:1,contract:"topomare.rockdev.place-action-detail.v1",
        detailId,actionId:commandId,actionSource:"MERGIN_COMMAND",placeId,actor:{kind:"PLATFORM_USER",subject:actorId},
        reason:request.reason,beforeAggregateRevision:request.expectedAggregateRevision,afterAggregateRevision:null,
        requestSha256,sourceEvidenceSha256:row.basis_sha256,occurredAt:row.created_at.toISOString()});
      await client.query("INSERT INTO rockdev.place_action_details(id,mergin_command_id,detail,detail_sha256) VALUES ($1,$2,$3,$4)",
        [detailId,commandId,detail,digest(detail)]);
      }
      const response = RockdevPlaceMerginCommandResponseSchema.parse({command:this.record(row),replayed:false});
      if(!transaction)await client.query("COMMIT");
      return response;
    } catch (error) {
      if(!transaction)await client.query("ROLLBACK").catch(()=>undefined);
      throw this.databaseError(error);
    } finally { if(!transaction)client.release(); }
  }

  async get(actorId: string, placeIdInput: string, commandIdInput: string) {
    const placeId = UuidSchema.parse(placeIdInput), commandId = UuidSchema.parse(commandIdInput);
    await this.requireView(actorId);
    if (!await this.available(this.pool)) throw new RockdevPlaceCommandError("command_workflows_unavailable","place command migration is not available");
    const result = await this.pool.query<CommandRow>(`${commandSelect} WHERE command.id=$1 AND coalesce(command.container_place_id,command.boulder_id)=$2`,[commandId,placeId]);
    if (!result.rows[0]) throw new RockdevPlaceCommandError("command_not_found","command was not found for this place");
    return this.record(result.rows[0]);
  }

  async list(actorId: string, placeIdInput: string, input: unknown) {
    const placeId = UuidSchema.parse(placeIdInput), query = RockdevPlaceMerginCommandListQuerySchema.parse(input);
    await this.requireView(actorId);
    await this.target(this.pool,placeId);
    if (!await this.available(this.pool)) throw new RockdevPlaceCommandError("command_workflows_unavailable","place command migration is not available");
    let cursor: z.infer<typeof CursorSchema> | undefined;
    if (query.cursor) {
      try {
        if (!/^[A-Za-z0-9_-]+$/u.test(query.cursor)) throw new Error("invalid encoding");
        cursor = CursorSchema.parse(JSON.parse(Buffer.from(query.cursor,"base64url").toString("utf8")));
        if (cursor.placeId !== placeId) throw new Error("crossed place cursor");
      } catch { throw new RockdevPlaceCommandError("invalid_cursor","command cursor does not belong to this place"); }
    }
    const result = await this.pool.query<CommandRow>(`${commandSelect}
      WHERE coalesce(command.container_place_id,command.boulder_id)=$1
        AND ($2::timestamptz IS NULL OR (command.created_at,command.id)<($2,$3::uuid))
      ORDER BY command.created_at DESC,command.id DESC LIMIT $4`,[placeId,cursor?.createdAt??null,cursor?.commandId??null,query.limit+1]);
    const rows = result.rows.slice(0,query.limit), last = rows.at(-1);
    const nextCursor = result.rows.length > query.limit && last ? Buffer.from(canonicalJson({schemaVersion:1,placeId,
      createdAt:last.created_at.toISOString(),commandId:last.id})).toString("base64url") : null;
    return RockdevPlaceMerginCommandListResponseSchema.parse({schemaVersion:1,contract:"topomare.rockdev.place-mergin-command-list.v1",
      placeId,commands:rows.map((row)=>this.record(row)),nextCursor});
  }

  async capabilities(actorId: string, placeId: string, db: Queryable = this.pool): Promise<RockdevPlaceActionCapabilities> {
    await this.requireView(actorId);
    const target = await this.target(db,UuidSchema.parse(placeId)), permissions = await this.permissions(actorId);
    const available = await this.available(db);
    const state = await this.sourceState(db,target,actorId,available);
    const accepting = available && this.enabled;
    return RockdevPlaceActionCapabilitiesSchema.parse({rename:this.capability(target,state,permissions,actorId,"RENAME",accepting),
      lifecycle:this.capability(target,state,permissions,actorId,"LIFECYCLE",accepting),
      position:this.capability(target,state,permissions,actorId,"BOULDER_POSITION",accepting),
      geometry:this.capability(target,state,permissions,actorId,"CONTAINER_GEOMETRY",accepting)});
  }

  private capability(target: Target, state: SourceState, permission: Permissions, actorId: string, operation: Operation, available=true): RockdevPlaceActionCapability {
    const blocked = (reason: RockdevPlaceCommandBlockReason): RockdevPlaceActionCapability => ({transport:"BLOCKED",reason});
    if (target.deleted) return blocked("place_deleted");
    if (this.manualGroupsRetired() && operation === "CONTAINER_GEOMETRY") return blocked("invalid_place_kind");
    if (operation === "BOULDER_POSITION" && target.kind !== "BOULDER" || operation === "CONTAINER_GEOMETRY" && target.kind === "BOULDER" ||
      operation === "LIFECYCLE" && !["BOULDER","SEARCH_AREA"].includes(target.kind)) return blocked("invalid_place_kind");
    if (operation === "CONTAINER_GEOMETRY" && !permission.curate) return blocked("permission_denied");
    if (operation === "LIFECYCLE" && !permission.transition) return blocked("permission_denied");
    if (operation === "BOULDER_POSITION") {
      if (!permission.position) return blocked("permission_denied");
      if (target.located && !permission.curate) return blocked("relocation_requires_curator");
    }
    if (operation === "RENAME" && !permission.curate && !(target.source_kind === "DIRECT" && target.origin === "DIRECT" && target.created_by === actorId)) {
      if (target.source_kind !== "MERGIN") return blocked("permission_denied");
      if (!state.assigned) return blocked("mergin_assignment_required");
    }
    if ((operation === "BOULDER_POSITION" || operation === "CONTAINER_GEOMETRY") && state.blocked_ancestor) return blocked("blocked_ancestor");
    if (operation === "CONTAINER_GEOMETRY" && ["ARCHIVED", "BUSTED"].includes(target.lifecycle)) return blocked("blocked_ancestor");
    if (target.source_kind !== "MERGIN") return {transport:"DIRECT"};
    if (!available) return blocked("command_workflows_unavailable");
    if (!state.available || state.source_version === null || !target.source_project_id || !target.source_feature_id) return blocked("mergin_source_unavailable");
    if (state.pending_id) return {transport:"BLOCKED",reason:"command_pending",pendingCommandId:state.pending_id};
    return {transport:"MERGIN_COMMAND",sourceProjectId:target.source_project_id,sourceFeatureId:target.source_feature_id,
      expectedSourceProjectVersion:Number(state.source_version)};
  }

  private async target(db: Queryable, placeId: string): Promise<Target> {
    const result = await db.query<Target>(`SELECT id,kind::text,parent_id,source_kind,source_kind AS origin,source_project_id,
      source_feature_id,name,lifecycle::text,true AS located,aggregate_revision::text,geometry_revision::text,created_by,
      tombstoned_at IS NOT NULL AS deleted FROM rockdev.development_place_containers WHERE id=$1
      UNION ALL
      SELECT b.id,'BOULDER',b.parent_place_id,b.source_kind::text,b.creation_origin,b.source_project_id,b.source_feature_id,
      b.name,b.standalone_lifecycle::text,b.location IS NOT NULL,b.aggregate_revision::text,b.geometry_revision::text,b.created_by,
      b.tombstoned_at IS NOT NULL OR (b.archived_at IS NOT NULL AND b.parent_place_id IS NOT NULL)
      FROM rockdev.boulders b
      WHERE b.id=$1 AND b.place_epoch=2 LIMIT 2`,[placeId]);
    if (result.rows.length !== 1) throw new RockdevPlaceCommandError("place_not_found","one current place was not found");
    return result.rows[0]!;
  }

  private async sourceState(db: Queryable, target: Target, actorId: string, ledgerAvailable: boolean): Promise<SourceState> {
    const result = await db.query<SourceState>(`SELECT
      EXISTS(SELECT 1 FROM rockdev.mergin_projects p
        JOIN rockdev.current_field_project_route r ON r.project_id=p.id AND r.field_schema_version=p.field_schema_version AND r.accepts_new_work
        JOIN rockdev.mergin_project_memberships m ON m.project_id=p.id AND m.user_id=$2 AND m.active AND m.role IN ('writer','editor')
        JOIN rockdev.mergin_account_projections a ON a.user_id=m.user_id AND a.mergin_username=m.mergin_username AND a.active
        WHERE p.id=$3 AND p.field_schema_version IN ('rockdev-field-v3','rockdev-field-v4') AND p.enabled AND p.last_reconciled_version>=0) AS available,
      (SELECT last_reconciled_version::text FROM rockdev.mergin_projects WHERE id=$3) AS source_version,
      EXISTS(SELECT 1 FROM rockdev.place_field_assignments_v2 WHERE coalesce(container_place_id,boulder_id)=$1
        AND actor_user_id=$2 AND project_id=$3 AND source_feature_id=$5
        AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>clock_timestamp())) AS assigned,
      ${ledgerAvailable ? `(SELECT c.id FROM rockdev.place_mergin_commands c
        JOIN rockdev.current_place_mergin_command_status s ON s.command_id=c.id
        WHERE coalesce(c.container_place_id,c.boulder_id)=$1 AND s.status NOT IN ('applied','quarantined','failed') LIMIT 1)` : "NULL::uuid"} AS pending_id,
      CASE WHEN $4::uuid IS NULL THEN false ELSE rockdev.v2_place_has_blocked_ancestor($4) END AS blocked_ancestor`,
      [target.id,actorId,target.source_project_id,target.parent_id,target.source_feature_id]);
    const row = result.rows[0];
    if (!row) throw new Error("place source capability query returned no row");
    return row;
  }

  private async validateCoverage(client: PoolClient, placeId: string, request: Extract<RockdevPlaceMerginCommandRequest,{operation:"CONTAINER_GEOMETRY"}>) {
    const result = await client.query<{ scope_count: number; covers: boolean }>(`WITH RECURSIVE hierarchy(id,depth) AS (
      SELECT $1::uuid,0 UNION ALL SELECT c.id,d.depth+1 FROM rockdev.development_place_containers c
      JOIN hierarchy d ON c.parent_id=d.id WHERE c.tombstoned_at IS NULL AND d.depth<32
    ), descendants AS MATERIALIZED (SELECT id FROM hierarchy LIMIT 5001), locations AS MATERIALIZED (
      SELECT b.location FROM rockdev.boulders b WHERE b.place_epoch=2 AND b.parent_place_id IN(SELECT id FROM descendants)
        AND b.tombstoned_at IS NULL AND b.archived_at IS NULL AND b.location IS NOT NULL LIMIT 5001
    ) SELECT ((SELECT count(*) FROM descendants)+(SELECT count(*) FROM locations))::int AS scope_count,
      coalesce((SELECT bool_and(ST_Covers(rockdev.place_command_geometry($2,'Polygon'),location)) FROM locations),true)
        AND ST_Covers(rockdev.place_command_geometry($2,'Polygon'),rockdev.place_command_geometry($3,'Point')) AS covers`,
      [placeId,request.footprint,request.labelPoint]);
    if (!result.rows[0] || result.rows[0].scope_count > 5000) throw new RockdevPlaceCommandError("geometry_scope_too_large","geometry validation exceeds the bounded descendant scope");
    if (!result.rows[0].covers) throw new RockdevPlaceCommandError("invalid_geometry","footprint must cover its label and every active located descendant Boulder");
  }

  private async permissions(actorId: string): Promise<Permissions> {
    const check = async(permissionKey:RockdevPermissionKey)=>(await this.access.check({userId:actorId,applicationKey:"rockdev",permissionKey})).allowed;
    const [curate,transition,position]=await Promise.all([check("rockdev.curate"),check("rockdev.location.transition"),check("rockdev.boulder.add")]);
    return {curate,transition,position};
  }
  private async requireView(actorId: string) {
    if (this.access.currentActor().topomareUserId !== actorId || !(await this.access.check({userId:actorId,applicationKey:"rockdev",permissionKey:"rockdev.view"})).allowed) {
      throw new RockdevPlaceCommandError("permission_denied","current Platform authorization is required");
    }
  }
  private async available(db: Queryable) {
    return (await db.query<{available:boolean}>("SELECT to_regclass('rockdev.place_mergin_commands') IS NOT NULL AS available")).rows[0]?.available === true;
  }
  private record(row: CommandRow): RockdevPlaceMerginCommand {
    return RockdevPlaceMerginCommandSchema.parse({schemaVersion:1,contract:"topomare.rockdev.place-mergin-command.v1",
      commandId:row.id,placeId:row.place_id,placeKind:row.place_kind,
      source:{projectId:row.source_project_id,featureId:row.source_feature_id,fieldSchemaVersion:row.field_schema_version},
      actor:{kind:"PLATFORM_USER",subject:row.actor_user_id},request:row.request,requestSha256:row.request_sha256,
      status:row.status,statusRevision:Number(row.revision),createdAt:row.created_at.toISOString(),statusAt:row.recorded_at.toISOString(),
      ...(row.source_project_version === null ? {} : {sourceProjectVersion:Number(row.source_project_version)}),
      ...(row.failure_code === null ? {} : {failureCode:row.failure_code})});
  }
  private databaseError(error: unknown): unknown {
    if (error instanceof RockdevPlaceCommandError || error instanceof z.ZodError) return error;
    const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
    const message = error instanceof Error ? error.message : "";
    if (["40001","40P01","55P03","57014"].includes(code)) return new RockdevPlaceCommandError("command_retry_required","place work changed or remained busy; refresh and retry the same mutation");
    if (/non-terminal command/u.test(message)) return new RockdevPlaceCommandError("command_pending","another command already owns this place");
    if (/revisions are stale/u.test(message)) return new RockdevPlaceCommandError("revision_conflict","place source or revisions changed");
    if (/different bounded point|different supported state|different nonempty name|different bounded exterior/u.test(message)) return new RockdevPlaceCommandError("no_change","requested change is already current or does not alter valid geometry");
    if (/place geometry|place coordinate|place footprint|strict place geometry/u.test(message)) return new RockdevPlaceCommandError("invalid_geometry","place geometry must be valid and bounded");
    return error;
  }
}

function digest(value: unknown) { return createHash("sha256").update(canonicalJson(value)).digest("hex"); }
