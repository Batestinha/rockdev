import { createHash } from "node:crypto";
import {
  canonicalJson,
  type DrawpileExportSourcePublicationV1,
  type SourceImageReceiptV1,
  type SourceImageWriteRequestV1,
} from "@topomare/rockdev-contracts";
import { describe, expect, it, vi } from "vitest";
import {
  DrawpileExportSourceProducer,
  DrawpileExportSourceProducerError,
  HttpDrawpileExportSourceGateway,
  type DrawpileExportSourcePublicationDatabase,
} from "../src/rockdev/drawpile-export-source-producer.js";

const exportArtifactId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2e";
const pngBytes = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMQ1Y38D8IMMAYAM+YGaW/gw7sAAAAASUVORK5CYII=",
  "base64",
);
const pngSha256 = sha256(pngBytes);
const gatewayToken = "drawpile-source-write-token-with-distinct-authority";

const sourceRequest: SourceImageWriteRequestV1 = {
  schemaVersion: 1,
  authority: "DRAWPILE_EXPORT_WRITE",
  requestId: exportArtifactId,
  sourceBinding: {
    schemaVersion: 1,
    kind: "DRAWPILE_EXPORT",
    drawingDocumentId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2c",
    drawingExportBundleId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
    exportArtifactId,
    artifactRole: "TOPO_PNG",
    sessionUlid: "01hzy3n8w4x6m2j7q9v5t0k1bc",
    resetStartId: 4,
    historyPosition: 88,
    exportBundleSha256: "b".repeat(64),
    exportManifestSha256: "c".repeat(64),
    lineMappingSha256: "d".repeat(64),
  },
  expectedSha256: pngSha256,
  expectedByteSize: pngBytes.length,
};

const sourceReceipt = receiptFor(sourceRequest);

class MemoryPublicationDatabase implements DrawpileExportSourcePublicationDatabase {
  publication: DrawpileExportSourcePublicationV1 = {
    schemaVersion: 1,
    exportArtifactId,
    sourceRequest,
    sourceReceipt: null,
  };
  readonly bound: SourceImageReceiptV1[] = [];

  async prepare(): Promise<DrawpileExportSourcePublicationV1> {
    return structuredClone(this.publication);
  }

  async bindReceipt(
    artifactId: string,
    receipt: SourceImageReceiptV1,
  ): Promise<DrawpileExportSourcePublicationV1> {
    expect(artifactId).toBe(exportArtifactId);
    if (
      this.publication.sourceReceipt !== null &&
      canonicalJson(this.publication.sourceReceipt) !== canonicalJson(receipt)
    ) {
      throw new DrawpileExportSourceProducerError("publication_conflict");
    }
    this.bound.push(receipt);
    this.publication = { ...this.publication, sourceReceipt: receipt };
    return structuredClone(this.publication);
  }
}

