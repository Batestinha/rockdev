import { describe, expect, it, vi } from "vitest";
import type { DrawingRevisionRequest } from "@topomare/rockdev-contracts";
import { DrawpileExportCommandClient, DrawpileExportCommandUnavailableError, DrawpileRevisionRefusedError } from "../src/command-agent.js";
import { createDrawingRevisionProducerServer } from "../src/revision-server.js";

const request: DrawingRevisionRequest = {
  schemaVersion: 1,
  idempotencyKey: "retirement-capture:018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a:1",
  drawingDocumentId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a",
  drawpileSessionUlid: "01hzy3rx3p03z4y6zdgbzz9vd1",
  requestedAt: "2026-09-21T18:00:00.000Z",
  activeLines: [],
  retainedLines: [],
};
const TOKEN = "revision-producer-token-that-is-at-least-32-bytes";
const agent = (status: number, body: unknown) => new DrawpileExportCommandClient("https://agent.test.invalid", TOKEN, 5_000,
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })));

describe("terminal revision refusals", () => {
  it("a session contract mismatch or missing document is terminal; other refusals stay retryable", async () => {
    for (const code of ["session_contract_mismatch", "document_unavailable"]) {
      const refusal = await agent(409, { error: code }).checkpointRevision(request).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(DrawpileRevisionRefusedError);
      expect(refusal).toMatchObject({ code, drawingDocumentId: request.drawingDocumentId });
    }
    const busy = await agent(409, { error: "durable_sync_unavailable" }).checkpointRevision(request).catch((error: unknown) => error);
    expect(busy).toBeInstanceOf(DrawpileExportCommandUnavailableError);
    expect(String((busy as Error).message)).toContain(request.drawingDocumentId);
    const down = await agent(503, { error: "session_contract_mismatch" }).checkpointRevision(request).catch((error: unknown) => error);
    expect(down).toBeInstanceOf(DrawpileExportCommandUnavailableError);
  });

  it("the producer answers 422 with the code for a terminal refusal and 503 otherwise, logging the drawing", async () => {
    const lines: string[] = [];
    const write = vi.spyOn(process.stderr, "write").mockImplementation((chunk) => { lines.push(String(chunk)); return true; });
    try {
      for (const [error, status] of [
        [new DrawpileRevisionRefusedError("checkpoint", "session_contract_mismatch", request.drawingDocumentId), 422],
        [new Error("boom"), 503],
      ] as const) {
        const server = createDrawingRevisionProducerServer({ serviceToken: TOKEN, requestTimeoutMs: 5_000,
          producer: { reconcile: vi.fn().mockRejectedValue(error) } });
        const response = await server.inject({ method: "POST", url: "/v1/drawing-revisions/reconcile",
          headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", "idempotency-key": request.idempotencyKey },
          payload: request });
        expect(response.statusCode).toBe(status);
        if (status === 422) expect(response.json()).toEqual({ error: "revision_refused", code: "session_contract_mismatch" });
        await server.close();
      }
    } finally { write.mockRestore(); }
    expect(lines.some((line) => line.includes('"drawing_revision_refused"') && line.includes(request.drawingDocumentId))).toBe(true);
    expect(lines.some((line) => line.includes('"drawing_revision_producer_failure"') && line.includes(request.drawingDocumentId))).toBe(true);
  });
});
