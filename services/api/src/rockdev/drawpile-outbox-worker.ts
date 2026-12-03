import {
  DrawpileCommandIdempotencyKeySchema,
  DrawpileDocumentProvisionAgentRequestSchema,
  DrawpileDocumentProvisionOutboxPayloadSchema,
  DrawpileRouteLayerAgentRequestSchema,
  DrawpileRouteLayerRenameAgentRequestSchema,
  DrawpileRouteLayerRenameOutboxPayloadSchema,
  DrawpileRouteLayerOutboxPayloadSchema,
  DrawpileTopoContributionAgentRequestSchema,
  DrawpileTopoContributionOutboxPayloadSchema,
  Sha256Schema,
  UuidSchema,
  drawpileRouteLayerName,
  drawpileContributionLayerName,
} from "@topomare/rockdev-contracts";
import type { Pool } from "pg";
import { z } from "zod";
import {
  DrawpileCommandAgentContractError,
  DrawpileCommandAgentRejectedError,
  DrawpileCommandAgentUnavailableError,
  ProtectedMediaReadAuthorizerUnavailableError,
  RecordingReadAuthorizerUnavailableError,
  type DrawpileCommandAgent,
  type ProtectedMediaReadAuthorizer,
  type RecordingReadAuthorizer,
} from "./drawpile-command-agent.js";

const FailureCodeSchema = z.enum([
  "agent_unavailable",
  "agent_contract_mismatch",
  "agent_rejected_background_unavailable",
  "agent_rejected_background_digest_mismatch",
  "agent_rejected_session_alias_conflict",
  "agent_rejected_session_contract_mismatch",
  "agent_rejected_layer_identity_conflict",
  "agent_rejected_document_unavailable",
  "agent_rejected_session_reset_conflict",
  "agent_rejected_recording_digest_mismatch",
  "agent_rejected_recording_contract_mismatch",
  "agent_rejected_contribution_identity_conflict",
  "agent_rejected_durable_sync_unavailable",
  "media_gateway_unavailable",
  "recording_provider_unavailable",
  "command_contract_invalid",
  "command_identity_mismatch",
  "drawing_unavailable",
  "unexpected_failure",
]);
const MAXIMUM_READ_AUTHORIZATION_LIFETIME_MS = 300_000;
const MAXIMUM_RECORDING_AUTHORIZATION_LIFETIME_MS = 120_000;
export type DrawpileWorkerFailureCode = z.infer<typeof FailureCodeSchema>;

const CompletionResultSchema = z
  .object({
    completion_outcome: z.enum(["APPLIED", "STALE", "ORPHANED"]),
    failure_code: FailureCodeSchema.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if ((value.completion_outcome === "ORPHANED") !== (value.failure_code !== null)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "orphaned completion must carry exactly one failure code",
      });
    }
  });
type CompletionResult = z.infer<typeof CompletionResultSchema>;

const ClaimedCommandSchema = z
  .object({
    outbox_id: z.string().regex(/^[1-9][0-9]*$/u),
    command_topic: z.enum([
      "drawpile.document.provision",
      "drawpile.route_layer.create",
      "drawpile.route_layer.rename",
      "drawpile.topo_contribution.replay",
    ]),
    aggregate_id: UuidSchema,
    idempotency_key: DrawpileCommandIdempotencyKeySchema,
    payload: z.unknown(),
    payload_sha256: Sha256Schema,
    attempt: z.number().int().positive().max(20),
    claim_token: UuidSchema,
  })
  .strict();

type ClaimedCommand = z.infer<typeof ClaimedCommandSchema>;

const ProvisionContextSchema = z
  .object({
    drawing_document_id: UuidSchema,
    document_state: z.enum(["PENDING_PROVISION", "ACTIVE", "ARCHIVED", "FAILED"]),
    export_freeze_state: z.enum(["EDITABLE", "FREEZING", "FROZEN"]),
    photo_id: UuidSchema,
    photo_freeze_state: z.enum(["AVAILABLE", "FROZEN"]),
    photo_deleted: z.boolean(),
    background_blob_id: UuidSchema,
    object_key: z.string().regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u),
    background_blob_sha256: Sha256Schema,
    background_pixel_sha256: Sha256Schema,
    blob_purged: z.boolean(),
    session_alias: z.string().regex(/^topo-[0-9a-f]{19}$/u),
    provisioning_idempotency_key: z.string().min(1).max(255),
    bootstrap_contract_sha256: Sha256Schema,
    expected_admin_description_sha256: Sha256Schema,
    submission_archived: z.boolean(),
    boulder_unavailable: z.boolean(),
  })
  .strict();

