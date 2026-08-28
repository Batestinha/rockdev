import {
  RockdevDrawingExportJobStatusSchema,
  RockdevDrawingExportRequestResponseSchema,
  RockdevDrawingExportRequestSchema,
  UuidSchema,
  type RockdevDrawingExportJobStatus,
  type RockdevDrawingExportRequestResponse,
} from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";

type ExportErrorCode = "drawing_not_found" | "drawing_not_exportable" | "export_not_found";

export class RockdevDrawingExportError extends Error {
  constructor(readonly code: ExportErrorCode, message: string) {
    super(message);
  }
}

interface ExportStatusRow {
  export_job_id: string;
  drawing_document_id: string;
  state: "QUEUED" | "RUNNING" | "VERIFYING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
  requested_at: Date;
  failure_detail: string | null;
  bundle_id: string | null;
  png_artifact_id: string | null;
  source_staged: boolean;
  source_receipted: boolean;
}

export class RockdevDrawingExportService {
  constructor(private readonly pool: DatabasePool) {}

  async request(
    actorUserIdInput: string,
    drawingDocumentIdInput: string,
    requestInput: unknown,
  ): Promise<RockdevDrawingExportRequestResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const drawingDocumentId = UuidSchema.parse(drawingDocumentIdInput);
    RockdevDrawingExportRequestSchema.parse(requestInput);
    let requested;
    try {
      requested = await this.pool.query<{ export_job_id: string; replayed: boolean }>(
        `SELECT export_job_id, replayed
         FROM rockdev.request_drawpile_export($1::uuid, $2::uuid)`,
        [drawingDocumentId, actorUserId],
      );
    } catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error
        ? String(error.code)
        : undefined;
      if (code === "P0002") {
        throw new RockdevDrawingExportError("drawing_not_found", "Drawing document was not found");
      }
      if (code === "23514" || code === "23505") {
        throw new RockdevDrawingExportError(
          "drawing_not_exportable",
          "Drawing document cannot accept an export request",
        );
      }
      throw error;
    }
    const requestRow = requested.rows[0];
    if (!requestRow) throw new Error("Drawpile export request returned no job");
    const status = await this.load(requestRow.export_job_id);
    return RockdevDrawingExportRequestResponseSchema.parse({
      ...status,
      replayed: requestRow.replayed,
    });
  }

  async status(exportJobIdInput: string): Promise<RockdevDrawingExportJobStatus> {
    return this.load(UuidSchema.parse(exportJobIdInput));
  }

  private async load(exportJobId: string): Promise<RockdevDrawingExportJobStatus> {
    const result = await this.pool.query<ExportStatusRow>(
      `SELECT
         job.id AS export_job_id,
         job.drawing_document_id,
         job.state,
         job.requested_at,
         job.failure_detail,
         bundle.id AS bundle_id,
         png.id AS png_artifact_id,
         publication.export_artifact_id IS NOT NULL AS source_staged,
         publication.source_receipt IS NOT NULL AS source_receipted
       FROM rockdev.drawing_export_jobs AS job
       LEFT JOIN rockdev.drawing_export_bundles AS bundle
         ON bundle.export_job_id = job.id
       LEFT JOIN rockdev.drawing_export_artifacts AS png
         ON png.bundle_id = bundle.id AND png.kind = 'PNG'
       LEFT JOIN rockdev.drawpile_export_source_publications AS publication
         ON publication.export_artifact_id = png.id
       WHERE job.id = $1`,
      [exportJobId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new RockdevDrawingExportError("export_not_found", "Drawing export job was not found");
    }
    const failureCode = row.state === "FAILED" && row.failure_detail &&
      /^[a-z0-9_]{1,80}$/u.test(row.failure_detail)
      ? row.failure_detail
      : row.state === "FAILED"
        ? "unexpected_failure"
        : undefined;
    return RockdevDrawingExportJobStatusSchema.parse({
      exportJobId: row.export_job_id,
      drawingDocumentId: row.drawing_document_id,
      state: row.state,
      publicationState: row.png_artifact_id === null
        ? "NOT_READY"
        : row.source_receipted
          ? "RECEIPTED"
          : "PENDING",
      requestedAt: row.requested_at.toISOString(),
      ...(row.bundle_id ? { bundleId: row.bundle_id } : {}),
      ...(row.png_artifact_id ? { pngArtifactId: row.png_artifact_id } : {}),
      ...(failureCode ? { failureCode } : {}),
    });
  }
}
