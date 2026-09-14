import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson, UuidSchema,
  RockdevDetectorEvidenceCompletionRequestSchema, RockdevDetectorEvidenceCompletionResponseSchema,
  RockdevDetectorEvidenceIntentRequestSchema, RockdevDetectorEvidenceIntentResponseSchema,
  type RockdevDetectorEvidenceCompletionResponse, type RockdevDetectorEvidenceIntentRequest,
  type RockdevDetectorEvidenceIntentResponse,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import { RockdevMediaGatewayRejection, type RockdevMediaGateway } from "./photo-service.js";
const MAXIMUM_GPS_AGE_MS=10*60*1000, MAXIMUM_CAPTURE_DISTANCE_MS=30*60*1000, UPLOAD_TTL_MS=15*60*1000;
export class DiscoveryEvidenceError extends Error { constructor(readonly code:string,message:string){super(message);} }
interface EvidenceIntentRow {
  id: string;
  discovery_object_id: string;
  actor_user_id: string;
  mutation_id: string;
  request_sha256: string;
  original_file_name: string;
  staged_object_key: string;
  expected_sha256: string;
  expected_byte_size: string;
  expected_mime_type: string;
  expected_width: number;
  expected_height: number;
  captured_at: Date;
  expires_at: Date;
}

export class DiscoveryEvidenceService {
  constructor(private readonly pool:DatabasePool,private readonly mediaGateway?:RockdevMediaGateway,
    private readonly now:()=>Date=()=>new Date()){}
  async createEvidenceIntent(
    actorUserIdInput: string,
    objectIdInput: string,
    input: RockdevDetectorEvidenceIntentRequest,
  ): Promise<RockdevDetectorEvidenceIntentResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const objectId = UuidSchema.parse(objectIdInput);
    const request = RockdevDetectorEvidenceIntentRequestSchema.parse(input);
    const gateway = this.requireGateway();
    const requestSha256 = sha256Canonical({ objectId, ...request });
    const client = await this.pool.connect();
    let intent: EvidenceIntentRow;
    let replayed = false;
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-evidence-intent:${actorUserId}:${request.mutationId}`],
      );
      if(!(await client.query("SELECT 1 FROM rockdev.discovery_objects WHERE id=$1",[objectId])).rowCount)
        throw new DiscoveryEvidenceError("object_not_found","discovery object was not found");
      const existing = await client.query<EvidenceIntentRow>(
        `SELECT id, discovery_object_id,
                actor_user_id, mutation_id, request_sha256,
                original_file_name, staged_object_key, expected_sha256,
                expected_byte_size, expected_mime_type, expected_width,
                expected_height, captured_at, expires_at
         FROM rockdev.detector_evidence_upload_intents
         WHERE actor_user_id = $1 AND mutation_id = $2`,
        [actorUserId, request.mutationId],
      );
      if (existing.rows[0]) {
        intent = existing.rows[0];
        replayed = true;
        if (intent.request_sha256 !== requestSha256 ||
            intent.discovery_object_id !== objectId) {
          throw new DiscoveryEvidenceError(
            "evidence_conflict",
            "evidence mutation ID is bound to another immutable request",
          );
        }
        const terminal = await client.query<{ event_kind: string }>(
          `SELECT event_kind FROM rockdev.detector_evidence_upload_events
           WHERE upload_intent_id = $1`,
          [intent.id],
        );
        if (terminal.rows[0]) {
          throw new DiscoveryEvidenceError(
            "evidence_terminal",
            "evidence upload intent is already terminal",
          );
        }
      } else {
        const intentId = randomUUID();
        const expiresAt = new Date(this.now().getTime() + UPLOAD_TTL_MS);
        const inserted = await client.query<EvidenceIntentRow>(
          `INSERT INTO rockdev.detector_evidence_upload_intents(id,discovery_object_id,actor_user_id,mutation_id,request_sha256,
            original_file_name,staged_object_key,expected_sha256,expected_byte_size,expected_mime_type,expected_width,expected_height,captured_at,expires_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
          [intentId,objectId,actorUserId,request.mutationId,requestSha256,request.fileName,`staged/rockdev/${intentId}`,
            request.sha256,request.byteSize,request.mimeType,request.width,request.height,request.capturedAt,expiresAt]);
        intent = inserted.rows[0]!;
        await this.audit(client, "rockdev.detector.evidence_intent.created", intentId, {
          objectId,
          mutationId: request.mutationId,
          expectedSha256: request.sha256,
          expectedByteSize: request.byteSize,
        }, actorUserId);
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    if (intent.expires_at.getTime() <= this.now().getTime()) {
      await this.recordUploadTerminal(intent.id, "EXPIRED", { reason: "intent-expired" });
      throw new DiscoveryEvidenceError(
        "evidence_expired",
        "evidence upload intent has expired",
      );
    }
    let authorization: Awaited<ReturnType<RockdevMediaGateway["authorizeUpload"]>>;
    try {
      authorization = await gateway.authorizeUpload({
        uploadId: intent.id,
        stagedObjectKey: intent.staged_object_key,
        expectedSha256: intent.expected_sha256,
        expectedByteSize: safeInteger(intent.expected_byte_size, "evidence byte size"),
        expectedMimeType: intent.expected_mime_type,
        expectedWidth: intent.expected_width,
        expectedHeight: intent.expected_height,
        expiresAt: intent.expires_at.toISOString(),
      });
    } catch {
      throw new DiscoveryEvidenceError(
        "evidence_gateway_unavailable",
        "protected-media gateway is unavailable",
      );
    }
    return RockdevDetectorEvidenceIntentResponseSchema.parse({
      evidenceUploadId: intent.id,
      stagedObjectKey: intent.staged_object_key,
      ...authorization,
      expiresAt: intent.expires_at.toISOString(),
      replayed,
    });
  }

  async completeEvidence(
    actorUserIdInput: string,
    uploadIdInput: string,
    input: unknown,
  ): Promise<RockdevDetectorEvidenceCompletionResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const uploadId = UuidSchema.parse(uploadIdInput);
    RockdevDetectorEvidenceCompletionRequestSchema.parse(input);
    const gateway = this.requireGateway();
    const initial = await this.readEvidenceIntent(uploadId);
    if (!initial || !initial.discovery_object_id) {
      throw new DiscoveryEvidenceError("evidence_not_found", "evidence upload was not found");
    }
    if (initial.actor_user_id !== actorUserId) {
      throw new DiscoveryEvidenceError(
        "evidence_not_owned",
        "only the evidence uploader may complete this upload",
      );
    }
    const completed = await this.readCompletedEvidence(uploadId);
    if (completed) return completed;
    const terminal = await this.readUploadTerminal(uploadId);
    if (terminal) {
      throw new DiscoveryEvidenceError(
        terminal === "EXPIRED" ? "evidence_expired" : "evidence_terminal",
        "evidence upload is already terminal",
      );
    }
    if (initial.expires_at.getTime() <= this.now().getTime()) {
      await this.recordUploadTerminal(uploadId, "EXPIRED", { reason: "intent-expired" });
      throw new DiscoveryEvidenceError(
        "evidence_expired",
        "evidence upload intent has expired",
      );
    }
    let verified: Awaited<ReturnType<RockdevMediaGateway["finalizeUpload"]>>;
    try {
      verified = await gateway.finalizeUpload({
        uploadId,
        stagedObjectKey: initial.staged_object_key,
      });
    } catch (error) {
      if (error instanceof RockdevMediaGatewayRejection) {
        await this.recordUploadTerminal(uploadId, "REJECTED", {
          gatewayCode: error.gatewayCode,
          ...(error.rejectionReceipt
            ? { rejectionReceipt: error.rejectionReceipt } : {}),
          ...(error.rejectionReceiptSha256
            ? { rejectionReceiptSha256: error.rejectionReceiptSha256 } : {}),
        });
        throw new DiscoveryEvidenceError(
          "evidence_verification_failed",
          "protected-media gateway rejected the field photo",
        );
      }
      throw new DiscoveryEvidenceError(
        "evidence_gateway_unavailable",
        "protected-media gateway is unavailable",
      );
    }
    try {
      this.assertVerifiedEvidence(initial, verified);
    } catch (error) {
      await this.recordUploadTerminal(uploadId, "REJECTED", {
        reason: "verified-binding-mismatch",
      });
      throw error;
    }

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-evidence-complete:${uploadId}`],
      );
      const replay = await this.readCompletedEvidence(uploadId, client);
      if (replay) {
        await client.query("COMMIT");
        return replay;
      }
      const terminalInside = await this.readUploadTerminal(uploadId, client);
      if (terminalInside) {
        throw new DiscoveryEvidenceError(
          "evidence_terminal",
          "evidence upload became terminal before verified completion",
        );
      }
      const existingBlob = await client.query<{
        id: string;
        object_key: string;
        byte_size: string;
        mime_type: string;
        width: number;
        height: number;
      }>(
        `SELECT id, object_key, byte_size, mime_type, width, height
         FROM rockdev.media_blobs WHERE sha256 = $1`,
        [verified.sha256],
      );
      let blobId: string;
      if (existingBlob.rows[0]) {
        const blob = existingBlob.rows[0];
        if (
          blob.object_key !== verified.objectKey ||
          safeInteger(blob.byte_size, "stored evidence byte size") !== verified.byteSize ||
          blob.mime_type !== verified.mimeType || blob.width !== verified.width ||
          blob.height !== verified.height
        ) {
          throw new DiscoveryEvidenceError(
            "evidence_conflict",
            "verified photo conflicts with retained content-addressed media",
          );
        }
        blobId = blob.id;
      } else {
        blobId = randomUUID();
        await client.query(
          `INSERT INTO rockdev.media_blobs (
             id, object_key, sha256, byte_size, mime_type, width, height, verified_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            blobId,
            verified.objectKey,
            verified.sha256,
            verified.byteSize,
            verified.mimeType,
            verified.width,
            verified.height,
            verified.verifiedAt,
          ],
        );
      }
      const evidenceId = deterministicUuid(uploadId, "detector-evidence-photo");
      const inserted = await client.query<{created_at:Date}>(
        `INSERT INTO rockdev.detector_evidence_photos(id,upload_intent_id,discovery_object_id,blob_id,uploader_user_id,
          captured_at,canonical_pixel_sha256,pixel_decoder_sha256,verified_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING created_at`,
        [evidenceId,uploadId,initial.discovery_object_id,blobId,actorUserId,initial.captured_at,
          verified.canonicalPixelSha256,verified.pixelDecoderSha256,verified.verifiedAt]);
      const completedAt = inserted.rows[0]!.created_at;
      await client.query(
        `INSERT INTO rockdev.detector_evidence_upload_events (
           upload_intent_id, event_kind, detail, recorded_at
         ) VALUES ($1, 'COMPLETED', $2::jsonb, $3)`,
        [uploadId, JSON.stringify({ evidenceId, blobId, blobSha256: verified.sha256 }), completedAt],
      );
      await this.audit(client, "rockdev.detector.evidence.accepted", evidenceId, {
        objectId: initial.discovery_object_id,
        uploadId,
        blobId,
        blobSha256: verified.sha256,
        canonicalPixelSha256: verified.canonicalPixelSha256,
        pixelDecoderSha256: verified.pixelDecoderSha256,
      }, actorUserId);
      await client.query(
        `INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
         VALUES ('rockdev.detector.evidence.accepted', $1, $2::jsonb)`,
        [evidenceId, JSON.stringify({
          evidenceId,
          objectId: initial.discovery_object_id,
          uploadId,
        })],
      );
      await client.query("COMMIT");
      return RockdevDetectorEvidenceCompletionResponseSchema.parse({
        evidenceUploadId: uploadId,
        evidenceId,
        blobSha256: verified.sha256,
        completedAt: completedAt.toISOString(),
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private requireGateway(): RockdevMediaGateway {
    if (!this.mediaGateway) {
      throw new DiscoveryEvidenceError(
        "evidence_gateway_unavailable",
        "protected-media gateway is not configured",
      );
    }
    return this.mediaGateway;
  }

  private async readEvidenceIntent(uploadId: string): Promise<EvidenceIntentRow | undefined> {
    const result = await this.pool.query<EvidenceIntentRow>(
      `SELECT id, discovery_object_id,
              actor_user_id, mutation_id, request_sha256,
              original_file_name, staged_object_key, expected_sha256,
              expected_byte_size, expected_mime_type, expected_width,
              expected_height, captured_at, expires_at
       FROM rockdev.detector_evidence_upload_intents WHERE id = $1`,
      [uploadId],
    );
    return result.rows[0];
  }

  private async readUploadTerminal(
    uploadId: string,
    database: Pick<DatabasePool, "query"> | Pick<PoolClient, "query"> = this.pool,
  ): Promise<"COMPLETED" | "REJECTED" | "EXPIRED" | undefined> {
    const result = await database.query<{ event_kind: "COMPLETED" | "REJECTED" | "EXPIRED" }>(
      `SELECT event_kind FROM rockdev.detector_evidence_upload_events
       WHERE upload_intent_id = $1`,
      [uploadId],
    );
    return result.rows[0]?.event_kind;
  }

  private async readCompletedEvidence(
    uploadId: string,
    database: Pick<DatabasePool, "query"> | Pick<PoolClient, "query"> = this.pool,
  ): Promise<RockdevDetectorEvidenceCompletionResponse | undefined> {
    const result = await database.query<{
      evidence_id: string;
      sha256: string;
      completed_at: Date;
    }>(
      `SELECT photo.id AS evidence_id, blob.sha256, event.recorded_at AS completed_at
       FROM rockdev.detector_evidence_photos AS photo
       JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
       JOIN rockdev.detector_evidence_upload_events AS event
         ON event.upload_intent_id = photo.upload_intent_id
        AND event.event_kind = 'COMPLETED'
       WHERE photo.upload_intent_id = $1`,
      [uploadId],
    );
    const row = result.rows[0];
    return row ? RockdevDetectorEvidenceCompletionResponseSchema.parse({
      evidenceUploadId: uploadId,
      evidenceId: row.evidence_id,
      blobSha256: row.sha256,
      completedAt: row.completed_at.toISOString(),
      replayed: true,
    }) : undefined;
  }

  private async recordUploadTerminal(
    uploadId: string,
    eventKind: "REJECTED" | "EXPIRED",
    detail: object,
  ): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:detector-evidence-terminal:${uploadId}`],
      );
      const intent = await client.query<{
        staged_object_key: string;
        expected_sha256: string;
        expected_byte_size: string;
        expected_mime_type: string;
        expected_width: number;
        expected_height: number;
        expires_at: Date;
        actor_user_id: string;
      }>(
        `SELECT staged_object_key, expected_sha256, expected_byte_size,
                expected_mime_type, expected_width, expected_height, expires_at,
                actor_user_id
         FROM rockdev.detector_evidence_upload_intents WHERE id = $1`,
        [uploadId],
      );
      if (!intent.rows[0]) {
        throw new DiscoveryEvidenceError(
          "evidence_not_found",
          "evidence upload was not found while recording retention",
        );
      }
      const terminal = await client.query<{ event_kind: string }>(
        `SELECT event_kind FROM rockdev.detector_evidence_upload_events
         WHERE upload_intent_id = $1`,
        [uploadId],
      );
      if (terminal.rows[0]) {
        await client.query("COMMIT");
        return;
      }
      const inserted = await client.query<{ recorded_at: Date }>(
        `INSERT INTO rockdev.detector_evidence_upload_events (
           upload_intent_id, event_kind, detail
         ) VALUES ($1, $2::rockdev.detector_upload_event_kind, $3::jsonb)
         RETURNING recorded_at`,
        [uploadId, eventKind, JSON.stringify(detail)],
      );
      const recordedAt = inserted.rows[0]!.recorded_at;
      const detailRecord = detail as Record<string, unknown>;
      const explicitReason = typeof detailRecord.reason === "string"
        ? detailRecord.reason.trim() : "";
      const gatewayCode = typeof detailRecord.gatewayCode === "string"
        ? detailRecord.gatewayCode.trim() : "";
      const rejectionReceipt = detailRecord.rejectionReceipt !== null &&
          typeof detailRecord.rejectionReceipt === "object"
        ? detailRecord.rejectionReceipt : null;
      const rejectionReceiptSha256 = typeof detailRecord.rejectionReceiptSha256 === "string"
        ? detailRecord.rejectionReceiptSha256 : null;
      const reason = explicitReason || (gatewayCode
        ? `protected-media-rejection:${gatewayCode}`
        : eventKind === "EXPIRED" ? "intent-expired" : "protected-media-rejected");
      await client.query(
        `INSERT INTO rockdev.detector_evidence_retention_ledger (
           id, upload_intent_id, staged_object_key, expected_sha256,
           expected_byte_size, expected_mime_type, expected_width,
           expected_height, upload_expires_at, terminal_kind,
           gateway_rejection_code, gateway_rejection_receipt,
           gateway_rejection_receipt_sha256, requested_by, reason,
           requested_at, not_before
         ) VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9,
           $10::rockdev.detector_upload_event_kind,
           $11::rockdev.upload_gateway_rejection_code, $12::jsonb, $13,
           $14, $15, $16::timestamptz, $16::timestamptz + interval '7 days'
         )`,
        [
          deterministicUuid(uploadId, "detector-evidence-retention"),
          uploadId,
          intent.rows[0].staged_object_key,
          intent.rows[0].expected_sha256,
          intent.rows[0].expected_byte_size,
          intent.rows[0].expected_mime_type,
          intent.rows[0].expected_width,
          intent.rows[0].expected_height,
          intent.rows[0].expires_at,
          eventKind,
          gatewayCode || null,
          rejectionReceipt === null ? null : JSON.stringify(rejectionReceipt),
          rejectionReceiptSha256,
          intent.rows[0].actor_user_id,
          reason.slice(0, 2_000),
          recordedAt,
        ],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private assertVerifiedEvidence(
    intent: EvidenceIntentRow,
    verified: Awaited<ReturnType<RockdevMediaGateway["finalizeUpload"]>>,
  ): void {
    if (
      verified.sha256 !== intent.expected_sha256 ||
      verified.byteSize !== safeInteger(intent.expected_byte_size, "evidence byte size") ||
      verified.mimeType !== intent.expected_mime_type ||
      verified.width !== intent.expected_width || verified.height !== intent.expected_height ||
      !/^[a-f0-9]{64}$/u.test(verified.canonicalPixelSha256) ||
      !/^[a-f0-9]{64}$/u.test(verified.pixelDecoderSha256) ||
      Number.isNaN(Date.parse(verified.verifiedAt))
    ) {
      throw new DiscoveryEvidenceError(
        "evidence_verification_failed",
        "verified field photo differs from its bounded upload intent",
      );
    }
  }

  private async audit(
    client: PoolClient,
    action: string,
    targetId: string,
    detail: object,
    actorUserId?: string,
  ): Promise<void> {
    await client.query(
      `INSERT INTO rockdev.audit_events (
         actor_user_id, actor_service, action, target_type, target_id, detail
       ) VALUES ($1, CASE WHEN $1::uuid IS NULL THEN 'rockdev.discovery-worker' ELSE NULL END,
                 $2, 'rockdev.detector', $3, $4::jsonb)`,
      [actorUserId ?? null, action, targetId, JSON.stringify(detail)],
    );
  }
}

function sha256Canonical(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function safeInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`${label} is outside the safe integer range`);
  }
  return parsed;
}

export function discoveryFieldTimeViolation(
  now: Date,
  capturedAt: Date,
  observedAt: Date,
): "gps_observation_future" | "gps_observation_stale" | "photo_time_mismatch" | undefined {
  if (observedAt.getTime() > now.getTime()) return "gps_observation_future";
  if (now.getTime() - observedAt.getTime() > MAXIMUM_GPS_AGE_MS) {
    return "gps_observation_stale";
  }
  if (
    capturedAt.getTime() > now.getTime() ||
    Math.abs(capturedAt.getTime() - observedAt.getTime()) > MAXIMUM_CAPTURE_DISTANCE_MS
  ) {
    return "photo_time_mismatch";
  }
  return undefined;
}

function deterministicUuid(seed: string, purpose: string): string {
  const bytes = createHash("sha256").update(`${purpose}\0${seed}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
