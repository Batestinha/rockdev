import { describe, expect, it, vi } from "vitest";
import {
  RockdevDrawingExportError,
  RockdevDrawingExportService,
} from "../src/rockdev/drawing-export-service.js";

const actorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
const drawingId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";
const jobId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d03";
const bundleId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d04";
const pngId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d05";

function statusRow(overrides: Record<string, unknown> = {}) {
  return {
    export_job_id: jobId,
    drawing_document_id: drawingId,
    state: "QUEUED",
    requested_at: new Date("2026-08-25T01:00:00.000Z"),
    failure_detail: null,
    bundle_id: null,
    png_artifact_id: null,
    source_staged: false,
    source_receipted: false,
    ...overrides,
  };
}

describe("Rockdev drawing export API service", () => {
  it("creates one job and reports a receipt-bound replay without changing its identity", async () => {
    const pool = {
      query: vi.fn()
        .mockResolvedValueOnce({ rows: [{ export_job_id: jobId, replayed: false }] })
        .mockResolvedValueOnce({ rows: [statusRow()] })
        .mockResolvedValueOnce({ rows: [{ export_job_id: jobId, replayed: true }] })
        .mockResolvedValueOnce({ rows: [statusRow({
          state: "SUCCEEDED",
          bundle_id: bundleId,
          png_artifact_id: pngId,
          source_staged: true,
          source_receipted: true,
        })] }),
    };
    const service = new RockdevDrawingExportService(pool as never);
    await expect(service.request(actorId, drawingId, {})).resolves.toMatchObject({
      exportJobId: jobId,
      state: "QUEUED",
      publicationState: "NOT_READY",
      replayed: false,
    });
    await expect(service.request(actorId, drawingId, {})).resolves.toEqual({
      exportJobId: jobId,
      drawingDocumentId: drawingId,
      state: "SUCCEEDED",
      publicationState: "RECEIPTED",
      requestedAt: "2026-08-25T01:00:00.000Z",
      bundleId,
      pngArtifactId: pngId,
      replayed: true,
    });
    expect(pool.query.mock.calls[0]?.[1]).toEqual([drawingId, actorId]);
    expect(pool.query.mock.calls[2]?.[1]).toEqual([drawingId, actorId]);
  });

  it("exposes only stable failure codes and maps database policy errors", async () => {
    const statusPool = {
      query: vi.fn().mockResolvedValue({ rows: [statusRow({
        state: "FAILED",
        failure_detail: "operator token=secret",
      })] }),
    };
    await expect(new RockdevDrawingExportService(statusPool as never).status(jobId))
      .resolves.toMatchObject({ failureCode: "unexpected_failure" });

    const policyError = Object.assign(new Error("sensitive database detail"), { code: "23514" });
    const requestPool = { query: vi.fn().mockRejectedValue(policyError) };
    await expect(new RockdevDrawingExportService(requestPool as never).request(actorId, drawingId, {}))
      .rejects.toMatchObject<RockdevDrawingExportError>({ code: "drawing_not_exportable" });
  });
});
