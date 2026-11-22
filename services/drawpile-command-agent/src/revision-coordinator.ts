import {
  DrawingRevisionCheckpointSchema,
  DrawingRevisionReleaseResponseSchema,
  DrawingRevisionRequestSchema,
  type DrawingRevisionCheckpoint,
  type DrawingRevisionReleaseResponse,
  type DrawingRevisionRequest,
} from "@topomare/rockdev-contracts";
import { revisionCheckpointExportNonce } from "./native-contract.js";
import {
  NativeExportCutConflictError,
  NativeRevisionRejectedError,
  type DrawpileNativeRunner,
} from "./native-runner.js";
import { DurableCommandStore, IdempotencyConflictError } from "./store.js";

export class RevisionCheckpointRejectedError extends Error {
  constructor(readonly code: string) {
    super("drawing revision checkpoint was rejected");
  }
}

export class DrawpileRevisionCoordinator {
  readonly #documentTails = new Map<string, Promise<void>>();

  constructor(
    private readonly store: DurableCommandStore,
    private readonly runner: DrawpileNativeRunner,
  ) {}

  checkpoint(input: unknown): Promise<DrawingRevisionCheckpoint> {
    const request = DrawingRevisionRequestSchema.parse(input);
    return this.#withDocumentLock(request.drawingDocumentId, async () => {
      if (this.store.isSessionRetired(request.drawingDocumentId, request.drawpileSessionUlid)) {
        throw new RevisionCheckpointRejectedError("session_retired");
      }
      const stored = this.store.recordOrLoadRevision(request);
      if (stored.state === "RELEASED") {
        throw new RevisionCheckpointRejectedError("checkpoint_already_released");
      }
      const layerNames = this.store.revisionLayerNames(request);
      if (!layerNames) {
        throw new RevisionCheckpointRejectedError("document_evidence_unavailable");
      }
      const withPresentations = (checkpoint: DrawingRevisionCheckpoint) =>
        DrawingRevisionCheckpointSchema.parse({ ...checkpoint,
          linePresentations: request.retainedLines.map((line) => ({
            problemId: line.problemId,
            layerName: layerNames.get(line.problemId),
          })) });
      if (stored.checkpoint) return withPresentations(stored.checkpoint);
      const evidence = this.store.findProvisionEvidence(
        request.drawingDocumentId,
        request.drawpileSessionUlid,
      );
      if (!evidence) {
        throw new RevisionCheckpointRejectedError("document_evidence_unavailable");
      }
      try {
        const checkpoint = await this.runner.checkpointRevision(request, evidence, layerNames);
        return withPresentations(this.store.completeRevision(request, checkpoint));
      } catch (error) {
        if (error instanceof NativeExportCutConflictError) this.#logCutConflict(request, error);
        if (error instanceof NativeRevisionRejectedError) {
          throw new RevisionCheckpointRejectedError(error.code);
        }
        throw error;
      }
    });
  }

  /** The session's active cut was sealed by another request (2026-11-22, Dinossauros): name which stored request it was,
   * by recomputing each one's deterministic nonce, so the wedge can be settled through that request's own release. */
  #logCutConflict(request: DrawingRevisionRequest, conflict: NativeExportCutConflictError): void {
    let sealing: { idempotencyKey: string; state: string; createdAt: string } | undefined;
    let stored = 0;
    try {
      const records = this.store.revisionCheckpointsFor(request.drawingDocumentId, request.drawpileSessionUlid);
      stored = records.length;
      sealing = records.find((record) => revisionCheckpointExportNonce({ idempotencyKey: record.idempotencyKey,
        drawingDocumentId: request.drawingDocumentId, drawpileSessionUlid: request.drawpileSessionUlid }) === conflict.activeNonce);
    } catch { /* the conflict is still reported below without the sealing key */ }
    process.stderr.write(JSON.stringify({ event: "drawpile_export_cut_conflict",
      drawingDocumentId: request.drawingDocumentId, drawpileSessionUlid: request.drawpileSessionUlid,
      idempotencyKey: request.idempotencyKey, requestedNonce: conflict.requestedNonce, activeNonce: conflict.activeNonce,
      activeRecordingFileName: conflict.activeRecordingFileName, storedCheckpoints: stored,
      sealingKey: sealing?.idempotencyKey ?? null, sealingKeyState: sealing?.state ?? null,
      sealingKeyCreatedAt: sealing?.createdAt ?? null }) + "\n");
  }

  release(input: {
    request: DrawingRevisionRequest;
    checkpointNonce: string;
  }): Promise<DrawingRevisionReleaseResponse> {
    const request = DrawingRevisionRequestSchema.parse(input.request);
    return this.#withDocumentLock(request.drawingDocumentId, async () => {
      const stored = this.store.recordOrLoadRevision(request);
      if (!stored.checkpoint || stored.checkpoint.checkpointNonce !== input.checkpointNonce) {
        throw new IdempotencyConflictError();
      }
      if (stored.state !== "RELEASED") {
        const evidence = this.store.findProvisionEvidence(
          request.drawingDocumentId,
          request.drawpileSessionUlid,
        );
        const layerNames = this.store.revisionLayerNames(request);
        if (!evidence || !layerNames) throw new RevisionCheckpointRejectedError("document_evidence_unavailable");
        await this.runner.releaseRevision(request, evidence, input.checkpointNonce, layerNames);
        this.store.releaseRevision(request, input.checkpointNonce);
      }
      return DrawingRevisionReleaseResponseSchema.parse({
        schemaVersion: 1,
        idempotencyKey: request.idempotencyKey,
        drawingDocumentId: request.drawingDocumentId,
        drawpileSessionUlid: request.drawpileSessionUlid,
        checkpointNonce: input.checkpointNonce,
        released: true,
      });
    });
  }

  async #withDocumentLock<T>(documentId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.#documentTails.get(documentId) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    const tail = previous.catch(() => undefined).then(() => current);
    this.#documentTails.set(documentId, tail);
    await previous.catch(() => undefined);
    try {
      return await operation();
    } finally {
      release();
      if (this.#documentTails.get(documentId) === tail) this.#documentTails.delete(documentId);
    }
  }
}