const RouteLayerContextSchema = z
  .object({
    drawing_document_id: UuidSchema,
    document_state: z.enum(["PENDING_PROVISION", "ACTIVE", "ARCHIVED", "FAILED"]),
    export_freeze_state: z.enum(["EDITABLE", "FREEZING", "FROZEN"]),
    drawpile_session_ulid: z.string().nullable(),
    line_id: UuidSchema,
    line_state: z.enum(["ACTIVE", "WITHDRAWN"]),
    semantic_layer_id: UuidSchema,
    stable_code: z.string().regex(/^R[0-9]{3,}$/u),
    label: z.string().min(1).max(120),
    brush_policy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
    drawpile_layer_id: z.string().nullable(),
    submission_archived: z.boolean(),
    boulder_unavailable: z.boolean(),
    photo_deleted: z.boolean(),
    blob_purged: z.boolean(),
  })
  .strict();

const RenameContextSchema = RouteLayerContextSchema.extend({
  rename_id: UuidSchema,
  rename_state: z.literal("PENDING"),
  previous_label: z.string().min(1).max(120),
  requested_label: z.string().min(1).max(120),
  pending_rename_id: UuidSchema,
}).strict();

const ContributionContextSchema = z.object({
  contribution_id: UuidSchema,
  source_import: z.boolean(),
  source_reset_replay: z.boolean().default(false),
  route_layer_id: z.string().nullable(),
  contribution_state: z.enum(["RECEIVED", "LAYER_PENDING", "APPLIED", "REJECTED"]),
  actor_user_id: UuidSchema,
  base_session_ulid: z.string().regex(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u),
  base_reset_start_id: z.string().regex(/^(?:0|[1-9][0-9]{0,9})$/u),
  base_history_position: z.string().regex(/^(?:0|[1-9][0-9]{0,9})$/u),
  recording_sha256: Sha256Schema,
  recording_byte_size: z.string().regex(/^[1-9][0-9]*$/u),
  recording_mime_type: z.literal("application/x-drawpile-recording"),
  recording_available: z.boolean(),
  drawing_document_id: UuidSchema,
  document_state: z.enum(["PENDING_PROVISION", "ACTIVE", "ARCHIVED", "FAILED"]),
  export_freeze_state: z.enum(["EDITABLE", "FREEZING", "FROZEN"]),
  drawpile_session_ulid: z.string().nullable(),
  background_pixel_sha256: Sha256Schema,
  contribution_background_pixel_sha256: Sha256Schema,
  line_id: UuidSchema,
  line_state: z.enum(["ACTIVE", "WITHDRAWN"]),
  semantic_layer_id: UuidSchema,
  stable_code: z.string().regex(/^R[0-9]{3,}$/u),
  submission_archived: z.boolean(),
  boulder_unavailable: z.boolean(),
  photo_deleted: z.boolean(),
  blob_purged: z.boolean(),
}).strict();

export interface DrawpileOutboxWorkerOptions {
  workerInstanceId: string;
  recoveryAfterSeconds: number;
  maxAttempts: number;
  retryBaseSeconds: number;
  retryMaxSeconds: number;
  minimumReadAuthorizationLifetimeMs: number;
}

export type DrawpileOutboxWorkerCycleResult =
  | { status: "IDLE" }
  | {
      status: "SUCCEEDED" | "STALE";
      commandTopic: ClaimedCommand["command_topic"];
      idempotencyKey: string;
      attempt: number;
    }
  | {
      status: "FAILED";
      commandTopic: ClaimedCommand["command_topic"];
      idempotencyKey: string;
      attempt: number;
      failureCode: DrawpileWorkerFailureCode;
      retryable: boolean;
    };

class DrawpileWorkerPreconditionError extends Error {
  constructor(readonly failureCode: "command_identity_mismatch" | "drawing_unavailable") {
    super("Drawpile command precondition failed");
  }
}

export class DrawpileOutboxWorker {
  readonly #options: DrawpileOutboxWorkerOptions;

