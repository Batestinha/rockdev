import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import {
  canonicalJson,
  DrawingRevisionRequestSchema,
  DrawingRevisionResultSchema,
  type DrawingRevisionCheckpoint,
  type DrawingRevisionRequest,
  type DrawingRevisionResult,
} from "@topomare/rockdev-contracts";
import { decodeImageEvidence } from "@topomare/rockdev-pixel-decoder";
import { z } from "zod";
import type { DrawpileExportVerificationClaim } from "./database.js";
import type { NativeDrawpileExportVerifier } from "./verifier.js";

const UploadAuthorizationSchema = z.object({
  uploadUrl: z.string().url(),
  uploadMethod: z.literal("PUT"),
  requiredHeaders: z.record(z.string(), z.string()),
}).passthrough();
const FinalizedSchema = z.object({
  objectKey: z.string().regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  byteSize: z.number().int().positive().safe(),
  mimeType: z.literal("image/png"),
  width: z.number().int().positive(),
  height: z.number().int().positive(),
}).passthrough();

export interface DrawingRevisionCheckpointClient {
  checkpointRevision(input: DrawingRevisionRequest): Promise<DrawingRevisionCheckpoint>;
  releaseRevision(input: DrawingRevisionRequest, checkpointNonce: string): Promise<void>;
}

export interface DrawingRevisionReceiptStore {
  load(input: DrawingRevisionRequest): Promise<{ result: DrawingRevisionResult; released: boolean } | undefined>;
  save(input: DrawingRevisionRequest, result: DrawingRevisionResult): Promise<void>;
  markReleased(input: DrawingRevisionRequest): Promise<void>;
}

export class ProtectedRevisionMediaPublisher {
  readonly #authorization: string;

  constructor(
    private readonly controlOrigin: string,
    private readonly publicOrigin: string,
    private readonly rockdevOrigin: string,
    serviceToken: string,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#authorization = `Bearer ${serviceToken}`;
  }

  async publish(input: {
    uploadId: string;
    bytes: Buffer;
    sha256: string;
  }): Promise<{ objectKey: string; byteSize: number }> {
    const evidence = await decodeImageEvidence(input.bytes, 20_000_000);
    if (evidence.mimeType !== "image/png") throw new Error("drawing revision renderer did not produce PNG");
    try {
      return await this.publishWithId(input, evidence.width, evidence.height);
    } catch (error) {
      if (!(error instanceof MediaGatewayResponseError) || error.status !== 409 ||
        error.code !== "upload_not_finalizable") throw error;
      return this.publishWithId({ ...input, uploadId: randomUUID() }, evidence.width, evidence.height);
    }
  }

