import { createHash, timingSafeEqual } from "node:crypto";
import {
  canonicalJson,
  RockdevCatalogSourceReceiptV1Schema,
  RockdevCatalogSourceRequestV1Schema,
  type CatalogMediaCopySource,
} from "@topomare/rockdev-contracts";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { MediaGatewayConfig } from "./config.js";
import { GatewayHttpError } from "./http-error.js";
import { MediaStore } from "./store.js";
import { SourceImageStore } from "./source-image-store.js";

const PathSchema = z.object({ objectKey: z.string().uuid() }).strict();

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function requireToken(request: FastifyRequest, token: string): void {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) throw new GatewayHttpError(401, "unauthorized");
  const actual = Buffer.from(authorization.slice(7));
  const expected = Buffer.from(token);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new GatewayHttpError(401, "unauthorized");
  }
}

export function registerCatalogSourceRoutes(input: {
  server: FastifyInstance;
  config: MediaGatewayConfig;
  protectedStore: MediaStore;
  sourceStore: SourceImageStore;
  now?: () => Date;
}): void {
  const now = input.now ?? (() => new Date());
  input.server.post("/internal/v1/catalog-source/:objectKey", {
    onRequest: async (request) => requireToken(request, input.config.rockdbSourceToken),
  }, async (request, reply) => {
    const path = PathSchema.parse(request.params);
    const body = RockdevCatalogSourceRequestV1Schema.parse(request.body);
    const copyRequest = body.copyRequest;
    if (path.objectKey !== copyRequest.requestId) {
      throw new GatewayHttpError(409, "catalog_source_request_path_conflict");
    }
    const verified = await loadVerifiedSource(
      copyRequest.source,
      input.protectedStore,
      input.sourceStore,
    );
    const source = copyRequest.source;
    if (
      source.sha256 !== sha256(verified.bytes) ||
      source.byteSize !== verified.bytes.length ||
      source.mimeType !== verified.mimeType
    ) {
      throw new GatewayHttpError(409, "catalog_source_evidence_conflict");
    }
    if (
      source.kind === "ROCKDEV_PHOTO" &&
      (source.width !== verified.width ||
        source.height !== verified.height ||
        source.canonicalPixelSha256 !== verified.canonicalPixelSha256 ||
        source.pixelDecoderSha256 !== verified.pixelDecoderSha256)
    ) {
      throw new GatewayHttpError(409, "catalog_source_pixel_evidence_conflict");
    }
    const receiptBody = {
      schemaVersion: 1 as const,
      contract: "topomare.rockdev.catalog-source.v1" as const,
      requestId: copyRequest.requestId,
      copyRequestSha256: sha256(canonicalJson(copyRequest)),
      sourceObjectKey: source.objectKey,
      sha256: source.sha256,
      byteSize: source.byteSize,
      mimeType: source.mimeType,
      width: verified.width,
      height: verified.height,
      canonicalPixelSha256: verified.canonicalPixelSha256,
      pixelDecoderSha256: verified.pixelDecoderSha256,
      servedAt: now().toISOString(),
    };
    const receipt = RockdevCatalogSourceReceiptV1Schema.parse({
      ...receiptBody,
      receiptSha256: sha256(canonicalJson(receiptBody)),
    });
    reply.header("content-type", source.mimeType);
    reply.header("content-length", String(verified.bytes.length));
    reply.header(
      "x-topomare-rockdev-source-receipt",
      Buffer.from(JSON.stringify(receipt), "utf8").toString("base64url"),
    );
    return reply.send(verified.bytes);
  });
}

