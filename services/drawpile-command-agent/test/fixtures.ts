import { createHash } from "node:crypto";
import {
  drawpileRouteLayerName,
  type DrawpileDocumentProvisionAgentRequest,
  type DrawpileDocumentProvisionAgentResponse,
  type DrawpileExportFreezeAgentRequest,
  type DrawpileExportFreezeAgentResponse,
  type DrawpileRouteLayerAgentRequest,
  type DrawpileRouteLayerAgentResponse,
} from "@topomare/rockdev-contracts";
import { decodeCanonicalImage } from "@topomare/rockdev-pixel-decoder";
import { postgresJsonbText, sha256Hex } from "../src/identity.js";

export const OPAQUE_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWMQ1Y38D8IMMAYAM+YGaW/gw7sAAAAASUVORK5CYII=",
  "base64",
);

export const drawingDocumentId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20";
export const photoId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d21";
export const blobId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d22";
export const lineId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d23";
export const semanticLayerId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d24";
export const sessionUlid = "01j5a7b8c9d0e1f2g3h4jkmnpq";
export const exportJobId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d25";
export const exportBundleId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d26";

export async function provisionFixture(
  authorizationSuffix = "one",
): Promise<{
  request: DrawpileDocumentProvisionAgentRequest;
  response: DrawpileDocumentProvisionAgentResponse;
  decoded: Awaited<ReturnType<typeof decodeCanonicalImage>>;
  outboxPayload: Record<string, unknown>;
}> {
  const decoded = await decodeCanonicalImage(Buffer.from(OPAQUE_PNG), 100);
  const blobSha256 = createHash("sha256").update(OPAQUE_PNG).digest("hex");
  const adminDescription =
    `topomare-topo-v2 document=${drawingDocumentId} photo=${photoId} ` +
    `backgroundPixelSha256=${decoded.canonicalPixelSha256} resetThreshold=0 lockedBackground=true`;
  const bootstrapContract = {
    schemaVersion: 2 as const,
    drawingDocumentId,
    photoId,
    backgroundBlobId: blobId,
    backgroundBlobSha256: blobSha256,
    backgroundPixelSha256: decoded.canonicalPixelSha256,
    sessionAlias: "topo-0000000000000000001",
    adminDescription,
    adminDescriptionSha256: sha256Hex(adminDescription),
    resetThreshold: 0 as const,
    photoLayer: {
      role: "PHOTO" as const,
      position: "BOTTOM" as const,
      writePolicy: "OPERATOR_ONLY" as const,
      locked: true as const,
    },
    routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY" as const,
    annotationPolicy: "REJECT_AT_EXPORT" as const,
    putImagePolicy: "OPERATOR_ONLY" as const,
  };
  const bootstrapContractSha256 = sha256Hex(postgresJsonbText(bootstrapContract));
  const idempotencyKey = `drawpile-provision:${drawingDocumentId}`;
  const outboxPayload = {
    drawingDocumentId,
    photoId,
    backgroundBlobId: blobId,
    backgroundBlobSha256: blobSha256,
    backgroundPixelSha256: decoded.canonicalPixelSha256,
    idempotencyKey,
    bootstrapContract,
    bootstrapContractSha256,
  };
  const payloadSha256 = sha256Hex(postgresJsonbText(outboxPayload));
  const request: DrawpileDocumentProvisionAgentRequest = {
    schemaVersion: 1,
    commandTopic: "drawpile.document.provision",
    idempotencyKey,
    payloadSha256,
    drawingDocumentId,
    bootstrapContract,
    bootstrapContractSha256,
    backgroundReadAuthorization: {
      photoId,
      objectKey: `sha256/${blobSha256.slice(0, 2)}/${blobSha256}`,
      sha256: blobSha256,
      url: `https://media.test/v1/objects/${blobSha256}?cap=${authorizationSuffix}`,
      expiresAt: new Date(Date.now() + 120_000).toISOString(),
    },
  };
  const response: DrawpileDocumentProvisionAgentResponse = {
    schemaVersion: 1,
    status: "succeeded",
    commandTopic: "drawpile.document.provision",
    idempotencyKey,
    payloadSha256,
    drawingDocumentId,
    sessionAlias: bootstrapContract.sessionAlias,
    drawpileSessionUlid: sessionUlid,
    photoLayerId: 1,
    bootstrapContractSha256,
    backgroundBlobSha256: blobSha256,
    backgroundPixelSha256: decoded.canonicalPixelSha256,
    adminDescriptionSha256: bootstrapContract.adminDescriptionSha256,
    resetThreshold: 0,
    verification: {
      serverRelease: "2.3.0",
      protocolVersion: "25.1",
      sessionHosted: true,
      photoLayerName: "PHOTO",
      photoLayerBottom: true,
      photoLayerLocked: true,
      photoLayerWritePolicy: "OPERATOR_ONLY",
      routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
      automaticHistoryReset: false,
    },
  };
  return { request, response, decoded, outboxPayload };
}

