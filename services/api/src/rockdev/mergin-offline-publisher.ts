import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  canonicalJson,
  GeoJsonPointSchema,
  RockdevOfflineSyncBatchV1Schema,
  RockdevOfflineSyncBatchV2Schema,
  RockdevOfflineSyncBatchV3Schema,
  type RockdevOfflineOperationV2,
  type RockdevOfflineOperationV3,
  type RockdevOfflineSyncBatchV1,
  type RockdevOfflineSyncBatchV2,
  type RockdevOfflineSyncBatchV3,
} from "@topomare/rockdev-contracts";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { MerginCredentialLeaseProvider } from "../platform-mergin-credential-lease-provider.js";
import { hasUnresolvedPlaceCommand } from "./mergin-publication-guards.js";

const GEOPACKAGE_PATH = "rockdev.gpkg";
const MAXIMUM_JSON_BYTES = 8 * 1024 * 1024;
const MAXIMUM_GEOPACKAGE_BYTES = 32 * 1024 * 1024;

export function merginProjectPublishLock(projectId: string): string {
  return `rockdev:mergin-project-publish:${projectId}`;
}

export const ProjectSnapshotSchema = z.object({
  id: z.string().uuid(),
  namespace: z.string().min(1).max(255),
  name: z.string().min(1).max(255),
  version: z.string().regex(/^v(?:0|[1-9][0-9]*)$/u),
  files: z.array(z.object({
    path: z.string().min(1).max(1_000),
    checksum: z.string().regex(/^[a-f0-9]{40}$/u),
    size: z.number().int().nonnegative().safe(),
  }).passthrough()).max(100_000),
}).passthrough();

export const LoginSchema = z.object({
  username: z.string().min(1).max(255),
  session: z.object({ token: z.string().min(1).max(8_192) }).passthrough(),
}).passthrough();

interface OfflineObjectRow {
  object_id: string;
  relative_path: string;
  sha256: string;
  byte_size: string;
  mime_type: string;
  bytes: Buffer;
}

interface ClaimedBatch {
  id: string;
  actor_user_id: string;
  project_id: string;
  project_path: string;
  upstream_project_id: string;
  base_project_version: string;
  sync_schema_version: number;
  payload: unknown;
  objects: OfflineObjectRow[];
}

export type OfflineSyncBatch = RockdevOfflineSyncBatchV1 | RockdevOfflineSyncBatchV2 |
  RockdevOfflineSyncBatchV3;

export interface MerginOfflinePublication {
  projectVersion: number;
  author: string;
}

export interface MerginOfflinePublisherTransport {
  publish(input: {
    projectPath: string;
    upstreamProjectId: string;
    credential: { login: string; password: string; expiresAt: string };
    batch: OfflineSyncBatch;
    objects: OfflineObjectRow[];
  }): Promise<MerginOfflinePublication>;
}

export const FieldProjectionSnapshotSchema = z.object({
  schemaVersion: z.literal(2),
  fieldSchemaVersion: z.literal("rockdev-field-v2"),
  projectionIntentId: z.string().uuid(),
  sourceFeatureId: z.string().uuid(),
  kind: z.enum(["REGION", "AREA", "SECTOR", "BOULDER"]),
  parentFeatureId: z.string().uuid().nullable(),
  name: z.string().trim().min(1).max(240),
  lifecycle: z.enum([
    "POTENTIAL_UNVISITED", "SCOUTED", "BUSTED",
    "DEVELOPMENT_STARTED", "DEVELOPMENT_ADVANCED", "ARCHIVED",
  ]),
  aggregateRevision: z.number().int().positive().safe(),
  geometryRevision: z.number().int().positive().safe(),
  notes: z.string().trim().max(10_000).nullable(),
  location: GeoJsonPointSchema.nullable(),
  observedAt: z.string().datetime({ offset: true }),
}).strict().superRefine((place, context) => {
  if ((place.kind === "REGION") !== (place.parentFeatureId === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["parentFeatureId"],
      message: "only Regions omit a projection parent" });
  }
  if (place.kind !== "BOULDER" && (place.notes !== null || place.location === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom,
      message: "projection containers require a point and cannot carry Boulder notes" });
  }
});
export type FieldProjectionSnapshot = z.infer<typeof FieldProjectionSnapshotSchema>;

export interface MerginFieldProjectionTransport {
  publishProjection(input: {
    projectPath: string;
    upstreamProjectId: string;
    credential: { login: string; password: string; expiresAt: string };
    intentId: string;
    intentSha256: string;
    snapshot: FieldProjectionSnapshot;
  }): Promise<MerginOfflinePublication>;
}

export type MerginOfflinePublisherResult =
  | { status: "IDLE" }
  | { status: "PUBLISHED"; batchId: string; projectVersion: number }
  | { status: "RETRY"; batchId: string; failureCode: string }
  | { status: "FAILED"; batchId: string; failureCode: string };

export class TerminalPublicationError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

export class PublicationCommitUncertainError extends Error {
  override readonly name = "PublicationCommitUncertainError";

  constructor(message: string, readonly cause: unknown) {
    super(message);
  }
}

export function offlineBatchMarkerPath(batchId: string): string {
  return `offline-batches/${batchId}.json`;
}

export function offlineBatchMarkerBytes(batch: OfflineSyncBatch): Buffer {
  return Buffer.from(JSON.stringify({
    schemaVersion: batch.schemaVersion,
    contract: batch.contract,
    batchId: batch.batchId,
    requestSha256: createHash("sha256").update(canonicalJson(batch)).digest("hex"),
  }), "utf8");
}

export function projectionIntentMarkerPath(intentId: string): string {
  return `projection-intents/${intentId}.json`;
}

export function projectionIntentMarkerBytes(input: {
  intentId: string;
  intentSha256: string;
  sourceFeatureId: string;
}): Buffer {
  return Buffer.from(JSON.stringify({
    schemaVersion: 1,
    contract: "topomare.rockdev.field-projection-marker.v1",
    projectionIntentId: input.intentId,
    intentSha256: input.intentSha256,
    sourceFeatureId: input.sourceFeatureId,
  }), "utf8");
}

export class MerginOfflinePublisherService {
  constructor(
    private readonly pool: Pool,
    private readonly leaseProvider: MerginCredentialLeaseProvider,
    private readonly transport: MerginOfflinePublisherTransport,
    private readonly recoverySeconds = 300,
  ) {}