async function loadVerifiedSource(
  source: CatalogMediaCopySource,
  protectedStore: MediaStore,
  sourceStore: SourceImageStore,
): Promise<{
  bytes: Buffer;
  mimeType: "image/jpeg" | "image/png" | "image/webp";
  width: number;
  height: number;
  canonicalPixelSha256: string;
  pixelDecoderSha256: string;
}> {
  if (source.kind === "ROCKDEV_PHOTO") {
    const verified = await protectedStore.readVerifiedObject(source.sha256);
    if (source.sourceLocator.kind === "DIRECT_PROTECTED_UPLOAD") {
      const finalized = await protectedStore.readVerifiedFinalized(
        source.sourceLocator.uploadId,
      );
      if (
        !finalized ||
        canonicalJson(finalized.object) !== canonicalJson(verified.metadata)
      ) {
        throw new GatewayHttpError(409, "catalog_source_locator_conflict");
      }
    }
    if (source.sourceLocator.kind === "MERGIN_IMPORT") {
      const outcome = await protectedStore.readMerginProtectedPromotionOutcome(
        source.sourceLocator.requestId,
      );
      if (
        !outcome ||
        outcome.outcome !== "PROMOTED" ||
        canonicalJson(outcome.object) !== canonicalJson(verified.metadata)
      ) {
        throw new GatewayHttpError(409, "catalog_source_locator_conflict");
      }
    }
    if (
      verified.metadata.objectKey !== source.objectKey
    ) {
      throw new GatewayHttpError(409, "catalog_source_locator_conflict");
    }
    return {
      bytes: verified.bytes,
      mimeType: verified.metadata.mimeType,
      width: verified.metadata.width,
      height: verified.metadata.height,
      canonicalPixelSha256: verified.metadata.canonicalPixelSha256,
      pixelDecoderSha256: verified.metadata.pixelDecoderSha256,
    };
  }
  if (source.kind === "DRAWPILE_REVISION_PNG") {
    const verified = await protectedStore.readVerifiedObject(source.sha256);
    if (verified.metadata.objectKey !== source.objectKey || verified.metadata.mimeType !== "image/png") {
      throw new GatewayHttpError(409, "catalog_source_locator_conflict");
    }
    return {
      bytes: verified.bytes,
      mimeType: verified.metadata.mimeType,
      width: verified.metadata.width,
      height: verified.metadata.height,
      canonicalPixelSha256: verified.metadata.canonicalPixelSha256,
      pixelDecoderSha256: verified.metadata.pixelDecoderSha256,
    };
  }
  const verified = await sourceStore.readVerifiedObject(source.sha256);
  const request = await sourceStore.readRequest(
    "DRAWPILE_EXPORT_WRITE",
    source.exportArtifactId,
  );
  const receipt = await sourceStore.readReceipt(
    "DRAWPILE_EXPORT_WRITE",
    source.exportArtifactId,
  );
  if (request && receipt) {
    sourceStore.assertReceiptMatchesRequest(receipt, request);
  }
  if (
    !request ||
    !receipt ||
    request.sourceBinding.kind !== "DRAWPILE_EXPORT" ||
    request.sourceBinding.drawingDocumentId !== source.drawingDocumentId ||
    request.sourceBinding.drawingExportBundleId !== source.drawingExportBundleId ||
    request.sourceBinding.exportArtifactId !== source.exportArtifactId ||
    request.sourceBinding.exportBundleSha256 !== source.exportBundleSha256 ||
    request.sourceBinding.exportManifestSha256 !== source.exportManifestSha256 ||
    request.sourceBinding.lineMappingSha256 !== source.lineMappingSha256 ||
    receipt.requestId !== request.requestId ||
    canonicalJson(receipt.object) !== canonicalJson(verified.object) ||
    verified.object.objectKey !== source.objectKey
  ) {
    throw new GatewayHttpError(409, "catalog_source_locator_conflict");
  }
  return {
    bytes: verified.bytes,
    mimeType: verified.object.mimeType,
    width: verified.object.width,
    height: verified.object.height,
    canonicalPixelSha256: verified.object.canonicalPixelSha256,
    pixelDecoderSha256: verified.object.pixelDecoderSha256,
  };
}