export function routeFixture(): {
  request: DrawpileRouteLayerAgentRequest;
  response: DrawpileRouteLayerAgentResponse;
  outboxPayload: Record<string, unknown>;
} {
  const stableCode = "R000001";
  const label = "North arête";
  const layerName = drawpileRouteLayerName(stableCode, label);
  const idempotencyKey = `drawpile-layer:${lineId}`;
  const outboxPayload = {
    drawingDocumentId,
    lineId,
    stableCode,
    semanticLayerId,
    label,
    layerName,
    brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY" as const,
    idempotencyKey,
  };
  const payloadSha256 = sha256Hex(postgresJsonbText(outboxPayload));
  const request: DrawpileRouteLayerAgentRequest = {
    schemaVersion: 1,
    commandTopic: "drawpile.route_layer.create",
    idempotencyKey,
    payloadSha256,
    drawingDocumentId,
    drawpileSessionUlid: sessionUlid,
    lineId,
    semanticLayerId,
    stableCode,
    label,
    layerName,
    brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
  };
  const response: DrawpileRouteLayerAgentResponse = {
    schemaVersion: 1,
    status: "succeeded",
    commandTopic: "drawpile.route_layer.create",
    idempotencyKey,
    payloadSha256,
    drawingDocumentId,
    drawpileSessionUlid: sessionUlid,
    lineId,
    semanticLayerId,
    stableCode,
    layerName,
    drawpileLayerId: 2,
    verification: {
      serverRelease: "2.3.0",
      protocolVersion: "25.1",
      layerIdUnique: true,
      photoLayerUnchanged: true,
      brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
      structuralWritesOperatorOnly: true,
      automaticHistoryReset: false,
    },
  };
  return { request, response, outboxPayload };
}

export async function exportFreezeFixture(): Promise<{
  request: DrawpileExportFreezeAgentRequest;
  response: DrawpileExportFreezeAgentResponse;
}> {
  const provision = await provisionFixture();
  const route = routeFixture();
  const idempotencyKey = `drawpile-export:${exportJobId}`;
  const outboxPayload = {
    drawingDocumentId,
    exportJobId,
    drawpileSessionUlid: sessionUlid,
    idempotencyKey,
  };
  const payloadSha256 = sha256Hex(postgresJsonbText(outboxPayload));
  const exportNonce = sha256Hex(
    `TOPOMARE_DRAWPILE_EXPORT_CUT_V1\n${exportJobId}\n${drawingDocumentId}\n${sessionUlid}\n`,
  );
  const request: DrawpileExportFreezeAgentRequest = {
    schemaVersion: 1,
    commandTopic: "drawpile.export.freeze",
    idempotencyKey,
    payloadSha256,
    drawingDocumentId,
    exportJobId,
    drawpileSessionUlid: sessionUlid,
    freezeContract: {
      drawingExportBundleId: exportBundleId,
      sessionAlias: provision.response.sessionAlias,
      photoLayerId: provision.response.photoLayerId,
      backgroundBlobSha256: provision.response.backgroundBlobSha256,
      backgroundPixelSha256: provision.response.backgroundPixelSha256,
      adminDescriptionSha256: provision.response.adminDescriptionSha256,
      bootstrapContractSha256: provision.response.bootstrapContractSha256,
      lineMappings: [{
        lineId,
        semanticLayerId,
        stableCode: route.response.stableCode,
        layerName: route.response.layerName,
        drawpileLayerId: route.response.drawpileLayerId,
        brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
      }],
      contributionMappings: [],
      routeBrushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
      annotationPolicy: "REJECT_AT_EXPORT",
      putImagePolicy: "OPERATOR_ONLY",
    },
  };
  return {
    request,
    response: {
      schemaVersion: 1,
      status: "succeeded",
      commandTopic: "drawpile.export.freeze",
      idempotencyKey,
      payloadSha256,
      drawingDocumentId,
      exportJobId,
      drawpileSessionUlid: sessionUlid,
      exportNonce,
      recordingFileName: `.topomare-export-${sessionUlid}-${exportNonce}.dprec`,
      recordingByteSize: 4_096,
      recordingSha256: "a".repeat(64),
      policyBindingSha256: "b".repeat(64),
      resetStartId: 1,
      firstHistoryPosition: 0,
      historyPosition: 27,
      sealedAt: "2026-08-25T12:00:00.000Z",
      verification: {
        serverRelease: "2.3.0",
        protocolVersion: "25.1",
        durableSynchronized: true,
        editingFrozen: true,
        automaticHistoryReset: false,
      },
    },
  };
}
