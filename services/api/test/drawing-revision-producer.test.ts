import {numberedPresentation} from "./numbered-presentation-fixture.js";
import { describe, expect, it, vi } from "vitest";
import type { DrawingRevisionRequest } from "@topomare/rockdev-contracts";
import {
  DrawingRevisionRefusedError,
  HttpDrawingRevisionProducer,
  startDrawingRevisionWorker,
} from "../src/rockdev/drawing-revision-worker.js";

const request: DrawingRevisionRequest = {
  schemaVersion: 1,
  idempotencyKey: "drawing-revision:018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a:1",
  drawingDocumentId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
  drawpileSessionUlid: "01hzy3rx3p03z4y6zdgbzz9vd1",
  requestedAt: "2026-09-21T18:00:00.000Z",
  activeLines: [{
    problemId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
    stableCode: "R000001",
    semanticLayerId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
    drawpileLayerId: "257",
    metadataRevision: 2,
  }],
  retainedLines: [{
    problemId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b",
    stableCode: "R000001",
    semanticLayerId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
    drawpileLayerId: "257",
    metadataRevision: 2,
    active: true,
  }],
};

describe("drawing revision producer boundary", () => {
  it("binds the service credential and exact idempotent request", async () => {
    const fetchImplementation = vi.fn<typeof fetch>(async (_url, init) => {
      expect(init?.headers).toMatchObject({
        authorization: "Bearer revision-producer-token-that-is-at-least-32-bytes",
        "idempotency-key": request.idempotencyKey,
      });
      expect(JSON.parse(String(init?.body))).toEqual(request);
      return new Response(JSON.stringify({
        ...request,
        cutResetStartId: 1,
        cutHistoryPosition: 42,
        recordingPrefixSha256: "a".repeat(64),
        renderedObjectKey: `sha256/${"b".repeat(2)}/${"b".repeat(64)}`,
        renderedPngSha256: "b".repeat(64),
        renderedPngByteSize: 1234,
        verificationResult: { ...numberedPresentation(request), exactPrefixVerified: true, editingFrozen: false },
        verifiedAt: "2026-09-21T18:00:01.000Z",
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const producer = new HttpDrawingRevisionProducer(
      "https://revision-producer.test.invalid",
      "revision-producer-token-that-is-at-least-32-bytes",
      5_000,
      fetchImplementation,
    );
    expect(await producer.reconcile(request)).toMatchObject({
      drawingDocumentId: request.drawingDocumentId,
      cutHistoryPosition: 42,
      renderedPngSha256: "b".repeat(64),
    });
    expect(fetchImplementation).toHaveBeenCalledOnce();
  });

  it("a 422 refusal is terminal and names its code; other failures stay retryable", async () => {
    const producer = (status: number, body: unknown) => new HttpDrawingRevisionProducer(
      "https://revision-producer.test.invalid", "revision-producer-token-that-is-at-least-32-bytes", 5_000,
      vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));
    const refused = await producer(422, { error: "revision_refused", code: "session_contract_mismatch" }).reconcile(request)
      .catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(DrawingRevisionRefusedError);
    expect(refused).toMatchObject({ code: "session_contract_mismatch", drawingDocumentId: request.drawingDocumentId });
    const unavailable = await producer(503, { error: "revision_producer_unavailable" }).reconcile(request).catch((error: unknown) => error);
    expect(unavailable).not.toBeInstanceOf(DrawingRevisionRefusedError);
  });

  it("stops a polling loop only after its in-flight cycle settles", async () => {
    let release!: () => void;
    const processNext = vi.fn(async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      return { status: "IDLE" as const };
    });
    const stop = startDrawingRevisionWorker({ processNext }, vi.fn(), 250);
    const delivery=stop.run('drawing-test');
    await vi.waitFor(() => expect(processNext).toHaveBeenCalledOnce());
    const stopping = stop();
    release();
    await Promise.all([delivery,stopping]);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(processNext).toHaveBeenCalledOnce();
  });
});
