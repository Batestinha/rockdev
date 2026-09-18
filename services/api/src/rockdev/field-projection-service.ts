import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson,
  RockdevFieldProjectionListResponseSchema,
  RockdevFieldProjectionRetryRequestSchema,
  RockdevFieldProjectionRetryResponseSchema,
  UuidSchema,
  type RockdevFieldProjectionListResponse,
  type RockdevFieldProjectionRetryRequest,
  type RockdevFieldProjectionStatus,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { AccessService } from "../access-service.js";
import type { DatabasePool } from "../database.js";

interface ProjectionRow {
  projection_id: string;
  place_id: string;
  place_kind: "REGION" | "AREA" | "SECTOR" | "BOULDER" | "SEARCH_AREA";
  place_aggregate_revision: string;
  target_project_id: string;
  field_schema_version: "rockdev-field-v2" | "rockdev-field-v3" | "rockdev-field-v4";
  source_feature_id: string;
  status: RockdevFieldProjectionStatus;
  attempt_count: number;
  next_attempt_at: Date;
  blocked_reason: string | null;
  mergin_project_version: string | null;
  updated_at: Date;
  assigned_actor_user_id: string;
}

export class RockdevFieldProjectionError extends Error {
  constructor(
    readonly code:
      | "permission_denied"
      | "place_not_found"
      | "projection_not_found"
      | "projection_not_blocked"
      | "idempotency_conflict",
    message: string,
  ) {
    super(message);
  }
}