  constructor(
    private readonly pool: Pool,
    private readonly agent: DrawpileCommandAgent,
    private readonly media: ProtectedMediaReadAuthorizer,
    private readonly recordings: RecordingReadAuthorizer,
    options: DrawpileOutboxWorkerOptions,
  ) {
    this.#options = z
      .object({
        workerInstanceId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u),
        recoveryAfterSeconds: z.number().int().min(30).max(86_400),
        maxAttempts: z.number().int().min(1).max(20),
        retryBaseSeconds: z.number().int().min(1).max(86_400),
        retryMaxSeconds: z.number().int().min(1).max(604_800),
        minimumReadAuthorizationLifetimeMs: z.number().int().min(5_000).max(300_000),
      })
      .strict()
      .parse(options);
    if (this.#options.retryBaseSeconds > this.#options.retryMaxSeconds) {
      throw new Error("Drawpile retry base cannot exceed retry maximum");
    }
  }

  async runOnce(): Promise<DrawpileOutboxWorkerCycleResult> {
    const claimed = await this.claimNext();
    if (!claimed) return { status: "IDLE" };

    try {
      const completion = claimed.command_topic === "drawpile.document.provision"
        ? await this.provisionDocument(claimed)
        : claimed.command_topic === "drawpile.route_layer.create"
          ? await this.createRouteLayer(claimed)
          : claimed.command_topic === "drawpile.route_layer.rename"
            ? await this.renameRouteLayer(claimed)
            : await this.replayTopoContribution(claimed);
      if (completion.completion_outcome === "ORPHANED") {
        return {
          status: "FAILED",
          commandTopic: claimed.command_topic,
          idempotencyKey: claimed.idempotency_key,
          attempt: claimed.attempt,
          failureCode: completion.failure_code!,
          retryable: false,
        };
      }
      return {
        status: completion.completion_outcome === "APPLIED" ? "SUCCEEDED" : "STALE",
        commandTopic: claimed.command_topic,
        idempotencyKey: claimed.idempotency_key,
        attempt: claimed.attempt,
      };
    } catch (error) {
      const failure = classifyFailure(error);
      const recorded = await this.fail(claimed, failure.code, failure.retryable);
      if (!recorded) {
        return {
          status: "STALE",
          commandTopic: claimed.command_topic,
          idempotencyKey: claimed.idempotency_key,
          attempt: claimed.attempt,
        };
      }
      return {
        status: "FAILED",
        commandTopic: claimed.command_topic,
        idempotencyKey: claimed.idempotency_key,
        attempt: claimed.attempt,
        failureCode: failure.code,
        retryable: failure.retryable,
      };
    }
  }

  private async claimNext(): Promise<ClaimedCommand | undefined> {
    const result = await this.pool.query(
      `
        SELECT *
        FROM rockdev.claim_next_drawpile_command($1, $2, $3, $4, $5)
      `,
      [
        this.#options.workerInstanceId,
        this.#options.recoveryAfterSeconds,
        this.#options.maxAttempts,
        this.#options.retryBaseSeconds,
        this.#options.retryMaxSeconds,
      ],
    );
    const contributionResult = result.rows[0] === undefined
      ? await this.pool.query(
        `SELECT * FROM rockdev.claim_next_drawpile_contribution_command_v2($1, $2, $3, $4, $5)`,
        [
          this.#options.workerInstanceId,
          this.#options.recoveryAfterSeconds,
          this.#options.maxAttempts,
          this.#options.retryBaseSeconds,
          this.#options.retryMaxSeconds,
        ],
      )
      : undefined;
    const row = result.rows[0] ?? contributionResult?.rows[0];
    return row === undefined ? undefined : ClaimedCommandSchema.parse(row);
  }

  private async provisionDocument(claimed: ClaimedCommand): Promise<CompletionResult> {
    const payload = DrawpileDocumentProvisionOutboxPayloadSchema.parse(claimed.payload);
    if (
      payload.drawingDocumentId !== claimed.aggregate_id ||
      payload.idempotencyKey !== claimed.idempotency_key ||
      payload.idempotencyKey !== `drawpile-provision:${payload.drawingDocumentId}` ||
      payload.bootstrapContract.drawingDocumentId !== payload.drawingDocumentId ||
      payload.bootstrapContract.photoId !== payload.photoId ||
      payload.bootstrapContract.backgroundBlobId !== payload.backgroundBlobId ||
      payload.bootstrapContract.backgroundBlobSha256 !== payload.backgroundBlobSha256 ||
      payload.bootstrapContract.backgroundPixelSha256 !== payload.backgroundPixelSha256
    ) {
      throw new DrawpileWorkerPreconditionError("command_identity_mismatch");
    }

    const contextResult = await this.pool.query(
      `
        SELECT document.id AS drawing_document_id,
               document.state::text AS document_state,
               document.export_freeze_state::text AS export_freeze_state,
               photo.id AS photo_id,
               photo.freeze_state::text AS photo_freeze_state,
               photo.deleted_at IS NOT NULL AS photo_deleted,
               blob.id AS background_blob_id,
               blob.object_key,
               blob.sha256 AS background_blob_sha256,
               document.background_pixel_sha256,
               blob.purged_at IS NOT NULL AS blob_purged,
               document.session_alias,
               document.provisioning_idempotency_key,
               document.bootstrap_contract_sha256,
               document.expected_admin_description_sha256,
               submission.archived_at IS NOT NULL AS submission_archived,
               NOT rockdev.lock_current_media_boulder(boulder.id) AS boulder_unavailable
        FROM rockdev.drawing_documents AS document
        JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
        JOIN rockdev.media_blobs AS blob ON blob.id = document.background_blob_id
        JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
        JOIN rockdev.media_boulders AS boulder ON boulder.id = submission.boulder_id
        WHERE document.id = $1
      `,
      [claimed.aggregate_id],
    );
    if (contextResult.rowCount !== 1) {
      throw new DrawpileWorkerPreconditionError("drawing_unavailable");
    }
    const context = ProvisionContextSchema.parse(contextResult.rows[0]);
    if (
      context.document_state !== "PENDING_PROVISION" ||
      context.export_freeze_state !== "EDITABLE" ||
      context.photo_deleted ||
      context.blob_purged ||
      context.submission_archived ||
      context.boulder_unavailable
    ) {
      throw new DrawpileWorkerPreconditionError("drawing_unavailable");
    }
    if (
      context.drawing_document_id !== payload.drawingDocumentId ||
      context.photo_id !== payload.photoId ||
      context.background_blob_id !== payload.backgroundBlobId ||
      context.background_blob_sha256 !== payload.backgroundBlobSha256 ||
      context.background_pixel_sha256 !== payload.backgroundPixelSha256 ||
      context.session_alias !== payload.bootstrapContract.sessionAlias ||
      context.provisioning_idempotency_key !== payload.idempotencyKey ||
      context.bootstrap_contract_sha256 !== payload.bootstrapContractSha256 ||
      context.expected_admin_description_sha256 !==
        payload.bootstrapContract.adminDescriptionSha256
    ) {
      throw new DrawpileWorkerPreconditionError("command_identity_mismatch");
    }

    const readAuthorization = await this.media.authorizeRead({
      photoId: context.photo_id,
      objectKey: context.object_key,
      sha256: context.background_blob_sha256,
    });
    const authorizationLifetimeMs = Date.parse(readAuthorization.expiresAt) - Date.now();
    if (
      authorizationLifetimeMs < this.#options.minimumReadAuthorizationLifetimeMs ||
      authorizationLifetimeMs > MAXIMUM_READ_AUTHORIZATION_LIFETIME_MS
    ) {
      throw new ProtectedMediaReadAuthorizerUnavailableError();
    }
    const backgroundReadAuthorization = {
      photoId: readAuthorization.photoId,
      objectKey: readAuthorization.objectKey,
      sha256: readAuthorization.sha256,
      url: readAuthorization.url,
      expiresAt: readAuthorization.expiresAt,
    };
    const request = DrawpileDocumentProvisionAgentRequestSchema.parse({
      schemaVersion: 1,
      commandTopic: claimed.command_topic,
      idempotencyKey: claimed.idempotency_key,
      payloadSha256: claimed.payload_sha256,
      drawingDocumentId: payload.drawingDocumentId,
      bootstrapContract: payload.bootstrapContract,
      bootstrapContractSha256: payload.bootstrapContractSha256,
      backgroundReadAuthorization,
    });
    const response = await this.agent.provisionDocument(request);
    const completion = await this.pool.query(
      `
        SELECT completion_outcome::text, failure_code::text
        FROM rockdev.complete_drawpile_document_provision(
          $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb
        )
      `,
      [
        claimed.outbox_id,
        claimed.idempotency_key,
        claimed.payload_sha256,
        claimed.attempt,
        this.#options.workerInstanceId,
        claimed.claim_token,
        response.drawpileSessionUlid,
        response.photoLayerId,
        response,
      ],
    );
    return CompletionResultSchema.parse(completion.rows[0]);
  }

  private async createRouteLayer(claimed: ClaimedCommand): Promise<CompletionResult> {
    const payload = DrawpileRouteLayerOutboxPayloadSchema.parse(claimed.payload);
    if (
      payload.drawingDocumentId !== claimed.aggregate_id ||
      payload.idempotencyKey !== claimed.idempotency_key ||
      payload.idempotencyKey !== `drawpile-layer:${payload.lineId}` ||
      payload.layerName !== drawpileRouteLayerName(payload.stableCode, payload.label)
    ) {
      throw new DrawpileWorkerPreconditionError("command_identity_mismatch");
    }
    const contextResult = await this.pool.query(
      `
        SELECT document.id AS drawing_document_id,
               document.state::text AS document_state,
               document.export_freeze_state::text AS export_freeze_state,
               document.drawpile_session_ulid,
               line.id AS line_id,
               line.state::text AS line_state,
               line.semantic_layer_id,
               line.stable_code,
               line.label,
               line.brush_policy,
               line.drawpile_layer_id::text,
               submission.archived_at IS NOT NULL AS submission_archived,
               NOT rockdev.lock_current_media_boulder(boulder.id) AS boulder_unavailable,
               photo.deleted_at IS NOT NULL AS photo_deleted,
               blob.purged_at IS NOT NULL AS blob_purged
        FROM rockdev.topo_lines AS line
        JOIN rockdev.drawing_documents AS document ON document.id = line.drawing_document_id
        JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
        JOIN rockdev.media_blobs AS blob ON blob.id = document.background_blob_id
        JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
        JOIN rockdev.media_boulders AS boulder ON boulder.id = submission.boulder_id
        WHERE document.id = $1 AND line.id = $2
      `,
      [claimed.aggregate_id, payload.lineId],
    );
    if (contextResult.rowCount !== 1) {
      throw new DrawpileWorkerPreconditionError("drawing_unavailable");
    }
    const context = RouteLayerContextSchema.parse(contextResult.rows[0]);
    if (
      context.document_state !== "ACTIVE" ||
      context.export_freeze_state !== "EDITABLE" ||
      context.drawpile_session_ulid === null ||
      context.line_state !== "ACTIVE" ||
      context.drawpile_layer_id !== null ||
      context.submission_archived ||
      context.boulder_unavailable ||
      context.photo_deleted ||
      context.blob_purged
    ) {
      throw new DrawpileWorkerPreconditionError("drawing_unavailable");
    }
    if (
      context.drawing_document_id !== payload.drawingDocumentId ||
      context.line_id !== payload.lineId ||
      context.semantic_layer_id !== payload.semanticLayerId ||
      context.stable_code !== payload.stableCode ||
      context.label !== payload.label ||
      context.brush_policy !== payload.brushPolicy
    ) {
      throw new DrawpileWorkerPreconditionError("command_identity_mismatch");
    }

    const request = DrawpileRouteLayerAgentRequestSchema.parse({
      schemaVersion: 1,
      commandTopic: claimed.command_topic,
      idempotencyKey: claimed.idempotency_key,
      payloadSha256: claimed.payload_sha256,
      drawingDocumentId: payload.drawingDocumentId,
      drawpileSessionUlid: context.drawpile_session_ulid,
      lineId: payload.lineId,
      semanticLayerId: payload.semanticLayerId,
      stableCode: payload.stableCode,
      label: payload.label,
      layerName: payload.layerName,
      brushPolicy: payload.brushPolicy,
    });
    const response = await this.agent.createRouteLayer(request);
    const completion = await this.pool.query(
      `
        SELECT completion_outcome::text, failure_code::text
        FROM rockdev.complete_drawpile_route_layer(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb
        )
      `,
      [
        claimed.outbox_id,
        claimed.idempotency_key,
        claimed.payload_sha256,
        claimed.attempt,
        this.#options.workerInstanceId,
        claimed.claim_token,
        payload.lineId,
        response.drawpileSessionUlid,
        response.drawpileLayerId,
        response,
      ],
    );
    return CompletionResultSchema.parse(completion.rows[0]);
  }

  private async renameRouteLayer(claimed: ClaimedCommand): Promise<CompletionResult> {
    const payload = DrawpileRouteLayerRenameOutboxPayloadSchema.parse(claimed.payload);
    if (
      payload.drawingDocumentId !== claimed.aggregate_id ||
      payload.idempotencyKey !== claimed.idempotency_key ||
      payload.idempotencyKey !== `drawpile-rename:${payload.renameId}` ||
      payload.layerName !== drawpileRouteLayerName(payload.stableCode, payload.label)
    ) {
      throw new DrawpileWorkerPreconditionError("command_identity_mismatch");
    }
    const contextResult = await this.pool.query(
      `
        SELECT document.id AS drawing_document_id,
               document.state::text AS document_state,
               document.export_freeze_state::text AS export_freeze_state,
               document.drawpile_session_ulid,
               line.id AS line_id,
               line.state::text AS line_state,
               line.semantic_layer_id,
               line.stable_code,
               line.label,
               line.brush_policy,
               job.id AS rename_id, job.state AS rename_state,
               job.previous_label, job.requested_label, line.pending_rename_id,
               line.drawpile_layer_id::text,
               submission.archived_at IS NOT NULL AS submission_archived,
               NOT rockdev.lock_current_media_boulder(boulder.id) AS boulder_unavailable,
               photo.deleted_at IS NOT NULL AS photo_deleted,
               blob.purged_at IS NOT NULL AS blob_purged
        FROM rockdev.topo_lines AS line
        JOIN rockdev.topo_line_rename_jobs AS job ON job.id = line.pending_rename_id
        JOIN rockdev.drawing_documents AS document ON document.id = line.drawing_document_id
        JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
        JOIN rockdev.media_blobs AS blob ON blob.id = document.background_blob_id
        JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
        JOIN rockdev.media_boulders AS boulder ON boulder.id = submission.boulder_id
        WHERE document.id = $1 AND line.id = $2 AND job.id = $3
      `,
      [claimed.aggregate_id, payload.lineId, payload.renameId],
    );
    if (contextResult.rowCount !== 1) {
      throw new DrawpileWorkerPreconditionError("drawing_unavailable");
    }
    const context = RenameContextSchema.parse(contextResult.rows[0]);
    if (
      context.document_state !== "ACTIVE" ||
      context.export_freeze_state !== "EDITABLE" ||
      context.drawpile_session_ulid === null ||
      context.line_state !== "ACTIVE" ||
      context.drawpile_layer_id === null ||
      context.submission_archived ||
      context.boulder_unavailable ||
      context.photo_deleted ||
      context.blob_purged
    ) {
      throw new DrawpileWorkerPreconditionError("drawing_unavailable");
    }
    if (
      context.drawing_document_id !== payload.drawingDocumentId ||
      context.line_id !== payload.lineId ||
      context.semantic_layer_id !== payload.semanticLayerId ||
      context.stable_code !== payload.stableCode ||
      context.label !== payload.label ||
      context.rename_id !== payload.renameId ||
      context.pending_rename_id !== payload.renameId ||
      context.previous_label !== payload.label ||
      context.requested_label !== payload.newLabel
    ) {
      throw new DrawpileWorkerPreconditionError("command_identity_mismatch");
    }

    const request = DrawpileRouteLayerRenameAgentRequestSchema.parse({
      ...payload,
      schemaVersion: 1,
      commandTopic: claimed.command_topic,
      payloadSha256: claimed.payload_sha256,
      drawpileSessionUlid: context.drawpile_session_ulid,
      drawpileLayerId: Number(context.drawpile_layer_id),
    });
    const response = await this.agent.renameRouteLayer(request);
    const completion = await this.pool.query(
      `
        SELECT completion_outcome::text, failure_code::text
        FROM rockdev.complete_drawpile_route_layer_rename(
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb
        )
      `,
      [
        claimed.outbox_id,
        claimed.idempotency_key,
        claimed.payload_sha256,
        claimed.attempt,
        this.#options.workerInstanceId,
        claimed.claim_token,
        payload.renameId,
        response.drawpileSessionUlid,
        response.drawpileLayerId,
        response,
      ],
    );
    return CompletionResultSchema.parse(completion.rows[0]);
  }

  private async replayTopoContribution(claimed: ClaimedCommand): Promise<CompletionResult> {
    const payload = DrawpileTopoContributionOutboxPayloadSchema.parse(claimed.payload);
    if (
      payload.contributionId !== claimed.aggregate_id ||
      payload.idempotencyKey !== claimed.idempotency_key ||
      payload.idempotencyKey !== `drawpile-contribution:${payload.contributionId}`
    ) {
      throw new DrawpileWorkerPreconditionError("command_identity_mismatch");
    }
    const result = await this.pool.query(`
      SELECT contribution.id AS contribution_id,
             contribution.state::text AS contribution_state,
             contribution.actor_user_id,
             contribution.base_session_ulid,
             contribution.base_reset_start_id::text,
             contribution.base_history_position::text,
             contribution.recording_sha256,
             contribution.background_pixel_sha256 AS contribution_background_pixel_sha256,
             coalesce(object.byte_size,journal.byte_size)::text AS recording_byte_size,
             coalesce(object.mime_type,journal.mime_type) AS recording_mime_type,
             coalesce(object.bytes,journal.bytes) IS NOT NULL AS recording_available,
             document.id AS drawing_document_id,
             document.state::text AS document_state,
             document.export_freeze_state::text AS export_freeze_state,
             document.drawpile_session_ulid,
             document.background_pixel_sha256,
             line.id AS line_id,
             line.state::text AS line_state,
             line.semantic_layer_id,
             line.stable_code,
             contribution.source_import,
             contribution.source_reset_replay_of IS NOT NULL AS source_reset_replay,
             line.drawpile_layer_id::text AS route_layer_id,
             submission.archived_at IS NOT NULL AS submission_archived,
             NOT rockdev.lock_current_media_boulder(boulder.id) AS boulder_unavailable,
             photo.deleted_at IS NOT NULL AS photo_deleted,
             blob.purged_at IS NOT NULL AS blob_purged
      FROM rockdev.topo_line_contributions AS contribution
      LEFT JOIN rockdev.offline_sync_objects AS object
        ON object.batch_id = contribution.offline_batch_id
       AND object.object_id = contribution.recording_object_id
      LEFT JOIN rockdev.offline_markup_recordings_v9 journal
        ON journal.actor_user_id=contribution.actor_user_id AND journal.operation_id=contribution.journal_operation_id
       AND journal.contribution_id=coalesce(contribution.source_reset_replay_of,contribution.id)
       AND journal.sha256=contribution.recording_sha256
      JOIN rockdev.topo_lines AS line ON line.id = contribution.line_id
      JOIN rockdev.drawing_documents AS document ON document.id = line.drawing_document_id
      JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
      JOIN rockdev.media_blobs AS blob ON blob.id = document.background_blob_id
      JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
      JOIN rockdev.media_boulders AS boulder ON boulder.id = submission.boulder_id
      WHERE contribution.id = $1 AND line.id = $2 AND document.id = $3
    `, [payload.contributionId, payload.lineId, payload.drawingDocumentId]);
    if (result.rowCount !== 1) {
      throw new DrawpileWorkerPreconditionError("drawing_unavailable");
    }
    const context = ContributionContextSchema.parse(result.rows[0]);
    if (
      context.contribution_state !== "LAYER_PENDING" ||
      context.document_state !== "ACTIVE" ||
      context.export_freeze_state !== "EDITABLE" ||
      context.drawpile_session_ulid === null ||
      context.line_state !== "ACTIVE" ||
      !context.recording_available ||
      (context.source_import && context.route_layer_id === null) ||
      context.submission_archived || context.boulder_unavailable ||
      context.photo_deleted || context.blob_purged
    ) {
      throw new DrawpileWorkerPreconditionError("drawing_unavailable");
    }
    if (
      context.contribution_id !== payload.contributionId ||
      context.drawing_document_id !== payload.drawingDocumentId ||
      context.line_id !== payload.lineId ||
      context.drawpile_session_ulid !== context.base_session_ulid ||
      context.contribution_background_pixel_sha256 !== context.background_pixel_sha256 ||
      Number(context.recording_byte_size) > 33_554_432
    ) {
      throw new DrawpileWorkerPreconditionError("command_identity_mismatch");
    }
    const recordingByteSize = Number(context.recording_byte_size);
    const authorization = await this.recordings.authorizeRead({
      contributionId: context.contribution_id,
      sha256: context.recording_sha256,
      byteSize: recordingByteSize,
    });
    const lifetime = Date.parse(authorization.expiresAt) - Date.now();
    if (lifetime < this.#options.minimumReadAuthorizationLifetimeMs ||
        lifetime > MAXIMUM_RECORDING_AUTHORIZATION_LIFETIME_MS) {
      throw new RecordingReadAuthorizerUnavailableError();
    }
    const layerName = drawpileContributionLayerName(
      context.stable_code,
      context.actor_user_id,
      context.contribution_id,
    );
    const request = DrawpileTopoContributionAgentRequestSchema.parse({
      schemaVersion: 1,
      commandTopic: claimed.command_topic,
      idempotencyKey: claimed.idempotency_key,
      payloadSha256: claimed.payload_sha256,
      contributionId: context.contribution_id,
      drawingDocumentId: context.drawing_document_id,
      drawpileSessionUlid: context.drawpile_session_ulid,
      lineId: context.line_id,
      semanticLayerId: context.semantic_layer_id,
      stableCode: context.stable_code,
      actorUserId: context.actor_user_id,
      baseResetStartId: Number(context.base_reset_start_id),
      baseHistoryPosition: Number(context.base_history_position),
      backgroundPixelSha256: context.background_pixel_sha256,
      recordingSha256: context.recording_sha256,
      recordingByteSize,
      layerName,
      ...(context.source_import
        ? { replayPolicy: context.source_reset_replay ? "SOURCE_IMPORT_EMPTY_ROUTE_LAYER_V1" : "SOURCE_IMPORT_ROUTE_LAYER_V1",
            targetRouteLayerId: Number(context.route_layer_id) }
        : { replayPolicy: "ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1" }),
      recordingReadAuthorization: authorization,
    });
    const response = await this.agent.replayTopoContribution(request);
    const completion = await this.pool.query(`
      SELECT completion_outcome::text, failure_code::text
      FROM rockdev.complete_drawpile_topo_contribution(
        $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb
      )
    `, [claimed.outbox_id, claimed.idempotency_key, claimed.payload_sha256,
      claimed.attempt, this.#options.workerInstanceId, claimed.claim_token,
      payload.contributionId, response.drawpileLayerId, response]);
    return CompletionResultSchema.parse(completion.rows[0]);
  }

  private async fail(
    claimed: ClaimedCommand,
    failureCode: DrawpileWorkerFailureCode,
    retryable: boolean,
  ): Promise<boolean> {
    if (claimed.command_topic === "drawpile.topo_contribution.replay") {
      const result = await this.pool.query<{ recorded: boolean }>(
        `
          SELECT rockdev.fail_drawpile_contribution_command(
            $1, $2, $3, $4, $5, $6,
            $7::rockdev.drawpile_command_failure_code, $8
          ) AS recorded
        `,
        [
          claimed.outbox_id,
          claimed.idempotency_key,
          claimed.payload_sha256,
          claimed.attempt,
          this.#options.workerInstanceId,
          claimed.claim_token,
          failureCode,
          retryable,
        ],
      );
      return result.rows[0]?.recorded === true;
    }
    const result = await this.pool.query<{ recorded: boolean }>(
      `
        SELECT rockdev.fail_drawpile_command(
          $1, $2, $3, $4, $5, $6,
          $7::rockdev.drawpile_command_failure_code, $8
        ) AS recorded
      `,
      [
        claimed.outbox_id,
        claimed.idempotency_key,
        claimed.payload_sha256,
        claimed.attempt,
        this.#options.workerInstanceId,
        claimed.claim_token,
        failureCode,
        retryable,
      ],
    );
    return result.rows[0]?.recorded === true;
  }
}

