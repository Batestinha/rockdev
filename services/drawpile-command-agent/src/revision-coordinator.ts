import {
  DrawingRevisionCheckpointSchema,
  DrawingRevisionReleaseResponseSchema,
  DrawingRevisionRequestSchema,
  type DrawingRevisionCheckpoint,
  type DrawingRevisionReleaseResponse,
  type DrawingRevisionRequest,
} from "@topomare/rockdev-contracts";
import {
  NativeRevisionRejectedError,
  NativeRunnerUnavailableError,
  type DrawpileNativeRunner,
} from "./native-runner.js";
import { DurableCommandStore, IdempotencyConflictError } from "./store.js";
import { ZodError } from "zod";
import { checkpointFailureLine, type CheckpointStage } from "./checkpoint-diagnostic.js";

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
      let stage: CheckpointStage = "session_fence";
      try {
        if (this.store.isSessionRetired(request.drawingDocumentId, request.drawpileSessionUlid)) {
          throw new RevisionCheckpointRejectedError("session_retired");
        }
        stage = "record_request";
        const stored = this.store.recordOrLoadRevision(request);
        if (stored.state === "RELEASED") {
          throw new RevisionCheckpointRejectedError("checkpoint_already_released");
        }
        stage = "layer_names";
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
        if (stored.checkpoint) {
          stage = "stored_presentation";
          return withPresentations(stored.checkpoint);
        }
        stage = "provision_evidence";
        const evidence = this.store.findProvisionEvidence(
          request.drawingDocumentId,
          request.drawpileSessionUlid,
        );
        if (!evidence) {
          throw new RevisionCheckpointRejectedError("document_evidence_unavailable");
        }
        stage = "native_checkpoint";
        const checkpoint = await this.runner.checkpointRevision(request, evidence, layerNames);
        stage = "persist_checkpoint";
        const persisted = this.store.completeRevision(request, checkpoint);
        stage = "new_presentation";
        return withPresentations(persisted);
      } catch (error) {
        if (error instanceof NativeRevisionRejectedError) {
          throw new RevisionCheckpointRejectedError(error.code);
        }
        if (!(error instanceof RevisionCheckpointRejectedError) && !(error instanceof IdempotencyConflictError)) {
          const reason = error instanceof NativeRunnerUnavailableError ? error.checkpointReason :
            error instanceof ZodError ? "invalid_schema" : "unexpected";
          // This fixed enum is sufficient to locate the failure boundary without exposing a
          // request, native output, command, error message, stack, credential or session ID.
          try {
            process.stderr.write(checkpointFailureLine(stage, reason));
          } catch { /* Diagnostics cannot change checkpoint accounting or its HTTP result. */ }
        }
        throw error;
      }
    });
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
