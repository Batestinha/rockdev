import { createHash } from "node:crypto";
import {
  canonicalJson,
  ROCKDEV_FIELD_PROJECT_CONFIG_V2_CONTRACT, RockdevFieldProjectConfigV2Schema,
  type RockdevFieldProjectConfigV2,
  ROCKDEV_OFFLINE_V7_CONTRACT, RockdevOfflineWorkspaceManifestV7Schema,
  type RockdevOfflineWorkspaceManifestV7,
  RockdevOfflineSyncBatchV4Schema, RockdevRetainedOfflineSyncBatchSchema,
  type RockdevOfflineSyncBatchV4, type RockdevRetainedOfflineSyncBatch,
  ROCKDEV_FIELD_PROJECT_CONFIG_V1_CONTRACT,
  RockdevFieldProjectConfigV1Schema,
  RockdevFieldAssignmentRevokeRequestSchema,
  RockdevPlaceFieldAssignmentCreateRequestSchema,
  RockdevPlaceFieldAssignmentMutationResponseSchema,
  RockdevPlaceAssignmentQuerySchema,
  RockdevPlaceAssignmentListResponseSchema,
  RockdevOfflineObjectManifestV1Schema,
  RockdevOfflineObjectUploadResponseSchema,
  RockdevOfflineSyncBatchV3Schema,
  RockdevOfflineSyncReceiptV1Schema,
  type RockdevFieldProjectConfigV1,
  type RockdevPlaceFieldAssignmentCreateRequest,
  type RockdevPlaceFieldAssignmentMutationResponse,
  type RockdevPlaceFieldAssignmentV2,
  type RockdevPlaceAssignmentQuery,
  type RockdevPlaceAssignmentListResponse,
  type RockdevOfflineObjectManifestV1,
  type RockdevOfflineObjectUploadResponse,
  type RockdevOfflineSyncBatchV3,
  type RockdevOfflineOperationV3,
  type RockdevOfflinePlaceReferenceV3,
  type RockdevOfflineSyncReceiptV1,
  type RockdevMapCatalog,
  type RockdevPermissionKey,
  ROCKDEV_OFFLINE_V6_CONTRACT,
  RockdevOfflineWorkspaceManifestV6Schema,
  type RockdevOfflineWorkspaceManifestV6,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { AccessService } from "../access-service.js";
import type { DatabasePool } from "../database.js";
import { RockdevPlaceService } from "./place-service.js";

interface BatchRow {
  id: string;
  actor_user_id: string;
  request_sha256: string;
  stage: Exclude<RockdevOfflineSyncReceiptV1["stage"], "LOCAL">;
  accepted_at: Date;
  mergin_project_version: string | null;
  failure_code: string | null;
}

interface PlaceAssignmentRow {
  id: string;
  container_place_id: string | null;
  boulder_id: string | null;
  place_id: string;
  place_kind: "REGION" | "AREA" | "SECTOR" | "BOULDER";
  project_id: string;
  source_feature_id: string;
  actor_user_id: string;
  assigned_by: string;
  revoked_by: string | null;
  revocation_reason: string | null;
  assigned_at: Date;
  expires_at: Date | null;
  revoked_at: Date | null;
  projection_intent_id: string | null;
}

interface ObjectRow {
  batch_id: string;
  object_id: string;
  sha256: string;
  byte_size: string;
  bytes_bound: boolean;
}

type OfflinePermission = Extract<
  RockdevPermissionKey,
  | "rockdev.view"
  | "rockdev.location.create"
  | "rockdev.location.transition"
  | "rockdev.boulder.add"
  | "rockdev.photo.add"
  | "rockdev.topo.draw"
  | "rockdev.admin"
>;

export class RockdevOfflineFieldError extends Error {
  constructor(
    readonly code:
      | "project_unavailable"
      | "account_unavailable"
      | "permission_denied"
      | "assignment_required"
      | "assignment_not_found"
      | "invalid_cursor"
      | "invalid_assignment_expiry"
      | "batch_not_found"
      | "object_not_found"
      | "object_integrity_mismatch"
      | "object_already_bound"
      | "batch_not_uploadable"
      | "batch_cancellation_blocked"
      | "idempotency_conflict",
    message: string,
  ) {
    super(message);
  }
}

export class RockdevOfflineFieldService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly access: AccessService,
    private readonly mapCatalog?: RockdevMapCatalog,
  ) {}

  async workspaceManifest(
    actorUserId: string,
    projectIdInput?: string,
  ): Promise<RockdevOfflineWorkspaceManifestV6> {
    await this.requirePermission(actorUserId, "rockdev.view");
    if (!this.mapCatalog || this.mapCatalog.schemaVersion !== 3) {
      throw new RockdevOfflineFieldError("project_unavailable", "the current Rockdev map catalog is unavailable");
    }
    const projectId = projectIdInput ?? (await this.currentFieldProject(actorUserId)).projectId;
    const project = await this.pool.query<{ last_reconciled_version: string }>(`
      SELECT project.last_reconciled_version
      FROM rockdev.mergin_projects AS project
      JOIN rockdev.current_field_project_route AS route ON route.project_id = project.id
        AND route.field_schema_version = 'rockdev-field-v2' AND route.accepts_new_work
      JOIN rockdev.mergin_project_memberships AS membership ON membership.project_id = project.id
      JOIN rockdev.mergin_account_projections AS account ON account.user_id = membership.user_id
        AND account.mergin_username = membership.mergin_username
      WHERE project.id = $1 AND membership.user_id = $2
        AND project.enabled AND project.field_schema_version IN ('rockdev-field-v2','rockdev-field-v3')
        AND membership.active AND account.active
    `, [projectId, actorUserId]);
    if (!project.rows[0]) {
      throw new RockdevOfflineFieldError("account_unavailable", "no active field project and account projection are available for this workspace");
    }
    const [hierarchy, placeAssignments] = await Promise.all([
      new RockdevPlaceService(this.pool, this.access).tree(actorUserId, {
        maximumDepth: 32, includeArchived: false, limit: 5_000,
      }),
      this.activePlaceAssignments(actorUserId, projectId),
    ]);
    if (hierarchy.truncated) {
      throw new RockdevOfflineFieldError("project_unavailable", "active place hierarchy exceeds the bounded offline workspace export");
    }
    const generatedAt = new Date().toISOString();
    return RockdevOfflineWorkspaceManifestV6Schema.parse({
      schemaVersion: 6, contract: ROCKDEV_OFFLINE_V6_CONTRACT,
      fieldSchemaVersion: "rockdev-field-v2", generatedAt, projectId,
      projectVersion: this.safeInteger(project.rows[0].last_reconciled_version, "Mergin project version"),
      placeAssignments, mapCatalog: this.mapCatalog,
      placeHierarchy: {
        rootPlaceIds: hierarchy.places.filter((place) => place.kind === "REGION" && place.parentPlaceId === null)
          .map((place) => place.placeId),
        places: hierarchy.places, coverage: this.mapCatalog.areas.acquisition, generatedAt,
      },
      limits: {
        maximumPortablePackBytes: 17_179_869_184, maximumPortablePackEntries: 3,
        maximumRegionalCacheTiles: 20_000, maximumPackZoom: 19, portablePackRetentionDays: 7,
        routingGraphMaximumBytes: 67_108_864, mobileDataAllowedByDefault: false,
      },
    });
  }

  async nationalWorkspaceManifest(actorUserId: string, projectIdInput?: string): Promise<RockdevOfflineWorkspaceManifestV7> {
    await this.requirePermission(actorUserId, "rockdev.view");
    if (!this.mapCatalog || this.mapCatalog.schemaVersion !== 4) {
      throw new RockdevOfflineFieldError("project_unavailable", "The national map catalog is unavailable");
    }
    const available = await this.pool.query<{ id: string; last_reconciled_version: string }>(`
      SELECT project.id, project.last_reconciled_version
      FROM rockdev.current_field_project_route AS route
      JOIN rockdev.mergin_projects AS project ON project.id = route.project_id
      JOIN rockdev.mergin_project_memberships AS membership ON membership.project_id = project.id
      JOIN rockdev.mergin_account_projections AS account ON account.user_id = membership.user_id
        AND account.mergin_username = membership.mergin_username
      WHERE route.accepts_new_work AND route.field_schema_version = 'rockdev-field-v3'
        AND project.enabled AND project.field_schema_version = route.field_schema_version
        AND membership.user_id = $1 AND membership.active AND account.active
        AND project.last_reconciled_version >= 0
        AND ($2::text IS NULL OR project.id = $2)
      ORDER BY route.occurred_at DESC, route.id DESC LIMIT 1
    `, [actorUserId, projectIdInput ?? null]);
    const project = available.rows[0];
    if (projectIdInput && !project) {
      throw new RockdevOfflineFieldError("account_unavailable", "This field project is not available to your account");
    }
    const [hierarchy, assignments] = await Promise.all([
      new RockdevPlaceService(this.pool, this.access).tree(actorUserId, {
        maximumDepth: 32, includeArchived: false, limit: 5_000,
      }),
      project ? this.activePlaceAssignments(actorUserId, project.id) : Promise.resolve([]),
    ]);
    const ids = new Set(hierarchy.places.map((place) => place.placeId));
    const generatedAt = new Date().toISOString();
    return RockdevOfflineWorkspaceManifestV7Schema.parse({
      schemaVersion: 7, contract: ROCKDEV_OFFLINE_V7_CONTRACT,
      fieldSchemaVersion: "rockdev-field-v3", generatedAt,
      projectId: project?.id ?? null,
      projectVersion: project ? this.safeInteger(project.last_reconciled_version, "Mergin project version") : null,
      placeAssignments: assignments.filter((assignment) => ids.has(assignment.placeId)),
      mapCatalog: this.mapCatalog,
      placeHierarchy: {
        rootPlaceIds: hierarchy.places.filter((place) => place.parentPlaceId === null).map((place) => place.placeId),
        places: hierarchy.places, generatedAt, truncated: hierarchy.truncated,
      },
      limits: {
        maximumPortablePackBytes: 17_179_869_184, maximumPortablePackEntries: 58,
        maximumRegionalCacheTiles: 20_000, maximumPackZoom: 19, portablePackRetentionDays: 7,
        routingGraphMaximumBytes: 67_108_864, mobileDataAllowedByDefault: false,
      },
    });
  }

  async currentNationalFieldProject(actorUserId: string): Promise<RockdevFieldProjectConfigV2> {
    await this.requirePermission(actorUserId, "rockdev.view");
    const result = await this.pool.query<{ id: string; project_path: string; field_schema_version: string }>(`
      SELECT project.id, project.project_path, project.field_schema_version
      FROM rockdev.current_field_project_route AS route
      JOIN rockdev.mergin_projects AS project ON project.id = route.project_id
      WHERE route.accepts_new_work AND route.field_schema_version = 'rockdev-field-v3'
        AND project.enabled AND project.field_schema_version = route.field_schema_version
      ORDER BY route.occurred_at DESC, route.id DESC LIMIT 1
    `);
    const project = result.rows[0];
    if (!project) throw new RockdevOfflineFieldError("project_unavailable", "No field project currently accepts new work");
    return RockdevFieldProjectConfigV2Schema.parse({
      schemaVersion: 2, contract: ROCKDEV_FIELD_PROJECT_CONFIG_V2_CONTRACT,
      projectId: project.id, projectPath: project.project_path,
      fieldSchemaVersion: project.field_schema_version, acceptsNewWork: true,
    });
  }

  async currentFieldProject(actorUserId: string): Promise<RockdevFieldProjectConfigV1> {
    await this.requirePermission(actorUserId, "rockdev.view");
    const result = await this.pool.query<{ id: string; project_path: string; field_schema_version: string }>(`
      SELECT project.id, project.project_path, project.field_schema_version
      FROM rockdev.current_field_project_route AS route
      JOIN rockdev.mergin_projects AS project ON project.id = route.project_id
      WHERE route.accepts_new_work AND route.field_schema_version = 'rockdev-field-v2'
        AND project.enabled AND project.field_schema_version IN ('rockdev-field-v2','rockdev-field-v3')
      ORDER BY route.occurred_at DESC, route.id DESC LIMIT 1
    `);
    const project = result.rows[0];
    if (!project) {
      throw new RockdevOfflineFieldError("project_unavailable", "no active field project currently accepts new Rockdev work");
    }
    return RockdevFieldProjectConfigV1Schema.parse({
      schemaVersion: 1, contract: ROCKDEV_FIELD_PROJECT_CONFIG_V1_CONTRACT,
      projectId: project.id, projectPath: project.project_path,
      fieldSchemaVersion: project.field_schema_version, acceptsNewWork: true,
    });
  }

  async submitBatchV3(
    actorUserId: string,
    input: RockdevOfflineSyncBatchV3,
  ): Promise<RockdevOfflineSyncReceiptV1> {
    return this.submitOrderedBatch(actorUserId, RockdevOfflineSyncBatchV3Schema.parse(input));
  }

  async submitBatchV4(actorUserId: string, input: RockdevOfflineSyncBatchV4): Promise<RockdevOfflineSyncReceiptV1> {
    return this.submitOrderedBatch(actorUserId, RockdevOfflineSyncBatchV4Schema.parse(input));
  }

  private async submitOrderedBatch(actorUserId: string, input: RockdevRetainedOfflineSyncBatch): Promise<RockdevOfflineSyncReceiptV1> {
    const batch = RockdevRetainedOfflineSyncBatchSchema.parse(input);
    await this.requireBatchV3Permissions(actorUserId, batch);
    if (!await this.fieldProjectionLedgerAvailable(this.pool)) {
      throw new RockdevOfflineFieldError(
        "project_unavailable",
        "offline sync v3 is unavailable until the field-v2 ledger is deployed",
      );
    }
    const digest = createHash("sha256").update(canonicalJson(batch)).digest("hex");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))", [
        `rockdev:offline:${batch.batchId}`,
      ]);
      const replay = await client.query<BatchRow>(`
        SELECT id, actor_user_id, request_sha256, stage, accepted_at,
               mergin_project_version, failure_code
        FROM rockdev.offline_sync_batches WHERE id = $1
      `, [batch.batchId]);
      if (replay.rows[0]) {
        if (replay.rows[0].actor_user_id !== actorUserId ||
            replay.rows[0].request_sha256 !== digest) {
          throw new RockdevOfflineFieldError(
            "idempotency_conflict",
            "offline batch identifier was already used for different work",
          );
        }
        await client.query("COMMIT");
        return this.toReceipt(replay.rows[0], true);
      }
      // Use the existing restricted lock function: API callers may read these
      // projections but have no UPDATE privilege for PostgreSQL row locks.
      // Observe today's source cursor without requiring an offline batch's
      // original project version to remain the head; place revisions bind edits.
      const project = await client.query<{ accepted: boolean }>(`
        SELECT rockdev.lock_place_command_source($1,$2,
          (SELECT last_reconciled_version FROM rockdev.mergin_projects WHERE id=$1)) AS accepted
      `, [batch.projectId, actorUserId]);
      if (project.rows[0]?.accepted !== true) {
        throw new RockdevOfflineFieldError(
          "account_unavailable",
          "offline sync v3 requires a current field-v2 project, open route and active writer account",
        );
      }
      await this.requireProjectAcceptsNewWork(client, batch.projectId,
        batch.schemaVersion === 4 ? "rockdev-field-v3" : "rockdev-field-v2");
      await this.requireV3References(client, actorUserId, batch);
      const inserted = await client.query<BatchRow>(`
        INSERT INTO rockdev.offline_sync_batches (
          id, actor_user_id, device_id, sequence, project_id,
          base_project_version, request_sha256, payload,
          sync_schema_version, submission_state
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,'NEVER_ATTEMPTED')
        RETURNING id, actor_user_id, request_sha256, stage, accepted_at,
                  mergin_project_version, failure_code
      `, [batch.batchId, actorUserId, batch.deviceId, batch.sequence, batch.projectId,
        batch.baseProjectVersion, digest, JSON.stringify(batch), batch.schemaVersion]);
      for (const [ordinal, operation] of batch.operations.entries()) {
        const normalized = this.normalizeV3Operation(operation);
        await client.query(`
          INSERT INTO rockdev.offline_sync_operations_v3 (
            batch_id, ordinal, operation_id, operation_kind, payload,
            place_kind, source_feature_id,
            target_place_id, target_source_feature_id,
            earlier_creation_operation_id,
            parent_place_id, parent_source_feature_id,
            parent_creation_operation_id, object_id, operation_sha256
          ) VALUES (
            $1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15
          )
        `, [batch.batchId, ordinal, operation.operationId, operation.kind,
          JSON.stringify(operation), normalized.placeKind, normalized.sourceFeatureId,
          normalized.targetPlaceId, normalized.targetSourceFeatureId,
          normalized.earlierCreationOperationId, normalized.parentPlaceId,
          normalized.parentSourceFeatureId, normalized.parentCreationOperationId,
          normalized.objectId,
          createHash("sha256").update(canonicalJson(operation)).digest("hex")]);
      }
      for (const object of batch.objects) {
        await this.insertObjectManifest(client, batch.batchId, object);
      }
      await client.query(`
        INSERT INTO rockdev.audit_events (
          actor_user_id, action, target_type, target_id, detail
        ) VALUES ($1,$4,
          'rockdev.offline_sync_batch',$2,$3::jsonb)
      `, [actorUserId, batch.batchId, JSON.stringify({
        projectId: batch.projectId,
        operationCount: batch.operations.length,
        orderedOperationsSha256: createHash("sha256")
          .update(canonicalJson(batch.operations)).digest("hex"),
      }), `rockdev.offline.batch_v${batch.schemaVersion}.accepted`]);
      await client.query("COMMIT");
      return this.toReceipt(this.requiredBatch(inserted.rows[0]), false);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async uploadObject(
    actorUserId: string,
    batchId: string,
    objectId: string,
    bytes: Uint8Array,
  ): Promise<RockdevOfflineObjectUploadResponse> {
    await this.requirePermission(actorUserId, "rockdev.view");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query<ObjectRow & { stage: string; submission_state: string }>(
        `
          SELECT object.batch_id, object.object_id, object.sha256,
                 object.byte_size, object.bytes IS NOT NULL AS bytes_bound,
                 batch.stage, batch.submission_state
          FROM rockdev.offline_sync_objects AS object
          JOIN rockdev.offline_sync_batches AS batch ON batch.id = object.batch_id
          WHERE object.batch_id = $1 AND object.object_id = $2
            AND batch.actor_user_id = $3 AND batch.sync_schema_version IN (3,4)
          FOR UPDATE OF object, batch
        `,
        [batchId, objectId, actorUserId],
      );
      const object = found.rows[0];
      if (!object) {
        throw new RockdevOfflineFieldError("object_not_found", "offline object was not found");
      }
      const expectedSize = this.safeInteger(object.byte_size, "offline object byte size");
      if (object.sha256 !== digest || expectedSize !== bytes.byteLength) {
        throw new RockdevOfflineFieldError(
          "object_integrity_mismatch",
          "offline object bytes differ from the immutable manifest",
        );
      }
      if (object.bytes_bound) {
        await client.query("COMMIT");
        return RockdevOfflineObjectUploadResponseSchema.parse({
          batchId,
          objectId,
          sha256: digest,
          byteSize: expectedSize,
          replayed: true,
        });
      }
      if (object.stage !== "QUEUED" || object.submission_state === "CANCELLED") {
        throw new RockdevOfflineFieldError(
          "batch_not_uploadable",
          "offline object upload closed when Mergin publication started",
        );
      }
      await client.query(
        `
          UPDATE rockdev.offline_sync_objects
          SET bytes = $3, uploaded_at = clock_timestamp()
          WHERE batch_id = $1 AND object_id = $2 AND bytes IS NULL
        `,
        [batchId, objectId, Buffer.from(bytes)],
      );
      await client.query("COMMIT");
      return RockdevOfflineObjectUploadResponseSchema.parse({
        batchId,
        objectId,
        sha256: digest,
        byteSize: expectedSize,
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async status(actorUserId: string, batchId: string): Promise<RockdevOfflineSyncReceiptV1> {
    await this.requirePermission(actorUserId, "rockdev.view");
    const result = await this.pool.query<BatchRow>(
      `
        SELECT id, actor_user_id, request_sha256, stage, accepted_at,
               mergin_project_version, failure_code
        FROM rockdev.offline_sync_batches
        WHERE id = $1 AND actor_user_id = $2 AND sync_schema_version IN (3,4)
      `,
      [batchId, actorUserId],
    );
    if (!result.rows[0]) {
      throw new RockdevOfflineFieldError("batch_not_found", "offline batch was not found");
    }
    return this.toReceipt(result.rows[0], true);
  }

  async listPlaceAssignments(
    administratorId: string,
    input: RockdevPlaceAssignmentQuery,
  ): Promise<RockdevPlaceAssignmentListResponse> {
    await this.requirePermission(administratorId, "rockdev.admin");
    const query = RockdevPlaceAssignmentQuerySchema.parse(input);
    type ListedRow = Omit<PlaceAssignmentRow, "assigned_at" | "expires_at" | "revoked_at"> & {
      assigned_at: string; expires_at: string | null; revoked_at: string | null;
      place_name: string; status: "ACTIVE" | "EXPIRED" | "REVOKED";
    };
    const result = await this.pool.query<{ cursor_valid: boolean; assignments: ListedRow[] }>(`
      WITH eligible AS (
        SELECT ${this.placeAssignmentSelectColumns()},
          coalesce(container.name, boulder.name) AS place_name,
          CASE WHEN assignment.revoked_at IS NOT NULL THEN 'REVOKED'
            WHEN assignment.expires_at <= statement_timestamp() THEN 'EXPIRED'
            ELSE 'ACTIVE' END AS status
        FROM rockdev.place_field_assignments_v2 assignment
        JOIN rockdev.mergin_projects project ON project.id = assignment.project_id
          AND project.field_schema_version IN ('rockdev-field-v2','rockdev-field-v3')
        LEFT JOIN rockdev.development_place_containers container ON container.id = assignment.container_place_id
        LEFT JOIN rockdev.boulders boulder ON boulder.id = assignment.boulder_id
        WHERE (container.id IS NOT NULL OR boulder.place_epoch = 2)
          AND ($1::uuid IS NULL OR coalesce(container.id, boulder.id) = $1)
          AND ($2::uuid IS NULL OR assignment.actor_user_id = $2)
      ), filtered AS (
        SELECT * FROM eligible WHERE $3 = 'ALL' OR status = $3
      ), page AS (
        SELECT * FROM filtered WHERE $4::uuid IS NULL OR (assigned_at, id) < (
          SELECT assigned_at, id FROM filtered WHERE id = $4
        ) ORDER BY assigned_at DESC, id DESC LIMIT $5
      )
      SELECT ($4::uuid IS NULL OR EXISTS (SELECT 1 FROM filtered WHERE id = $4)) AS cursor_valid,
        coalesce((SELECT jsonb_agg(page ORDER BY page.assigned_at DESC, page.id DESC) FROM page), '[]') AS assignments
    `, [query.placeId ?? null, query.actorUserId ?? null, query.status,
      query.beforeAssignmentId ?? null, query.limit + 1]);
    const resultRow = result.rows[0];
    if (!resultRow?.cursor_valid) {
      throw new RockdevOfflineFieldError("invalid_cursor", "assignment cursor does not match the selected filters; refresh the list");
    }
    const rows = resultRow.assignments.slice(0, query.limit);
    return RockdevPlaceAssignmentListResponseSchema.parse({
      assignments: rows.map((row) => {
        const revokedAt = row.revoked_at ? new Date(row.revoked_at).toISOString() : undefined;
        return {
          ...this.placeAssignmentRecord({ ...row, assigned_at: new Date(row.assigned_at),
            expires_at: row.expires_at ? new Date(row.expires_at) : null,
            revoked_at: row.revoked_at ? new Date(row.revoked_at) : null }),
          actorUserId: row.actor_user_id, assignedBy: row.assigned_by,
          placeName: row.place_name, status: row.status,
          ...(revokedAt ? { revokedAt } : {}),
          revocation: revokedAt ? { actorUserId: row.revoked_by, reason: row.revocation_reason,
            occurredAt: revokedAt } : null,
        };
      }),
      nextAssignmentId: resultRow.assignments.length > query.limit ? rows.at(-1)!.id : null,
    });
  }

  async createPlaceAssignment(
    administratorId: string,
    input: RockdevPlaceFieldAssignmentCreateRequest,
  ): Promise<RockdevPlaceFieldAssignmentMutationResponse> {
    await this.requirePermission(administratorId, "rockdev.admin");
    const request = RockdevPlaceFieldAssignmentCreateRequestSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:place-assignment:${request.placeId}:${request.actorUserId}`],
      );
      const retained = await this.readPlaceAssignment(client, request.assignmentId);
      if (retained) {
        this.assertAssignmentReplay(retained, administratorId, request);
        await client.query("COMMIT");
        return this.placeAssignmentResponse(retained, true);
      }
      if (request.expiresAt && new Date(request.expiresAt).getTime() <= Date.now()) {
        throw new RockdevOfflineFieldError("invalid_assignment_expiry", "a new assignment must expire in the future");
      }
      const source = await this.resolveAssignablePlace(
        client,
        request.placeId,
      );
      await this.requireProjectAcceptsNewWork(client, source.projectId, "rockdev-field-v3");
      const member = await client.query(`
        SELECT membership.user_id FROM rockdev.mergin_project_memberships membership
        JOIN rockdev.mergin_account_projections account ON account.user_id = membership.user_id
          AND account.mergin_username = membership.mergin_username
        JOIN rockdev.mergin_projects project ON project.id = membership.project_id
        WHERE membership.project_id = $1 AND membership.user_id = $2
          AND membership.active AND account.active AND membership.role IN ('writer','editor')
          AND project.enabled AND project.field_schema_version IN ('rockdev-field-v2','rockdev-field-v3')
      `, [source.projectId, request.actorUserId]);
      if (member.rows.length !== 1) {
        throw new RockdevOfflineFieldError("account_unavailable", "the assignee needs an active writer or editor membership in this field project");
      }
      const active = await client.query<{ id: string }>(`
        SELECT id
        FROM rockdev.place_field_assignments_v2
        WHERE actor_user_id = $1 AND revoked_at IS NULL
          AND (container_place_id = $2 OR boulder_id = $2)
        FOR SHARE
      `, [request.actorUserId, request.placeId]);
      if (active.rows[0] && active.rows[0].id !== request.assignmentId) {
        throw new RockdevOfflineFieldError(
          "idempotency_conflict",
          "the Mergin place already has a different active assignment for this actor",
        );
      }
      const inserted = await client.query<{ id: string }>(`
        INSERT INTO rockdev.place_field_assignments_v2 (
          id, container_place_id, boulder_id, project_id, source_feature_id,
          actor_user_id, assigned_by, expires_at, projection_intent_id
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (id) DO NOTHING
        RETURNING id
      `, [
        request.assignmentId,
        source.placeKind === "BOULDER" ? null : source.placeId,
        source.placeKind === "BOULDER" ? source.placeId : null,
        source.projectId,
        source.sourceFeatureId,
        request.actorUserId,
        administratorId,
        request.expiresAt ?? null,
        source.projectionId,
      ]);
      const replayed = inserted.rows.length === 0;
      const existing = await this.readPlaceAssignment(
        client,
        request.assignmentId,
      );
      const row = existing;
      if (replayed) {
        this.assertAssignmentReplay(this.requiredPlaceAssignment(row), administratorId, request);
      } else {
        await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
          VALUES ($1,'rockdev.place_assignment.created','rockdev.place_assignment',$2,$3::jsonb)`,
        [administratorId, request.assignmentId, JSON.stringify({ placeId: request.placeId,
          actorUserId: request.actorUserId, projectId: source.projectId, sourceFeatureId: source.sourceFeatureId,
          expiresAt: request.expiresAt ? new Date(request.expiresAt).toISOString() : null })]);
      }
      await client.query("COMMIT");
      return this.placeAssignmentResponse(this.requiredPlaceAssignment(row), replayed);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async revokePlaceAssignment(
    administratorId: string,
    assignmentId: string,
    input: unknown,
  ): Promise<RockdevPlaceFieldAssignmentMutationResponse> {
    await this.requirePermission(administratorId, "rockdev.admin");
    const request = RockdevFieldAssignmentRevokeRequestSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT id FROM rockdev.place_field_assignments_v2 WHERE id=$1 FOR UPDATE", [assignmentId]);
      const existing = await this.readPlaceAssignment(client, assignmentId);
      if (!existing) throw new RockdevOfflineFieldError("assignment_not_found", "v2 place assignment was not found");
      if (existing.revoked_at) {
        if (existing.revoked_by !== administratorId || existing.revocation_reason !== request.reason) {
          throw new RockdevOfflineFieldError("idempotency_conflict", "assignment was revoked with a different actor or reason");
        }
        await client.query("COMMIT");
        return this.placeAssignmentResponse(existing, true);
      }
      await client.query(`UPDATE rockdev.place_field_assignments_v2
        SET revoked_at=clock_timestamp(), revoked_by=$2, revocation_reason=$3 WHERE id=$1`,
      [assignmentId, administratorId, request.reason]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES ($1,'rockdev.place_assignment.revoked','rockdev.place_assignment',$2,$3::jsonb)`,
      [administratorId, assignmentId, JSON.stringify({ placeId: existing.place_id,
        actorUserId: existing.actor_user_id, reason: request.reason })]);
      const revoked = this.requiredPlaceAssignment(await this.readPlaceAssignment(client, assignmentId));
      await client.query("COMMIT");
      return this.placeAssignmentResponse(revoked, false);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private assertAssignmentReplay(row: PlaceAssignmentRow, administratorId: string,
    request: RockdevPlaceFieldAssignmentCreateRequest): void {
    if (row.place_id !== request.placeId || row.actor_user_id !== request.actorUserId ||
        row.assigned_by !== administratorId || row.expires_at?.toISOString() !==
          (request.expiresAt ? new Date(request.expiresAt).toISOString() : undefined)) {
      throw new RockdevOfflineFieldError("idempotency_conflict", "assignment identifier was already used for different work");
    }
  }

  private async requireBatchV3Permissions(
    actorUserId: string,
    batch: RockdevRetainedOfflineSyncBatch,
  ): Promise<void> {
    const permissions = new Set<OfflinePermission>(["rockdev.view"]);
    for (const operation of batch.operations) {
      if (operation.kind === "PLACE_RENAME") continue;
      const permission: OfflinePermission = operation.kind === "PLACE_CREATE"
        ? operation.placeKind === "BOULDER" ? "rockdev.boulder.add" : "rockdev.location.create"
        : operation.kind === "PLACE_TRANSITION" ? "rockdev.location.transition"
          : operation.kind === "BOULDER_POSITION" ? "rockdev.boulder.add"
            : operation.kind === "BOULDER_PHOTO_SUBMISSION" ? "rockdev.photo.add"
              : operation.kind === "TOPO_CONTRIBUTION" ? "rockdev.topo.draw"
                : "rockdev.view";
      permissions.add(permission);
      if(operation.kind === "PLACE_CREATE" && operation.lifecycle!=="POTENTIAL_UNVISITED")permissions.add("rockdev.location.transition");
    }
    await Promise.all([...permissions].map((permission) =>
      this.requirePermission(actorUserId, permission)));
  }

  private async requireV3References(
    client: PoolClient,
    actorUserId: string,
    batch: RockdevRetainedOfflineSyncBatch,
  ): Promise<void> {
    type PlaceFacts = {
      placeId: string;
      sourceFeatureId: string;
      kind: "REGION" | "AREA" | "SECTOR" | "BOULDER";
      parentPlaceId: string | null;
      aggregateRevision: number;
      geometryRevision: number;
      name: string;
    };
    const references = batch.operations.flatMap((operation) => {
      const reference = operation.kind === "PLACE_CREATE" ? operation.parent
        : operation.kind === "BOULDER_PHOTO_SUBMISSION" ? operation.boulder
          : operation.kind === "TOPO_CONTRIBUTION" ? operation.place
            : operation.target;
      return reference?.referenceKind === "ASSIGNED_PLACE" ? [reference] : [];
    });
    const ids = [...new Set(references.map((reference) => reference.placeId))];
    const assigned = ids.length === 0 ? { rows: [] } : await client.query<{
      place_id: string;
      source_feature_id: string;
      place_kind: PlaceFacts["kind"];
      parent_place_id: string | null;
      aggregate_revision: string;
      geometry_revision: string;
      name: string;
      source_kind: "DIRECT" | "MERGIN" | "DETECTOR";
      projection_ok: boolean;
    }>(`
      SELECT assignment.container_place_id AS place_id,
             assignment.source_feature_id,
             container.kind::text AS place_kind, container.parent_id AS parent_place_id,
             container.aggregate_revision, container.geometry_revision,
             container.name, container.source_kind::text AS source_kind,
             (container.source_kind = 'MERGIN'
               AND container.source_project_id = assignment.project_id
               AND container.source_feature_id = assignment.source_feature_id) OR EXISTS (
               SELECT 1
               FROM rockdev.field_projection_intents AS intent
               JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id
               WHERE intent.target_project_id = assignment.project_id
                 AND intent.container_place_id = container.id
                 AND intent.source_feature_id = assignment.source_feature_id
                 AND intent.place_aggregate_revision = container.aggregate_revision
                 AND intent.place_geometry_revision = container.geometry_revision
                 AND work.status IN ('MERGIN_COMMITTED','APPLIED')
             ) AS projection_ok
      FROM rockdev.place_field_assignments_v2 AS assignment
      JOIN rockdev.development_place_containers AS container
        ON container.id = assignment.container_place_id
      WHERE assignment.actor_user_id = $1 AND assignment.project_id = $2
        AND assignment.container_place_id = ANY($3::uuid[])
        AND assignment.revoked_at IS NULL
        AND (assignment.expires_at IS NULL OR assignment.expires_at > clock_timestamp())
        AND container.tombstoned_at IS NULL
      UNION ALL
      SELECT assignment.boulder_id AS place_id,
             assignment.source_feature_id, 'BOULDER'::text AS place_kind, boulder.parent_place_id,
             boulder.aggregate_revision, boulder.geometry_revision,
             boulder.name, boulder.source_kind::text AS source_kind,
             (boulder.source_kind = 'MERGIN'
               AND boulder.source_project_id = assignment.project_id
               AND boulder.source_feature_id = assignment.source_feature_id) OR EXISTS (
               SELECT 1
               FROM rockdev.field_projection_intents AS intent
               JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id
               WHERE intent.target_project_id = assignment.project_id
                 AND intent.boulder_id = boulder.id
                 AND intent.source_feature_id = assignment.source_feature_id
                 AND intent.place_aggregate_revision = boulder.aggregate_revision
                 AND intent.place_geometry_revision = boulder.geometry_revision
                 AND work.status IN ('MERGIN_COMMITTED','APPLIED')
             ) AS projection_ok
      FROM rockdev.place_field_assignments_v2 AS assignment
      JOIN rockdev.boulders AS boulder ON boulder.id = assignment.boulder_id
      WHERE assignment.actor_user_id = $1 AND assignment.project_id = $2
        AND assignment.boulder_id = ANY($3::uuid[])
        AND assignment.revoked_at IS NULL
        AND (assignment.expires_at IS NULL OR assignment.expires_at > clock_timestamp())
        AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
    `, [actorUserId, batch.projectId, ids]);
    const factsById = new Map<string, PlaceFacts>();
    for (const row of assigned.rows) {
      if (!row.projection_ok) continue;
      factsById.set(row.place_id, {
        placeId: row.place_id,
        sourceFeatureId: row.source_feature_id,
        kind: row.place_kind,
        parentPlaceId: row.parent_place_id,
        aggregateRevision: this.safeInteger(row.aggregate_revision, "place aggregate revision"),
        geometryRevision: this.safeInteger(row.geometry_revision, "place geometry revision"),
        name: row.name,
      });
    }
    const creationFacts = new Map<string, PlaceFacts>();
    const factsFor = (reference: RockdevOfflinePlaceReferenceV3): PlaceFacts => {
      const facts = reference.referenceKind === "ASSIGNED_PLACE"
        ? factsById.get(reference.placeId)
        : creationFacts.get(reference.creationOperationId);
      if (!facts) {
        throw new RockdevOfflineFieldError(
          "assignment_required",
          "offline v3 reference does not resolve in ordered batch scope",
        );
      }
      if (reference.referenceKind === "ASSIGNED_PLACE" &&
          (facts.sourceFeatureId !== reference.sourceFeatureId ||
            facts.aggregateRevision !== reference.expectedAggregateRevision ||
            facts.geometryRevision !== reference.expectedGeometryRevision)) {
        throw new RockdevOfflineFieldError(
          "assignment_required",
          "offline v3 assigned reference is missing, stale, or differs from its field projection",
        );
      }
      return facts;
    };
    const validParent = (child: PlaceFacts["kind"], parent: PlaceFacts["kind"] | null) =>
      batch.schemaVersion === 4 && parent === null ? true : child === "REGION" ? parent === null
        : child === "AREA" ? parent === "REGION" || parent === "AREA"
          : child === "SECTOR" ? parent === "AREA" || parent === "SECTOR"
            : parent === "SECTOR";
    const objectById = new Map(batch.objects.map((object) => [object.objectId, object]));
    for (const operation of batch.operations) {
      if (operation.kind === "PLACE_CREATE") {
        const parent = operation.parent ? factsFor(operation.parent) : null;
        if (!validParent(operation.placeKind, parent?.kind ?? null)) {
          throw new RockdevOfflineFieldError(
            "assignment_required",
            "offline v3 place parent kind is invalid",
          );
        }
        if (operation.placeKind === "BOULDER" &&
            operation.lifecycle !== "POTENTIAL_UNVISITED") {
          throw new RockdevOfflineFieldError(
            "batch_not_uploadable",
            "offline Boulder lifecycle is inherited and begins POTENTIAL_UNVISITED",
          );
        }
        creationFacts.set(operation.operationId, {
          placeId: operation.featureId,
          sourceFeatureId: operation.featureId,
          kind: operation.placeKind,
          parentPlaceId: parent?.placeId ?? null,
          aggregateRevision: 1,
          geometryRevision: 1,
          name: operation.name,
        });
        continue;
      }
      const reference = operation.kind === "BOULDER_PHOTO_SUBMISSION" ? operation.boulder
        : operation.kind === "TOPO_CONTRIBUTION" ? operation.place : operation.target;
      const target = factsFor(reference);
      if (operation.kind === "BOULDER_POSITION" && target.kind !== "BOULDER") {
        throw new RockdevOfflineFieldError("assignment_required", "only a Boulder can be positioned");
      }
      if (operation.kind === "PLACE_TRANSITION" && target.kind === "BOULDER" &&
          (batch.schemaVersion === 3 || target.parentPlaceId !== null)) {
        throw new RockdevOfflineFieldError(
          "batch_not_uploadable",
          "Boulder lifecycle is inherited and cannot transition independently",
        );
      }
      if (operation.kind === "PLACE_RENAME" && target.name !== operation.expectedName) {
        throw new RockdevOfflineFieldError(
          "batch_not_uploadable",
          "offline rename no longer matches the expected place name",
        );
      }
      if (operation.kind === "PLACE_RENAME") {
        target.name = operation.name;
        target.aggregateRevision += 1;
      } else if (operation.kind === "PLACE_TRANSITION") {
        target.aggregateRevision += 1;
      } else if (operation.kind === "BOULDER_POSITION") {
        target.aggregateRevision += 1;
        target.geometryRevision += 1;
      }
      if (operation.kind === "BOULDER_PHOTO_SUBMISSION") {
        if (target.kind !== "BOULDER" || objectById.get(operation.objectId)?.kind !== "PHOTO") {
          throw new RockdevOfflineFieldError(
            "batch_not_uploadable",
            "offline photo requires a Boulder and one PHOTO object",
          );
        }
      }
      if (operation.kind === "TOPO_CONTRIBUTION") {
        if (reference.referenceKind !== "ASSIGNED_PLACE" || target.kind !== "BOULDER" ||
            objectById.get(operation.recordingObjectId)?.kind !== "DRAWPILE_RECORDING") {
          throw new RockdevOfflineFieldError(
            "batch_not_uploadable",
            "offline topo requires an assigned Boulder and one Drawpile recording",
          );
        }
        const topo = await client.query<{ ok: boolean }>(`
          SELECT true AS ok
          FROM rockdev.topo_lines AS line
          JOIN rockdev.drawing_documents AS document ON document.id = line.drawing_document_id
          JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
          JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
          WHERE line.id = $1 AND document.id = $2 AND submission.boulder_id = $3
            AND line.state = 'ACTIVE' AND document.state = 'ACTIVE'
            AND document.drawpile_session_ulid = $4
            AND document.background_pixel_sha256 = $5
        `, [operation.lineId, operation.drawingDocumentId, target.placeId,
          operation.baseSessionUlid, operation.backgroundPixelSha256]);
        if (!topo.rows[0]) {
          throw new RockdevOfflineFieldError(
            "batch_not_uploadable",
            "offline topo no longer matches its immutable Drawpile base",
          );
        }
      }
    }
  }

  private normalizeV3Operation(operation: RockdevOfflineOperationV3): {
    placeKind: string | null;
    sourceFeatureId: string | null;
    targetPlaceId: string | null;
    targetSourceFeatureId: string | null;
    earlierCreationOperationId: string | null;
    parentPlaceId: string | null;
    parentSourceFeatureId: string | null;
    parentCreationOperationId: string | null;
    objectId: string | null;
  } {
    const target = operation.kind === "BOULDER_PHOTO_SUBMISSION" ? operation.boulder
      : operation.kind === "TOPO_CONTRIBUTION" ? operation.place
        : operation.kind === "PLACE_CREATE" ? null : operation.target;
    const parent = operation.kind === "PLACE_CREATE" ? operation.parent : null;
    return {
      placeKind: operation.kind === "PLACE_CREATE" ? operation.placeKind : null,
      sourceFeatureId: operation.kind === "PLACE_CREATE" ? operation.featureId : null,
      targetPlaceId: target?.referenceKind === "ASSIGNED_PLACE" ? target.placeId : null,
      targetSourceFeatureId: target?.referenceKind === "ASSIGNED_PLACE"
        ? target.sourceFeatureId : null,
      earlierCreationOperationId: target?.referenceKind === "EARLIER_IN_BATCH"
        ? target.creationOperationId : null,
      parentPlaceId: parent?.referenceKind === "ASSIGNED_PLACE" ? parent.placeId : null,
      parentSourceFeatureId: parent?.referenceKind === "ASSIGNED_PLACE"
        ? parent.sourceFeatureId : null,
      parentCreationOperationId: parent?.referenceKind === "EARLIER_IN_BATCH"
        ? parent.creationOperationId : null,
      objectId: operation.kind === "BOULDER_PHOTO_SUBMISSION" ? operation.objectId : null,
    };
  }

  private async requireProjectAcceptsNewWork(
    client: PoolClient,
    projectId: string,
    expectedFieldSchemaVersion: "rockdev-field-v2" | "rockdev-field-v3",
  ): Promise<void> {
    const result = await client.query<{ accepted: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM rockdev.mergin_projects AS project
        JOIN rockdev.current_field_project_route AS route ON route.project_id = project.id
        WHERE project.id = $1 AND project.enabled AND project.field_schema_version = $2
          AND route.field_schema_version = $2 AND route.accepts_new_work
      ) AS accepted
    `, [projectId, expectedFieldSchemaVersion]);
    if (result.rows[0]?.accepted !== true) {
      throw new RockdevOfflineFieldError(
        "project_unavailable",
        "this immutable field-schema project no longer accepts new offline work",
      );
    }
  }

  private async requirePermission(actorUserId: string, permission: OfflinePermission): Promise<void> {
    const result = await this.access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: permission,
    });
    if (!result.allowed) {
      throw new RockdevOfflineFieldError(
        "permission_denied",
        `RockDev permission ${permission} is required`,
      );
    }
  }

  private async insertObjectManifest(
    client: PoolClient,
    batchId: string,
    input: RockdevOfflineObjectManifestV1,
  ): Promise<void> {
    const object = RockdevOfflineObjectManifestV1Schema.parse(input);
    await client.query(
      `
        INSERT INTO rockdev.offline_sync_objects (
          batch_id, object_id, kind, relative_path, sha256, byte_size, mime_type
        ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      `,
      [batchId, object.objectId, object.kind, object.relativePath,
        object.sha256, object.byteSize, object.mimeType],
    );
  }

  private async activePlaceAssignments(
    actorUserId: string,
    projectId: string,
  ): Promise<RockdevPlaceFieldAssignmentV2[]> {
    const currentProjectionFilter = `
        AND (
          (assignment.container_place_id IS NOT NULL AND (
            (container.source_kind = 'MERGIN'
              AND container.source_project_id = assignment.project_id
              AND container.source_feature_id = assignment.source_feature_id)
            OR EXISTS (
              SELECT 1
              FROM rockdev.field_projection_intents AS current_intent
              JOIN rockdev.field_projection_work AS current_work
                ON current_work.intent_id = current_intent.id
              WHERE current_intent.container_place_id = container.id
                AND current_intent.target_project_id = assignment.project_id
                AND current_intent.source_feature_id = assignment.source_feature_id
                AND current_intent.place_aggregate_revision = container.aggregate_revision
                AND current_intent.place_geometry_revision = container.geometry_revision
                AND current_work.status IN ('MERGIN_COMMITTED','APPLIED')
            )
          ))
          OR (assignment.boulder_id IS NOT NULL AND (
            (boulder.source_kind = 'MERGIN'
              AND boulder.source_project_id = assignment.project_id
              AND boulder.source_feature_id = assignment.source_feature_id)
            OR EXISTS (
              SELECT 1
              FROM rockdev.field_projection_intents AS current_intent
              JOIN rockdev.field_projection_work AS current_work
                ON current_work.intent_id = current_intent.id
              WHERE current_intent.boulder_id = boulder.id
                AND current_intent.target_project_id = assignment.project_id
                AND current_intent.source_feature_id = assignment.source_feature_id
                AND current_intent.place_aggregate_revision = boulder.aggregate_revision
                AND current_intent.place_geometry_revision = boulder.geometry_revision
                AND current_work.status IN ('MERGIN_COMMITTED','APPLIED')
            )
          ))
        )`;
    const result = await this.pool.query<PlaceAssignmentRow>(`
      SELECT ${this.placeAssignmentSelectColumns()}
      FROM rockdev.place_field_assignments_v2 assignment
      LEFT JOIN rockdev.development_place_containers container
        ON container.id = assignment.container_place_id
      LEFT JOIN rockdev.boulders boulder ON boulder.id = assignment.boulder_id
      WHERE assignment.actor_user_id = $1
        AND assignment.project_id = $2
        AND assignment.revoked_at IS NULL
        AND (assignment.expires_at IS NULL OR assignment.expires_at > clock_timestamp())
        ${currentProjectionFilter}
      ORDER BY assignment.assigned_at, assignment.id
      LIMIT 10001
    `, [actorUserId, projectId]);
    if (result.rows.length > 10_000) {
      throw new RockdevOfflineFieldError(
        "project_unavailable",
        "active place assignments exceed the bounded offline workspace export",
      );
    }
    return result.rows.map((row) => this.placeAssignmentRecord(row));
  }

  private async resolveAssignablePlace(
    client: PoolClient,
    placeId: string,
  ): Promise<{
    placeId: string;
    placeKind: "REGION" | "AREA" | "SECTOR" | "BOULDER";
    projectId: string;
    sourceFeatureId: string;
    projectionId: string | null;
  }> {
    const containers = await client.query<{
      place_id: string;
      place_kind: "REGION" | "AREA" | "SECTOR";
      project_id: string;
      source_feature_id: string;
      projection_id: string | null;
    }>(`
      SELECT place.id AS place_id, place.kind::text AS place_kind,
             COALESCE(place.source_project_id, intent.target_project_id) AS project_id,
             COALESCE(place.source_feature_id, intent.source_feature_id) AS source_feature_id,
             intent.projection_id
      FROM rockdev.development_place_containers AS place
      LEFT JOIN LATERAL (
        SELECT projection.id AS projection_id, projection.target_project_id,
               projection.source_feature_id
        FROM rockdev.field_projection_intents AS projection
        JOIN rockdev.field_projection_work AS work ON work.intent_id = projection.id
        WHERE projection.container_place_id = place.id
          AND projection.place_aggregate_revision = place.aggregate_revision
          AND projection.place_geometry_revision = place.geometry_revision
          AND work.status IN ('MERGIN_COMMITTED','APPLIED')
        ORDER BY projection.place_aggregate_revision DESC, projection.enqueue_order DESC
        LIMIT 1
      ) AS intent ON true
      WHERE place.id = $1
        AND (place.source_kind = 'MERGIN' OR intent.target_project_id IS NOT NULL)
        AND COALESCE(place.source_project_id, intent.target_project_id) IS NOT NULL
        AND COALESCE(place.source_feature_id, intent.source_feature_id) IS NOT NULL
        AND place.tombstoned_at IS NULL
      FOR SHARE OF place
    `, [placeId]);
    const boulders = await client.query<{
      place_id: string;
      place_kind: "BOULDER";
      project_id: string;
      source_feature_id: string;
      projection_id: string | null;
    }>(`
      SELECT boulder.id AS place_id, 'BOULDER'::text AS place_kind,
             COALESCE(boulder.source_project_id, intent.target_project_id) AS project_id,
             COALESCE(boulder.source_feature_id, intent.source_feature_id) AS source_feature_id,
             intent.projection_id
      FROM rockdev.boulders AS boulder
      LEFT JOIN LATERAL (
        SELECT projection.id AS projection_id, projection.target_project_id,
               projection.source_feature_id
        FROM rockdev.field_projection_intents AS projection
        JOIN rockdev.field_projection_work AS work ON work.intent_id = projection.id
        WHERE projection.boulder_id = boulder.id
          AND projection.place_aggregate_revision = boulder.aggregate_revision
          AND projection.place_geometry_revision = boulder.geometry_revision
          AND work.status IN ('MERGIN_COMMITTED','APPLIED')
        ORDER BY projection.place_aggregate_revision DESC, projection.enqueue_order DESC
        LIMIT 1
      ) AS intent ON true
      WHERE boulder.id = $1 AND boulder.place_epoch = 2
        AND (boulder.creation_origin = 'MERGIN' OR intent.target_project_id IS NOT NULL)
        AND COALESCE(boulder.source_project_id, intent.target_project_id) IS NOT NULL
        AND COALESCE(boulder.source_feature_id, intent.source_feature_id) IS NOT NULL
        AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
      FOR SHARE OF boulder
    `, [placeId]);
    const matches = [...containers.rows, ...boulders.rows];
    if (matches.length !== 1) {
      throw new RockdevOfflineFieldError(
        "assignment_required",
        "v2 offline assignments require exactly one active place projected through Mergin",
      );
    }
    const match = matches[0]!;
    return {
      placeId: match.place_id,
      placeKind: match.place_kind,
      projectId: match.project_id,
      sourceFeatureId: match.source_feature_id,
      projectionId: match.projection_id ?? null,
    };
  }

  private async readPlaceAssignment(
    executor: DatabasePool | PoolClient,
    assignmentId: string,
  ): Promise<PlaceAssignmentRow | undefined> {
    const result = await executor.query<PlaceAssignmentRow>(`
      SELECT ${this.placeAssignmentSelectColumns()}
      FROM rockdev.place_field_assignments_v2 assignment
      LEFT JOIN rockdev.development_place_containers container
        ON container.id = assignment.container_place_id
      LEFT JOIN rockdev.boulders boulder ON boulder.id = assignment.boulder_id
      WHERE assignment.id = $1
    `, [assignmentId]);
    return result.rows[0];
  }

  private placeAssignmentSelectColumns(): string {
    return `assignment.id, assignment.container_place_id, assignment.boulder_id,
      COALESCE(assignment.container_place_id, assignment.boulder_id) AS place_id,
      CASE WHEN assignment.boulder_id IS NOT NULL THEN 'BOULDER'::text
        ELSE container.kind::text END AS place_kind,
      assignment.project_id, assignment.source_feature_id, assignment.actor_user_id,
      assignment.assigned_by, assignment.revoked_by, assignment.revocation_reason,
      assignment.assigned_at, assignment.expires_at, assignment.revoked_at,
      COALESCE(assignment.projection_intent_id, (
        SELECT intent.id
        FROM rockdev.field_projection_intents AS intent
        JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id
        WHERE intent.target_project_id = assignment.project_id
          AND intent.source_feature_id = assignment.source_feature_id
          AND intent.assigned_actor_user_id = assignment.actor_user_id
          AND intent.place_aggregate_revision = COALESCE(
            container.aggregate_revision, boulder.aggregate_revision
          )
          AND intent.place_geometry_revision = COALESCE(
            container.geometry_revision, boulder.geometry_revision
          )
          AND work.status IN ('MERGIN_COMMITTED','APPLIED')
        ORDER BY intent.place_aggregate_revision DESC, intent.enqueue_order DESC
        LIMIT 1
      )) AS projection_intent_id`;
  }

  private async fieldProjectionLedgerAvailable(
    executor: DatabasePool | PoolClient,
  ): Promise<boolean> {
    const capability = await executor.query<{ available: boolean }>(`
      SELECT to_regprocedure('rockdev.lock_place_command_source(text,uuid,bigint)') IS NOT NULL
        AND to_regclass('rockdev.field_projection_intents') IS NOT NULL
        AND to_regclass('rockdev.field_projection_work') IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM pg_catalog.pg_attribute
          WHERE attrelid = to_regclass('rockdev.place_field_assignments_v2')
            AND attname = 'projection_intent_id' AND NOT attisdropped
        ) AS available
    `);
    return capability.rows[0]?.available === true;
  }

  private placeAssignmentRecord(row: PlaceAssignmentRow): RockdevPlaceFieldAssignmentV2 {
    return {
      assignmentId: row.id,
      placeId: row.place_id,
      placeKind: row.place_kind,
      projectId: row.project_id,
      sourceFeatureId: row.source_feature_id,
      ...(row.projection_intent_id ? { projectionId: row.projection_intent_id } : {}),
      assignedAt: row.assigned_at.toISOString(),
      ...(row.expires_at ? { expiresAt: row.expires_at.toISOString() } : {}),
    };
  }

  private placeAssignmentResponse(
    row: PlaceAssignmentRow,
    replayed: boolean,
  ): RockdevPlaceFieldAssignmentMutationResponse {
    return RockdevPlaceFieldAssignmentMutationResponseSchema.parse({
      assignment: {
        ...this.placeAssignmentRecord(row),
        actorUserId: row.actor_user_id,
        ...(row.revoked_at ? { revokedAt: row.revoked_at.toISOString() } : {}),
      },
      replayed,
    });
  }

  private toReceipt(row: BatchRow, replayed: boolean): RockdevOfflineSyncReceiptV1 {
    return RockdevOfflineSyncReceiptV1Schema.parse({
      batchId: row.id,
      stage: row.stage,
      replayed,
      acceptedAt: row.accepted_at.toISOString(),
      ...(row.mergin_project_version === null ? {} : {
        merginProjectVersion: this.safeInteger(
          row.mergin_project_version,
          "offline Mergin project version",
        ),
      }),
      ...(row.failure_code ? { failureCode: row.failure_code } : {}),
    });
  }

  private safeInteger(value: string, label: string): number {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 0) {
      throw new Error(`${label} exceeds the supported integer range`);
    }
    return parsed;
  }

  private requiredBatch(row: BatchRow | undefined): BatchRow {
    if (!row) throw new Error("offline batch insert returned no row");
    return row;
  }

  private requiredPlaceAssignment(
    row: PlaceAssignmentRow | undefined,
  ): PlaceAssignmentRow {
    if (!row) throw new Error("v2 place assignment insert returned no row");
    return row;
  }
}