function classifyFailure(error: unknown): {
  code: DrawpileWorkerFailureCode;
  retryable: boolean;
} {
  if (error instanceof DrawpileWorkerPreconditionError) {
    return { code: error.failureCode, retryable: false };
  }
  if (error instanceof DrawpileCommandAgentUnavailableError) {
    return { code: "agent_unavailable", retryable: true };
  }
  if (error instanceof DrawpileCommandAgentContractError) {
    return { code: "agent_contract_mismatch", retryable: false };
  }
  if (error instanceof DrawpileCommandAgentRejectedError) {
    return {
      code: FailureCodeSchema.parse(`agent_rejected_${error.code}`),
      retryable: false,
    };
  }
  if (error instanceof ProtectedMediaReadAuthorizerUnavailableError) {
    return { code: "media_gateway_unavailable", retryable: true };
  }
  if (error instanceof RecordingReadAuthorizerUnavailableError) {
    return { code: "recording_provider_unavailable", retryable: true };
  }
  if (error instanceof z.ZodError) {
    return { code: "command_contract_invalid", retryable: false };
  }
  if (
    error instanceof Error &&
    (error.message.includes("completion identity mismatch") ||
      error.message.includes("execution identity mismatch"))
  ) {
    return { code: "command_identity_mismatch", retryable: false };
  }
  if (error instanceof Error && error.message.includes("unavailable for completion")) {
    return { code: "drawing_unavailable", retryable: false };
  }
  return { code: "unexpected_failure", retryable: true };
}