export class RockdevFieldProjectionService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly access: AccessService,
  ) {}

  async list(actorUserIdInput: string, placeIdInput: string): Promise<RockdevFieldProjectionListResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const placeId = UuidSchema.parse(placeIdInput);
    await this.requirePermission(actorUserId, "rockdev.view");
    if (!await this.ledgerAvailable(this.pool)) {
      return RockdevFieldProjectionListResponseSchema.parse({
        schemaVersion: 1,
        contract: "topomare.rockdev.field-projection.v1",
        placeId,
        projections: [],
      });
    }
    const exists = await this.pool.query<{ present: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM rockdev.development_place_containers
        WHERE id = $1 AND tombstoned_at IS NULL
        UNION ALL
        SELECT 1 FROM rockdev.boulders
        WHERE id = $1 AND place_epoch = 2 AND tombstoned_at IS NULL
      ) AS present
    `, [placeId]);
    if (exists.rows[0]?.present !== true) {
      throw new RockdevFieldProjectionError("place_not_found", "active v2 place was not found");
    }
    const projections = await this.pool.query<ProjectionRow>(`
      ${this.projectionSelect()}
      WHERE coalesce(intent.container_place_id, intent.boulder_id) = $1
      ORDER BY intent.place_aggregate_revision, intent.enqueue_order
      LIMIT 1001
    `, [placeId]);
    if (projections.rows.length > 1_000) {
      throw new RockdevFieldProjectionError(
        "projection_not_found",
        "field projection history exceeds the bounded API response",
      );
    }
    return RockdevFieldProjectionListResponseSchema.parse({
      schemaVersion: 1,
      contract: "topomare.rockdev.field-projection.v1",
      placeId,
      projections: projections.rows.map((row) => this.record(row)),
    });
  }

  async retry(
    actorUserIdInput: string,
    placeIdInput: string,
    input: RockdevFieldProjectionRetryRequest,
  ) {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const placeId = UuidSchema.parse(placeIdInput);
    const request = RockdevFieldProjectionRetryRequestSchema.parse(input);
    const requestSha256 = createHash("sha256")
      .update(canonicalJson({ placeId, request }))
      .digest("hex");
    await this.requirePermission(actorUserId, "rockdev.view");
    if (!await this.ledgerAvailable(this.pool)) {
      throw new RockdevFieldProjectionError(
        "projection_not_found",
        "field projection support is not deployed yet",
      );
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:field-projection-retry:${actorUserId}:${request.mutationId}`],
      );
      const replay = await client.query<{
        intent_id: string;
        request_sha256: string;
        response_snapshot: unknown;
      }>(`
        SELECT intent_id, request_sha256, response_snapshot
        FROM rockdev.field_projection_retry_actions
        WHERE actor_user_id = $1 AND mutation_id = $2
      `, [actorUserId, request.mutationId]);
      if (replay.rows[0]) {
        if (replay.rows[0].intent_id !== request.projectionId ||
            replay.rows[0].request_sha256 !== requestSha256) {
          throw new RockdevFieldProjectionError(
            "idempotency_conflict",
            "retry mutation UUID is already bound to different projection work",
          );
        }
        await client.query("COMMIT");
        return RockdevFieldProjectionRetryResponseSchema.parse({
          projection: replay.rows[0].response_snapshot,
          replayed: true,
        });
      }
      const projection = await client.query<ProjectionRow>(`
        ${this.projectionSelect()}
        WHERE intent.id = $1
          AND coalesce(intent.container_place_id, intent.boulder_id) = $2
        FOR UPDATE OF work
      `, [request.projectionId, placeId]);
      const row = projection.rows[0];
      if(row&&row.field_schema_version!=='rockdev-field-v4')throw new RockdevFieldProjectionError(
        'projection_not_blocked','This field project is retired. Its retained projection history cannot be retried.');
      if (!row) {
        throw new RockdevFieldProjectionError(
          "projection_not_found",
          "field projection does not belong to the selected place",
        );
      }
      const canCurate = await this.access.check({
        userId: actorUserId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.curate",
      });
      if (row.assigned_actor_user_id !== actorUserId && !canCurate.allowed) {
        throw new RockdevFieldProjectionError(
          "permission_denied",
          "only the place creator or a curator may retry its field projection",
        );
      }
      if (row.status !== "BLOCKED") {
        throw new RockdevFieldProjectionError(
          "projection_not_blocked",
          "only a blocked field projection needs a manual retry",
        );
      }
      const updated = await client.query<ProjectionRow>(`
        UPDATE rockdev.field_projection_work AS work
        SET status = 'PENDING', next_attempt_at = clock_timestamp(),
            lease_owner = NULL, lease_expires_at = NULL,
            mergin_project_version = NULL, committed_at = NULL,
            applied_at = NULL, blocked_reason = NULL,
            updated_at = clock_timestamp()
        FROM rockdev.field_projection_intents AS intent
        WHERE work.intent_id = intent.id AND work.intent_id = $1
        RETURNING intent.id AS projection_id,
          coalesce(intent.container_place_id, intent.boulder_id) AS place_id,
          intent.place_kind, intent.place_aggregate_revision,
          intent.target_project_id, intent.field_schema_version,
          intent.source_feature_id, work.status, work.attempt_count,
          work.next_attempt_at, work.blocked_reason,
          work.mergin_project_version, work.updated_at,
          intent.assigned_actor_user_id
      `, [request.projectionId]);
      const response = this.record(updated.rows[0]!);
      await client.query(`
        INSERT INTO rockdev.field_projection_retry_actions (
          id, mutation_id, intent_id, actor_user_id, request_sha256, response_snapshot
        ) VALUES ($1,$2,$3,$4,$5,$6::jsonb)
      `, [randomUUID(), request.mutationId, request.projectionId, actorUserId,
        requestSha256, JSON.stringify(response)]);
      await client.query("COMMIT");
      return RockdevFieldProjectionRetryResponseSchema.parse({
        projection: response,
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private projectionSelect(): string {
    return `SELECT intent.id AS projection_id,
      coalesce(intent.container_place_id, intent.boulder_id) AS place_id,
      intent.place_kind, intent.place_aggregate_revision,
      intent.target_project_id, intent.field_schema_version,
      intent.source_feature_id, work.status, work.attempt_count,
      work.next_attempt_at, work.blocked_reason,
      work.mergin_project_version, work.updated_at,
      intent.assigned_actor_user_id
    FROM rockdev.field_projection_intents AS intent
    JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id`;
  }

  private record(row: ProjectionRow) {
    return {
      projectionId: row.projection_id,
      placeId: row.place_id,
      placeKind: row.place_kind,
      placeAggregateRevision: Number(row.place_aggregate_revision),
      projectId: row.target_project_id,
      fieldSchemaVersion: row.field_schema_version,
      sourceFeatureId: row.source_feature_id,
      status: row.status,
      attemptCount: Number(row.attempt_count),
      ...(row.status === "PENDING" ? { retryAt: row.next_attempt_at.toISOString() } : {}),
      ...(row.blocked_reason ? { blockedReason: row.blocked_reason } : {}),
      ...(row.mergin_project_version === null ? {} : {
        merginProjectVersion: Number(row.mergin_project_version),
      }),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  private async requirePermission(actorUserId: string, permissionKey: "rockdev.view") {
    const decision = await this.access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey,
    });
    if (!decision.allowed) {
      throw new RockdevFieldProjectionError("permission_denied", `missing ${permissionKey}`);
    }
  }

  private async ledgerAvailable(executor: DatabasePool | PoolClient): Promise<boolean> {
    const capability = await executor.query<{ available: boolean }>(`
      SELECT to_regclass('rockdev.field_projection_intents') IS NOT NULL
        AND to_regclass('rockdev.field_projection_work') IS NOT NULL AS available
    `);
    return capability.rows[0]?.available === true;
  }
}
