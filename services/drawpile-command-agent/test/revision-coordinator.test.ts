import { describe, expect, it, vi } from "vitest";
import { DrawpileRevisionCoordinator } from "../src/revision-coordinator.js";

const request = {
  schemaVersion: 1 as const,
  idempotencyKey: "drawing-revision:018fd3dd-7f55-7c33-b2c7-66c6f7f14d20:9",
  drawingDocumentId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
  drawpileSessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpq",
  requestedAt: "2026-09-21T12:00:00.000Z",
  activeLines: [],
  retainedLines: [],
};
const evidence = {
  sessionAlias: "topo-0000000000000000001",
  photoLayerId: 1,
  backgroundBlobSha256: "a".repeat(64),
  backgroundPixelSha256: "b".repeat(64),
  adminDescriptionSha256: "c".repeat(64),
  bootstrapContractSha256: "d".repeat(64),
};
const checkpoint = {
  schemaVersion: 1 as const,
  idempotencyKey: request.idempotencyKey,
  drawingDocumentId: request.drawingDocumentId,
  drawpileSessionUlid: request.drawpileSessionUlid,
  checkpointNonce: "e".repeat(64),
  recordingFileName: `.topomare-export-${request.drawpileSessionUlid}-${"e".repeat(64)}.dprec`,
  recordingByteSize: 4_096,
  recordingSha256: "f".repeat(64),
  policyBindingSha256: "1".repeat(64),
  resetStartId: 7,
  firstHistoryPosition: 3,
  historyPosition: 12,
  sealedAt: "2026-09-21T12:00:01.000Z",
  activeLines: [],
  retainedLines: [],
  linePresentations: [],
  provisionEvidence: evidence,
  verification: {
    durableSynchronized: true as const,
    editingFrozen: false as const,
    exactActiveLineMapping: true as const,
  },
};

describe("drawing revision command coordination", () => {
  it("serializes the same document and reuses one durable native checkpoint", async () => {
    let storedCheckpoint: typeof checkpoint | undefined;
    const store = {
      recordOrLoadRevision: vi.fn(() => ({
        state: storedCheckpoint ? "CHECKPOINTED" : "PENDING",
        checkpoint: storedCheckpoint,
      })),
      findProvisionEvidence: vi.fn(() => evidence),
      revisionLayerNames: vi.fn(() => new Map()),
      isSessionRetired: vi.fn(() => false),
      completeRevision: vi.fn((_request, value) => {
        storedCheckpoint = value;
        return value;
      }),
    };
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => { finish = resolve; });
    const runner = {
      checkpointRevision: vi.fn(async () => {
        await gate;
        return checkpoint;
      }),
    };
    const coordinator = new DrawpileRevisionCoordinator(store as never, runner as never);

    const first = coordinator.checkpoint(request);
    const second = coordinator.checkpoint(request);
    finish();
    await expect(Promise.all([first, second])).resolves.toEqual([checkpoint, checkpoint]);
    expect(runner.checkpointRevision).toHaveBeenCalledTimes(1);
    expect(store.completeRevision).toHaveBeenCalledTimes(1);
  });
});
