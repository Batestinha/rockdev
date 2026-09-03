import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  ROCKDEV_OFFLINE_V2_CONTRACT,
  ROCKDEV_OFFLINE_V3_CONTRACT,
  ROCKDEV_OFFLINE_V4_CONTRACT,
  RockdevFieldAssignmentCreateRequestSchema,
  RockdevFieldAssignmentMutationResponseSchema,
  RockdevFieldAssignmentRevokeRequestSchema,
  RockdevPlaceFieldAssignmentCreateRequestSchema,
  RockdevPlaceFieldAssignmentMutationResponseSchema,
  RockdevOfflineObjectManifestV1Schema,
  RockdevOfflineObjectUploadResponseSchema,
  RockdevOfflineSyncBatchV1Schema,
  RockdevOfflineSyncBatchV2Schema,
  RockdevOfflineBatchCancellationRequestSchema,
  RockdevOfflineBatchCancellationResponseSchema,
  RockdevOfflineSyncReceiptV1Schema,
  RockdevOfflineWorkspaceManifestV1Schema,
  RockdevOfflineWorkspaceManifestV2Schema,
  RockdevOfflineWorkspaceManifestV3Schema,
  RockdevOfflineWorkspaceManifestV4Schema,
  type RockdevFieldAssignmentCreateRequest,
  type RockdevFieldAssignmentMutationResponse,
  type RockdevFieldAssignmentV1,
  type RockdevPlaceFieldAssignmentCreateRequest,
  type RockdevPlaceFieldAssignmentMutationResponse,
  type RockdevPlaceFieldAssignmentV2,
  type RockdevOfflineObjectManifestV1,
  type RockdevOfflineObjectUploadResponse,
  type RockdevOfflineSyncBatchV1,
  type RockdevOfflineSyncBatchV2,
  type RockdevOfflineOperationV1,
  type RockdevOfflineBatchCancellationRequest,
  type RockdevOfflineBatchCancellationResponse,
  type RockdevOfflineSyncReceiptV1,
  type RockdevOfflineWorkspaceManifestV1,
  type RockdevOfflineWorkspaceManifestV2,
  type RockdevOfflineWorkspaceManifestV3,
  type RockdevOfflineWorkspaceManifestV4,
  type RockdevMapCatalog,
  type RockdevPermissionKey,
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

