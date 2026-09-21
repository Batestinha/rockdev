import { createHash, randomUUID } from "node:crypto";
import { canonicalJson, type RockdevPlaceLifecycle } from "@topomare/rockdev-contracts";
import type { Pool, PoolClient } from "pg";
import type { MerginCredentialLeaseProvider } from "../platform-mergin-credential-lease-provider.js";
import { hasUnresolvedPlaceCommand } from "./mergin-publication-guards.js";
import {
  FieldProjectionSnapshotSchema,
  FieldProjectionSnapshotV4Schema,
  PublicationCommitUncertainError,
  TerminalPublicationError,
  merginProjectPublishLock,
  type FieldProjectionSnapshot,
  type MerginFieldProjectionTransport,
  type MerginOfflinePublication,
} from "./mergin-offline-publisher.js";

interface ProjectionClaim {
  intent_id: string;
  intent_sha256: string;
  assigned_actor_user_id: string;
  target_project_id: string;
  project_path: string;
  upstream_project_id: string;
  attempt_number: number;
  attempt_id: string;
  place_snapshot: FieldProjectionSnapshot;
}

interface ProjectionClaimBlocked {
  status: "BLOCKED";
  projectionId: string;
  failureCode: string;
}

interface MissingAncestorRow {
  field_schema_version: "rockdev-field-v4";
  target_project_id: string;
  container_place_id: string;
  kind: "REGION" | "AREA" | "SECTOR";
  parent_id: string | null;
  name: string;
  lifecycle: RockdevPlaceLifecycle;
  aggregate_revision: string;
  geometry_revision: string;
  created_by: string;
  updated_at: Date;
  location: unknown;
}

export type MerginFieldProjectionPublisherResult =
  | { status: "IDLE" }
  | { status: "PUBLISHED"; projectionId: string; projectVersion: number }
  | { status: "RETRY"; projectionId: string; failureCode: string }
  | { status: "BLOCKED"; projectionId: string; failureCode: string };

export interface MerginFieldProjectionPublisherOptions {
  workerInstanceId: string;
  recoverySeconds?: number;
  retryBaseSeconds?: number;
  retryMaximumSeconds?: number;
}

export class MerginFieldProjectionPublisherService {
  private readonly recoverySeconds: number;
  private readonly retryBaseSeconds: number;
  private readonly retryMaximumSeconds: number;

  constructor(
    private readonly pool: Pool,
    private readonly leaseProvider: MerginCredentialLeaseProvider,
    private readonly transport: MerginFieldProjectionTransport,
    private readonly options: MerginFieldProjectionPublisherOptions,
  ) {
    this.recoverySeconds = options.recoverySeconds ?? 300;
    this.retryBaseSeconds = options.retryBaseSeconds ?? 5;
    this.retryMaximumSeconds = options.retryMaximumSeconds ?? 900;
  }

