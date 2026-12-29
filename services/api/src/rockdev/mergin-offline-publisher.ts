import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  canonicalJson,
  GeoJsonPointSchema,
  RockdevPlaceLifecycleSchema,
  RockdevRetainedOfflineSyncBatchSchema,
  RockdevOfflineOperationV4Schema,
  RockdevOfflineOperationV5Schema,
  RockdevOfflineOperationV6Schema,
  CharacteristicMutationValueSchema,
  CharacteristicKeySchema,
  type RockdevOfflineOperationV5,
  type RockdevOfflineOperationV6,
  type RockdevRetainedOfflineSyncBatch,
} from "@topomare/rockdev-contracts";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import type { MerginCredentialLeaseProvider } from "../platform-mergin-credential-lease-provider.js";
import { hasUnresolvedPlaceCommand } from "./mergin-publication-guards.js";
import {applyServiceProjectionV6,ServiceProjectionSnapshotV6Schema,type ServiceProjectionSnapshotV6,
  serviceProjectionMarkerBytes,serviceProjectionMarkerPath} from "./service-projection-v6.js";
import {compareMerginManifestPaths} from "./mergin-manifest.js";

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

const SERVICE_MARKER_PATH = /^service-projections-v6\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.json$/u;
const MerginVersionFileSchema = z.object({ path: z.string(), size: z.number().int().nonnegative(), checksum: z.string() }).passthrough();
const MerginVersionDetailSchema = z.object({ name: z.string(), author: z.string(), namespace: z.string(), project_name: z.string(),
  changes: z.object({ added: z.array(MerginVersionFileSchema), updated: z.array(MerginVersionFileSchema),
    removed: z.array(MerginVersionFileSchema) }).passthrough() }).passthrough();
const MerginVersionPageSchema = z.object({ versions: z.array(z.object({ name: z.string(), namespace: z.string(),
  project_name: z.string() }).passthrough()).max(1) }).passthrough();

// One Mergin version carries at most this many service projections (one marker each).
export const SERVICE_PROJECTION_BATCH_MAXIMUM=200;
// Versions searched, newest first, for the commit of a push whose finish was uncertain.
const SERVICE_COMMIT_SEARCH_VERSIONS=64;
type ServiceWriterCredential={login:string;password:string;expiresAt:string};
type ServiceProjectionMember={projection:ServiceProjectionSnapshotV6;path:string;marker:Buffer};
export type ServiceProjectionBatchPublication=
  |{status:"PUBLISHED"|"COMMITTED";projectVersion:number;author:string;pruned:string[];absent:string[]}
  |{status:"REJECTED";rejected:Array<{mutationId:string;error:unknown}>}
  // A marker of the same path with other bytes is already in the project.
  |{status:"CONFLICT";conflicts:string[]}
  |{status:"RETAINED";retained:string[]};
// A snapshot the field GeoPackage's own schema refuses (a CHECK, NOT NULL or foreign-key
// constraint, including the GeoPackage's trigger-enforced keys) fails for good instead of
// retrying, so it cannot hold back every batch it lands in (2026-11-09: 780 owner problems with
// UUID stable codes; deleted E2E places under never-published sectors). A later snapshot of the
// same record is a new entry.
const FIELD_SCHEMA_CONSTRAINTS=new Set([275,787,1299,1811]); // CHECK, FOREIGNKEY, NOTNULL, TRIGGER
export function fieldSchemaRejection(error:unknown):unknown{
  const errcode=(error as {errcode?:unknown}|null)?.errcode;
  return (error as {code?:unknown}|null)?.code==="ERR_SQLITE_ERROR"&&
    typeof errcode==="number"&&FIELD_SCHEMA_CONSTRAINTS.has(errcode)?
    new TerminalPublicationError("field_schema_rejected",
      `The field GeoPackage schema refuses this snapshot: ${(error as Error).message}`.slice(0,500)):error;
}
function serviceProjectionMember(snapshot:unknown):ServiceProjectionMember{
  const projection=ServiceProjectionSnapshotV6Schema.parse(snapshot);
  return {projection,path:serviceProjectionMarkerPath(projection.mutationId),marker:serviceProjectionMarkerBytes(projection)};
}
// Exactly one file per member, each that member's marker with its exact size and checksum.
function exactServiceMarkers(files:ReadonlyArray<{path:string;size:number;checksum:string}>,
  members:readonly ServiceProjectionMember[]){
  return files.length===members.length&&members.every(member=>files.some(file=>file.path===member.path&&
    file.size===member.marker.length&&file.checksum===sha1(member.marker)));
}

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

export type OfflineSyncBatch = RockdevRetainedOfflineSyncBatch;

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

