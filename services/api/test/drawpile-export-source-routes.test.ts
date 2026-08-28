import { createHash } from "node:crypto";
import {
  canonicalJson,
  type SourceImageReceiptV1,
} from "@topomare/rockdev-contracts";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { registerDrawpileExportSourceRoutes } from
  "../src/rockdev/drawpile-export-source-routes.js";

const exportArtifactId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2e";
const bytes = Buffer.from("verified-png-fixture");
const token = "drawpile-export-producer-ingress-token-0001";
const receiptBody = {
  schemaVersion: 1 as const,
  authority: "DRAWPILE_EXPORT_WRITE" as const,
  requestId: exportArtifactId,
  requestSha256: "a".repeat(64),
  sourceBindingSha256: "b".repeat(64),
  object: {
    schemaVersion: 1 as const,
    objectKey: `sha256/cc/${"c".repeat(64)}`,
    sha256: "c".repeat(64),
    byteSize: bytes.length,
    mimeType: "image/png" as const,
    width: 4,
    height: 3,
    canonicalPixelSha256: "d".repeat(64),
    pixelDecoderSha256: "e".repeat(64),
    verifiedAt: "2026-08-20T12:00:00.000Z",
  },
};
const receipt: SourceImageReceiptV1 = {
  ...receiptBody,
  receiptSha256: createHash("sha256").update(canonicalJson(receiptBody)).digest("hex"),
};

describe("Drawpile export source ingress route", () => {
  it("requires its dedicated token and exact PNG framing", async () => {
    const publish = vi.fn().mockResolvedValue(receipt);
    const server = Fastify();
    registerDrawpileExportSourceRoutes({
      server,
      producer: { publish },
      serviceToken: token,
      maximumPngBytes: 1_024,
    });

    const unauthorized = await server.inject({
      method: "PUT",
      url: `/internal/v1/drawpile-export-source/${exportArtifactId}`,
      headers: { "content-type": "image/png", "content-length": String(bytes.length) },
      payload: bytes,
    });
    expect(unauthorized.statusCode).toBe(401);
    expect(publish).not.toHaveBeenCalled();

    const wrongType = await server.inject({
      method: "PUT",
      url: `/internal/v1/drawpile-export-source/${exportArtifactId}`,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/octet-stream",
        "content-length": String(bytes.length),
      },
      payload: bytes,
    });
    expect(wrongType.statusCode).not.toBe(200);
    expect(publish).not.toHaveBeenCalled();

    const accepted = await server.inject({
      method: "PUT",
      url: `/internal/v1/drawpile-export-source/${exportArtifactId}`,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "image/png",
        "content-length": String(bytes.length),
      },
      payload: bytes,
    });
    expect(accepted.statusCode).toBe(200);
    expect(accepted.json()).toEqual(receipt);
    expect(publish).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith(exportArtifactId, bytes);
    await server.close();
  });
});