describe("Drawpile export source producer", () => {
  it("reconciles first, writes exact PNG bytes under the artifact UUID, then binds receipt", async () => {
    const database = new MemoryPublicationDatabase();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(jsonResponse(sourceReceipt));
    const producer = new DrawpileExportSourceProducer(
      database,
      new HttpDrawpileExportSourceGateway(
        "http://media-gateway:59090",
        gatewayToken,
        1_000,
        fetchMock,
      ),
    );

    await expect(producer.publish(exportArtifactId, pngBytes)).resolves.toEqual(sourceReceipt);
    expect(database.bound).toEqual([sourceReceipt]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [reconcileUrl, reconcileInit] = fetchMock.mock.calls[0]!;
    expect(reconcileUrl).toBe(
      `http://media-gateway:59090/v1/source-images/drawpile-export/${exportArtifactId}/reconcile`,
    );
    expect(reconcileInit?.method).toBe("POST");
    const [putUrl, putInit] = fetchMock.mock.calls[1]!;
    expect(putUrl).toBe(
      `http://media-gateway:59090/v1/source-images/drawpile-export/${exportArtifactId}`,
    );
    expect(putInit?.method).toBe("PUT");
    expect(new Headers(putInit?.headers).get("authorization")).toBe(`Bearer ${gatewayToken}`);
    expect(new Headers(putInit?.headers).get("content-length")).toBe(String(pngBytes.length));
    expect(Buffer.from(putInit?.body as Buffer)).toEqual(pngBytes);
    expect(decodeCanonicalHeader(
      new Headers(putInit?.headers).get("x-topomare-source-request"),
    )).toEqual(sourceRequest);
  });

  it("recovers a gateway receipt after timeout without replaying source bytes", async () => {
    const database = new MemoryPublicationDatabase();
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockRejectedValueOnce(new Error("response lost after durable acceptance"))
      .mockResolvedValueOnce(jsonResponse(sourceReceipt));
    const producer = new DrawpileExportSourceProducer(
      database,
      new HttpDrawpileExportSourceGateway(
        "http://media-gateway:59090",
        gatewayToken,
        1_000,
        fetchMock,
      ),
    );

    await expect(producer.publish(exportArtifactId, pngBytes)).rejects.toMatchObject({
      code: "gateway_unavailable",
    });
    expect(database.bound).toHaveLength(0);
    await expect(producer.publish(exportArtifactId, pngBytes)).resolves.toEqual(sourceReceipt);
    expect(database.bound).toEqual([sourceReceipt]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2]![1]?.method).toBe("POST");
  });

  it("replays only the exact durable receipt and never rewrites its source object", async () => {
    const database = new MemoryPublicationDatabase();
    database.publication = { ...database.publication, sourceReceipt };
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(sourceReceipt));
    const producer = new DrawpileExportSourceProducer(
      database,
      new HttpDrawpileExportSourceGateway(
        "http://media-gateway:59090",
        gatewayToken,
        1_000,
        fetchMock,
      ),
    );

    await expect(producer.publish(exportArtifactId, pngBytes)).resolves.toEqual(sourceReceipt);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]![1]?.method).toBe("POST");
  });

  it("fails before gateway mutation for changed bytes and rejects a tampered receipt", async () => {
    const database = new MemoryPublicationDatabase();
    const fetchMock = vi.fn<typeof fetch>();
    const producer = new DrawpileExportSourceProducer(
      database,
      new HttpDrawpileExportSourceGateway(
        "http://media-gateway:59090",
        gatewayToken,
        1_000,
        fetchMock,
      ),
    );
    await expect(
      producer.publish(exportArtifactId, Buffer.concat([pngBytes, Buffer.of(0)])),
    ).rejects.toMatchObject({ code: "source_bytes_conflict" });
    expect(fetchMock).not.toHaveBeenCalled();

    fetchMock.mockResolvedValue(jsonResponse({
      ...sourceReceipt,
      sourceBindingSha256: "0".repeat(64),
    }));
    await expect(producer.publish(exportArtifactId, pngBytes)).rejects.toMatchObject({
      code: "gateway_contract_mismatch",
    });
    expect(database.bound).toHaveLength(0);
  });
});

function receiptFor(request: SourceImageWriteRequestV1): SourceImageReceiptV1 {
  const body = {
    schemaVersion: 1 as const,
    authority: "DRAWPILE_EXPORT_WRITE" as const,
    requestId: request.requestId,
    requestSha256: sha256(canonicalJson(request)),
    sourceBindingSha256: sha256(canonicalJson(request.sourceBinding)),
    object: {
      schemaVersion: 1 as const,
      objectKey: `sha256/${request.expectedSha256.slice(0, 2)}/${request.expectedSha256}`,
      sha256: request.expectedSha256,
      byteSize: request.expectedByteSize,
      mimeType: "image/png" as const,
      width: 2,
      height: 2,
      canonicalPixelSha256: "e".repeat(64),
      pixelDecoderSha256: "f".repeat(64),
      verifiedAt: "2026-08-20T12:00:00.000Z",
    },
  };
  return { ...body, receiptSha256: sha256(canonicalJson(body)) };
}

function jsonResponse(value: unknown): Response {
  const text = JSON.stringify(value);
  return new Response(text, {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-length": String(Buffer.byteLength(text)),
    },
  });
}

function decodeCanonicalHeader(value: string | null): unknown {
  if (value === null) throw new Error("missing canonical header");
  return JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as unknown;
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