interface AssignmentRow {
  id: string;
  site_id: string;
  project_id: string;
  site_feature_id: string;
  actor_user_id: string;
  assigned_at: Date;
  expires_at: Date | null;
  revoked_at: Date | null;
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
  assigned_at: Date;
  expires_at: Date | null;
  revoked_at: Date | null;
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

export interface RockdevOfflineMapSource {
  sourceVersion: string;
  pmtilesUrl: string;
  attribution: string;
}

export class RockdevOfflineFieldService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly access: AccessService,
    private readonly mapSource?: RockdevOfflineMapSource,
    private readonly mapCatalog?: RockdevMapCatalog,
  ) {}

  async workspaceManifestV2(
    actorUserId: string,
    projectId: string,
  ): Promise<
    RockdevOfflineWorkspaceManifestV2 |
    RockdevOfflineWorkspaceManifestV3 |
    RockdevOfflineWorkspaceManifestV4
  > {
    if (!this.mapCatalog) {
      throw new RockdevOfflineFieldError(
        "project_unavailable",
        "the RockDev map catalog is unavailable",
      );
    }
    const legacy = await this.workspaceManifest(actorUserId, projectId);
    if (this.mapCatalog.schemaVersion === 3) {
      const [hierarchy, placeAssignments] = await Promise.all([
        new RockdevPlaceService(this.pool, this.access).tree(actorUserId, {
          maximumDepth: 32,
          includeArchived: false,
          limit: 5_000,
        }),
        this.activePlaceAssignments(actorUserId, projectId),
      ]);
      if (hierarchy.truncated) {
        throw new RockdevOfflineFieldError(
          "project_unavailable",
          "active place hierarchy exceeds the bounded offline workspace export",
        );
      }
      const generatedAt = new Date().toISOString();
      return RockdevOfflineWorkspaceManifestV4Schema.parse({
        schemaVersion: 4,
        contract: ROCKDEV_OFFLINE_V4_CONTRACT,
        generatedAt,
        projectId: legacy.projectId,
        projectVersion: legacy.projectVersion,
        assignments: legacy.assignments,
        placeAssignments,
        mapCatalog: this.mapCatalog,
        placeHierarchy: {
          rootPlaceIds: hierarchy.places
            .filter((place) => place.kind === "REGION" && place.parentPlaceId === null)
            .map((place) => place.placeId),
          places: hierarchy.places,
          coverage: this.mapCatalog.areas.acquisition,
          generatedAt,
        },
        limits: {
          maximumPortablePackBytes: 17_179_869_184,
          maximumPortablePackEntries: 3,
          maximumRegionalCacheTiles: 20_000,
          maximumPackZoom: 19,
          portablePackRetentionDays: 7,
          routingGraphMaximumBytes: 67_108_864,
          mobileDataAllowedByDefault: false,
        },
      });
    }
    if (this.mapCatalog.schemaVersion === 2) {
      return RockdevOfflineWorkspaceManifestV3Schema.parse({
        schemaVersion: 3,
        contract: ROCKDEV_OFFLINE_V3_CONTRACT,
        generatedAt: legacy.generatedAt,
        projectId: legacy.projectId,
        projectVersion: legacy.projectVersion,
        assignments: legacy.assignments,
        mapCatalog: this.mapCatalog,
        limits: {
          maximumPortablePackBytes: 8_589_934_592,
          maximumPortablePackTiles: 100_000,
          maximumPackZoom: 19,
          portablePackRetentionDays: 7,
          routingGraphMaximumBytes: 67_108_864,
          mobileDataAllowedByDefault: false,
        },
      });
    }
    return RockdevOfflineWorkspaceManifestV2Schema.parse({
      schemaVersion: 2,
      contract: ROCKDEV_OFFLINE_V2_CONTRACT,
      generatedAt: legacy.generatedAt,
      projectId: legacy.projectId,
      projectVersion: legacy.projectVersion,
      assignments: legacy.assignments,
      mapCatalog: this.mapCatalog,
      limits: {
        maximumPackBytes: 1_073_741_824,
        maximumWorkspacePackBytes: 3_221_225_472,
        maximumPackTiles: 20_000,
        maximumPackZoom: 19,
        mobileDataAllowedByDefault: false,
      },
    });
  }

  async workspaceManifest(
    actorUserId: string,
    projectId: string,
  ): Promise<RockdevOfflineWorkspaceManifestV1> {
    await this.requirePermission(actorUserId, "rockdev.view");
    const project = await this.pool.query<{ last_reconciled_version: string }>(
      `
        SELECT project.last_reconciled_version
        FROM rockdev.mergin_projects AS project
        JOIN rockdev.mergin_project_memberships AS membership
          ON membership.project_id = project.id
        JOIN rockdev.mergin_account_projections AS account
          ON account.user_id = membership.user_id
         AND account.mergin_username = membership.mergin_username
        WHERE project.id = $1
          AND membership.user_id = $2
          AND project.enabled
          AND membership.active
          AND account.active
      `,
      [projectId, actorUserId],
    );
    const row = project.rows[0];
    if (!row) {
      throw new RockdevOfflineFieldError(
        "account_unavailable",
        "the authorized RockDev user has no active projection for this Mergin project",
      );
    }
    const assignments = await this.pool.query<AssignmentRow>(
      `
        SELECT id, site_id, project_id, site_feature_id, actor_user_id,
               assigned_at, expires_at, revoked_at
        FROM rockdev.field_assignments
        WHERE actor_user_id = $1
          AND project_id = $2
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > clock_timestamp())
        ORDER BY assigned_at, id
      `,
      [actorUserId, projectId],
    );
    const boulders = assignments.rows.length === 0
      ? { rows: [] as { site_id: string; boulder_id: string; boulder_feature_id: string }[] }
      : await this.pool.query<{ site_id: string; boulder_id: string; boulder_feature_id: string }>(
        `
          SELECT boulder.site_id, boulder.id AS boulder_id,
                 boulder.source_feature_id AS boulder_feature_id
          FROM rockdev.boulders AS boulder
          WHERE boulder.site_id = ANY($1::uuid[])
            AND boulder.archived_at IS NULL
            AND boulder.source_kind = 'MERGIN'
            AND boulder.source_project_id = $2
            AND boulder.source_feature_id IS NOT NULL
          ORDER BY boulder.site_id, boulder.id
        `,
        [assignments.rows.map((assignment) => assignment.site_id), projectId],
      );
    return RockdevOfflineWorkspaceManifestV1Schema.parse({
      schemaVersion: 1,
      contract: "topomare.rockdev.offline.v1",
      generatedAt: new Date().toISOString(),
      projectId,
      projectVersion: this.safeInteger(row.last_reconciled_version, "Mergin project version"),
      assignments: assignments.rows.map((assignment): RockdevFieldAssignmentV1 => ({
        assignmentId: assignment.id,
        siteId: assignment.site_id,
        projectId: assignment.project_id,
        siteFeatureId: assignment.site_feature_id,
        boulders: boulders.rows
          .filter((boulder) => boulder.site_id === assignment.site_id)
          .map((boulder) => ({
            boulderId: boulder.boulder_id,
            boulderFeatureId: boulder.boulder_feature_id,
          })),
        assignedAt: assignment.assigned_at.toISOString(),
        ...(assignment.expires_at ? { expiresAt: assignment.expires_at.toISOString() } : {}),
      })),
      ...(this.mapSource ? {
        map: {
          ...this.mapSource,
          coverage: "PT_MAINLAND_MADEIRA_AZORES",
          minimumZoom: 0,
          maximumZoom: 16,
        },
      } : {}),
      limits: {
        maximumPackBytes: 1_073_741_824,
        maximumWorkspacePackBytes: 3_221_225_472,
        maximumPackZoom: 16,
        mobileDataAllowedByDefault: false,
      },
    });
  }

  async submitBatch(
    actorUserId: string,
    input: RockdevOfflineSyncBatchV1,
  ): Promise<RockdevOfflineSyncReceiptV1> {
    const batch = RockdevOfflineSyncBatchV1Schema.parse(input);
    await this.requireBatchPermissions(actorUserId, batch);
    const digest = createHash("sha256").update(canonicalJson(batch)).digest("hex");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:offline:${batch.batchId}`],
      );
      const replay = await client.query<BatchRow>(
        `
          SELECT id, actor_user_id, request_sha256, stage, accepted_at,
                 mergin_project_version, failure_code
          FROM rockdev.offline_sync_batches
          WHERE id = $1
        `,
        [batch.batchId],
      );
      if (replay.rows[0]) {
        if (
          replay.rows[0].actor_user_id !== actorUserId ||
          replay.rows[0].request_sha256 !== digest
        ) {
          throw new RockdevOfflineFieldError(
            "idempotency_conflict",
            "offline batch identifier was already used for different work",
          );
        }
        await client.query("COMMIT");
        return this.toReceipt(replay.rows[0], true);
      }

      const account = await client.query<{ ok: boolean }>(
        `
          SELECT true AS ok
          FROM rockdev.mergin_projects AS project
          JOIN rockdev.mergin_project_memberships AS membership
            ON membership.project_id = project.id
          JOIN rockdev.mergin_account_projections AS projection
            ON projection.user_id = membership.user_id
           AND projection.mergin_username = membership.mergin_username
          WHERE project.id = $1
            AND membership.user_id = $2
            AND project.enabled
            AND membership.active
            AND projection.active
        `,
        [batch.projectId, actorUserId],
      );
      if (!account.rows[0]) {
        throw new RockdevOfflineFieldError(
          "account_unavailable",
          "the authorized RockDev user has no active projection for this Mergin project",
        );
      }
      await this.requireAssignments(client, actorUserId, batch);
      const inserted = await client.query<BatchRow>(
        `
          INSERT INTO rockdev.offline_sync_batches (
            id, actor_user_id, device_id, sequence, project_id,
            base_project_version, request_sha256, payload,
            sync_schema_version, submission_state
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, 1, 'LEGACY')
          RETURNING id, actor_user_id, request_sha256, stage, accepted_at,
                    mergin_project_version, failure_code
        `,
        [
          batch.batchId,
          actorUserId,
          batch.deviceId,
          batch.sequence,
          batch.projectId,
          batch.baseProjectVersion,
          digest,
          JSON.stringify(batch),
        ],
      );
      for (const object of batch.objects) {
        await this.insertObjectManifest(client, batch.batchId, object);
      }
      await client.query(
        `
          INSERT INTO rockdev.audit_events (
            actor_user_id, action, target_type, target_id, detail
          ) VALUES ($1, 'rockdev.offline.batch.accepted',
            'rockdev.offline_sync_batch', $2, $3::jsonb)
        `,
        [actorUserId, batch.batchId, JSON.stringify({
          projectId: batch.projectId,
          deviceId: batch.deviceId,
          sequence: batch.sequence,
          operationCount: batch.operations.length,
          objectCount: batch.objects.length,
          requestSha256: digest,
        })],
      );
      await client.query("COMMIT");
      return this.toReceipt(this.requiredBatch(inserted.rows[0]), false);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async submitBatchV2(
    actorUserId: string,
    input: RockdevOfflineSyncBatchV2,
  ): Promise<RockdevOfflineSyncReceiptV1> {
    const batch = RockdevOfflineSyncBatchV2Schema.parse(input);
    await this.requireBatchV2Permissions(actorUserId, batch);
    const digest = createHash("sha256").update(canonicalJson(batch)).digest("hex");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        `rockdev:offline:${batch.batchId}`,
      ]);
      const replay = await client.query<BatchRow>(`
        SELECT id, actor_user_id, request_sha256, stage, accepted_at,
               mergin_project_version, failure_code
        FROM rockdev.offline_sync_batches WHERE id = $1
      `, [batch.batchId]);
      if (replay.rows[0]) {
        if (replay.rows[0].actor_user_id !== actorUserId || replay.rows[0].request_sha256 !== digest) {
          throw new RockdevOfflineFieldError(
            "idempotency_conflict",
            "offline batch identifier was already used for different work",
          );
        }
        await client.query("COMMIT");
        return this.toReceipt(replay.rows[0], true);
      }
      await this.requireActiveMerginAccount(client, actorUserId, batch.projectId);
      const legacyOperations = batch.operations.filter(
        (operation): operation is RockdevOfflineOperationV1 => operation.kind !== "PLACE_RENAME",
      );
      await this.requireAssignments(client, actorUserId, {
        projectId: batch.projectId,
        operations: legacyOperations,
      });
      await this.requireV2RenameAssignments(client, actorUserId, batch);
      const inserted = await client.query<BatchRow>(`
        INSERT INTO rockdev.offline_sync_batches (
          id, actor_user_id, device_id, sequence, project_id, base_project_version,
          request_sha256, payload, sync_schema_version, submission_state
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,2,'NEVER_ATTEMPTED')
        RETURNING id, actor_user_id, request_sha256, stage, accepted_at,
                  mergin_project_version, failure_code
      `, [batch.batchId, actorUserId, batch.deviceId, batch.sequence, batch.projectId,
        batch.baseProjectVersion, digest, JSON.stringify(batch)]);
      for (const [ordinal, operation] of batch.operations.entries()) {
        const target = operation.kind === "PLACE_RENAME" ? operation.target : undefined;
        await client.query(`
          INSERT INTO rockdev.offline_sync_operations_v2 (
            batch_id, ordinal, operation_id, operation_kind, payload,
            target_place_id, source_feature_id, pending_creation_operation_id,
            expected_name, resulting_name, operation_sha256
          ) VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11)
        `, [batch.batchId, ordinal, operation.operationId, operation.kind,
          JSON.stringify(operation),
          target?.referenceKind === "ASSIGNED_PLACE" ? target.placeId : null,
          target?.referenceKind === "ASSIGNED_PLACE" ? target.sourceFeatureId : null,
          target?.referenceKind === "PENDING_CREATION" ? target.creationOperationId : null,
          target?.expectedName ?? null,
          operation.kind === "PLACE_RENAME" ? operation.name : null,
          createHash("sha256").update(canonicalJson(operation)).digest("hex")]);
      }
      for (const object of batch.objects) await this.insertObjectManifest(client, batch.batchId, object);
      await client.query(`
        INSERT INTO rockdev.audit_events (
          actor_user_id, action, target_type, target_id, detail
        ) VALUES ($1, 'rockdev.offline.batch_v2.accepted',
          'rockdev.offline_sync_batch', $2, $3::jsonb)
      `, [actorUserId, batch.batchId, JSON.stringify({
        projectId: batch.projectId,
        operationCount: batch.operations.length,
        orderedOperationsSha256: createHash("sha256")
          .update(canonicalJson(batch.operations)).digest("hex"),
      })]);
      await client.query("COMMIT");
      return this.toReceipt(this.requiredBatch(inserted.rows[0]), false);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async cancelNeverAttemptedCreation(
    actorUserId: string,
    batchId: string,
    input: RockdevOfflineBatchCancellationRequest,
  ): Promise<RockdevOfflineBatchCancellationResponse> {
    const request = RockdevOfflineBatchCancellationRequestSchema.parse(input);
    await this.requirePermission(actorUserId, "rockdev.view");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        `rockdev:offline:${batchId}`,
      ]);
      const replay = await client.query<{
        batch_id: string; creation_operation_id: string; cancelled_operation_ids: string[];
        cancelled_at: Date;
      }>(`
        SELECT batch_id, creation_operation_id, cancelled_operation_ids, cancelled_at
        FROM rockdev.offline_operation_cancellation_evidence
        WHERE actor_user_id = $1 AND mutation_id = $2
      `, [actorUserId, request.mutationId]);
      if (replay.rows[0]) {
        if (replay.rows[0].batch_id !== batchId ||
            replay.rows[0].creation_operation_id !== request.creationOperationId) {
          throw new RockdevOfflineFieldError(
            "idempotency_conflict",
            "offline cancellation mutation UUID is already bound to different work",
          );
        }
        await client.query("COMMIT");
        return RockdevOfflineBatchCancellationResponseSchema.parse({
          batchId,
          cancelledOperationIds: replay.rows[0].cancelled_operation_ids,
          cancelledAt: replay.rows[0].cancelled_at.toISOString(),
          replayed: true,
        });
      }
      const batch = await client.query<{
        actor_user_id: string; sync_schema_version: number; submission_state: string; stage: string;
      }>(`
        SELECT actor_user_id, sync_schema_version, submission_state, stage
        FROM rockdev.offline_sync_batches WHERE id = $1 FOR UPDATE
      `, [batchId]);
      const row = batch.rows[0];
      if (!row || row.actor_user_id !== actorUserId) {
        throw new RockdevOfflineFieldError("batch_not_found", "offline batch was not found");
      }
      if (row.sync_schema_version !== 2 || row.submission_state !== "NEVER_ATTEMPTED" ||
          row.stage !== "QUEUED") {
        throw new RockdevOfflineFieldError(
          "batch_cancellation_blocked",
          "only a never-attempted sync-v2 batch can be cancelled locally",
        );
      }
      const operations = await client.query<{
        operation_id: string; operation_kind: string; pending_creation_operation_id: string | null;
      }>(`
        SELECT operation_id, operation_kind, pending_creation_operation_id
        FROM rockdev.offline_sync_operations_v2 WHERE batch_id = $1 ORDER BY ordinal
      `, [batchId]);
      const creation = operations.rows.find((operation) =>
        operation.operation_id === request.creationOperationId &&
        ["SITE_CREATE", "BOULDER_CREATE"].includes(operation.operation_kind));
      const cancelledIds = operations.rows.filter((operation) =>
        operation.operation_id === request.creationOperationId ||
        (operation.operation_kind === "PLACE_RENAME" &&
          operation.pending_creation_operation_id === request.creationOperationId))
        .map((operation) => operation.operation_id);
      const objects = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM rockdev.offline_sync_objects WHERE batch_id = $1",
        [batchId],
      );
      if (!creation || cancelledIds.length !== operations.rows.length ||
          Number(objects.rows[0]?.count ?? 0) !== 0) {
        throw new RockdevOfflineFieldError(
          "batch_cancellation_blocked",
          "creation has media or other submitted dependencies and cannot be cancelled",
        );
      }
      const cancelledAt = new Date().toISOString();
      await client.query(`
        UPDATE rockdev.offline_sync_batches
        SET submission_state = 'CANCELLED', cancelled_at = $2
        WHERE id = $1
      `, [batchId, cancelledAt]);
      const dependencyEvidence = { objectCount: 0, allOperationsDependent: true };
      const evidence = {
        batchId,
        creationOperationId: request.creationOperationId,
        cancelledOperationIds: cancelledIds,
        actorUserId,
        dependencyEvidence,
        cancelledAt,
      };
      await client.query(`
        INSERT INTO rockdev.offline_operation_cancellation_evidence (
          id, mutation_id, batch_id, creation_operation_id, cancelled_operation_ids,
          actor_user_id, dependency_evidence, evidence_sha256, cancelled_at
        ) VALUES ($1,$2,$3,$4,$5::uuid[],$6,$7::jsonb,$8,$9)
      `, [randomUUID(), request.mutationId, batchId, request.creationOperationId,
        cancelledIds, actorUserId, JSON.stringify(dependencyEvidence),
        createHash("sha256").update(canonicalJson(evidence)).digest("hex"), cancelledAt]);
      await client.query("COMMIT");
      return RockdevOfflineBatchCancellationResponseSchema.parse({
        batchId,
        cancelledOperationIds: cancelledIds,
        cancelledAt,
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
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
            AND batch.actor_user_id = $3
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
        WHERE id = $1 AND actor_user_id = $2
      `,
      [batchId, actorUserId],
    );
    if (!result.rows[0]) {
      throw new RockdevOfflineFieldError("batch_not_found", "offline batch was not found");
    }
    return this.toReceipt(result.rows[0], true);
  }

  async createAssignment(
    administratorId: string,
    input: RockdevFieldAssignmentCreateRequest,
  ): Promise<RockdevFieldAssignmentMutationResponse> {
    await this.requirePermission(administratorId, "rockdev.admin");
    const request = RockdevFieldAssignmentCreateRequestSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const source = await client.query<{ project_id: string; source_feature_id: string }>(
        `
          SELECT source_project_id AS project_id, source_feature_id
          FROM rockdev.development_sites
          WHERE id = $1 AND archived_at IS NULL
            AND source_kind = 'MERGIN'
            AND source_project_id IS NOT NULL
            AND source_feature_id IS NOT NULL
          FOR SHARE
        `,
        [request.siteId],
      );
      if (!source.rows[0]) {
        throw new RockdevOfflineFieldError(
          "assignment_required",
          "offline assignments require a site projected through Mergin",
        );
      }
      const result = await client.query<AssignmentRow>(
        `
          INSERT INTO rockdev.field_assignments (
            id, site_id, project_id, site_feature_id,
            actor_user_id, assigned_by, expires_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7)
          ON CONFLICT (id) DO NOTHING
          RETURNING id, site_id, project_id, site_feature_id, actor_user_id,
                    assigned_at, expires_at, revoked_at
        `,
        [request.assignmentId, request.siteId, source.rows[0].project_id,
          source.rows[0].source_feature_id, request.actorUserId, administratorId,
          request.expiresAt ?? null],
      );
      let replayed = false;
      let row = result.rows[0];
      if (!row) {
        const existing = await client.query<AssignmentRow>(
          `
            SELECT id, site_id, project_id, site_feature_id, actor_user_id,
                   assigned_at, expires_at, revoked_at
            FROM rockdev.field_assignments WHERE id = $1
          `,
          [request.assignmentId],
        );
        row = existing.rows[0];
        if (
          !row || row.site_id !== request.siteId || row.actor_user_id !== request.actorUserId ||
          row.project_id !== source.rows[0].project_id ||
          row.site_feature_id !== source.rows[0].source_feature_id ||
          row.expires_at?.toISOString() !== request.expiresAt
        ) {
          throw new RockdevOfflineFieldError(
            "idempotency_conflict",
            "assignment identifier was already used for a different assignment",
          );
        }
        replayed = true;
      }
      await client.query("COMMIT");
      return this.assignmentResponse(this.requiredAssignment(row), replayed);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async revokeAssignment(
    administratorId: string,
    assignmentId: string,
    input: unknown,
  ): Promise<RockdevFieldAssignmentMutationResponse> {
    await this.requirePermission(administratorId, "rockdev.admin");
    const request = RockdevFieldAssignmentRevokeRequestSchema.parse(input);
    const result = await this.pool.query<AssignmentRow>(
      `
        UPDATE rockdev.field_assignments
        SET revoked_at = clock_timestamp(), revoked_by = $2, revocation_reason = $3
        WHERE id = $1 AND revoked_at IS NULL
        RETURNING id, site_id, project_id, site_feature_id, actor_user_id,
                  assigned_at, expires_at, revoked_at
      `,
      [assignmentId, administratorId, request.reason],
    );
    if (!result.rows[0]) {
      const existing = await this.pool.query<AssignmentRow>(
        `
          SELECT id, site_id, project_id, site_feature_id, actor_user_id,
                 assigned_at, expires_at, revoked_at
          FROM rockdev.field_assignments WHERE id = $1
        `,
        [assignmentId],
      );
      if (!existing.rows[0]) {
        throw new RockdevOfflineFieldError(
          "assignment_not_found",
          "field assignment was not found",
        );
      }
      return this.assignmentResponse(existing.rows[0], true);
    }
    return this.assignmentResponse(result.rows[0], false);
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
      const source = await this.resolveAssignablePlace(client, request.placeId);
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
          actor_user_id, assigned_by, expires_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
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
      ]);
      const replayed = inserted.rows.length === 0;
      const existing = await this.readPlaceAssignment(client, request.assignmentId);
      const row = existing;
      if (replayed) {
        if (!row || row.place_id !== request.placeId ||
            row.actor_user_id !== request.actorUserId ||
            row.project_id !== source.projectId ||
            row.source_feature_id !== source.sourceFeatureId ||
            row.expires_at?.toISOString() !== request.expiresAt) {
          throw new RockdevOfflineFieldError(
            "idempotency_conflict",
            "assignment identifier was already used for a different v2 place assignment",
          );
        }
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
    const result = await this.pool.query<{ id: string }>(`
      UPDATE rockdev.place_field_assignments_v2
      SET revoked_at = clock_timestamp(), revoked_by = $2, revocation_reason = $3
      WHERE id = $1 AND revoked_at IS NULL
      RETURNING id
    `, [assignmentId, administratorId, request.reason]);
    const existing = await this.readPlaceAssignment(this.pool, assignmentId);
    if (!existing) {
      throw new RockdevOfflineFieldError(
        "assignment_not_found",
        "v2 place assignment was not found",
      );
    }
    return this.placeAssignmentResponse(existing, result.rows.length === 0);
  }

  private async requireBatchPermissions(
    actorUserId: string,
    batch: RockdevOfflineSyncBatchV1,
  ): Promise<void> {
    const permissions = new Set<OfflinePermission>(["rockdev.view"]);
    for (const operation of batch.operations) {
      permissions.add(operation.kind === "SITE_CREATE" ? "rockdev.location.create"
        : operation.kind === "SITE_TRANSITION" ? "rockdev.location.transition"
          : operation.kind === "BOULDER_CREATE" ? "rockdev.boulder.add"
            : operation.kind === "PHOTO_SUBMISSION" ? "rockdev.photo.add"
              : "rockdev.topo.draw");
    }
    await Promise.all([...permissions].map((permission) =>
      this.requirePermission(actorUserId, permission)));
  }

  private async requireBatchV2Permissions(
    actorUserId: string,
    batch: RockdevOfflineSyncBatchV2,
  ): Promise<void> {
    const permissions = new Set<OfflinePermission>(["rockdev.view"]);
    for (const operation of batch.operations) {
      if (operation.kind === "PLACE_RENAME") continue;
      permissions.add(operation.kind === "SITE_CREATE" ? "rockdev.location.create"
        : operation.kind === "SITE_TRANSITION" ? "rockdev.location.transition"
          : operation.kind === "BOULDER_CREATE" ? "rockdev.boulder.add"
            : operation.kind === "PHOTO_SUBMISSION" ? "rockdev.photo.add"
              : "rockdev.topo.draw");
    }
    await Promise.all([...permissions].map((permission) =>
      this.requirePermission(actorUserId, permission)));
  }

  private async requireActiveMerginAccount(
    client: PoolClient,
    actorUserId: string,
    projectId: string,
  ): Promise<void> {
    const account = await client.query<{ ok: boolean }>(`
      SELECT true AS ok
      FROM rockdev.mergin_projects AS project
      JOIN rockdev.mergin_project_memberships AS membership
        ON membership.project_id = project.id
      JOIN rockdev.mergin_account_projections AS projection
        ON projection.user_id = membership.user_id
       AND projection.mergin_username = membership.mergin_username
      WHERE project.id = $1 AND membership.user_id = $2
        AND project.enabled AND membership.active AND projection.active
    `, [projectId, actorUserId]);
    if (!account.rows[0]) {
      throw new RockdevOfflineFieldError(
        "account_unavailable",
        "the authorized RockDev user has no active projection for this Mergin project",
      );
    }
  }

  private async requireV2RenameAssignments(
    client: PoolClient,
    actorUserId: string,
    batch: RockdevOfflineSyncBatchV2,
  ): Promise<void> {
    for (const operation of batch.operations) {
      if (operation.kind !== "PLACE_RENAME" || operation.target.referenceKind !== "ASSIGNED_PLACE") {
        continue;
      }
      const assigned = await client.query<{
        name: string; aggregate_revision: string; source_kind: string;
      }>(`
        SELECT place.name, place.aggregate_revision, place.source_kind::text
        FROM rockdev.place_field_assignments_v2 assignment
        JOIN rockdev.development_place_containers place
          ON place.id = assignment.container_place_id
        WHERE assignment.actor_user_id = $1 AND assignment.project_id = $2
          AND assignment.source_feature_id = $3 AND assignment.container_place_id = $4
          AND assignment.revoked_at IS NULL
          AND (assignment.expires_at IS NULL OR assignment.expires_at > clock_timestamp())
        UNION ALL
        SELECT boulder.name, boulder.aggregate_revision, boulder.source_kind::text
        FROM rockdev.place_field_assignments_v2 assignment
        JOIN rockdev.boulders boulder ON boulder.id = assignment.boulder_id
        WHERE assignment.actor_user_id = $1 AND assignment.project_id = $2
          AND assignment.source_feature_id = $3 AND assignment.boulder_id = $4
          AND assignment.revoked_at IS NULL
          AND (assignment.expires_at IS NULL OR assignment.expires_at > clock_timestamp())
      `, [actorUserId, batch.projectId, operation.target.sourceFeatureId,
        operation.target.placeId]);
      const row = assigned.rows[0];
      if (!row || row.source_kind !== "MERGIN" || row.name !== operation.target.expectedName ||
          Number(row.aggregate_revision) !== operation.target.expectedAggregateRevision) {
        throw new RockdevOfflineFieldError(
          "assignment_required",
          "offline rename does not match its active assigned Mergin place and expected name",
        );
      }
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

  private async requireAssignments(
    client: PoolClient,
    actorUserId: string,
    batch: Pick<RockdevOfflineSyncBatchV1, "projectId"> & {
      operations: RockdevOfflineOperationV1[];
    },
  ): Promise<void> {
    const siteIds = [...new Set(batch.operations.flatMap((operation) =>
      operation.kind === "SITE_CREATE" ? [] : [operation.siteId]))];
    if (siteIds.length === 0) return;
    const result = await client.query<{ site_id: string; site_feature_id: string }>(
      `
        SELECT site_id, site_feature_id
        FROM rockdev.field_assignments
        WHERE actor_user_id = $1
          AND project_id = $3
          AND site_id = ANY($2::uuid[])
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > clock_timestamp())
      `,
      [actorUserId, siteIds, batch.projectId],
    );
    const assigned = new Set(result.rows.map((row) => row.site_id));
    if (siteIds.some((siteId) => !assigned.has(siteId))) {
      throw new RockdevOfflineFieldError(
        "assignment_required",
        "offline field changes may target only active assigned sites",
      );
    }
    const sourceBySite = new Map(result.rows.map((row) => [row.site_id, row.site_feature_id]));
    for (const operation of batch.operations) {
      if (operation.kind === "SITE_TRANSITION" &&
          sourceBySite.get(operation.siteId) !== operation.sourceFeatureId) {
        throw new RockdevOfflineFieldError(
          "assignment_required",
          "offline transition source identity does not match its assignment",
        );
      }
      if (operation.kind === "BOULDER_CREATE" &&
          sourceBySite.get(operation.siteId) !== operation.siteFeatureId) {
        throw new RockdevOfflineFieldError(
          "assignment_required",
          "offline boulder source identity does not match its assignment",
        );
      }
    }
    for (const operation of batch.operations) {
      if (operation.kind !== "PHOTO_SUBMISSION") continue;
      const boulder = await client.query<{ ok: boolean }>(
        `
          SELECT true AS ok
          FROM rockdev.boulders
          WHERE site_id = $1
            AND source_kind = 'MERGIN'
            AND source_project_id = $2
            AND source_feature_id = $3
            AND archived_at IS NULL
        `,
        [operation.siteId, batch.projectId, operation.boulderFeatureId],
      );
      if (!boulder.rows[0]) {
        throw new RockdevOfflineFieldError(
          "assignment_required",
          "offline photo boulder identity is not in the assigned Mergin projection",
        );
      }
    }
    for (const operation of batch.operations) {
      if (operation.kind === "SITE_TRANSITION") {
        const site = await client.query<{ current_state_version: string }>(
          `
            SELECT current_state_version::text
            FROM rockdev.development_sites
            WHERE id = $1 AND source_project_id = $2 AND source_feature_id = $3
              AND archived_at IS NULL
            FOR SHARE
          `,
          [operation.siteId, batch.projectId, operation.sourceFeatureId],
        );
        if (this.safeInteger(site.rows[0]?.current_state_version ?? "0", "site state version") !==
            operation.expectedStateVersion) {
          throw new RockdevOfflineFieldError(
            "batch_not_uploadable",
            "offline transition is based on a stale site state version",
          );
        }
      }
      if (operation.kind === "TOPO_CONTRIBUTION") {
        const topo = await client.query<{ ok: boolean }>(
          `
            SELECT true AS ok
            FROM rockdev.topo_lines AS line
            JOIN rockdev.drawing_documents AS document
              ON document.id = line.drawing_document_id
            JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
            JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
            JOIN rockdev.boulders AS boulder ON boulder.id = submission.boulder_id
            WHERE line.id = $1 AND document.id = $2 AND boulder.site_id = $3
              AND line.state = 'ACTIVE' AND document.state = 'ACTIVE'
              AND document.drawpile_session_ulid = $4
              AND document.background_pixel_sha256 = $5
          `,
          [operation.lineId, operation.drawingDocumentId, operation.siteId,
            operation.baseSessionUlid, operation.backgroundPixelSha256],
        );
        if (!topo.rows[0]) {
          throw new RockdevOfflineFieldError(
            "batch_not_uploadable",
            "offline topo contribution no longer matches its immutable Drawpile base",
          );
        }
      }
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
  }> {
    const containers = await client.query<{
      place_id: string;
      place_kind: "REGION" | "AREA" | "SECTOR";
      project_id: string;
      source_feature_id: string;
    }>(`
      SELECT id AS place_id, kind::text AS place_kind,
             source_project_id AS project_id, source_feature_id
      FROM rockdev.development_place_containers
      WHERE id = $1 AND source_kind = 'MERGIN'
        AND source_project_id IS NOT NULL AND source_feature_id IS NOT NULL
        AND tombstoned_at IS NULL
      FOR SHARE
    `, [placeId]);
    const boulders = await client.query<{
      place_id: string;
      place_kind: "BOULDER";
      project_id: string;
      source_feature_id: string;
    }>(`
      SELECT id AS place_id, 'BOULDER'::text AS place_kind,
             source_project_id AS project_id, source_feature_id
      FROM rockdev.boulders
      WHERE id = $1 AND place_epoch = 2 AND creation_origin = 'MERGIN'
        AND source_kind = 'MERGIN'
        AND source_project_id IS NOT NULL AND source_feature_id IS NOT NULL
        AND archived_at IS NULL AND tombstoned_at IS NULL
      FOR SHARE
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
      assignment.assigned_at, assignment.expires_at, assignment.revoked_at`;
  }

  private placeAssignmentRecord(row: PlaceAssignmentRow): RockdevPlaceFieldAssignmentV2 {
    return {
      assignmentId: row.id,
      placeId: row.place_id,
      placeKind: row.place_kind,
      projectId: row.project_id,
      sourceFeatureId: row.source_feature_id,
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

  private assignmentResponse(
    row: AssignmentRow,
    replayed: boolean,
  ): RockdevFieldAssignmentMutationResponse {
    return RockdevFieldAssignmentMutationResponseSchema.parse({
      assignment: {
        assignmentId: row.id,
        siteId: row.site_id,
        projectId: row.project_id,
        siteFeatureId: row.site_feature_id,
        boulders: [],
        actorUserId: row.actor_user_id,
        assignedAt: row.assigned_at.toISOString(),
        ...(row.expires_at ? { expiresAt: row.expires_at.toISOString() } : {}),
        ...(row.revoked_at ? { revokedAt: row.revoked_at.toISOString() } : {}),
      },
      replayed,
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

  private requiredAssignment(row: AssignmentRow | undefined): AssignmentRow {
    if (!row) throw new Error("field assignment insert returned no row");
    return row;
  }

  private requiredPlaceAssignment(
    row: PlaceAssignmentRow | undefined,
  ): PlaceAssignmentRow {
    if (!row) throw new Error("v2 place assignment insert returned no row");
    return row;
  }
}