  async runOnce(): Promise<MerginFieldProjectionPublisherResult> {
    const client = await this.pool.connect();
    let claim: ProjectionClaim | undefined;
    let publicationReturned = false;
    try {
      const capability = await client.query<{ field_projection_v1: boolean; place_commands:boolean }>(`
        SELECT to_regclass('rockdev.field_projection_intents') IS NOT NULL
          AND to_regclass('rockdev.field_projection_work') IS NOT NULL
          AS field_projection_v1,
          to_regclass('rockdev.place_mergin_commands') IS NOT NULL AS place_commands
      `);
      if (capability.rows[0]?.field_projection_v1 !== true) return { status: "IDLE" };
      const claimed = await this.claimNext(client,capability.rows[0]?.place_commands===true);
      if (!claimed) return { status: "IDLE" };
      if ("status" in claimed) return claimed;
      claim = claimed;
      const lease = await this.leaseProvider.lease(
        claim.assigned_actor_user_id,
        claim.target_project_id,
      );
      const publication = await this.transport.publishProjection({
        projectPath: claim.project_path,
        upstreamProjectId: claim.upstream_project_id,
        credential: { login: lease.login, password: lease.password, expiresAt: lease.expiresAt },
        intentId: claim.intent_id,
        intentSha256: claim.intent_sha256,
        snapshot: claim.place_snapshot,
      });
      publicationReturned = true;
      await this.complete(client, claim, publication);
      return {
        status: "PUBLISHED",
        projectionId: claim.intent_id,
        projectVersion: publication.projectVersion,
      };
    } catch (error) {
      if (!claim) throw error;
      if (publicationReturned || error instanceof PublicationCommitUncertainError) {
        // Leave the attempt leased in PUBLISHING. Intake can prove the exact
        // commit from its immutable marker, or the same intent can retry after
        // lease expiry without allowing later work to overtake it.
        return {
          status: "RETRY",
          projectionId: claim.intent_id,
          failureCode: "projection_commit_uncertain",
        };
      }
      const terminal = error instanceof TerminalPublicationError || claim.attempt_number >= 1_000;
      const code = error instanceof TerminalPublicationError
        ? error.code
        : claim.attempt_number >= 1_000
          ? "projection_attempt_limit"
          : retryFailureCode(error);
      if (terminal) await this.block(client, claim, code);
      else await this.retry(client, claim, code);
      return {
        status: terminal ? "BLOCKED" : "RETRY",
        projectionId: claim.intent_id,
        failureCode: code,
      };
    } finally {
      if (claim) {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))", [
          merginProjectPublishLock(claim.target_project_id),
        ]).catch(() => undefined);
      }
      client.release();
    }
  }

  private async claimNext(
    client: PoolClient,
    placeCommandsAvailable:boolean,
  ): Promise<ProjectionClaim | ProjectionClaimBlocked | undefined> {
    let lockedProjectId: string | undefined;
    await client.query("BEGIN");
    try {
      await client.query(`
        UPDATE rockdev.field_projection_work
        SET status = 'PENDING', lease_owner = NULL, lease_expires_at = NULL,
            next_attempt_at = clock_timestamp(), updated_at = clock_timestamp()
        WHERE status = 'PUBLISHING'
          AND lease_expires_at < clock_timestamp()
      `);
      await this.ensureMissingAncestorIntent(client);
      const selected = await client.query<{
        intent_id: string;
        intent_sha256: string;
        assigned_actor_user_id: string;
        target_project_id: string;
        project_path: string;
        upstream_project_id: string;
        last_reconciled_version: string;
        attempt_count: number;
        place_snapshot: unknown;
      }>(`
        SELECT intent.id AS intent_id, intent.intent_sha256,
               intent.assigned_actor_user_id, intent.target_project_id,
               project.project_path, project.upstream_project_id,
               project.last_reconciled_version, work.attempt_count,
               intent.place_snapshot
        FROM rockdev.field_projection_work AS work
        JOIN rockdev.field_projection_intents AS intent ON intent.id = work.intent_id
        JOIN rockdev.mergin_projects AS project ON project.id = intent.target_project_id
        WHERE work.status = 'PENDING'
          AND work.next_attempt_at <= clock_timestamp()
          AND project.enabled
          AND project.field_schema_version = intent.field_schema_version AND intent.field_schema_version='rockdev-field-v4'
          ${placeCommandsAvailable?`AND NOT EXISTS(
            SELECT 1 FROM rockdev.place_mergin_commands command
            JOIN rockdev.current_place_mergin_command_status state ON state.command_id=command.id
            WHERE command.source_project_id=intent.target_project_id AND state.status IN ('publishing','committed'))`:""}
          AND NOT EXISTS (
            SELECT 1
            FROM rockdev.field_projection_work AS publishing_work
            JOIN rockdev.field_projection_intents AS publishing_intent
              ON publishing_intent.id = publishing_work.intent_id
            WHERE publishing_intent.target_project_id = intent.target_project_id
              AND publishing_work.status = 'PUBLISHING'
          )
          AND NOT EXISTS (
            SELECT 1 FROM rockdev.offline_sync_batches AS publishing_batch
            WHERE publishing_batch.project_id = intent.target_project_id
              AND publishing_batch.stage = 'PUBLISHING'
          )
          AND NOT EXISTS (
            SELECT 1
            FROM rockdev.field_projection_intents AS earlier_intent
            JOIN rockdev.field_projection_work AS earlier_work
              ON earlier_work.intent_id = earlier_intent.id
            WHERE earlier_intent.target_project_id = intent.target_project_id
              AND earlier_intent.source_feature_id = intent.source_feature_id
              AND earlier_intent.place_aggregate_revision < intent.place_aggregate_revision
              AND earlier_work.status NOT IN ('MERGIN_COMMITTED', 'APPLIED')
          )
          AND (
            intent.place_snapshot->>'parentFeatureId' IS NULL
            OR EXISTS (
              SELECT 1
              FROM rockdev.development_place_containers AS native_parent
              WHERE native_parent.source_project_id = intent.target_project_id
                AND native_parent.source_feature_id =
                  (intent.place_snapshot->>'parentFeatureId')::uuid
                AND native_parent.tombstoned_at IS NULL
            )
            OR (
              SELECT parent_work.status
              FROM rockdev.field_projection_intents AS parent_intent
              JOIN rockdev.field_projection_work AS parent_work
                ON parent_work.intent_id = parent_intent.id
              WHERE parent_intent.target_project_id = intent.target_project_id
                AND parent_intent.source_feature_id =
                  (intent.place_snapshot->>'parentFeatureId')::uuid
              ORDER BY parent_intent.place_aggregate_revision DESC,
                       parent_intent.enqueue_order DESC
              LIMIT 1
            ) IN ('MERGIN_COMMITTED', 'APPLIED')
          )
        ORDER BY
          CASE intent.place_kind
            WHEN 'REGION' THEN 0 WHEN 'AREA' THEN 1
            WHEN 'SECTOR' THEN 2 ELSE 3 END,
          intent.enqueue_order
        FOR UPDATE OF work SKIP LOCKED
        LIMIT 1
      `);
      const candidate = selected.rows[0];
      if (!candidate) {
        await client.query("COMMIT");
        return undefined;
      }
      const lock = await client.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock(hashtextextended($1::text,0)) AS locked",
        [merginProjectPublishLock(candidate.target_project_id)],
      );
      if (lock.rows[0]?.locked !== true) {
        await client.query("ROLLBACK");
        return undefined;
      }
      lockedProjectId = candidate.target_project_id;
      if(await hasUnresolvedPlaceCommand(client,candidate.target_project_id)) {
        await client.query("ROLLBACK");
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))",[merginProjectPublishLock(candidate.target_project_id)]);
        lockedProjectId=undefined;
        return undefined;
      }
      const attemptNumber = candidate.attempt_count + 1;
      if (attemptNumber > 1_000) {
        await this.blockCandidateDuringClaim(
          client,
          candidate,
          "projection_attempt_limit",
        );
        await client.query("COMMIT");
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))", [
          merginProjectPublishLock(candidate.target_project_id),
        ]);
        lockedProjectId = undefined;
        return {
          status: "BLOCKED",
          projectionId: candidate.intent_id,
          failureCode: "projection_attempt_limit",
        };
      }
      const parsedSnapshot = FieldProjectionSnapshotSchema.safeParse(candidate.place_snapshot);
      const snapshot = parsedSnapshot.success ? parsedSnapshot.data : undefined;
      if (!snapshot || digest(snapshot) !== candidate.intent_sha256 ||
          snapshot.projectionIntentId !== candidate.intent_id) {
        await this.blockCandidateDuringClaim(
          client,
          candidate,
          "projection_intent_invalid",
        );
        await client.query("COMMIT");
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))", [
          merginProjectPublishLock(candidate.target_project_id),
        ]);
        lockedProjectId = undefined;
        return {
          status: "BLOCKED",
          projectionId: candidate.intent_id,
          failureCode: "projection_intent_invalid",
        };
      }
      const attemptId = randomUUID();
      const marked = await client.query(`
        UPDATE rockdev.field_projection_work
        SET status = 'PUBLISHING', attempt_count = $2,
            lease_owner = $3, lease_expires_at =
              clock_timestamp() + ($4::text || ' seconds')::interval,
            blocked_reason = NULL, updated_at = clock_timestamp()
        WHERE intent_id = $1 AND status = 'PENDING'
      `, [candidate.intent_id, attemptNumber, this.options.workerInstanceId,
        this.recoverySeconds]);
      if (marked.rowCount !== 1) throw new Error("projection claim became stale");
      const observedVersion = Math.max(0, Number(candidate.last_reconciled_version));
      await client.query(`
        INSERT INTO rockdev.field_projection_attempts (
          id, intent_id, attempt_number, worker_instance_id,
          project_version_observed, input_sha256
        ) VALUES ($1,$2,$3,$4,$5,$6)
      `, [attemptId, candidate.intent_id, attemptNumber, this.options.workerInstanceId,
        observedVersion, candidate.intent_sha256]);
      await client.query("COMMIT");
      return {
        intent_id: candidate.intent_id,
        intent_sha256: candidate.intent_sha256,
        assigned_actor_user_id: candidate.assigned_actor_user_id,
        target_project_id: candidate.target_project_id,
        project_path: candidate.project_path,
        upstream_project_id: candidate.upstream_project_id,
        attempt_number: attemptNumber,
        attempt_id: attemptId,
        place_snapshot: snapshot,
      };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (lockedProjectId) {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))", [
          merginProjectPublishLock(lockedProjectId),
        ]).catch(() => undefined);
      }
      throw error;
    }
  }

  private async blockCandidateDuringClaim(
    client: PoolClient,
    candidate: {
      intent_id: string;
      intent_sha256: string;
      last_reconciled_version: string;
      attempt_count: number;
    },
    failureCode: "projection_attempt_limit" | "projection_intent_invalid",
  ): Promise<void> {
    let attemptNumber = Math.min(1_000, candidate.attempt_count + 1);
    let attemptId: string | undefined;
    if (candidate.attempt_count >= 1_000) {
      const retainedAttempt = await client.query<{ id: string; attempt_number: number }>(`
        SELECT id, attempt_number
        FROM rockdev.field_projection_attempts
        WHERE intent_id = $1
        ORDER BY attempt_number DESC
        LIMIT 1
      `, [candidate.intent_id]);
      attemptId = retainedAttempt.rows[0]?.id;
      attemptNumber = retainedAttempt.rows[0]?.attempt_number ?? 1_000;
    }
    if (!attemptId) {
      attemptId = randomUUID();
      await client.query(`
        INSERT INTO rockdev.field_projection_attempts (
          id, intent_id, attempt_number, worker_instance_id,
          project_version_observed, input_sha256
        ) VALUES ($1,$2,$3,$4,$5,$6)
      `, [attemptId, candidate.intent_id, attemptNumber, this.options.workerInstanceId,
        safeNonnegativeInteger(candidate.last_reconciled_version, "project version"),
        candidate.intent_sha256]);
    }
    const updated = await client.query(`
      UPDATE rockdev.field_projection_work
      SET status = 'BLOCKED', attempt_count = $2, blocked_reason = $3,
          lease_owner = NULL, lease_expires_at = NULL,
          updated_at = clock_timestamp()
      WHERE intent_id = $1 AND status = 'PENDING'
    `, [candidate.intent_id, attemptNumber, failureCode]);
    if (updated.rowCount !== 1) throw new Error("projection terminal claim became stale");
    const receipt = {
      schemaVersion: 1,
      contract: "topomare.rockdev.field-projection-receipt.v1",
      projectionIntentId: candidate.intent_id,
      attemptNumber,
      outcome: "BLOCKED",
      sanitizedReason: failureCode,
    };
    await client.query(`
      INSERT INTO rockdev.field_projection_receipts (
        id, attempt_id, intent_id, outcome, mergin_project_version,
        sanitized_reason, receipt, receipt_sha256
      ) VALUES ($1,$2,$3,'BLOCKED',NULL,$4,$5::jsonb,$6)
      ON CONFLICT (attempt_id, outcome) DO NOTHING
    `, [randomUUID(), attemptId, candidate.intent_id, failureCode,
      JSON.stringify(receipt), digest(receipt)]);
  }

  private async ensureMissingAncestorIntent(client: PoolClient): Promise<void> {
    const missing = await client.query<MissingAncestorRow>(`
      WITH candidate_parents AS (
        SELECT DISTINCT intent.target_project_id, intent.field_schema_version,
               (intent.place_snapshot->>'parentFeatureId')::uuid AS parent_id
        FROM rockdev.field_projection_intents AS intent
        JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id
        WHERE work.status IN ('PENDING', 'PUBLISHING')
          AND intent.place_snapshot->>'parentFeatureId' IS NOT NULL
      )
      SELECT candidate.target_project_id, candidate.field_schema_version,
             parent.id AS container_place_id, parent.kind,
             CASE WHEN parent.parent_id IS NULL THEN NULL ELSE coalesce((
               SELECT field_parent.source_feature_id
               FROM rockdev.development_place_containers AS field_parent
               WHERE field_parent.id = parent.parent_id
                 AND field_parent.source_kind = 'MERGIN'
                 AND field_parent.source_project_id = candidate.target_project_id
             ), parent.parent_id) END AS parent_id,
             parent.name, parent.lifecycle, parent.aggregate_revision,
             parent.geometry_revision, coalesce(parent.created_by,parent.projection_actor_user_id) AS created_by, parent.updated_at,
             ST_AsGeoJSON(parent.label_point,9,0)::jsonb AS location
      FROM candidate_parents AS candidate
      JOIN rockdev.development_place_containers AS parent ON parent.id = candidate.parent_id
      WHERE parent.tombstoned_at IS NULL
        AND NOT EXISTS (
          SELECT 1
          FROM rockdev.development_place_containers AS native_parent
          WHERE native_parent.source_project_id = candidate.target_project_id
            AND native_parent.source_feature_id = candidate.parent_id
            AND native_parent.tombstoned_at IS NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM rockdev.field_projection_intents AS projected
          WHERE projected.target_project_id = candidate.target_project_id
            AND projected.source_feature_id = parent.id
            AND projected.place_aggregate_revision = parent.aggregate_revision
        )
      ORDER BY parent.depth, parent.id
      LIMIT 100
    `);
    for (const parent of missing.rows) {
      const intentId = randomUUID();
      const snapshot = FieldProjectionSnapshotV4Schema.parse({
        schemaVersion: 4,
        fieldSchemaVersion: parent.field_schema_version,
        projectionIntentId: intentId,
        sourceFeatureId: parent.container_place_id,
        kind: parent.kind,
        parentFeatureId: parent.parent_id,
        name: parent.name,
        lifecycle: parent.lifecycle,
        aggregateRevision: safePositiveInteger(parent.aggregate_revision, "aggregate revision"),
        geometryRevision: safePositiveInteger(parent.geometry_revision, "geometry revision"),
        notes: null,
        location: parent.location,
        observedAt: parent.updated_at.toISOString(),
      });
      const inserted = await client.query<{ id: string }>(`
        INSERT INTO rockdev.field_projection_intents (
          id, target_project_id, field_schema_version, container_place_id,
          place_kind, place_aggregate_revision, place_geometry_revision,
          source_feature_id, assigned_actor_user_id, place_snapshot, intent_sha256
        ) VALUES ($1,$2,$10,$3,$4,$5,$6,$3,$7,$8::jsonb,$9)
        ON CONFLICT (target_project_id, source_feature_id, place_aggregate_revision)
        DO NOTHING RETURNING id
      `, [intentId, parent.target_project_id, parent.container_place_id, parent.kind,
        snapshot.aggregateRevision, snapshot.geometryRevision, parent.created_by,
        JSON.stringify(snapshot), digest(snapshot), parent.field_schema_version]);
      if (inserted.rows[0]) {
        await client.query(
          "INSERT INTO rockdev.field_projection_work (intent_id) VALUES ($1)",
          [inserted.rows[0].id],
        );
      }
    }
  }

  private async complete(
    client: PoolClient,
    claim: ProjectionClaim,
    publication: MerginOfflinePublication,
  ): Promise<void> {
    await client.query("BEGIN");
    try {
      const updated = await client.query(`
        UPDATE rockdev.field_projection_work
        SET status = 'MERGIN_COMMITTED', mergin_project_version = $2,
            committed_at = clock_timestamp(), lease_owner = NULL,
            lease_expires_at = NULL, blocked_reason = NULL,
            updated_at = clock_timestamp()
        WHERE intent_id = $1 AND status = 'PUBLISHING'
          AND lease_owner = $3
      `, [claim.intent_id, publication.projectVersion, this.options.workerInstanceId]);
      if (updated.rowCount !== 1) throw new Error("projection publication completion became stale");
      const receipt = {
        schemaVersion: 1,
        contract: "topomare.rockdev.field-projection-receipt.v1",
        projectionIntentId: claim.intent_id,
        attemptNumber: claim.attempt_number,
        outcome: "MERGIN_COMMITTED",
        merginProjectVersion: publication.projectVersion,
        publicationAuthor: publication.author,
      };
      await this.insertReceipt(client, claim, "MERGIN_COMMITTED", receipt,
        publication.projectVersion, null);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }

  private async retry(client: PoolClient, claim: ProjectionClaim, code: string): Promise<void> {
    const seconds = Math.min(
      this.retryMaximumSeconds,
      this.retryBaseSeconds * 2 ** Math.min(20, Math.max(0, claim.attempt_number - 1)),
    );
    await client.query("BEGIN");
    try {
      await client.query(`
        UPDATE rockdev.field_projection_work
        SET status = 'PENDING', next_attempt_at =
              clock_timestamp() + ($2::text || ' seconds')::interval,
            lease_owner = NULL, lease_expires_at = NULL,
            blocked_reason = NULL, updated_at = clock_timestamp()
        WHERE intent_id = $1 AND status = 'PUBLISHING'
      `, [claim.intent_id, seconds]);
      const receipt = {
        schemaVersion: 1,
        contract: "topomare.rockdev.field-projection-receipt.v1",
        projectionIntentId: claim.intent_id,
        attemptNumber: claim.attempt_number,
        outcome: "RETRY",
        sanitizedReason: code,
        retryAfterSeconds: seconds,
      };
      await this.insertReceipt(client, claim, "RETRY", receipt, null, code);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }

  private async block(client: PoolClient, claim: ProjectionClaim, code: string): Promise<void> {
    await client.query("BEGIN");
    try {
      await client.query(`
        UPDATE rockdev.field_projection_work
        SET status = 'BLOCKED', blocked_reason = $2,
            lease_owner = NULL, lease_expires_at = NULL,
            updated_at = clock_timestamp()
        WHERE intent_id = $1 AND status = 'PUBLISHING'
      `, [claim.intent_id, code]);
      const receipt = {
        schemaVersion: 1,
        contract: "topomare.rockdev.field-projection-receipt.v1",
        projectionIntentId: claim.intent_id,
        attemptNumber: claim.attempt_number,
        outcome: "BLOCKED",
        sanitizedReason: code,
      };
      await this.insertReceipt(client, claim, "BLOCKED", receipt, null, code);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }

  private async insertReceipt(
    client: PoolClient,
    claim: ProjectionClaim,
    outcome: "RETRY" | "MERGIN_COMMITTED" | "BLOCKED",
    receipt: unknown,
    projectVersion: number | null,
    reason: string | null,
  ): Promise<void> {
    await client.query(`
      INSERT INTO rockdev.field_projection_receipts (
        id, attempt_id, intent_id, outcome, mergin_project_version,
        sanitized_reason, receipt, receipt_sha256
      ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
      ON CONFLICT (attempt_id, outcome) DO NOTHING
    `, [randomUUID(), claim.attempt_id, claim.intent_id, outcome, projectVersion,
      reason, JSON.stringify(receipt), digest(receipt)]);
  }
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function retryFailureCode(error: unknown): string {
  const name = error instanceof Error ? error.constructor.name.toLowerCase() : "unexpected";
  return `retry_${name.replaceAll(/[^a-z0-9_-]/gu, "_").slice(0, 100)}`;
}

function safePositiveInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) throw new Error(`${label} is invalid`);
  return parsed;
}

function safeNonnegativeInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`${label} is invalid`);
  return parsed;
}