  async runOnce(): Promise<MerginOfflinePublisherResult> {
    const client = await this.pool.connect();
    let claim: ClaimedBatch | undefined;
    try {
      claim = await this.claimNext(client);
      if (!claim) return { status: "IDLE" };
      let batch: OfflineSyncBatch;
      try {
        batch = parseOfflineBatch(claim.payload);
      } catch {
        throw new TerminalPublicationError("contract_invalid", "offline batch payload is invalid");
      }
      const lease = await this.leaseProvider.lease(claim.actor_user_id, claim.project_id);
      const publication = await this.transport.publish({
        projectPath: claim.project_path,
        upstreamProjectId: claim.upstream_project_id,
        credential: {
          login: lease.login,
          password: lease.password,
          expiresAt: lease.expiresAt,
        },
        batch,
        objects: claim.objects,
      });
      await this.complete(client, claim, batch, publication);
      return {
        status: "PUBLISHED",
        batchId: claim.id,
        projectVersion: publication.projectVersion,
      };
    } catch (error) {
      if (!claim) throw error;
      const terminal = error instanceof TerminalPublicationError;
      const code = terminal ? error.code : classifyRetryFailure(error);
      if (terminal) await this.fail(client, claim, code);
      return { status: terminal ? "FAILED" : "RETRY", batchId: claim.id, failureCode: code };
    } finally {
      if (claim) {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text, 0))", [
          merginProjectPublishLock(claim.project_id),
        ]).catch(() => undefined);
      }
      client.release();
    }
  }

  private async claimNext(client: PoolClient): Promise<ClaimedBatch | undefined> {
    let lockedProjectId: string | undefined;
    await client.query("BEGIN");
    try {
      const capability = await client.query<{
        offline_sync_v2: boolean;
        field_projection_v1: boolean;
        place_commands: boolean;
      }>(
        `SELECT
           to_regclass('rockdev.offline_submission_attempt_evidence') IS NOT NULL
           AND to_regclass('rockdev.offline_sync_receipts_v2') IS NOT NULL
           AS offline_sync_v2,
           to_regclass('rockdev.field_projection_intents') IS NOT NULL
           AND to_regclass('rockdev.field_projection_work') IS NOT NULL
           AS field_projection_v1,
           to_regclass('rockdev.place_mergin_commands') IS NOT NULL AS place_commands`,
      );
      const offlineSyncV2 = capability.rows[0]?.offline_sync_v2 === true;
      const commandPublishingGuard=capability.rows[0]?.place_commands===true?`AND NOT EXISTS(
        SELECT 1 FROM rockdev.place_mergin_commands command
        JOIN rockdev.current_place_mergin_command_status state ON state.command_id=command.id
        WHERE command.source_project_id=batch.project_id AND state.status IN ('publishing','committed'))`:"";
      const projectionPublishingGuard = capability.rows[0]?.field_projection_v1 === true
        ? `AND NOT EXISTS (
              SELECT 1
              FROM rockdev.field_projection_work AS projection_work
              JOIN rockdev.field_projection_intents AS projection_intent
                ON projection_intent.id = projection_work.intent_id
              WHERE projection_intent.target_project_id = batch.project_id
                AND projection_work.status = 'PUBLISHING'
            )`
        : "";
      const selected = await client.query<Omit<ClaimedBatch, "objects">>(
        offlineSyncV2 ? `
          SELECT batch.id, batch.actor_user_id, batch.project_id, batch.payload,
                 batch.base_project_version, batch.sync_schema_version,
                 project.project_path, project.upstream_project_id
          FROM rockdev.offline_sync_batches AS batch
          JOIN rockdev.mergin_projects AS project ON project.id = batch.project_id
          WHERE (
              (batch.stage = 'QUEUED'
                AND (batch.sync_schema_version = 1
                  OR batch.submission_state = 'NEVER_ATTEMPTED'))
              OR (batch.stage = 'PUBLISHING'
                AND (batch.sync_schema_version = 1
                  OR batch.submission_state = 'SUBMISSION_ATTEMPTED')
                AND batch.publishing_started_at < clock_timestamp() - ($1::text || ' seconds')::interval)
            )
            AND project.enabled
            AND NOT EXISTS (
              SELECT 1 FROM rockdev.offline_sync_batches AS publishing_batch
              WHERE publishing_batch.project_id = batch.project_id
                AND publishing_batch.stage = 'PUBLISHING'
                AND publishing_batch.id <> batch.id
            )
            ${projectionPublishingGuard}
            ${commandPublishingGuard}
            AND NOT EXISTS (
              SELECT 1 FROM rockdev.offline_sync_objects AS object
              WHERE object.batch_id = batch.id AND object.bytes IS NULL
            )
          ORDER BY batch.accepted_at, batch.id
          FOR UPDATE OF batch SKIP LOCKED
          LIMIT 1
        ` : `
          SELECT batch.id, batch.actor_user_id, batch.project_id, batch.payload,
                 batch.base_project_version, 1::smallint AS sync_schema_version,
                 project.project_path, project.upstream_project_id
          FROM rockdev.offline_sync_batches AS batch
          JOIN rockdev.mergin_projects AS project ON project.id = batch.project_id
          WHERE (
              batch.stage = 'QUEUED'
              OR (batch.stage = 'PUBLISHING'
                AND batch.publishing_started_at < clock_timestamp() - ($1::text || ' seconds')::interval)
            )
            AND project.enabled
            AND NOT EXISTS (
              SELECT 1 FROM rockdev.offline_sync_batches AS publishing_batch
              WHERE publishing_batch.project_id = batch.project_id
                AND publishing_batch.stage = 'PUBLISHING'
                AND publishing_batch.id <> batch.id
            )
            ${projectionPublishingGuard}
            ${commandPublishingGuard}
            AND NOT EXISTS (
              SELECT 1 FROM rockdev.offline_sync_objects AS object
              WHERE object.batch_id = batch.id AND object.bytes IS NULL
            )
          ORDER BY batch.accepted_at, batch.id
          FOR UPDATE OF batch SKIP LOCKED
          LIMIT 1
        `,
        [this.recoverySeconds],
      );
      const candidate = selected.rows[0];
      if (!candidate) {
        await client.query("COMMIT");
        return undefined;
      }
      const lock = await client.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock(hashtextextended($1::text, 0)) AS locked",
        [merginProjectPublishLock(candidate.project_id)],
      );
      if (!lock.rows[0]?.locked) {
        await client.query("ROLLBACK");
        return undefined;
      }
      lockedProjectId = candidate.project_id;
      if(await hasUnresolvedPlaceCommand(client,candidate.project_id)) {
        await client.query("ROLLBACK");
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))",[merginProjectPublishLock(candidate.project_id)]);
        lockedProjectId=undefined;
        return undefined;
      }
      const marked = offlineSyncV2
        ? await client.query<{ submission_attempted_at: Date | null }>(`
          UPDATE rockdev.offline_sync_batches
          SET stage = 'PUBLISHING', publishing_started_at = clock_timestamp(),
              submission_state = CASE WHEN sync_schema_version IN (2, 3)
                THEN 'SUBMISSION_ATTEMPTED'::rockdev.offline_submission_state
                ELSE submission_state END,
              submission_attempted_at = CASE WHEN sync_schema_version IN (2, 3)
                THEN COALESCE(submission_attempted_at, clock_timestamp())
                ELSE submission_attempted_at END
          WHERE id = $1
          RETURNING submission_attempted_at
        `, [candidate.id])
        : await client.query<{ submission_attempted_at: Date | null }>(`
          UPDATE rockdev.offline_sync_batches
          SET stage = 'PUBLISHING', publishing_started_at = clock_timestamp()
          WHERE id = $1
          RETURNING NULL::timestamptz AS submission_attempted_at
        `, [candidate.id]);
      if (candidate.sync_schema_version === 2 || candidate.sync_schema_version === 3) {
        const attemptedAt = marked.rows[0]?.submission_attempted_at;
        if (!attemptedAt) throw new Error("v2 offline attempt timestamp was not recorded");
        const evidence = {
          batchId: candidate.id,
          projectVersionObserved: safeDatabaseInteger(
            candidate.base_project_version,
            "offline base project version",
          ),
          attemptedAt: attemptedAt.toISOString(),
        };
        await client.query(
          `
            INSERT INTO rockdev.offline_submission_attempt_evidence (
              id, batch_id, project_version_observed, attempted_at, evidence_sha256
            ) VALUES ($1, $2, $3, $4, $5)
            ON CONFLICT (batch_id) DO NOTHING
          `,
          [randomUUID(), candidate.id, evidence.projectVersionObserved,
            evidence.attemptedAt,
            createHash("sha256").update(canonicalJson(evidence)).digest("hex")],
        );
      }
      const objects = await client.query<OfflineObjectRow>(
        `
          SELECT object_id, relative_path, sha256, byte_size::text, mime_type, bytes
          FROM rockdev.offline_sync_objects
          WHERE batch_id = $1
          ORDER BY relative_path, object_id
        `,
        [candidate.id],
      );
      await client.query("COMMIT");
      return { ...candidate, objects: objects.rows };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (lockedProjectId) {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text, 0))", [
          merginProjectPublishLock(lockedProjectId),
        ]).catch(() => undefined);
      }
      throw error;
    }
  }

  private async complete(
    client: PoolClient,
    claim: ClaimedBatch,
    batch: OfflineSyncBatch,
    publication: MerginOfflinePublication,
  ): Promise<void> {
    await client.query("BEGIN");
    try {
      const updated = await client.query(
        `
          UPDATE rockdev.offline_sync_batches
          SET stage = 'MERGIN_COMMITTED', mergin_project_version = $2,
              mergin_committed_at = clock_timestamp()
          WHERE id = $1 AND stage = 'PUBLISHING'
        `,
        [claim.id, publication.projectVersion],
      );
      if (updated.rowCount !== 1) throw new Error("offline publication completion became stale");
      for (const operation of batch.operations) {
        if (operation.kind !== "TOPO_CONTRIBUTION") continue;
        const object = batch.objects.find((candidate) =>
          candidate.objectId === operation.recordingObjectId);
        if (!object) throw new Error("topo recording object disappeared from validated batch");
        await client.query(
          `
            INSERT INTO rockdev.topo_line_contributions (
              id, line_id, offline_batch_id, actor_user_id, device_id,
              recording_object_id, base_session_ulid, base_reset_start_id,
              base_history_position, background_pixel_sha256, recording_sha256,
              state
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'LAYER_PENDING')
            ON CONFLICT (id) DO NOTHING
          `,
          [operation.contributionId, operation.lineId, claim.id, claim.actor_user_id,
            batch.deviceId, operation.recordingObjectId, operation.baseSessionUlid,
            operation.baseResetStartId, operation.baseHistoryPosition,
            operation.backgroundPixelSha256, object.sha256],
        );
        await client.query(
          `
            INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
            VALUES ('drawpile.topo_contribution.replay', $1, $2::jsonb)
          `,
          [operation.contributionId, JSON.stringify({
            contributionId: operation.contributionId,
            lineId: operation.lineId,
            drawingDocumentId: operation.drawingDocumentId,
            idempotencyKey: `drawpile-contribution:${operation.contributionId}`,
          })],
        );
      }
      if (batch.schemaVersion === 2) {
        await this.recordV2Receipt(client, claim, batch, {
          terminalStage: "MERGIN_COMMITTED",
          merginProjectVersion: publication.projectVersion,
          publicationAuthor: publication.author,
        });
      }
      if (batch.schemaVersion === 3) {
        await this.recordV3Receipt(client, claim, batch, {
          terminalStage: "MERGIN_COMMITTED",
          merginProjectVersion: publication.projectVersion,
          publicationAuthor: publication.author,
        });
      }
      await client.query(
        `
          INSERT INTO rockdev.audit_events (
            actor_user_id, actor_service, action, target_type, target_id, detail
          ) VALUES ($1, 'rockdev-mergin-offline-publisher',
            'rockdev.offline.batch.mergin_committed',
            'rockdev.offline_sync_batch', $2, $3::jsonb)
        `,
        [claim.actor_user_id, claim.id, JSON.stringify({
          projectId: claim.project_id,
          projectVersion: publication.projectVersion,
          merginAuthor: publication.author,
        })],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }

  private async fail(client: PoolClient, claim: ClaimedBatch, code: string): Promise<void> {
    await client.query("BEGIN");
    try {
      const updated = await client.query(
        `
          UPDATE rockdev.offline_sync_batches
          SET stage = 'FAILED', finalized_at = clock_timestamp(), failure_code = $2
          WHERE id = $1 AND stage = 'PUBLISHING'
        `,
        [claim.id, code],
      );
      if (updated.rowCount === 1) {
        if (claim.sync_schema_version === 2) {
          const batch = RockdevOfflineSyncBatchV2Schema.parse(claim.payload);
          await this.recordV2Receipt(client, claim, batch, {
            terminalStage: "FAILED",
            failureCode: code,
          });
        }
        if (claim.sync_schema_version === 3) {
          const batch = RockdevOfflineSyncBatchV3Schema.parse(claim.payload);
          await this.recordV3Receipt(client, claim, batch, {
            terminalStage: "FAILED",
            failureCode: code,
          });
        }
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }

  private async recordV2Receipt(
    client: PoolClient,
    claim: ClaimedBatch,
    batch: RockdevOfflineSyncBatchV2,
    result: {
      terminalStage: "MERGIN_COMMITTED" | "FAILED";
      merginProjectVersion?: number;
      publicationAuthor?: string;
      failureCode?: string;
    },
  ): Promise<void> {
    const attempt = await client.query<{ id: string }>(
      "SELECT id FROM rockdev.offline_submission_attempt_evidence WHERE batch_id = $1",
      [claim.id],
    );
    if (!attempt.rows[0]) throw new Error("v2 offline attempt evidence is unavailable");
    const orderedOperationsSha256 = createHash("sha256")
      .update(canonicalJson(batch.operations)).digest("hex");
    const receipt = {
      schemaVersion: 2,
      contract: "topomare.rockdev.offline-sync-receipt.v2",
      batchId: batch.batchId,
      orderedOperationsSha256,
      attemptedEvidenceId: attempt.rows[0].id,
      terminalStage: result.terminalStage,
      ...(result.merginProjectVersion === undefined ? {} : {
        merginProjectVersion: result.merginProjectVersion,
      }),
      ...(result.publicationAuthor === undefined ? {} : {
        publicationAuthor: result.publicationAuthor,
      }),
      ...(result.failureCode === undefined ? {} : { failureCode: result.failureCode }),
    };
    await client.query(
      `
        INSERT INTO rockdev.offline_sync_receipts_v2 (
          id, batch_id, ordered_operations_sha256, attempted_evidence_id,
          terminal_stage, mergin_project_version, receipt, receipt_sha256
        ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)
        ON CONFLICT (batch_id) DO NOTHING
      `,
      [randomUUID(), claim.id, orderedOperationsSha256, attempt.rows[0].id,
        result.terminalStage, result.merginProjectVersion ?? null, JSON.stringify(receipt),
        createHash("sha256").update(canonicalJson(receipt)).digest("hex")],
    );
  }

  private async recordV3Receipt(
    client: PoolClient,
    claim: ClaimedBatch,
    batch: RockdevOfflineSyncBatchV3,
    result: {
      terminalStage: "MERGIN_COMMITTED" | "FAILED";
      merginProjectVersion?: number;
      publicationAuthor?: string;
      failureCode?: string;
    },
  ): Promise<void> {
    const orderedOperationsSha256 = createHash("sha256")
      .update(canonicalJson(batch.operations)).digest("hex");
    const receipt = {
      schemaVersion: 3,
      contract: "topomare.rockdev.offline-sync-receipt.v3",
      batchId: batch.batchId,
      orderedOperationsSha256,
      terminalStage: result.terminalStage,
      ...(result.merginProjectVersion === undefined ? {} : {
        merginProjectVersion: result.merginProjectVersion,
      }),
      ...(result.publicationAuthor === undefined ? {} : {
        publicationAuthor: result.publicationAuthor,
      }),
      ...(result.failureCode === undefined ? {} : { failureCode: result.failureCode }),
    };
    await client.query(`
      INSERT INTO rockdev.offline_sync_receipts_v3 (
        id, batch_id, ordered_operations_sha256, terminal_stage,
        mergin_project_version, receipt, receipt_sha256
      ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
      ON CONFLICT (batch_id) DO NOTHING
    `, [randomUUID(), claim.id, orderedOperationsSha256, result.terminalStage,
      result.merginProjectVersion ?? null, JSON.stringify(receipt),
      createHash("sha256").update(canonicalJson(receipt)).digest("hex")]);
  }
}

export class MerginCeOfflinePublisherTransport implements
  MerginOfflinePublisherTransport, MerginFieldProjectionTransport {
  private readonly origin: string;

  constructor(origin: string, private readonly timeoutMs = 15_000, private readonly fetchImplementation: typeof fetch = fetch) {
    const url = new URL(origin);
    if (url.username || url.password || url.search || url.hash ||
        !["http:", "https:"].includes(url.protocol) || url.pathname !== "/") {
      throw new Error("Mergin publisher origin must be one credential-free HTTP(S) origin");
    }
    this.origin = url.origin;
  }

  async publish(input: {
    projectPath: string;
    upstreamProjectId: string;
    credential: { login: string; password: string; expiresAt: string };
    batch: OfflineSyncBatch;
    objects: OfflineObjectRow[];
  }): Promise<MerginOfflinePublication> {
    if (Date.parse(input.credential.expiresAt) <= Date.now() + 5_000) {
      throw new Error("Mergin credential lease is too close to expiry");
    }
    const [namespace, projectName, extra] = input.projectPath.split("/");
    if (!namespace || !projectName || extra) {
      throw new TerminalPublicationError("project_contract_invalid", "Mergin project path is invalid");
    }
    const login = LoginSchema.parse(await this.json("v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ login: input.credential.login, password: input.credential.password }),
      headers: { "content-type": "application/json" },
      maximumBytes: 16_384,
    }));
    if (login.username !== input.credential.login) {
      throw new TerminalPublicationError("lease_identity_mismatch", "Mergin login identity differs from its lease");
    }
    const token = login.session.token;
    const projectUrl = `v1/project/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}`;
    const snapshot = ProjectSnapshotSchema.parse(await this.json(projectUrl, {
      token,
      maximumBytes: MAXIMUM_JSON_BYTES,
    }));
    if (snapshot.id !== input.upstreamProjectId || snapshot.namespace !== namespace ||
        snapshot.name !== projectName) {
      throw new TerminalPublicationError("project_identity_mismatch", "Mergin project identity differs from RockDev registration");
    }
    const markerPath = offlineBatchMarkerPath(input.batch.batchId);
    const marker = offlineBatchMarkerBytes(input.batch);
    const existingMarker = snapshot.files.find((file) => file.path === markerPath);
    if (existingMarker) {
      if (existingMarker.size !== marker.byteLength || existingMarker.checksum !== sha1(marker)) {
        throw new TerminalPublicationError(
          "publication_marker_conflict",
          "Existing offline publication marker differs from the retained batch",
        );
      }
      const markerQuery = new URLSearchParams({ file: markerPath, version: snapshot.version });
      const retainedMarker = await this.bytes(
        `v1/project/raw/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}?${markerQuery.toString()}`,
        { token, maximumBytes: 4_096 },
      );
      if (!retainedMarker.equals(marker)) {
        throw new TerminalPublicationError(
          "publication_marker_conflict",
          "Existing offline publication marker bytes differ from the retained batch",
        );
      }
      return { projectVersion: versionNumber(snapshot.version), author: login.username };
    }
    const gpkgManifest = snapshot.files.find((file) => file.path === GEOPACKAGE_PATH);
    if (!gpkgManifest) {
      throw new TerminalPublicationError("geopackage_unavailable", "Mergin field GeoPackage is unavailable");
    }
    for (const object of input.objects) {
      if (snapshot.files.some((file) => file.path === object.relative_path)) {
        throw new TerminalPublicationError("attachment_identity_conflict", "offline attachment path already exists");
      }
    }
    const query = new URLSearchParams({ file: GEOPACKAGE_PATH, version: snapshot.version });
    const gpkg = await this.bytes(
      `v1/project/raw/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}?${query.toString()}`,
      { token, maximumBytes: MAXIMUM_GEOPACKAGE_BYTES },
    );
    if (gpkg.byteLength !== gpkgManifest.size || sha1(gpkg) !== gpkgManifest.checksum) {
      throw new Error("downloaded Mergin GeoPackage differs from its manifest");
    }
    const workspace = await mkdtemp(join(tmpdir(), "rockdev-offline-publish-"));
    try {
      const path = join(workspace, GEOPACKAGE_PATH);
      await writeFile(path, gpkg, { mode: 0o600 });
      const database = new DatabaseSync(path, { allowExtension: false });
      try { applyOfflineOperations(database, input.batch.operations, input.batch.objects); }
      finally { database.close(); }
      const updatedGeoPackage = await readFile(path);
      const uploads = [
        { path: GEOPACKAGE_PATH, bytes: updatedGeoPackage, change: "updated" as const },
        { path: markerPath, bytes: marker, change: "added" as const },
        ...input.objects.map((object) => ({
          path: object.relative_path,
          bytes: object.bytes,
          change: "added" as const,
        })),
      ].map((upload) => ({ ...upload, chunkId: randomUUID() }));
      const changes = {
        added: uploads.filter((upload) => upload.change === "added").map(descriptor),
        updated: uploads.filter((upload) => upload.change === "updated").map(descriptor),
        removed: [],
      };
      const started = z.object({ transaction: z.string().uuid() }).passthrough().parse(
        await this.json(`v1/project/push/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}`, {
          method: "POST",
          token,
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ version: snapshot.version, changes }),
          maximumBytes: 16_384,
        }),
      );
      for (const upload of uploads) {
        await this.json(
          `v1/project/push/chunk/${encodeURIComponent(started.transaction)}/${encodeURIComponent(upload.chunkId)}`,
          {
            method: "POST",
            token,
            headers: { "content-type": "application/octet-stream" },
            body: Buffer.from(upload.bytes),
            maximumBytes: 16_384,
          },
        );
      }
      try {
        await this.json(`v1/project/push/finish/${encodeURIComponent(started.transaction)}`, {
          method: "POST",
          token,
          maximumBytes: 16_384,
        });
        const committed = ProjectSnapshotSchema.parse(await this.json(projectUrl, {
          token,
          maximumBytes: MAXIMUM_JSON_BYTES,
        }));
        const committedVersion = versionNumber(committed.version);
        const committedMarker = committed.files.find((file) => file.path === markerPath);
        if (committedVersion !== versionNumber(snapshot.version) + 1 ||
            committedMarker?.size !== marker.byteLength ||
            committedMarker.checksum !== sha1(marker)) {
          throw new Error("Mergin did not expose the committed offline batch version");
        }
        return { projectVersion: committedVersion, author: login.username };
      } catch (error) {
        throw new PublicationCommitUncertainError(
          "Mergin offline publication may have committed",
          error,
        );
      }
    } finally {
      try {
        await rm(workspace, { recursive: true, force: true });
      } catch (error) {
        throw new PublicationCommitUncertainError(
          "Mergin offline publication cleanup obscured its commit state",
          error,
        );
      }
    }
  }

  async publishProjection(input: {
    projectPath: string;
    upstreamProjectId: string;
    credential: { login: string; password: string; expiresAt: string };
    intentId: string;
    intentSha256: string;
    snapshot: FieldProjectionSnapshot;
  }): Promise<MerginOfflinePublication> {
    const projection = FieldProjectionSnapshotSchema.parse(input.snapshot);
    if (projection.projectionIntentId !== input.intentId ||
        createHash("sha256").update(canonicalJson(projection)).digest("hex") !==
          input.intentSha256) {
      throw new TerminalPublicationError(
        "projection_intent_invalid",
        "Projection snapshot does not match its retained intent",
      );
    }
    if (Date.parse(input.credential.expiresAt) <= Date.now() + 5_000) {
      throw new Error("Mergin credential lease is too close to expiry");
    }
    const [namespace, projectName, extra] = input.projectPath.split("/");
    if (!namespace || !projectName || extra) {
      throw new TerminalPublicationError("project_contract_invalid", "Mergin project path is invalid");
    }
    const login = LoginSchema.parse(await this.json("v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ login: input.credential.login, password: input.credential.password }),
      headers: { "content-type": "application/json" },
      maximumBytes: 16_384,
    }));
    if (login.username !== input.credential.login) {
      throw new TerminalPublicationError(
        "lease_identity_mismatch",
        "Mergin login identity differs from its lease",
      );
    }
    const token = login.session.token;
    const projectUrl = `v1/project/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}`;
    const snapshot = ProjectSnapshotSchema.parse(await this.json(projectUrl, {
      token,
      maximumBytes: MAXIMUM_JSON_BYTES,
    }));
    if (snapshot.id !== input.upstreamProjectId || snapshot.namespace !== namespace ||
        snapshot.name !== projectName) {
      throw new TerminalPublicationError(
        "project_identity_mismatch",
        "Mergin project identity differs from Rockdev registration",
      );
    }
    const markerPath = projectionIntentMarkerPath(input.intentId);
    const marker = projectionIntentMarkerBytes({
      intentId: input.intentId,
      intentSha256: input.intentSha256,
      sourceFeatureId: projection.sourceFeatureId,
    });
    const existingMarker = snapshot.files.find((file) => file.path === markerPath);
    if (existingMarker) {
      if (existingMarker.size !== marker.byteLength || existingMarker.checksum !== sha1(marker)) {
        throw new TerminalPublicationError(
          "publication_marker_conflict",
          "Existing field-projection marker differs from the retained intent",
        );
      }
      const markerQuery = new URLSearchParams({ file: markerPath, version: snapshot.version });
      const retainedMarker = await this.bytes(
        `v1/project/raw/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}?${markerQuery.toString()}`,
        { token, maximumBytes: 4_096 },
      );
      if (!retainedMarker.equals(marker)) {
        throw new TerminalPublicationError(
          "publication_marker_conflict",
          "Existing field-projection marker bytes differ from the retained intent",
        );
      }
      return { projectVersion: versionNumber(snapshot.version), author: login.username };
    }
    const gpkgManifest = snapshot.files.find((file) => file.path === GEOPACKAGE_PATH);
    if (!gpkgManifest) {
      throw new TerminalPublicationError("geopackage_unavailable", "Mergin field GeoPackage is unavailable");
    }
    const query = new URLSearchParams({ file: GEOPACKAGE_PATH, version: snapshot.version });
    const gpkg = await this.bytes(
      `v1/project/raw/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}?${query.toString()}`,
      { token, maximumBytes: MAXIMUM_GEOPACKAGE_BYTES },
    );
    if (gpkg.byteLength !== gpkgManifest.size || sha1(gpkg) !== gpkgManifest.checksum) {
      throw new Error("downloaded Mergin GeoPackage differs from its manifest");
    }
    const workspace = await mkdtemp(join(tmpdir(), "rockdev-field-projection-"));
    try {
      const path = join(workspace, GEOPACKAGE_PATH);
      await writeFile(path, gpkg, { mode: 0o600 });
      const database = new DatabaseSync(path, { allowExtension: false });
      try { applyFieldProjection(database, projection); }
      finally { database.close(); }
      const updatedGeoPackage = await readFile(path);
      const uploads = [
        { path: GEOPACKAGE_PATH, bytes: updatedGeoPackage, change: "updated" as const },
        { path: markerPath, bytes: marker, change: "added" as const },
      ].map((upload) => ({ ...upload, chunkId: randomUUID() }));
      const changes = {
        added: uploads.filter(({ change }) => change === "added").map(descriptor),
        updated: uploads.filter(({ change }) => change === "updated").map(descriptor),
        removed: [],
      };
      const started = z.object({ transaction: z.string().uuid() }).passthrough().parse(
        await this.json(
          `v1/project/push/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}`,
          {
            method: "POST", token,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ version: snapshot.version, changes }),
            maximumBytes: 16_384,
          },
        ),
      );
      for (const upload of uploads) {
        await this.json(
          `v1/project/push/chunk/${encodeURIComponent(started.transaction)}/${encodeURIComponent(upload.chunkId)}`,
          {
            method: "POST", token,
            headers: { "content-type": "application/octet-stream" },
            body: Buffer.from(upload.bytes),
            maximumBytes: 16_384,
          },
        );
      }
      try {
        await this.json(`v1/project/push/finish/${encodeURIComponent(started.transaction)}`, {
          method: "POST", token, maximumBytes: 16_384,
        });
        const committed = ProjectSnapshotSchema.parse(await this.json(projectUrl, {
          token,
          maximumBytes: MAXIMUM_JSON_BYTES,
        }));
        const committedVersion = versionNumber(committed.version);
        const committedMarker = committed.files.find((file) => file.path === markerPath);
        if (committedVersion !== versionNumber(snapshot.version) + 1 ||
            committedMarker?.size !== marker.byteLength ||
            committedMarker.checksum !== sha1(marker)) {
          throw new Error("Mergin did not expose the committed projection version");
        }
        return { projectVersion: committedVersion, author: login.username };
      } catch (error) {
        throw new PublicationCommitUncertainError(
          "Mergin field projection may have committed",
          error,
        );
      }
    } finally {
      try {
        await rm(workspace, { recursive: true, force: true });
      } catch (error) {
        throw new PublicationCommitUncertainError(
          "Mergin field projection cleanup obscured its commit state",
          error,
        );
      }
    }
  }

  protected async json(path: string, options: RequestOptions): Promise<unknown> {
    const response = await this.request(path, options);
    if (response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "application/json") {
      throw new Error("Mergin response is not JSON");
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(response.bytes));
  }

  protected async bytes(path: string, options: RequestOptions): Promise<Buffer> {
    return (await this.request(path, options)).bytes;
  }

  private async request(path: string, options: RequestOptions): Promise<{ bytes: Buffer; headers: Headers }> {
    const headers = new Headers({ accept: "application/json", ...(options.headers ?? {}) });
    if (options.token) headers.set("authorization", `Bearer ${options.token}`);
    const response = await this.fetchImplementation(new URL(path, `${this.origin}/`), {
      method: options.method ?? "GET",
      headers,
      ...(options.body !== undefined ? { body: options.body } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Mergin request returned ${response.status}`);
    }
    const declared = response.headers.get("content-length");
    if (declared !== null && (!/^(?:0|[1-9][0-9]*)$/u.test(declared) || Number(declared) > options.maximumBytes)) {
      await response.body?.cancel();
      throw new Error("Mergin response exceeded its declared byte bound");
    }
    if (!response.body) return { bytes: Buffer.alloc(0), headers: response.headers };
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > options.maximumBytes) throw new Error("Mergin response exceeded its byte bound");
        chunks.push(Buffer.from(next.value));
      }
    } catch (error) { await reader.cancel().catch(() => undefined); throw error; }
    finally { reader.releaseLock(); }
    const encoding = response.headers.get("content-encoding");
    if (declared !== null && (!encoding || encoding === "identity") && Number(declared) !== size) {
      throw new Error("Mergin response length differs from its declared bound");
    }
    const bytes = Buffer.concat(chunks, size);
    return { bytes, headers: response.headers };
  }
}

interface RequestOptions {
  method?: "GET" | "POST";
  token?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  maximumBytes: number;
}

function descriptor(upload: { path: string; bytes: Uint8Array; chunkId: string }) {
  return {
    path: upload.path,
    checksum: sha1(upload.bytes),
    size: upload.bytes.byteLength,
    chunks: [upload.chunkId],
  };
}

function sha1(bytes: Uint8Array): string {
  return createHash("sha1").update(bytes).digest("hex");
}

function versionNumber(version: string): number {
  const value = Number(version.slice(1));
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("Mergin version is invalid");
  return value;
}

export function applyFieldProjection(
  database: DatabaseSync,
  input: FieldProjectionSnapshot,
): void {
  const projection = FieldProjectionSnapshotSchema.parse(input);
  database.exec("PRAGMA foreign_keys = ON; BEGIN IMMEDIATE");
  try {
    const schema = database.prepare(
      "SELECT schema_version FROM topomare_field_schema WHERE singleton = 1",
    ).get() as { schema_version?: unknown } | undefined;
    if (schema?.schema_version !== "rockdev-field-v2") {
      throw new TerminalPublicationError(
        "field_schema_mismatch",
        "Projection target is not a rockdev-field-v2 GeoPackage",
      );
    }
    const expectedParentKinds = projection.kind === "AREA" ? ["REGION", "AREA"]
      : projection.kind === "SECTOR" ? ["AREA", "SECTOR"]
        : projection.kind === "BOULDER" ? ["SECTOR"] : [];
    if (projection.parentFeatureId) {
      const parent = database.prepare(
        "SELECT kind FROM development_places WHERE id = ?",
      ).get(projection.parentFeatureId) as { kind?: unknown } | undefined;
      if (typeof parent?.kind !== "string" || !expectedParentKinds.includes(parent.kind)) {
        throw new TerminalPublicationError(
          "projection_ancestor_missing",
          "Projection parent is absent or has an incompatible kind",
        );
      }
    }
    const current = database.prepare(`
      SELECT projection_intent_id, aggregate_revision, kind
      FROM development_places WHERE id = ?
    `).get(projection.sourceFeatureId) as {
      projection_intent_id?: unknown;
      aggregate_revision?: unknown;
      kind?: unknown;
    } | undefined;
    if (current?.projection_intent_id === projection.projectionIntentId) {
      database.exec("COMMIT");
      return;
    }
    if (current) {
      if (current.kind !== projection.kind) {
        throw new TerminalPublicationError(
          "projection_kind_conflict",
          "Projection target contains a different immutable place kind",
        );
      }
      if (typeof current.aggregate_revision !== "number" ||
          projection.aggregateRevision !== current.aggregate_revision + 1) {
        throw new TerminalPublicationError(
          "projection_revision_conflict",
          "Projection target contains a conflicting place revision",
        );
      }
      const updated = database.prepare(`
        UPDATE development_places
        SET kind = ?, parent_id = ?, name = ?, lifecycle = ?,
            aggregate_revision = ?, geometry_revision = ?, notes = ?,
            observed_at = ?, projection_intent_id = ?, geom = ?
        WHERE id = ? AND aggregate_revision = ?
      `).run(
        projection.kind,
        projection.parentFeatureId,
        projection.name,
        projection.lifecycle,
        projection.aggregateRevision,
        projection.geometryRevision,
        projection.notes,
        projection.observedAt,
        projection.projectionIntentId,
        projection.location === null ? null : geoPackagePoint(
          projection.location.coordinates[0],
          projection.location.coordinates[1],
        ),
        projection.sourceFeatureId,
        current.aggregate_revision,
      );
      if (updated.changes !== 1) {
        throw new TerminalPublicationError(
          "projection_revision_conflict",
          "Projection update lost its revision check",
        );
      }
    } else {
      database.prepare(`
        INSERT INTO development_places (
          id, kind, parent_id, name, lifecycle, aggregate_revision,
          geometry_revision, notes, observed_at, projection_intent_id, geom
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        projection.sourceFeatureId,
        projection.kind,
        projection.parentFeatureId,
        projection.name,
        projection.lifecycle,
        projection.aggregateRevision,
        projection.geometryRevision,
        projection.notes,
        projection.observedAt,
        projection.projectionIntentId,
        projection.location === null ? null : geoPackagePoint(
          projection.location.coordinates[0],
          projection.location.coordinates[1],
        ),
      );
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function applyOfflineOperations(
  database: DatabaseSync,
  operations: Array<RockdevOfflineOperationV2 | RockdevOfflineOperationV3>,
  objects: RockdevOfflineSyncBatchV1["objects"] = [],
): void {
  database.exec("PRAGMA foreign_keys = ON; BEGIN IMMEDIATE");
  const pendingCreationFeatures = new Map<string, string>();
  try {
    for (const operation of operations) {
      if (isOfflineV3Operation(operation)) {
        applyV3Operation(database, operation, objects, pendingCreationFeatures);
      } else {
        applyOperation(database, operation, objects, pendingCreationFeatures);
      }
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function isOfflineV3Operation(
  operation: RockdevOfflineOperationV2 | RockdevOfflineOperationV3,
): operation is RockdevOfflineOperationV3 {
  return ["PLACE_CREATE", "PLACE_TRANSITION", "BOULDER_POSITION",
    "BOULDER_PHOTO_SUBMISSION"].includes(operation.kind) ||
    (operation.kind === "TOPO_CONTRIBUTION" && "place" in operation) ||
    (operation.kind === "PLACE_RENAME" && "expectedName" in operation);
}

function applyV3Operation(
  database: DatabaseSync,
  operation: RockdevOfflineOperationV3,
  objects: RockdevOfflineSyncBatchV1["objects"],
  created: Map<string, string>,
): void {
  const resolveReference = (reference: {
    referenceKind: "ASSIGNED_PLACE";
    sourceFeatureId: string;
  } | {
    referenceKind: "EARLIER_IN_BATCH";
    creationOperationId: string;
  }): string => {
    const featureId = reference.referenceKind === "ASSIGNED_PLACE"
      ? reference.sourceFeatureId
      : created.get(reference.creationOperationId);
    if (!featureId) {
      throw new TerminalPublicationError(
        "pending_creation_projection_missing",
        "Earlier field-v2 creation could not be resolved",
      );
    }
    return featureId;
  };
  switch (operation.kind) {
    case "PLACE_CREATE": {
      const parentId = operation.parent ? resolveReference(operation.parent) : null;
      database.prepare(`
        INSERT INTO development_places (
          id, kind, parent_id, name, lifecycle, aggregate_revision,
          geometry_revision, notes, observed_at, projection_intent_id, geom
        ) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?, NULL, ?)
      `).run(operation.featureId, operation.placeKind, parentId, operation.name,
        operation.lifecycle, operation.notes ?? null, operation.observedAt,
        geoPackagePoint(operation.location.coordinates[0], operation.location.coordinates[1]));
      created.set(operation.operationId, operation.featureId);
      return;
    }
    case "PLACE_RENAME": {
      const featureId = resolveReference(operation.target);
      const expectedRevision = operation.target.referenceKind === "ASSIGNED_PLACE"
        ? operation.target.expectedAggregateRevision : undefined;
      const updated = database.prepare(`
        UPDATE development_places
        SET name = ?, aggregate_revision = aggregate_revision + 1, observed_at = ?
        WHERE id = ? AND name = ?
          AND (? IS NULL OR aggregate_revision = ?)
      `).run(operation.name, operation.observedAt, featureId, operation.expectedName,
        expectedRevision ?? null, expectedRevision ?? null);
      if (updated.changes !== 1) {
        throw new TerminalPublicationError(
          "place_name_conflict",
          "Field-v2 rename lost its expected name or revision check",
        );
      }
      return;
    }
    case "PLACE_TRANSITION": {
      const featureId = resolveReference(operation.target);
      const expectedRevision = operation.target.referenceKind === "ASSIGNED_PLACE"
        ? operation.target.expectedAggregateRevision : undefined;
      const updated = database.prepare(`
        UPDATE development_places
        SET lifecycle = ?, aggregate_revision = aggregate_revision + 1, observed_at = ?
        WHERE id = ? AND kind <> 'BOULDER'
          AND (? IS NULL OR aggregate_revision = ?)
      `).run(operation.lifecycle, operation.observedAt, featureId,
        expectedRevision ?? null, expectedRevision ?? null);
      if (updated.changes !== 1) {
        throw new TerminalPublicationError(
          "place_transition_conflict",
          "Field-v2 transition lost its kind or revision check",
        );
      }
      return;
    }
    case "BOULDER_POSITION": {
      const featureId = resolveReference(operation.target);
      const expectedRevision = operation.target.referenceKind === "ASSIGNED_PLACE"
        ? operation.target.expectedAggregateRevision : undefined;
      const expectedGeometryRevision = operation.target.referenceKind === "ASSIGNED_PLACE"
        ? operation.target.expectedGeometryRevision : undefined;
      const updated = database.prepare(`
        UPDATE development_places
        SET geom = ?, aggregate_revision = aggregate_revision + 1,
            geometry_revision = geometry_revision + 1, observed_at = ?
        WHERE id = ? AND kind = 'BOULDER'
          AND (? IS NULL OR aggregate_revision = ?)
          AND (? IS NULL OR geometry_revision = ?)
      `).run(
        geoPackagePoint(operation.location.coordinates[0], operation.location.coordinates[1]),
        operation.observedAt, featureId,
        expectedRevision ?? null, expectedRevision ?? null,
        expectedGeometryRevision ?? null, expectedGeometryRevision ?? null,
      );
      if (updated.changes !== 1) {
        throw new TerminalPublicationError(
          "boulder_position_conflict",
          "Field-v2 Boulder position lost its kind or revision check",
        );
      }
      return;
    }
    case "BOULDER_PHOTO_SUBMISSION": {
      const boulderId = resolveReference(operation.boulder);
      const boulder = database.prepare(
        "SELECT id FROM development_places WHERE id = ? AND kind = 'BOULDER'",
      ).get(boulderId);
      if (!boulder) {
        throw new TerminalPublicationError(
          "boulder_projection_missing",
          "Photo Boulder is absent from the field-v2 projection",
        );
      }
      const object = objects.find((candidate) => candidate.objectId === operation.objectId);
      if (!object || object.kind !== "PHOTO") {
        throw new TerminalPublicationError("photo_object_missing", "Photo object is absent");
      }
      database.prepare(`
        INSERT INTO photo_submissions (
          id, boulder_id, relative_path, sha256, byte_size,
          mime_type, width, height, captured_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(operation.featureId, boulderId, object.relativePath, object.sha256,
        object.byteSize, object.mimeType, operation.width, operation.height,
        operation.capturedAt);
      return;
    }
    case "TOPO_CONTRIBUTION":
      return;
  }
}

function applyOperation(
  database: DatabaseSync,
  operation: RockdevOfflineOperationV2,
  objects: RockdevOfflineSyncBatchV1["objects"],
  pendingCreationFeatures: Map<string, string>,
): void {
  switch (operation.kind) {
    case "SITE_CREATE":
      database.prepare(`
        INSERT INTO development_sites (
          id, area_id, name, site_state, potential, transition_reason, observed_at, geom
        ) VALUES (?, ?, ?, 'POTENTIAL_UNVISITED', NULL, NULL, ?, ?)
      `).run(operation.featureId, operation.areaFeatureId ?? null, operation.name,
        operation.observedAt, geoPackagePoint(
          operation.location.coordinates[0], operation.location.coordinates[1]));
      pendingCreationFeatures.set(operation.operationId, operation.featureId);
      return;
    case "SITE_TRANSITION": {
      const result = database.prepare(`
        UPDATE development_sites
        SET site_state = ?, potential = ?, transition_reason = ?, observed_at = ?
        WHERE id = ?
      `).run(operation.state, operation.potential ?? null, operation.reason,
        operation.observedAt, operation.sourceFeatureId);
      if (result.changes !== 1) throw new TerminalPublicationError(
        "site_projection_missing", "assigned site is absent from the Mergin projection");
      return;
    }
    case "BOULDER_CREATE":
      database.prepare(`
        INSERT INTO boulders (id, site_id, name, notes, observed_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(operation.featureId, operation.siteFeatureId, operation.name,
        operation.notes ?? null, operation.observedAt);
      pendingCreationFeatures.set(operation.operationId, operation.featureId);
      return;
    case "PHOTO_SUBMISSION": {
      const boulder = database.prepare("SELECT id FROM boulders WHERE id = ?")
        .get(operation.boulderFeatureId);
      if (!boulder) throw new TerminalPublicationError(
        "boulder_projection_missing", "photo boulder is absent from the Mergin projection");
      const object = objects.find((candidate) => candidate.objectId === operation.objectId);
      if (!object || object.kind !== "PHOTO") throw new TerminalPublicationError(
        "photo_object_missing", "photo object is absent from the offline manifest");
      database.prepare(`
        INSERT INTO photo_submissions (
          id, boulder_id, relative_path, sha256, byte_size,
          mime_type, width, height, captured_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(operation.featureId, operation.boulderFeatureId, object.relativePath,
        object.sha256, object.byteSize, object.mimeType, operation.width,
        operation.height, operation.capturedAt);
      return;
    }
    case "TOPO_CONTRIBUTION":
      return;
    case "PLACE_RENAME": {
      const sourceFeatureId = operation.target.referenceKind === "ASSIGNED_PLACE"
        ? operation.target.sourceFeatureId
        : pendingCreationFeatures.get(operation.target.creationOperationId);
      if (!sourceFeatureId) {
        throw new TerminalPublicationError(
          "pending_creation_projection_missing",
          "pending creation rename could not be resolved",
        );
      }
      renameProjectedPlace(database, sourceFeatureId, operation.target.expectedName, operation.name);
      return;
    }
  }
}

function renameProjectedPlace(
  database: DatabaseSync,
  sourceFeatureId: string,
  expectedName: string,
  resultingName: string,
): void {
  const tables = ["development_places", "areas", "development_sites", "boulders"] as const;
  const matches: { table: typeof tables[number]; name: string }[] = [];
  for (const table of tables) {
    const exists = database.prepare(
      "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
    ).get(table);
    if (!exists) continue;
    const row = database.prepare(`SELECT name FROM ${table} WHERE id = ?`).get(sourceFeatureId) as
      { name?: unknown } | undefined;
    if (typeof row?.name === "string") matches.push({ table, name: row.name });
  }
  if (matches.length === 0) {
    throw new TerminalPublicationError(
      "place_projection_missing",
      "assigned place is absent from the Mergin projection",
    );
  }
  if (matches.length !== 1) {
    throw new TerminalPublicationError(
      "place_projection_ambiguous",
      "assigned place UUID occurs in more than one Mergin layer",
    );
  }
  const match = matches[0];
  if (!match || match.name !== expectedName) {
    throw new TerminalPublicationError(
      "place_name_conflict",
      "assigned place name changed after the offline rename was created",
    );
  }
  const updated = database.prepare(
    `UPDATE ${match.table} SET name = ? WHERE id = ? AND name = ?`,
  ).run(resultingName, sourceFeatureId, expectedName);
  if (updated.changes !== 1) {
    throw new TerminalPublicationError(
      "place_name_conflict",
      "assigned place rename lost its optimistic name check",
    );
  }
}

function parseOfflineBatch(input: unknown): OfflineSyncBatch {
  const discriminator = z.object({
    schemaVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  })
    .passthrough().parse(input);
  if (discriminator.schemaVersion === 3) return RockdevOfflineSyncBatchV3Schema.parse(input);
  if (discriminator.schemaVersion === 2) return RockdevOfflineSyncBatchV2Schema.parse(input);
  return RockdevOfflineSyncBatchV1Schema.parse(input);
}

function safeDatabaseInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`${label} is invalid`);
  return parsed;
}

export function geoPackagePoint(longitude: number, latitude: number): Uint8Array {
  const bytes = new Uint8Array(29);
  const view = new DataView(bytes.buffer);
  bytes.set([0x47, 0x50, 0x00, 0x01], 0);
  view.setInt32(4, 4326, true);
  bytes[8] = 1;
  view.setUint32(9, 1, true);
  view.setFloat64(13, longitude, true);
  view.setFloat64(21, latitude, true);
  return bytes;
}

function classifyRetryFailure(error: unknown): string {
  const name = error instanceof Error ? error.constructor.name.toLowerCase() : "unexpected";
  return `retry_${name.replaceAll(/[^a-z0-9_-]/gu, "_").slice(0, 100)}`;
}