  private async publishWithId(input: { uploadId: string; bytes: Buffer; sha256: string },
    width: number, height: number): Promise<{ objectKey: string; byteSize: number }> {
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString();
    const declaration = {
        schemaVersion: 1,
        uploadId: input.uploadId,
        stagedObjectKey: `staged/rockdev/${input.uploadId}`,
        expectedSha256: input.sha256,
        expectedByteSize: input.bytes.length,
        expectedMimeType: "image/png",
        expectedWidth: width,
        expectedHeight: height,
        expiresAt,
    } as const;
    let authorization;
    try {
      authorization = UploadAuthorizationSchema.parse(await this.jsonRequest(
        "/v1/upload-authorizations",
        declaration,
      ));
    } catch (error) {
      if (!(error instanceof MediaGatewayResponseError) || error.status !== 409) throw error;
      return this.validateFinalized(
        await this.finalize(input.uploadId), input, width, height,
      );
    }
    const uploadUrl = new URL(authorization.uploadUrl);
    if (uploadUrl.origin !== this.publicOrigin) {
      throw new Error("protected revision upload origin differs from media contract");
    }
    const internalUploadUrl = new URL(`${uploadUrl.pathname}${uploadUrl.search}`, this.controlOrigin);
    let upload: Response;
    try {
      upload = await this.fetchImplementation(internalUploadUrl, {
        method: authorization.uploadMethod,
        redirect: "error",
        headers: {
          ...authorization.requiredHeaders,
          origin: this.rockdevOrigin,
          "content-length": String(input.bytes.length),
        },
        body: input.bytes,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new Error("protected revision media upload is unavailable");
    }
    if (upload.status !== 204) {
      await upload.body?.cancel().catch(() => undefined);
      throw new Error(`protected revision media upload failed (${upload.status})`);
    }
    const finalized = await this.finalize(input.uploadId);
    return this.validateFinalized(finalized, input, width, height);
  }

  private async finalize(uploadId: string): Promise<z.infer<typeof FinalizedSchema>> {
    return FinalizedSchema.parse(await this.jsonRequest(
      `/v1/uploads/${encodeURIComponent(uploadId)}/finalize`,
      {
        schemaVersion: 1,
        uploadId,
        stagedObjectKey: `staged/rockdev/${uploadId}`,
      },
    ));
  }

  private validateFinalized(
    finalized: z.infer<typeof FinalizedSchema>,
    input: { bytes: Buffer; sha256: string },
    width: number,
    height: number,
  ): { objectKey: string; byteSize: number } {
    if (finalized.sha256 !== input.sha256 || finalized.byteSize !== input.bytes.length ||
        finalized.width !== width || finalized.height !== height) {
      throw new Error("protected revision media receipt differs from rendered PNG");
    }
    return { objectKey: finalized.objectKey, byteSize: finalized.byteSize };
  }

  private async jsonRequest(path: string, body: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetchImplementation(`${this.controlOrigin}${path}`, {
        method: "POST",
        redirect: "error",
        headers: {
          authorization: this.#authorization,
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new Error("protected revision media gateway is unavailable");
    }
    if (!response.ok || response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "application/json") {
      const bytes = Buffer.from(await response.arrayBuffer());
      let code: string | undefined;
      if (bytes.length <= 4_096) {
        try {
          const parsed = JSON.parse(bytes.toString("utf8")) as { error?: unknown };
          if (typeof parsed.error === "string") code = parsed.error;
        } catch { /* The status remains authoritative. */ }
      }
      throw new MediaGatewayResponseError(response.status, code);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > 65_536) throw new Error("protected media receipt size is invalid");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  }
}

class MediaGatewayResponseError extends Error {
  constructor(readonly status: number, readonly code?: string) {
    super(`protected revision media gateway rejected request (${status})`);
  }
}

export class DrawingRevisionProducerService {
  readonly #inFlight = new Map<string, Promise<DrawingRevisionResult>>();

  constructor(
    private readonly commands: DrawingRevisionCheckpointClient,
    private readonly verifier: Pick<NativeDrawpileExportVerifier, "verify">,
    private readonly media: ProtectedRevisionMediaPublisher,
    private readonly receipts: DrawingRevisionReceiptStore,
    private readonly artifactRoot: string,
  ) {}

  reconcile(inputValue: DrawingRevisionRequest): Promise<DrawingRevisionResult> {
    const input = DrawingRevisionRequestSchema.parse(inputValue);
    const existing = this.#inFlight.get(input.idempotencyKey);
    if (existing) return existing;
    const operation = this.#reconcile(input).finally(() => {
      this.#inFlight.delete(input.idempotencyKey);
    });
    this.#inFlight.set(input.idempotencyKey, operation);
    return operation;
  }

  async #reconcile(input: DrawingRevisionRequest): Promise<DrawingRevisionResult> {
    const {numbering,...recordingInput}=input;
    const retained = await this.receipts.load(input);
    if (retained) {
      if (!retained.released) {
        await this.commands.releaseRevision(recordingInput, checkpointNonce(retained.result));
        await this.receipts.markReleased(input);
      }
      return retained.result;
    }

    // The native recording checkpoint is independent of the boulder layout.
    const checkpoint = await this.commands.checkpointRevision(recordingInput);
    if (checkpoint.idempotencyKey !== input.idempotencyKey ||
        checkpoint.drawingDocumentId !== input.drawingDocumentId ||
        checkpoint.drawpileSessionUlid !== input.drawpileSessionUlid ||
        canonicalJson(checkpoint.activeLines) !== canonicalJson(input.activeLines) ||
        canonicalJson(checkpoint.retainedLines) !== canonicalJson(input.retainedLines) ||
        canonicalJson(checkpoint.attributedContributions??[]) !== canonicalJson(input.attributedContributions??[])) {
      throw new Error("drawing revision checkpoint differs from its retained inventory");
    }
    if (!checkpoint.linePresentations) {
      throw new Error("drawing revision checkpoint omitted verified layer titles");
    }
    const layerNames = new Map(checkpoint.linePresentations.map((item) =>
      [item.problemId, item.layerName] as const));
    const syntheticId = deterministicUuid(input.idempotencyKey);
    const claim: DrawpileExportVerificationClaim = {
      ...(numbering?{numbering}:{}),
      claim_token: syntheticId,
      export_job_id: syntheticId,
      drawing_export_bundle_id: syntheticId,
      drawing_document_id: input.drawingDocumentId,
      cut_session_ulid: input.drawpileSessionUlid,
      cut_reset_start_id: checkpoint.resetStartId,
      cut_first_history_position: checkpoint.firstHistoryPosition,
      cut_history_position: checkpoint.historyPosition,
      cut_export_nonce: checkpoint.checkpointNonce,
      cut_recording_file_name: checkpoint.recordingFileName,
      cut_recording_byte_size: checkpoint.recordingByteSize,
      cut_recording_sha256: checkpoint.recordingSha256,
      cut_policy_binding_sha256: checkpoint.policyBindingSha256,
      cut_sealed_at: checkpoint.sealedAt,
      background_blob_sha256: checkpoint.provisionEvidence.backgroundBlobSha256,
      background_pixel_sha256: checkpoint.provisionEvidence.backgroundPixelSha256,
      photo_drawpile_layer_id: checkpoint.provisionEvidence.photoLayerId,
      expected_admin_description_sha256: checkpoint.provisionEvidence.adminDescriptionSha256,
      line_set: input.retainedLines.map((line) => ({
        lineId: line.problemId,
        semanticLayerId: line.semanticLayerId,
        drawpileLayerId: Number(line.drawpileLayerId),
        stableCode: line.stableCode,
        layerName: layerNames.get(line.problemId)!,
        brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY" as const,
        active: line.active,
        ...(line.lineColor?{lineColor:line.lineColor}:{}),
      })),
      contribution_set: input.attributedContributions??[],
    };
    const verified = await this.verifier.verify(claim);
    const png = verified.artifacts.find((artifact) => artifact.kind === "PNG");
    if (!png) throw new Error("drawing revision verifier omitted the PNG artifact");
    const bytes = await readExactArtifact(
      join(this.artifactRoot, png.object_key),
      png.byte_size,
      png.sha256,
    );
    try {
      const published = await this.media.publish({
        uploadId: syntheticId,
        bytes,
        sha256: png.sha256,
      });
      const result = DrawingRevisionResultSchema.parse({
        schemaVersion: 1,
        idempotencyKey: input.idempotencyKey,
        drawingDocumentId: input.drawingDocumentId,
        drawpileSessionUlid: input.drawpileSessionUlid,
        requestedAt: input.requestedAt,
        cutResetStartId: checkpoint.resetStartId,
        cutHistoryPosition: checkpoint.historyPosition,
        recordingPrefixSha256: checkpoint.recordingSha256,
        activeLines: input.activeLines,
        retainedLines: input.retainedLines,
        ...(input.attributedContributions?{attributedContributions:input.attributedContributions}:{}),
        renderedObjectKey: published.objectKey,
        renderedPngSha256: png.sha256,
        renderedPngByteSize: published.byteSize,
        verificationResult: {
          exactPrefixVerified: true,
          editingFrozen: false,
          checkpointNonce: checkpoint.checkpointNonce,
          activeLineMappingVerified: verified.bundle.activeLineMappingVerified,
          activeLinePixelCounts: verified.bundle.activeLinePixelCounts,
          background: verified.bundle.manifest.background,
          activeLineIds: verified.bundle.manifest.activeLineIds,
          photoLayerBottomVerified: verified.bundle.photoLayerBottomVerified,
          routeBrushPolicyVerified: verified.bundle.routeBrushPolicyVerified,
          manifestSha256: verified.bundle.manifestSha256,
          verificationSignature: verified.bundle.verificationSignature,
          ...(verified.bundle.manifest.presentation ? {presentation:verified.bundle.manifest.presentation} : {}),
          ...(input.attributedContributions?{attributedContributions:input.attributedContributions}:{}),
        },
        verifiedAt: verified.bundle.verifiedAt,
      });
      await this.receipts.save(input, result);
      await this.commands.releaseRevision(recordingInput, checkpoint.checkpointNonce);
      await this.receipts.markReleased(input);
      return result;
    } finally {
      bytes.fill(0);
    }
  }
}

function deterministicUuid(value: string): string {
  const digest = createHash("sha256").update(`TOPOMARE_REVISION_UPLOAD_V1\n${value}\n`).digest("hex");
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-5${digest.slice(13, 16)}-` +
    `a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

function checkpointNonce(result: DrawingRevisionResult): string {
  const value = result.verificationResult.checkpointNonce;
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/u.test(value)) {
    throw new Error("retained drawing revision receipt has no checkpoint nonce");
  }
  return value;
}

async function readExactArtifact(path: string, byteSize: number, sha256: string): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== byteSize) throw new Error("rendered PNG artifact size differs");
    const bytes = await handle.readFile();
    if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
      bytes.fill(0);
      throw new Error("rendered PNG artifact digest differs");
    }
    return bytes;
  } finally {
    await handle.close().catch(() => undefined);
  }
}