export const FieldProjectionSnapshotV3Schema = z.object({
  schemaVersion: z.literal(3),
  fieldSchemaVersion: z.literal("rockdev-field-v3"),
  projectionIntentId: z.string().uuid(),
  sourceFeatureId: z.string().uuid(),
  kind: z.enum(["REGION", "AREA", "SECTOR", "BOULDER"]),
  parentFeatureId: z.string().uuid().nullable(),
  name: z.string().trim().min(1).max(240),
  lifecycle: RockdevPlaceLifecycleSchema,
  aggregateRevision: z.number().int().positive().safe(),
  geometryRevision: z.number().int().positive().safe(),
  notes: z.string().trim().max(10_000).nullable(),
  location: GeoJsonPointSchema.nullable(),
  observedAt: z.string().datetime({ offset: true }),
}).strict().superRefine((place, context) => {
  if (place.kind === "REGION" && place.parentFeatureId !== null) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["parentFeatureId"],
      message: "only Regions omit a projection parent" });
  }
  if (place.kind !== "BOULDER" && (place.notes !== null || place.location === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom,
      message: "projection containers require a point and cannot carry Boulder notes" });
  }
});
export const FieldProjectionSnapshotV4Schema = FieldProjectionSnapshotV3Schema.innerType().extend({
  schemaVersion:z.literal(4),fieldSchemaVersion:z.literal("rockdev-field-v4"),
  kind:z.enum(["REGION","AREA","SECTOR","BOULDER","SEARCH_AREA"]),featureKind:z.enum(["BOULDER"]).optional(),
});
export const FieldPlaceProjectionSnapshotV5Schema=FieldProjectionSnapshotV4Schema.extend({
  schemaVersion:z.literal(5),fieldSchemaVersion:z.literal("rockdev-field-v5"),subjectKind:z.literal("PLACE"),
  characteristics:z.array(CharacteristicMutationValueSchema).max(32),
}).superRefine((place,context)=>{
  if(new Set(place.characteristics.map(value=>value.key)).size!==place.characteristics.length||
    place.characteristics.some(value=>value.key!=="TIDE_DEPENDENT"))context.addIssue({code:"custom",path:["characteristics"],message:"Invalid projected place characteristics"});
});
export const FieldProblemProjectionSnapshotV5Schema=z.object({
  schemaVersion:z.literal(5),fieldSchemaVersion:z.literal("rockdev-field-v5"),projectionIntentId:z.string().uuid(),
  subjectKind:z.literal("PROBLEM"),sourceFeatureId:z.string().uuid(),boulderFeatureId:z.string().uuid(),
  problemName:z.string().trim().min(1).max(240).nullable(),stableCode:z.string().regex(/^R[0-9]{3,}$/u),
  metadataRevision:z.number().int().positive().safe(),characteristics:z.array(CharacteristicMutationValueSchema).max(3),
  observedAt:z.string().datetime({offset:true}),
}).strict().superRefine((problem,context)=>{
  if(new Set(problem.characteristics.map(value=>value.key)).size!==problem.characteristics.length||
    problem.characteristics.some(value=>!["LANDING","HIGHBALL","TIDE_DEPENDENT"].includes(value.key)))
    context.addIssue({code:"custom",path:["characteristics"],message:"Invalid projected problem characteristics"});
});
export const FieldSubjectProjectionSnapshotV5Schema=z.union([FieldPlaceProjectionSnapshotV5Schema,FieldProblemProjectionSnapshotV5Schema]);
export const FieldProjectionSnapshotSchema=z.union([
  FieldProjectionSnapshotV3Schema,FieldProjectionSnapshotV4Schema,FieldPlaceProjectionSnapshotV5Schema,FieldProblemProjectionSnapshotV5Schema,
]);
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
        batch = RockdevRetainedOfflineSyncBatchSchema.parse(claim.payload);
        if (claim.sync_schema_version !== batch.schemaVersion || batch.batchId !== claim.id || batch.projectId !== claim.project_id) {
          throw new Error("offline batch identity mismatch");
        }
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
      const capability = await client.query<{ current_offline_sync: boolean }>(`
        SELECT to_regclass('rockdev.offline_submission_attempt_evidence') IS NOT NULL
          AND to_regclass('rockdev.offline_sync_receipts_v3') IS NOT NULL
          AND to_regclass('rockdev.field_projection_intents') IS NOT NULL
          AND to_regclass('rockdev.field_projection_work') IS NOT NULL
          AND to_regclass('rockdev.place_mergin_commands') IS NOT NULL
          AND to_regclass('rockdev.current_place_mergin_command_status') IS NOT NULL
          AS current_offline_sync
      `);
      if (capability.rows[0]?.current_offline_sync !== true) {
        await client.query("COMMIT");
        return undefined;
      }
      const selected = await client.query<Omit<ClaimedBatch, "objects">>(`
        SELECT batch.id, batch.actor_user_id, batch.project_id, batch.payload,
               batch.base_project_version, batch.sync_schema_version,
               project.project_path, project.upstream_project_id
        FROM rockdev.offline_sync_batches AS batch
        JOIN rockdev.mergin_projects AS project ON project.id = batch.project_id
        WHERE batch.sync_schema_version IN (4,5,6,7) AND project.field_schema_version IN ('rockdev-field-v3','rockdev-field-v4','rockdev-field-v5')
          AND ((batch.stage = 'QUEUED' AND batch.submission_state = 'NEVER_ATTEMPTED')
            OR (batch.stage = 'PUBLISHING' AND batch.submission_state = 'SUBMISSION_ATTEMPTED'
              AND batch.publishing_started_at < clock_timestamp() - ($1::text || ' seconds')::interval))
          AND project.enabled
          AND NOT EXISTS (
            SELECT 1 FROM rockdev.offline_sync_batches AS publishing_batch
            WHERE publishing_batch.project_id = batch.project_id
              AND publishing_batch.stage = 'PUBLISHING' AND publishing_batch.id <> batch.id)
          AND NOT EXISTS (
            SELECT 1 FROM rockdev.field_projection_work AS projection_work
            JOIN rockdev.field_projection_intents AS projection_intent ON projection_intent.id = projection_work.intent_id
            WHERE projection_intent.target_project_id = batch.project_id AND projection_work.status = 'PUBLISHING')
          AND NOT EXISTS (
            SELECT 1 FROM rockdev.place_mergin_commands command
            JOIN rockdev.current_place_mergin_command_status state ON state.command_id=command.id
            WHERE command.source_project_id=batch.project_id AND state.status IN ('publishing','committed'))
          AND NOT EXISTS (
            SELECT 1 FROM rockdev.offline_sync_objects AS object
            WHERE object.batch_id = batch.id AND object.bytes IS NULL)
        ORDER BY batch.accepted_at, batch.id FOR UPDATE OF batch SKIP LOCKED LIMIT 1
      `, [this.recoverySeconds]);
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
      const marked = await client.query<{ submission_attempted_at: Date }>(`
        UPDATE rockdev.offline_sync_batches
        SET stage = 'PUBLISHING', publishing_started_at = clock_timestamp(),
            submission_state = 'SUBMISSION_ATTEMPTED',
            submission_attempted_at = COALESCE(submission_attempted_at, clock_timestamp())
        WHERE id = $1 AND sync_schema_version IN (4,5,6,7) RETURNING submission_attempted_at
      `, [candidate.id]);
      const attemptedAt = marked.rows[0]?.submission_attempted_at;
      if (!attemptedAt) throw new Error("offline v4 attempt timestamp was not recorded");
      const evidence = {
        batchId: candidate.id,
        projectVersionObserved: safeDatabaseInteger(candidate.base_project_version,"offline base project version"),
        attemptedAt: attemptedAt.toISOString(),
      };
      await client.query(`
        INSERT INTO rockdev.offline_submission_attempt_evidence (
          id, batch_id, project_version_observed, attempted_at, evidence_sha256
        ) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (batch_id) DO NOTHING
      `, [randomUUID(), candidate.id, evidence.projectVersionObserved, evidence.attemptedAt,
        createHash("sha256").update(canonicalJson(evidence)).digest("hex")]);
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
      await this.recordV3Receipt(client, claim, batch, {
        terminalStage: "MERGIN_COMMITTED",
        merginProjectVersion: publication.projectVersion,
        publicationAuthor: publication.author,
      });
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
        const batch = RockdevRetainedOfflineSyncBatchSchema.parse(claim.payload);
        await this.recordV3Receipt(client, claim, batch, { terminalStage: "FAILED", failureCode: code });
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }

  private async recordV3Receipt(
    client: PoolClient,
    claim: ClaimedBatch,
    batch: RockdevRetainedOfflineSyncBatch,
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
      schemaVersion: batch.schemaVersion,
      contract: `topomare.rockdev.offline-sync-receipt.v${batch.schemaVersion}`,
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
    try { RockdevRetainedOfflineSyncBatchSchema.parse(input.batch); }
    catch { throw new TerminalPublicationError("contract_invalid", "only retained offline sync v3-v6 evidence may be published"); }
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
        // A topo-only batch adds a recording and marker. Claiming an unchanged
        // GeoPackage as updated would require a nonexistent native GeoDiff.
        ...(updatedGeoPackage.equals(gpkg) ? [] : [
          { path: GEOPACKAGE_PATH, bytes: updatedGeoPackage, change: "updated" as const },
        ]),
        { path: markerPath, bytes: marker, change: "added" as const },
        ...input.objects.map((object) => ({
          path: object.relative_path,
          bytes: object.bytes,
          change: "added" as const,
        })),
      ].map(chunkedUpload);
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
      for (const upload of uploads) for(const chunk of upload.parts) {
        await this.json(
          `v1/project/push/chunk/${encodeURIComponent(started.transaction)}/${encodeURIComponent(chunk.id)}`,
          {
            method: "POST",
            token,
            headers: { "content-type": "application/octet-stream" },
            body: Buffer.from(chunk.bytes),
            maximumBytes: 16_384,
          },
        );
      }
      try {
        await this.json(`v1/project/push/finish/${encodeURIComponent(started.transaction)}`, {
          method: "POST",
          token,
          maximumBytes: MAXIMUM_JSON_BYTES,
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
      ].map(chunkedUpload);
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
      for (const upload of uploads) for(const chunk of upload.parts) {
        await this.json(
          `v1/project/push/chunk/${encodeURIComponent(started.transaction)}/${encodeURIComponent(chunk.id)}`,
          {
            method: "POST", token,
            headers: { "content-type": "application/octet-stream" },
            body: Buffer.from(chunk.bytes),
            maximumBytes: 16_384,
          },
        );
      }
      try {
        await this.json(`v1/project/push/finish/${encodeURIComponent(started.transaction)}`, {
          method: "POST", token, maximumBytes: MAXIMUM_JSON_BYTES,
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

  // The project listing carries every publication marker ever written (one per mutation,
  // ~7,900 files and ~1.1 s of Mergin CPU per read on 2026-11-09, growing). A first attempt
  // reads the latest version and its GeoPackage from two small responses instead; a retry
  // keeps the full listing, which can find a marker an uncertain earlier commit left.
  private async latestServiceVersion(namespace:string,projectName:string,upstreamProjectId:string,token:string){
    const page=MerginVersionPageSchema.parse(await this.json(
      `v1/project/versions/paginated/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}?${new URLSearchParams({
        page:"1",per_page:"1",descending:"true"})}`,{token,maximumBytes:65_536}));
    const head=page.versions[0];
    if(!head||head.namespace!==namespace||head.project_name!==projectName)return undefined;
    const detail=await this.versionDetail(upstreamProjectId,head.name,token);
    const source=[...detail.changes.added,...detail.changes.updated].find(file=>file.path===GEOPACKAGE_PATH);
    if(detail.name!==head.name||detail.namespace!==namespace||detail.project_name!==projectName||!source)return undefined;
    return {version:head.name,source};
  }

  private async versionDetail(upstreamProjectId:string,version:string,token:string){
    return MerginVersionDetailSchema.parse(await this.json(
      `v1/project/version/${encodeURIComponent(upstreamProjectId)}/${encodeURIComponent(version)}`,
      {token,maximumBytes:MAXIMUM_JSON_BYTES}));
  }

  /** One snapshot in its own Mergin version: the single-entry form of a batch. */
  async publishServiceProjection(input:{projectPath:string;upstreamProjectId:string;
    credential:ServiceWriterCredential;snapshot:unknown;firstAttempt?:boolean;
    prune?:ReadonlyArray<{path:string;size:number;checksum:string}>}) {
    const {snapshot,...rest}=input;
    const result=await this.publishServiceProjectionBatch({...rest,snapshots:[snapshot]});
    if(result.status==="REJECTED")throw result.rejected[0]!.error;
    if(result.status==="CONFLICT")throw new TerminalPublicationError("publication_marker_conflict","Service projection marker differs");
    if(result.status==="RETAINED")throw Error("Service projection marker is retained without its publication");
    return {projectVersion:result.projectVersion,author:result.author,pruned:result.pruned,absent:result.absent};
  }

  /**
   * Applies every snapshot, in order, to the field GeoPackage and commits the package and one
   * marker per snapshot as one Mergin version. Nothing is pushed when a snapshot cannot be
   * applied (REJECTED names each one). A full listing (any retry) reports markers that an
   * earlier, uncertain push already committed: all of them (COMMITTED, with the exact version
   * that added them), only some (RETAINED), or markers of those paths with other bytes (CONFLICT).
   */
  async publishServiceProjectionBatch(input:{projectPath:string;upstreamProjectId:string;
    credential:ServiceWriterCredential;snapshots:readonly unknown[];firstAttempt?:boolean;
    // Markers of earlier verified publications to remove from the current project in this push.
    prune?:ReadonlyArray<{path:string;size:number;checksum:string}>}):Promise<ServiceProjectionBatchPublication> {
    const prune=input.prune??[];
    if(prune.some(item=>!SERVICE_MARKER_PATH.test(item.path)))
      throw new TerminalPublicationError("marker_prune_invalid","Only service projection markers can be pruned");
    if(input.snapshots.length<1||input.snapshots.length>SERVICE_PROJECTION_BATCH_MAXIMUM)
      throw new TerminalPublicationError("service_projection_batch_invalid","Service projection batch size is invalid");
    const members=input.snapshots.map(serviceProjectionMember);
    const memberPaths=new Set(members.map(member=>member.path));
    if(memberPaths.size!==members.length)
      throw new TerminalPublicationError("service_projection_batch_invalid","Service projection batch repeats a mutation");
    if(Date.parse(input.credential.expiresAt)<=Date.now()+5_000)throw Error("Service writer lease expired");
    const [namespace,projectName,extra]=input.projectPath.split("/");
    if(!namespace||!projectName||extra)throw new TerminalPublicationError("project_contract_invalid","Mergin project path is invalid");
    const login=LoginSchema.parse(await this.json("v1/auth/login",{method:"POST",
      body:JSON.stringify({login:input.credential.login,password:input.credential.password}),
      headers:{"content-type":"application/json"},maximumBytes:16_384}));
    if(login.username!==input.credential.login)throw new TerminalPublicationError("service_identity_mismatch",
      "Native author differs from the service account lease");
    const token=login.session.token;
    const projectUrl=`v1/project/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}`;
    const raw=(path:string,version:string,maximumBytes:number)=>this.bytes(
      `v1/project/raw/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}?${new URLSearchParams({
        file:path,version})}`,{token,maximumBytes});
    let current:{version:string}|undefined,source:{size:number;checksum:string}|undefined;
    let pruning:Array<{path:string;size:number;checksum:string}>=[],absent:string[]=[];
    if(input.firstAttempt&&prune.length===0){
      const latest=await this.latestServiceVersion(namespace,projectName,input.upstreamProjectId,token);
      if(latest){current={version:latest.version};source=latest.source;}
    }
    if(!current){
      const listing=ProjectSnapshotSchema.parse(await this.json(projectUrl,{token,maximumBytes:MAXIMUM_JSON_BYTES}));
      if(listing.id!==input.upstreamProjectId||listing.namespace!==namespace||listing.name!==projectName)
        throw new TerminalPublicationError("project_identity_mismatch","Mergin project identity differs from Rockdev registration");
      // Only a marker still present with its exact bytes is removed; one already gone is reported.
      pruning=prune.filter(item=>!memberPaths.has(item.path)&&listing.files.some(file=>file.path===item.path&&
        file.size===item.size&&file.checksum===item.checksum));
      absent=prune.filter(item=>!listing.files.some(file=>file.path===item.path)).map(item=>item.path);
      const retained=members.filter(member=>listing.files.some(file=>file.path===member.path));
      if(retained.length){
        const conflicts:string[]=[];
        for(const member of retained){
          const file=listing.files.find(item=>item.path===member.path)!;
          if(file.size!==member.marker.byteLength||file.checksum!==sha1(member.marker)||
            !(await raw(member.path,listing.version,4096)).equals(member.marker))
            conflicts.push(member.projection.mutationId);
        }
        if(conflicts.length)return {status:"CONFLICT",conflicts};
        if(retained.length<members.length)
          return {status:"RETAINED",retained:retained.map(member=>member.projection.mutationId)};
        // An earlier push committed this exact publication. Its version is the one that added
        // the markers, which later versions (other writers) may have followed.
        const committed=await this.serviceProjectionCommit(input.upstreamProjectId,namespace,projectName,
          login.username,token,versionNumber(listing.version),members);
        return {status:"COMMITTED",projectVersion:committed.version,author:login.username,
          pruned:committed.removed,absent:[]};
      }
      current={version:listing.version};source=listing.files.find(file=>file.path===GEOPACKAGE_PATH);
    }
    if(!source)throw new TerminalPublicationError("geopackage_unavailable","Mergin field GeoPackage is unavailable");
    const gpkg=await raw(GEOPACKAGE_PATH,current.version,MAXIMUM_GEOPACKAGE_BYTES);
    if(gpkg.byteLength!==source.size||sha1(gpkg)!==source.checksum)throw Error("Mergin GeoPackage checksum differs");
    const workspace=await mkdtemp(join(tmpdir(),"rockdev-service-projection-v6-"));
    try{
      const path=join(workspace,GEOPACKAGE_PATH);await writeFile(path,gpkg,{mode:0o600});
      const rejected:Array<{mutationId:string;error:unknown}>=[];
      const database=new DatabaseSync(path,{allowExtension:false});
      try{
        // A throwaway copy: no fsync per snapshot (200 commits took 4 s with it). The bytes are
        // the same; echo verification replays them with SQLite's default durability.
        database.exec("PRAGMA synchronous=OFF");
        // Each snapshot applies in its own SQLite transaction; one that fails rolls back and
        // the rest still apply, so a single pass names every snapshot that cannot be published.
        for(const member of members){
          try{applyServiceProjectionV6(database,member.projection);}
          catch(error){rejected.push({mutationId:member.projection.mutationId,error:fieldSchemaRejection(error)});}
        }
      }finally{database.close();}
      if(rejected.length)return {status:"REJECTED",rejected};
      const updated=await readFile(path);
      const uploads=[{path:GEOPACKAGE_PATH,bytes:updated,change:"updated" as const},
        ...members.map(member=>({path:member.path,bytes:member.marker,change:"added" as const}))].map(chunkedUpload);
      const changes={added:uploads.filter(item=>item.change==="added").map(descriptor),
        updated:uploads.filter(item=>item.change==="updated").map(descriptor),
        removed:pruning.map(({path,size,checksum})=>({path,size,checksum}))};
      if(Date.parse(input.credential.expiresAt)<=Date.now()+10_000)
        throw Error("Service writer lease expired before publication");
      const started=z.object({transaction:z.string().uuid()}).passthrough().parse(await this.json(
        `v1/project/push/${encodeURIComponent(namespace)}/${encodeURIComponent(projectName)}`,{
          method:"POST",token,headers:{"content-type":"application/json"},
          body:JSON.stringify({version:current.version,changes}),maximumBytes:16_384}));
      for(const upload of uploads)for(const chunk of upload.parts)await this.json(
        `v1/project/push/chunk/${encodeURIComponent(started.transaction)}/${encodeURIComponent(chunk.id)}`,{
          method:"POST",token,headers:{"content-type":"application/octet-stream"},body:Buffer.from(chunk.bytes),
          maximumBytes:16_384});
      if(Date.parse(input.credential.expiresAt)<=Date.now()+5_000)
        throw Error("Service writer lease expired before native commit");
      try{
        await this.json(`v1/project/push/finish/${encodeURIComponent(started.transaction)}`,{
          method:"POST",token,maximumBytes:MAXIMUM_JSON_BYTES});
        // The version this push made, read by itself: its own changes, not the whole listing.
        const committedVersion=`v${versionNumber(current.version)+1}`;
        const committed=await this.versionDetail(input.upstreamProjectId,committedVersion,token);
        const committedGpkg=committed.changes.updated.find(file=>file.path===GEOPACKAGE_PATH);
        if(committed.name!==committedVersion||committed.author!==login.username||
          committed.namespace!==namespace||committed.project_name!==projectName||
          !exactServiceMarkers(committed.changes.added,members)||
          committedGpkg?.size!==updated.length||committedGpkg.checksum!==sha1(updated)||
          committed.changes.updated.length!==1||
          committed.changes.removed.map(file=>file.path).sort().join("\n")!==pruning.map(item=>item.path).sort().join("\n"))
          throw Error("Mergin did not expose the exact committed service projection");
        return {status:"PUBLISHED",projectVersion:versionNumber(committedVersion),author:login.username,
          pruned:pruning.map(item=>item.path),absent};
      }catch(error){throw new PublicationCommitUncertainError("Mergin service projection may have committed",error);}
    }finally{await rm(workspace,{recursive:true,force:true}).catch(()=>undefined);}
  }

  // The version, newest first, that added a publication's markers. It must hold exactly that
  // publication: its markers, the GeoPackage and nothing but removed service markers.
  private async serviceProjectionCommit(upstreamProjectId:string,namespace:string,projectName:string,
    author:string,token:string,head:number,members:readonly ServiceProjectionMember[]){
    for(let version=head;version>=Math.max(1,head-SERVICE_COMMIT_SEARCH_VERSIONS+1);version--){
      const detail=await this.versionDetail(upstreamProjectId,`v${version}`,token);
      if(detail.name!==`v${version}`||detail.namespace!==namespace||detail.project_name!==projectName)
        throw Error("Mergin version detail differs from the requested version");
      if(!detail.changes.added.some(file=>members.some(member=>member.path===file.path)))continue;
      if(detail.author!==author||!exactServiceMarkers(detail.changes.added,members)||
        detail.changes.updated.length!==1||detail.changes.updated[0]?.path!==GEOPACKAGE_PATH||
        detail.changes.removed.some(file=>!SERVICE_MARKER_PATH.test(file.path)||
          members.some(member=>member.path===file.path)))
        throw Error("Mergin version holding the service projection markers is not exactly their publication");
      return {version,removed:detail.changes.removed.map(file=>file.path)};
    }
    throw Error("Mergin version holding the service projection markers is out of reach");
  }

  async verifyNativeServiceProjection(input:{projectPath:string;upstreamProjectId:string;
    credential:ServiceWriterCredential;snapshot:unknown;projectVersion:number}) {
    const {snapshot,...rest}=input;
    const {markers,...evidence}=await this.verifyNativeServiceProjectionBatch({...rest,snapshots:[snapshot]});
    return {...evidence,marker:markers[0]!};
  }

  /**
   * Proves that native version N is exactly the publication of these snapshots, in this order:
   * it adds one marker per snapshot and nothing else, updates only the GeoPackage, removes only
   * service markers, and its GeoPackage bytes equal version N-1's with every snapshot applied.
   */
  async verifyNativeServiceProjectionBatch(input:{projectPath:string;upstreamProjectId:string;
    credential:ServiceWriterCredential;snapshots:readonly unknown[];projectVersion:number}) {
    if(input.snapshots.length<1||input.snapshots.length>SERVICE_PROJECTION_BATCH_MAXIMUM)
      throw Error("Service projection verification input is invalid");
    const members=input.snapshots.map(serviceProjectionMember);
    if(new Set(members.map(member=>member.path)).size!==members.length||
      input.projectVersion<2||!Number.isSafeInteger(input.projectVersion)||
      Date.parse(input.credential.expiresAt)<=Date.now()+5_000)
      throw Error("Service projection verification input is invalid");
    const [namespace,name,extra]=input.projectPath.split("/");
    if(!namespace||!name||extra)throw Error("Service projection path is invalid");
    const login=LoginSchema.parse(await this.json("v1/auth/login",{method:"POST",
      body:JSON.stringify({login:input.credential.login,password:input.credential.password}),
      headers:{"content-type":"application/json"},maximumBytes:16_384}));
    if(login.username!==input.credential.login)throw Error("Service projection native identity differs");
    const token=login.session.token,base=`v1/project/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`;
    const readSnapshot=async(version:number)=>{
      const value=ProjectSnapshotSchema.parse(await this.json(`${base}?version=v${version}`,
        {token,maximumBytes:MAXIMUM_JSON_BYTES}));
      if(value.id!==input.upstreamProjectId||value.namespace!==namespace||value.name!==name||
        value.version!==`v${version}`)throw Error("Service projection native project identity differs");
      return value;
    };
    // The prior version's GeoPackage comes from its own changes when it touched the package
    // (a service projection always does); only the current listing is needed for the manifest.
    const priorVersion=`v${input.projectVersion-1}`;
    const [priorDetail,current]=await Promise.all([this.versionDetail(input.upstreamProjectId,priorVersion,token),
      readSnapshot(input.projectVersion)]);
    const priorTouched=[...priorDetail.changes.added,...priorDetail.changes.updated].find(item=>item.path===GEOPACKAGE_PATH);
    const prior=priorTouched&&priorDetail.name===priorVersion&&priorDetail.namespace===namespace&&
      priorDetail.project_name===name?{files:[priorTouched]}:await readSnapshot(input.projectVersion-1);
    const file=z.object({path:z.string(),size:z.number().int().nonnegative(),checksum:z.string()}).passthrough();
    const detail=z.object({name:z.string(),author:z.string(),created:z.string(),
      namespace:z.string(),project_name:z.string(),changes:z.object({
        added:z.array(file),updated:z.array(file),removed:z.array(file)}).strict()}).passthrough().parse(
      await this.json(`v1/project/version/${encodeURIComponent(input.upstreamProjectId)}/v${input.projectVersion}`,
        {token,maximumBytes:MAXIMUM_JSON_BYTES}));
    if(detail.name!==current.version||detail.author!==login.username||detail.namespace!==namespace||
      detail.project_name!==name||detail.changes.added.length!==members.length||
      detail.changes.added.some(item=>!members.some(member=>member.path===item.path))||
      detail.changes.updated.length!==1||detail.changes.updated[0]?.path!==GEOPACKAGE_PATH||
      detail.changes.removed.some(item=>!SERVICE_MARKER_PATH.test(item.path)||
        members.some(member=>member.path===item.path)))
      throw Error("Service projection native version contains unrelated changes");
    if(!exactServiceMarkers(detail.changes.added,members)||!exactServiceMarkers(
      current.files.filter(item=>members.some(member=>member.path===item.path)),members))
      throw Error("Service projection native marker metadata differs");
    const raw=async(path:string,version:number,maximumBytes:number)=>this.bytes(
      `v1/project/raw/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}?${new URLSearchParams({
        file:path,version:`v${version}`})}`,{token,maximumBytes});
    for(const member of members)if(!(await raw(member.path,input.projectVersion,4096)).equals(member.marker))
      throw Error("Service projection native marker bytes differ");
    const priorFile=prior.files.find(item=>item.path===GEOPACKAGE_PATH);
    const currentFile=current.files.find(item=>item.path===GEOPACKAGE_PATH);
    if(!priorFile||!currentFile||currentFile.size!==detail.changes.updated[0]?.size||
      currentFile.checksum!==detail.changes.updated[0]?.checksum)
      throw Error("Service projection GeoPackage manifest differs");
    const [priorBytes,currentBytes]=await Promise.all([
      raw(GEOPACKAGE_PATH,input.projectVersion-1,MAXIMUM_GEOPACKAGE_BYTES),
      raw(GEOPACKAGE_PATH,input.projectVersion,MAXIMUM_GEOPACKAGE_BYTES)]);
    if(priorBytes.length!==priorFile.size||sha1(priorBytes)!==priorFile.checksum||
      currentBytes.length!==currentFile.size||sha1(currentBytes)!==currentFile.checksum)
      throw Error("Service projection native GeoPackage bytes differ from manifest");
    const workspace=await mkdtemp(join(tmpdir(),"rockdev-service-echo-v6-"));
    try{
      const path=join(workspace,GEOPACKAGE_PATH);
      await writeFile(path,priorBytes,{mode:0o600});
      const database=new DatabaseSync(path,{allowExtension:false});
      try{for(const member of members)applyServiceProjectionV6(database,member.projection);}finally{database.close();}
      if(!(await readFile(path)).equals(currentBytes))
        throw Error("Service projection native GeoPackage has an unrelated byte change");
    }finally{await rm(workspace,{recursive:true,force:true});}
    const versionManifestSha256=createHash("sha256").update(canonicalJson({schemaVersion:1,
      projectId:current.id,namespace,projectName:name,version:current.version,author:detail.author,
      created:detail.created,files:current.files.map(item=>({path:item.path,size:item.size,
        checksum:item.checksum})).sort((left,right)=>compareMerginManifestPaths(left.path,right.path))})).digest("hex");
    return {projectVersion:input.projectVersion,versionManifestSha256,merginAuthor:detail.author,
      sourceGeoPackageSize:currentBytes.length,sourceGeoPackageSha1:sha1(currentBytes),
      sourceGeoPackageSha256:createHash("sha256").update(currentBytes).digest("hex"),
      markers:members.map(member=>({kind:"SERVICE_PROJECTION_V6" as const,ledgerId:member.projection.mutationId,
        path:member.path,size:member.marker.length,sha1:sha1(member.marker),
        sha256:createHash("sha256").update(member.marker).digest("hex")})),
      prunedMarkers:detail.changes.removed.map(item=>({path:item.path,size:item.size,checksum:item.checksum}))};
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

// The service accepts at most 10 MiB per chunk. Keep file size and checksum
// over the entire payload and retain the exact order declared at push start.
const CHUNK_BYTES=8*1024*1024;
function chunkedUpload<T extends {bytes:Uint8Array}>(file:T){
  const parts=Array.from({length:Math.max(1,Math.ceil(file.bytes.byteLength/CHUNK_BYTES))},(_,i)=>({
    id:randomUUID(), bytes:file.bytes.subarray(i*CHUNK_BYTES,(i+1)*CHUNK_BYTES),
  }));
  return {...file,parts};
}
function descriptor(upload: { path: string; bytes: Uint8Array; parts:{id:string}[] }) {
  return {
    path: upload.path,
    checksum: sha1(upload.bytes),
    size: upload.bytes.byteLength,
    chunks: upload.parts.map(part=>part.id),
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
    if (schema?.schema_version !== projection.fieldSchemaVersion) {
      throw new TerminalPublicationError(
        "field_schema_mismatch",
        "Projection target is not a rockdev-field GeoPackage",
      );
    }
    if (projection.schemaVersion===5&&projection.subjectKind==="PROBLEM") {
      applyProblemProjectionV5(database,projection);
      database.exec("COMMIT");
      return;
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
    if("featureKind" in projection)database.prepare("UPDATE development_places SET feature_kind=? WHERE id=?").run(projection.kind==='BOULDER'?projection.featureKind??'BOULDER':null,projection.sourceFeatureId);
    if(projection.schemaVersion===5&&projection.subjectKind==="PLACE")database.prepare("UPDATE development_places SET characteristics_json=? WHERE id=?")
      .run(canonicalJson(projection.characteristics),projection.sourceFeatureId);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function applyProblemProjectionV5(
  database:DatabaseSync,
  projection:z.infer<typeof FieldProblemProjectionSnapshotV5Schema>,
):void {
  if(!database.prepare("SELECT 1 FROM development_places WHERE id=? AND kind='BOULDER'").get(projection.boulderFeatureId))
    throw new TerminalPublicationError("projection_ancestor_missing","Projected problem Boulder is absent");
  const current=database.prepare(`SELECT boulder_id,problem_name,stable_code,metadata_revision,projection_intent_id
    FROM development_problems WHERE id=?`).get(projection.sourceFeatureId) as Record<string,unknown>|undefined;
  if(current?.projection_intent_id===projection.projectionIntentId)return;
  const characteristics=canonicalJson(projection.characteristics);
  if(current) {
    if(typeof current.metadata_revision!=="number"||projection.metadataRevision!==current.metadata_revision+1)
      throw new TerminalPublicationError("projection_revision_conflict","Projected problem revision is not consecutive");
    const updated=database.prepare(`UPDATE development_problems SET boulder_id=?,problem_name=?,stable_code=?,metadata_revision=?,
      characteristics_json=?,observed_at=?,projection_intent_id=? WHERE id=? AND metadata_revision=?`).run(
      projection.boulderFeatureId,projection.problemName,projection.stableCode,projection.metadataRevision,characteristics,
      projection.observedAt,projection.projectionIntentId,projection.sourceFeatureId,current.metadata_revision);
    if(updated.changes!==1)throw new TerminalPublicationError("projection_revision_conflict","Projected problem update lost its revision check");
  } else database.prepare(`INSERT INTO development_problems(id,boulder_id,problem_name,stable_code,metadata_revision,
    characteristics_json,observed_at,projection_intent_id) VALUES(?,?,?,?,?,?,?,?)`).run(
      projection.sourceFeatureId,projection.boulderFeatureId,projection.problemName,projection.stableCode,
      projection.metadataRevision,characteristics,projection.observedAt,projection.projectionIntentId);
}

export function applyOfflineOperations(
  database: DatabaseSync,
  operations: RockdevOfflineOperationV6[],
  objects: RockdevRetainedOfflineSyncBatch["objects"] = [],
): void {
  database.exec("PRAGMA foreign_keys = ON; BEGIN IMMEDIATE");
  const pendingCreationFeatures = new Map<string, string>();
  try {
    const schema = database.prepare("SELECT schema_version FROM topomare_field_schema WHERE singleton = 1").get();
    if (!(["rockdev-field-v3","rockdev-field-v4","rockdev-field-v5"] as unknown[]).includes(schema?.schema_version)) {
      throw new TerminalPublicationError("field_schema_mismatch", "Offline batch and GeoPackage field versions differ");
    }
    for (const operation of operations) {
      const parsed=schema?.schema_version==="rockdev-field-v5"?RockdevOfflineOperationV6Schema.parse(operation):
        schema?.schema_version==="rockdev-field-v4"?RockdevOfflineOperationV5Schema.parse(operation):RockdevOfflineOperationV4Schema.parse(operation);
      applyCurrentOperation(database, parsed, objects, pendingCreationFeatures);
    }
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function applyCurrentOperation(
  database: DatabaseSync,
  operation: RockdevOfflineOperationV6,
  objects: RockdevRetainedOfflineSyncBatch["objects"],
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
        "Earlier field creation could not be resolved",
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
      const physicalColumn=database.prepare("PRAGMA table_info(development_places)").all().some(column=>column.name==='feature_kind');
      if(physicalColumn)database.prepare("UPDATE development_places SET feature_kind=? WHERE id=?").run(operation.placeKind==='BOULDER'&&'featureKind' in operation?operation.featureKind??'BOULDER':null,operation.featureId);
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
          "Field rename lost its expected name or revision check",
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
        WHERE id = ? AND ${database.prepare("PRAGMA table_info(development_places)").all().some(column=>column.name==='feature_kind')?"kind IN ('BOULDER','SEARCH_AREA')":"(kind <> 'BOULDER' OR parent_id IS NULL)"}
          AND (? IS NULL OR aggregate_revision = ?)
      `).run(operation.lifecycle, operation.observedAt, featureId,
        expectedRevision ?? null, expectedRevision ?? null);
      if (updated.changes !== 1) {
        throw new TerminalPublicationError(
          "place_transition_conflict",
          "Field transition lost its kind or revision check",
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
          "Field Boulder position lost its kind or revision check",
        );
      }
      return;
    }
    case "PLACE_CHARACTERISTICS_PATCH": {
      const featureId=resolveReference(operation.target);
      const current=database.prepare(`SELECT kind,aggregate_revision,characteristics_json FROM development_places WHERE id=?`)
        .get(featureId) as {kind?:unknown;aggregate_revision?:unknown;characteristics_json?:unknown}|undefined;
      if(!current||!["AREA","SECTOR","BOULDER"].includes(String(current.kind))||current.aggregate_revision!==operation.expectedRevision)
        throw new TerminalPublicationError("place_characteristics_conflict","Field place characteristics lost their subject or revision check");
      const characteristics=patchCanonicalCharacteristics(current.characteristics_json,operation.upsert,operation.remove);
      const updated=database.prepare(`UPDATE development_places SET characteristics_json=?,aggregate_revision=aggregate_revision+1,
        observed_at=? WHERE id=? AND aggregate_revision=?`).run(characteristics,operation.observedAt,featureId,operation.expectedRevision);
      if(updated.changes!==1)throw new TerminalPublicationError("place_characteristics_conflict","Field place characteristic update became stale");
      return;
    }
    case "PROBLEM_CHARACTERISTICS_PATCH": {
      const current=database.prepare(`SELECT metadata_revision,characteristics_json FROM development_problems WHERE id=?`)
        .get(operation.problemId) as {metadata_revision?:unknown;characteristics_json?:unknown}|undefined;
      if(!current||current.metadata_revision!==operation.expectedRevision)
        throw new TerminalPublicationError("problem_characteristics_conflict","Field problem characteristics lost their subject or revision check");
      const characteristics=patchCanonicalCharacteristics(current.characteristics_json,operation.upsert,operation.remove);
      const updated=database.prepare(`UPDATE development_problems SET characteristics_json=?,metadata_revision=metadata_revision+1,
        observed_at=? WHERE id=? AND metadata_revision=?`).run(characteristics,operation.observedAt,operation.problemId,operation.expectedRevision);
      if(updated.changes!==1)throw new TerminalPublicationError("problem_characteristics_conflict","Field problem characteristic update became stale");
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
          "Photo Boulder is absent from the field projection",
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

function patchCanonicalCharacteristics(raw:unknown,upsert:unknown,remove:unknown):string {
  if(typeof raw!=="string"||!Array.isArray(upsert)||!Array.isArray(remove))
    throw new TerminalPublicationError("characteristics_json_invalid","Canonical characteristic projection is invalid");
  let decoded:unknown;
  try{decoded=JSON.parse(raw);}catch{throw new TerminalPublicationError("characteristics_json_invalid","Canonical characteristic projection is invalid");}
  const current=CharacteristicMutationValueSchema.array().max(32).safeParse(decoded);
  const additions=CharacteristicMutationValueSchema.array().max(32).safeParse(upsert);
  const removals=z.array(CharacteristicKeySchema.exclude(["APPROACH_DISTANCE"])).max(32).safeParse(remove);
  if(!current.success||!additions.success||!removals.success||canonicalJson(current.data)!==raw)
    throw new TerminalPublicationError("characteristics_json_invalid","Canonical characteristic projection is invalid");
  const byKey=new Map(current.data.map(value=>[value.key,value]));
  for(const key of removals.data)byKey.delete(key);
  for(const value of additions.data)byKey.set(value.key,value);
  const result=[...byKey.values()].sort((left,right)=>left.key.localeCompare(right.key));
  const encoded=canonicalJson(result);
  if(encoded===raw)throw new TerminalPublicationError("characteristics_no_change","Characteristic patch would not change the projection");
  return encoded;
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
