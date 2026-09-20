import { describe, expect, it, vi } from "vitest";
import { DrawpileOutboxWorker } from "../src/rockdev/drawpile-outbox-worker.js";

describe("Drawpile provisioning read authorization", () => {
  it("passes the gateway authorization to the agent in the agent contract shape", async () => {
    const drawingDocumentId = "11111111-1111-4111-8111-111111111111";
    const photoId = "22222222-2222-4222-8222-222222222222";
    const blobId = "33333333-3333-4333-8333-333333333333";
    const blobSha = "a".repeat(64);
    const pixelSha = "b".repeat(64);
    const contractSha = "c".repeat(64);
    const descriptionSha = "d".repeat(64);
    const idempotencyKey = `drawpile-provision:${drawingDocumentId}`;
    const sessionAlias = `topo-${"0".repeat(19)}`;
    const objectKey = `sha256/aa/${blobSha}`;
    const authorization = {
      schemaVersion: 1,
      photoId,
      objectKey,
      sha256: blobSha,
      url: "https://rockdevphotos.topomare.de/v1/read/test",
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    };
    const payload = {
      drawingDocumentId,
      photoId,
      backgroundBlobId: blobId,
      backgroundBlobSha256: blobSha,
      backgroundPixelSha256: pixelSha,
      idempotencyKey,
      bootstrapContract: {
        schemaVersion: 2,
        drawingDocumentId,
        photoId,
        backgroundBlobId: blobId,
        backgroundBlobSha256: blobSha,
        backgroundPixelSha256: pixelSha,
        sessionAlias,
        adminDescription: "test topo",
        adminDescriptionSha256: descriptionSha,
        resetThreshold: 0,
        photoLayer: {
          role: "PHOTO",
          position: "BOTTOM",
          writePolicy: "OPERATOR_ONLY",
          locked: true,
        },
        routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
        annotationPolicy: "REJECT_AT_EXPORT",
        putImagePolicy: "OPERATOR_ONLY",
      },
      bootstrapContractSha256: contractSha,
    };
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("claim_next_drawpile_command")) {
        return { rows: [{
          outbox_id: "1",
          command_topic: "drawpile.document.provision",
          aggregate_id: drawingDocumentId,
          idempotency_key: idempotencyKey,
          payload,
          payload_sha256: "e".repeat(64),
          attempt: 1,
          claim_token: "44444444-4444-4444-8444-444444444444",
        }] };
      }
      if (sql.includes("SELECT document.id AS drawing_document_id")) {
        return { rowCount: 1, rows: [{
          drawing_document_id: drawingDocumentId,
          document_state: "PENDING_PROVISION",
          export_freeze_state: "EDITABLE",
          photo_id: photoId,
          photo_freeze_state: "FROZEN",
          photo_deleted: false,
          background_blob_id: blobId,
          object_key: objectKey,
          background_blob_sha256: blobSha,
          background_pixel_sha256: pixelSha,
          blob_purged: false,
          session_alias: sessionAlias,
          provisioning_idempotency_key: idempotencyKey,
          bootstrap_contract_sha256: contractSha,
          expected_admin_description_sha256: descriptionSha,
          submission_archived: false,
          boulder_unavailable: false,
        }] };
      }
      if (sql.includes("complete_drawpile_document_provision")) {
        return { rows: [{ completion_outcome: "APPLIED", failure_code: null }] };
      }
      if (sql.includes("fail_drawpile_command")) return { rows: [{ recorded: true }] };
      throw new Error(`unexpected query: ${sql}`);
    });
    const agent = { provisionDocument: vi.fn(async () => ({
      drawpileSessionUlid: "0123456789abcdefghjkmnpqrs",
      photoLayerId: 1,
    })) };
    const media = { authorizeRead: vi.fn(async () => authorization) };
    const worker = new DrawpileOutboxWorker(
      { query } as never,
      agent as never,
      media as never,
      {} as never,
      {
        workerInstanceId: "test-worker",
        recoveryAfterSeconds: 30,
        maxAttempts: 8,
        retryBaseSeconds: 1,
        retryMaxSeconds: 60,
        minimumReadAuthorizationLifetimeMs: 5_000,
      },
    );

    expect(await worker.runOnce()).toMatchObject({ status: "SUCCEEDED" });
    expect(agent.provisionDocument).toHaveBeenCalledWith(expect.objectContaining({
      backgroundReadAuthorization: {
        photoId,
        objectKey,
        sha256: blobSha,
        url: authorization.url,
        expiresAt: authorization.expiresAt,
      },
    }));
  });
});
