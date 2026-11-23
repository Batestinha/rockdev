import {
  DrawpileBootstrapContractSchema,
  DrawpileCommandIdempotencyKeySchema,
  DrawpileExportFrozenContributionSchema,
  DrawpileLayerIdSchema,
  DrawpileRouteLayerAgentRequestSchema,
  DrawpileRouteLayerRenameAgentRequestSchema,
  DrawpileTopoContributionAgentRequestSchema,
  DrawpileSessionUlidSchema,
  DrawingRevisionRequestSchema,
  Sha256Schema,
  UuidSchema,
  type DrawpileDocumentProvisionAgentRequest,
  type DrawpileExportFreezeAgentRequest,
  type DrawpileRouteLayerAgentRequest,
  type DrawpileRouteLayerRenameAgentRequest,
  type DrawpileTopoContributionAgentRequest,
  type DrawingRevisionRequest,
} from "@topomare/rockdev-contracts";
import type { DecodedCanonicalImage } from "@topomare/rockdev-pixel-decoder";
import { createHash, X509Certificate } from "node:crypto";
import { z } from "zod";
import { verifyCommandIdentity } from "./identity.js";

export const DRAWPILE_SERVER_URL = "drawpile://drawpile-srv:27750" as const;
export const DRAWPILE_AGENT_ACCOUNT = "topomare-agent" as const;
export const REQUIRED_DRAWPILE_SERVER_CAPABILITY =
  "topomare-durable-sync-v1" as const;

const NativeServerSchema = z
  .object({
    url: z.literal(DRAWPILE_SERVER_URL),
    accountUsername: z.literal(DRAWPILE_AGENT_ACCOUNT),
  })
  .strict();

export const NativeProbeEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    operation: z.literal("probe"),
    server: NativeServerSchema,
    requiredServerCapability: z.literal(REQUIRED_DRAWPILE_SERVER_CAPABILITY),
  })
  .strict();

export const NativeProbeResultSchema = z
  .object({
    schemaVersion: z.literal(1),
    operation: z.literal("probe"),
    status: z.literal("succeeded"),
    serverCapability: z.literal(REQUIRED_DRAWPILE_SERVER_CAPABILITY),
  })
  .strict();

export const NativeProvisionRequestSchema = z
  .object({
    schemaVersion: z.literal(1),
    commandTopic: z.literal("drawpile.document.provision"),
    idempotencyKey: DrawpileCommandIdempotencyKeySchema,
    payloadSha256: Sha256Schema,
    drawingDocumentId: UuidSchema,
    bootstrapContract: DrawpileBootstrapContractSchema,
    bootstrapContractSha256: Sha256Schema,
  })
  .strict();

export const NativeProvisionEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    operation: z.literal("provision"),
    server: NativeServerSchema,
    request: NativeProvisionRequestSchema,
    background: z
      .object({
        width: z.number().int().min(1).max(100_000_000),
        height: z.number().int().min(1).max(100_000_000),
        rgbaByteLength: z.number().int().min(4).max(400_000_000),
        canonicalPixelSha256: Sha256Schema,
      })
      .strict(),
  })
  .strict();

export const ProvisionEvidenceSchema = z
  .object({
    sessionAlias: z.string().regex(/^topo-[0-9a-f]{19}$/u),
    photoLayerId: z.number().int().min(1).max(8_388_607),
    backgroundPixelSha256: Sha256Schema,
    adminDescriptionSha256: Sha256Schema,
    bootstrapContractSha256: Sha256Schema,
  })
  .strict();

export const NativeRouteLayerEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    operation: z.literal("route-layer"),
    server: NativeServerSchema,
    request: DrawpileRouteLayerAgentRequestSchema,
    provisionEvidence: ProvisionEvidenceSchema,
  })
  .strict();

export const NativeRouteLayerRenameEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    operation: z.literal("route-layer-rename"),
    server: NativeServerSchema,
    request: DrawpileRouteLayerRenameAgentRequestSchema,
    provisionEvidence: ProvisionEvidenceSchema,
  })
  .strict();

export const NativeContributionEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    operation: z.literal("contribution-replay"),
    server: NativeServerSchema,
    request: DrawpileTopoContributionAgentRequestSchema.innerType().omit({
      recordingReadAuthorization: true,
    }),
    provisionEvidence: ProvisionEvidenceSchema,
    recording: z.object({
      byteLength: z.number().int().min(1).max(33_554_432),
      sha256: Sha256Schema,
    }).strict(),
  })
  .strict();

export const NativeExportFreezeEnvelopeSchema = z
  .object({
    schemaVersion: z.literal(1),
    operation: z.literal("export-freeze"),
    server: NativeServerSchema.extend({ certificateSha256: Sha256Schema }).strict(),
    request: z
      .object({
        schemaVersion: z.literal(1),
        commandTopic: z.literal("drawpile.export.freeze"),
        exportJobId: UuidSchema,
        drawingExportBundleId: UuidSchema,
        idempotencyKey: DrawpileCommandIdempotencyKeySchema,
        payloadSha256: Sha256Schema,
        drawingDocumentId: UuidSchema,
        drawpileSessionUlid: DrawpileSessionUlidSchema,
        sessionAlias: z.string().regex(/^topo-[0-9a-f]{19}$/u),
        exportNonce: Sha256Schema,
        lineMappings: z
          .array(
            z
              .object({
                lineId: UuidSchema,
                semanticLayerId: UuidSchema,
                stableCode: z.string().min(4).max(24).regex(/^R[0-9]{3,}$/u),
                layerName: z.string().min(1).max(160),
                drawpileLayerId: DrawpileLayerIdSchema,
              })
              .strict(),
          )
          .min(1)
          .max(256),
        lineMappingSha256: Sha256Schema,
        contributionMappings: z
          .array(DrawpileExportFrozenContributionSchema.omit({ replayPolicy: true }))
          .max(4_096),
        contributionMappingSha256: Sha256Schema,
        expectedPolicy: z
          .object({
            photoLayerId: z.literal(1),
            backgroundBlobSha256: Sha256Schema,
            backgroundPixelSha256: Sha256Schema,
            adminDescriptionSha256: Sha256Schema,
            bootstrapContractSha256: Sha256Schema,
            routeBrushPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
            annotationPolicy: z.literal("REJECT_AT_EXPORT"),
            putImagePolicy: z.literal("OPERATOR_ONLY"),
          })
          .strict(),
      })
      .strict(),
    limits: z
      .object({
        maximumRecordingBytes: z.literal(536_870_912),
        maximumCanvasPixels: z.literal(20_000_000),
        maximumLineMappings: z.literal(256),
        maximumContributionMappings: z.literal(4_096),
      })
      .strict(),
  })
  .strict();

export const NativeRevisionCheckpointEnvelopeSchema = NativeExportFreezeEnvelopeSchema.extend({
  operation: z.literal("revision-checkpoint"),
  request: NativeExportFreezeEnvelopeSchema.shape.request.extend({
    lineMappings: z.array(
      NativeExportFreezeEnvelopeSchema.shape.request.shape.lineMappings.element,
    ).max(256),
  }).strict(),
}).strict();

export const NativeProvisionResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      schemaVersion: z.literal(1),
      operation: z.literal("provision"),
      status: z.literal("succeeded"),
      drawpileSessionUlid: DrawpileSessionUlidSchema,
      photoLayerId: DrawpileLayerIdSchema,
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      operation: z.literal("provision"),
      status: z.literal("rejected"),
      code: z.enum([
        "background_unavailable",
        "background_digest_mismatch",
        "session_alias_conflict",
        "session_contract_mismatch",
        "document_unavailable",
      ]),
    })
    .strict(),
]);

export const NativeRouteLayerResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      schemaVersion: z.literal(1),
      operation: z.literal("route-layer"),
      status: z.literal("succeeded"),
      drawpileLayerId: DrawpileLayerIdSchema,
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      operation: z.literal("route-layer"),
      status: z.literal("rejected"),
      code: z.enum([
        "layer_identity_conflict",
        "session_contract_mismatch",
        "document_unavailable",
      ]),
    })
    .strict(),
]);

export const NativeRouteLayerRenameResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      schemaVersion: z.literal(1),
      operation: z.literal("route-layer-rename"),
      status: z.literal("succeeded"),
      drawpileLayerId: DrawpileLayerIdSchema,
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      operation: z.literal("route-layer-rename"),
      status: z.literal("rejected"),
      code: z.enum([
        "layer_identity_conflict",
        "session_contract_mismatch",
        "document_unavailable",
        "durable_sync_unavailable",
      ]),
    })
    .strict(),
]);

export const NativeContributionResultSchema = z.discriminatedUnion("status", [
  z.object({
    schemaVersion: z.literal(1),
    operation: z.literal("contribution-replay"),
    status: z.literal("succeeded"),
    drawpileLayerId: DrawpileLayerIdSchema,
    replayedMessageCount: z.number().int().min(1).max(5_000_000),
  }).strict(),
  z.object({
    schemaVersion: z.literal(1),
    operation: z.literal("contribution-replay"),
    status: z.literal("rejected"),
    code: z.enum([
      "session_contract_mismatch",
      "session_reset_conflict",
      "recording_digest_mismatch",
      "recording_contract_mismatch",
      "contribution_identity_conflict",
      "document_unavailable",
      "durable_sync_unavailable",
    ]),
  }).strict(),
]);

export const NativeExportFreezeResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      schemaVersion: z.literal(1),
      operation: z.literal("export-freeze"),
      status: z.literal("succeeded"),
      drawpileSessionUlid: DrawpileSessionUlidSchema,
      exportNonce: Sha256Schema,
      recordingFileName: z.string().min(1).max(255),
      recordingByteSize: z.number().int().min(1).max(536_870_912),
      recordingSha256: Sha256Schema,
      policyBindingSha256: Sha256Schema,
      resetStartId: z.number().int().min(1).max(4_294_967_295),
      firstHistoryPosition: z.number().int().min(0).max(4_294_967_295),
      historyPosition: z.number().int().min(0).max(4_294_967_295),
      sealedAt: z.string().datetime({ offset: true }),
      durableSynchronized: z.literal(true),
      editingFrozen: z.literal(true),
    })
    .strict(),
  z
    .object({
      schemaVersion: z.literal(1),
      operation: z.literal("export-freeze"),
      status: z.literal("rejected"),
      code: z.enum([
        "session_contract_mismatch",
        "document_unavailable",
        "export_cut_conflict",
        "export_policy_race",
        "export_layer_set_mismatch",
        "export_layer_presentation_mismatch",
        "export_photo_layer_mismatch",
        "export_route_layer_mismatch",
      ]),
    })
    .strict(),
]);

export const NativeRevisionCheckpointResultSchema = z.discriminatedUnion("status", [
  z.object({
    schemaVersion: z.literal(1),
    operation: z.literal("revision-checkpoint"),
    status: z.literal("succeeded"),
    drawpileSessionUlid: DrawpileSessionUlidSchema,
    exportNonce: Sha256Schema,
    recordingFileName: z.string().min(1).max(255),
    recordingByteSize: z.number().int().min(1).max(536_870_912),
    recordingSha256: Sha256Schema,
    policyBindingSha256: Sha256Schema,
    resetStartId: z.number().int().min(1).max(4_294_967_295),
    firstHistoryPosition: z.number().int().min(0).max(4_294_967_295),
    historyPosition: z.number().int().min(0).max(4_294_967_295),
    sealedAt: z.string().datetime({ offset: true }),
    durableSynchronized: z.literal(true),
    editingFrozen: z.literal(false),
  }).strict(),
  z.object({
    schemaVersion: z.literal(1),
    operation: z.literal("revision-checkpoint"),
    status: z.literal("rejected"),
    code: z.string().min(1).max(100),
  }).strict(),
]);

export type NativeProvisionEnvelope = z.infer<typeof NativeProvisionEnvelopeSchema>;
export type NativeRouteLayerRenameEnvelope = z.infer<typeof NativeRouteLayerRenameEnvelopeSchema>;
export type NativeRouteLayerEnvelope = z.infer<typeof NativeRouteLayerEnvelopeSchema>;
export type NativeContributionEnvelope = z.infer<typeof NativeContributionEnvelopeSchema>;
export type NativeExportFreezeEnvelope = z.infer<typeof NativeExportFreezeEnvelopeSchema>;
export type NativeRevisionCheckpointEnvelope = z.infer<typeof NativeRevisionCheckpointEnvelopeSchema>;
export type NativeProbeEnvelope = z.infer<typeof NativeProbeEnvelopeSchema>;
type NativeProvisionEvidence = z.infer<typeof ProvisionEvidenceSchema>;
export interface ProvisionEvidence extends NativeProvisionEvidence {
  backgroundBlobSha256: string;
}
export type NativeProvisionResult = z.infer<typeof NativeProvisionResultSchema>;
export type NativeRouteLayerRenameResult = z.infer<typeof NativeRouteLayerRenameResultSchema>;
export type NativeRouteLayerResult = z.infer<typeof NativeRouteLayerResultSchema>;
export type NativeContributionResult = z.infer<typeof NativeContributionResultSchema>;
export type NativeExportFreezeResult = z.infer<typeof NativeExportFreezeResultSchema>;
export type NativeRevisionCheckpointResult = z.infer<typeof NativeRevisionCheckpointResultSchema>;

export function buildNativeProbeEnvelope(): NativeProbeEnvelope {
  return NativeProbeEnvelopeSchema.parse({
    schemaVersion: 1,
    operation: "probe",
    server: {
      url: DRAWPILE_SERVER_URL,
      accountUsername: DRAWPILE_AGENT_ACCOUNT,
    },
    requiredServerCapability: REQUIRED_DRAWPILE_SERVER_CAPABILITY,
  });
}

export function buildNativeProvisionEnvelope(
  request: DrawpileDocumentProvisionAgentRequest,
  background: Pick<
    DecodedCanonicalImage,
    "width" | "height" | "pixels" | "canonicalPixelSha256"
  >,
): NativeProvisionEnvelope {
  const verified = verifyCommandIdentity(request);
  if (
    verified.request.commandTopic !== "drawpile.document.provision" ||
    background.canonicalPixelSha256 !==
      verified.request.bootstrapContract.backgroundPixelSha256 ||
    background.pixels.length !== background.width * background.height * 4
  ) {
    throw new Error("native provision input differs from the verified command");
  }
  const { backgroundReadAuthorization: _authorization, ...nativeRequest } = verified.request;
  return NativeProvisionEnvelopeSchema.parse({
    schemaVersion: 1,
    operation: "provision",
    server: {
      url: DRAWPILE_SERVER_URL,
      accountUsername: DRAWPILE_AGENT_ACCOUNT,
    },
    request: nativeRequest,
    background: {
      width: background.width,
      height: background.height,
      rgbaByteLength: background.pixels.length,
      canonicalPixelSha256: background.canonicalPixelSha256,
    },
  });
}

export function buildNativeRouteLayerEnvelope(
  request: DrawpileRouteLayerAgentRequest,
  provisionEvidence: ProvisionEvidence,
): NativeRouteLayerEnvelope {
  const verified = verifyCommandIdentity(request);
  if (verified.request.commandTopic !== "drawpile.route_layer.create") {
    throw new Error("native route input differs from the verified command");
  }
  return NativeRouteLayerEnvelopeSchema.parse({
    schemaVersion: 1,
    operation: "route-layer",
    server: {
      url: DRAWPILE_SERVER_URL,
      accountUsername: DRAWPILE_AGENT_ACCOUNT,
    },
    request: verified.request,
    provisionEvidence: {
      sessionAlias: provisionEvidence.sessionAlias,
      photoLayerId: provisionEvidence.photoLayerId,
      backgroundPixelSha256: provisionEvidence.backgroundPixelSha256,
      adminDescriptionSha256: provisionEvidence.adminDescriptionSha256,
      bootstrapContractSha256: provisionEvidence.bootstrapContractSha256,
    },
  });
}

export function buildNativeRouteLayerRenameEnvelope(
  request: DrawpileRouteLayerRenameAgentRequest,
  provisionEvidence: ProvisionEvidence,
): NativeRouteLayerRenameEnvelope {
  const verified = verifyCommandIdentity(request);
  if (verified.request.commandTopic !== "drawpile.route_layer.rename") {
    throw new Error("native route input differs from the verified command");
  }
  return NativeRouteLayerRenameEnvelopeSchema.parse({
    schemaVersion: 1,
    operation: "route-layer-rename",
    server: {
      url: DRAWPILE_SERVER_URL,
      accountUsername: DRAWPILE_AGENT_ACCOUNT,
    },
    request: verified.request,
    provisionEvidence: {
      sessionAlias: provisionEvidence.sessionAlias,
      photoLayerId: provisionEvidence.photoLayerId,
      backgroundPixelSha256: provisionEvidence.backgroundPixelSha256,
      adminDescriptionSha256: provisionEvidence.adminDescriptionSha256,
      bootstrapContractSha256: provisionEvidence.bootstrapContractSha256,
    },
  });
}

export function buildNativeContributionEnvelope(
  request: DrawpileTopoContributionAgentRequest,
  provisionEvidence: ProvisionEvidence,
  recording: Buffer,
): NativeContributionEnvelope {
  const verified = verifyCommandIdentity(request);
  if (
    verified.request.commandTopic !== "drawpile.topo_contribution.replay" ||
    recording.length !== request.recordingByteSize ||
    sha256(recording) !== request.recordingSha256
  ) {
    throw new Error("native contribution input differs from the verified command");
  }
  const { recordingReadAuthorization: _authorization, ...nativeRequest } = verified.request;
  return NativeContributionEnvelopeSchema.parse({
    schemaVersion: 1,
    operation: "contribution-replay",
    server: {
      url: DRAWPILE_SERVER_URL,
      accountUsername: DRAWPILE_AGENT_ACCOUNT,
    },
    request: nativeRequest,
    provisionEvidence: {
      sessionAlias: provisionEvidence.sessionAlias,
      photoLayerId: provisionEvidence.photoLayerId,
      backgroundPixelSha256: provisionEvidence.backgroundPixelSha256,
      adminDescriptionSha256: provisionEvidence.adminDescriptionSha256,
      bootstrapContractSha256: provisionEvidence.bootstrapContractSha256,
    },
    recording: {
      byteLength: recording.length,
      sha256: request.recordingSha256,
    },
  });
}

export function buildNativeExportFreezeEnvelope(
  request: DrawpileExportFreezeAgentRequest,
  provisionEvidence: ProvisionEvidence,
  serverCertificate: Buffer,
): NativeExportFreezeEnvelope {
  const verified = verifyCommandIdentity(request);
  if (verified.request.commandTopic !== "drawpile.export.freeze") {
    throw new Error("native export-freeze input differs from the verified command");
  }
  const freeze = verified.request.freezeContract;
  if (
    freeze.sessionAlias !== provisionEvidence.sessionAlias ||
    freeze.photoLayerId !== provisionEvidence.photoLayerId ||
    freeze.backgroundBlobSha256 !== provisionEvidence.backgroundBlobSha256 ||
    freeze.backgroundPixelSha256 !== provisionEvidence.backgroundPixelSha256 ||
    freeze.adminDescriptionSha256 !== provisionEvidence.adminDescriptionSha256 ||
    freeze.bootstrapContractSha256 !== provisionEvidence.bootstrapContractSha256
  ) {
    throw new Error("native export-freeze policy differs from durable provisioning evidence");
  }
  let certificateSha256: string;
  try {
    certificateSha256 = createHash("sha256")
      .update(new X509Certificate(serverCertificate).raw)
      .digest("hex");
  } catch {
    throw new Error("native export-freeze certificate is invalid");
  }
  const lineMappings = freeze.lineMappings.map(({ brushPolicy: _brushPolicy, ...line }) => line);
  const lineMappingSha256 = sha256(canonicalExportLineMappings(lineMappings));
  const contributionMappings = freeze.contributionMappings.map(
    ({ replayPolicy: _replayPolicy, ...contribution }) => contribution,
  );
  const contributionMappingSha256 = sha256(
    canonicalExportContributionMappings(contributionMappings),
  );
  const exportNonce = sha256(Buffer.from(
    `TOPOMARE_DRAWPILE_EXPORT_CUT_V1\n${request.exportJobId}\n` +
      `${request.drawingDocumentId}\n${request.drawpileSessionUlid}\n`,
    "utf8",
  ));
  const nativeRequest = {
    schemaVersion: 1 as const,
    commandTopic: "drawpile.export.freeze" as const,
    exportJobId: request.exportJobId,
    drawingExportBundleId: freeze.drawingExportBundleId,
    idempotencyKey: request.idempotencyKey,
    payloadSha256: "0".repeat(64),
    drawingDocumentId: request.drawingDocumentId,
    drawpileSessionUlid: request.drawpileSessionUlid,
    sessionAlias: freeze.sessionAlias,
    exportNonce,
    lineMappings,
    lineMappingSha256,
    contributionMappings,
    contributionMappingSha256,
    expectedPolicy: {
      photoLayerId: 1 as const,
      backgroundBlobSha256: freeze.backgroundBlobSha256,
      backgroundPixelSha256: freeze.backgroundPixelSha256,
      adminDescriptionSha256: freeze.adminDescriptionSha256,
      bootstrapContractSha256: freeze.bootstrapContractSha256,
      routeBrushPolicy: freeze.routeBrushPolicy,
      annotationPolicy: freeze.annotationPolicy,
      putImagePolicy: freeze.putImagePolicy,
    },
  };
  nativeRequest.payloadSha256 = sha256(canonicalExportPayload({
    operation: "export-freeze",
    serverCertificateSha256: certificateSha256,
    ...nativeRequest,
  }));
  return NativeExportFreezeEnvelopeSchema.parse({
    schemaVersion: 1,
    operation: "export-freeze",
    server: {
      url: DRAWPILE_SERVER_URL,
      accountUsername: DRAWPILE_AGENT_ACCOUNT,
      certificateSha256,
    },
    request: nativeRequest,
    limits: {
      maximumRecordingBytes: 536_870_912,
      maximumCanvasPixels: 20_000_000,
      maximumLineMappings: 256,
      maximumContributionMappings: 4_096,
    },
  });
}

/** The export nonce a revision checkpoint seals its Drawpile cut with: deterministic per idempotency key, document and
 * session (the same derivation buildNativeRevisionCheckpointEnvelope uses). Lets the agent name which stored request
 * sealed a session's active cut when another request meets it (2026-11-22). */
export function revisionCheckpointExportNonce(request: { idempotencyKey: string; drawingDocumentId: string;
  drawpileSessionUlid: string }): string {
  const identityDigest = sha256(Buffer.from(
    `TOPOMARE_DRAWPILE_REVISION_ID_V1\n${request.idempotencyKey}\n` +
      `${request.drawingDocumentId}\n${request.drawpileSessionUlid}\n`,
    "utf8",
  ));
  const deterministicUuid = `${identityDigest.slice(0, 8)}-${identityDigest.slice(8, 12)}-` +
    `5${identityDigest.slice(13, 16)}-a${identityDigest.slice(17, 20)}-${identityDigest.slice(20, 32)}`;
  return sha256(Buffer.from(
    `TOPOMARE_DRAWPILE_EXPORT_CUT_V1\n${deterministicUuid}\n` +
      `${request.drawingDocumentId}\n${request.drawpileSessionUlid}\n`,
    "utf8",
  ));
}

export function buildNativeRevisionCheckpointEnvelope(
  requestValue: DrawingRevisionRequest,
  provisionEvidence: ProvisionEvidence,
  serverCertificate: Buffer,
  layerNames?: ReadonlyMap<string, string>,
): NativeRevisionCheckpointEnvelope {
  const request = DrawingRevisionRequestSchema.parse(requestValue);
  const identityDigest = sha256(Buffer.from(
    `TOPOMARE_DRAWPILE_REVISION_ID_V1\n${request.idempotencyKey}\n` +
      `${request.drawingDocumentId}\n${request.drawpileSessionUlid}\n`,
    "utf8",
  ));
  const deterministicUuid = `${identityDigest.slice(0, 8)}-${identityDigest.slice(8, 12)}-` +
    `5${identityDigest.slice(13, 16)}-a${identityDigest.slice(17, 20)}-${identityDigest.slice(20, 32)}`;
  const idempotencyKey = `drawpile-export:${deterministicUuid}`;
  const { backgroundBlobSha256, ...nativeProvisionEvidence } = provisionEvidence;
  const evidence = ProvisionEvidenceSchema.parse(nativeProvisionEvidence);
  const verifiedBackgroundBlobSha256 = Sha256Schema.parse(backgroundBlobSha256);
  if (layerNames && request.retainedLines.some((line) => !layerNames.has(line.problemId))) {
    throw new Error("revision layer title evidence is incomplete");
  }
  let certificateSha256: string;
  try {
    certificateSha256 = createHash("sha256")
      .update(new X509Certificate(serverCertificate).raw)
      .digest("hex");
  } catch {
    throw new Error("native revision-checkpoint certificate is invalid");
  }
  const lineMappings = request.retainedLines.map((line) => ({
    lineId: line.problemId,
    semanticLayerId: line.semanticLayerId,
    stableCode: line.stableCode,
    layerName: layerNames?.get(line.problemId) ?? line.stableCode,
    drawpileLayerId: DrawpileLayerIdSchema.parse(Number(line.drawpileLayerId)),
  }));
  const lineMappingSha256 = sha256(canonicalExportLineMappings(lineMappings));
  const contributionMappings: NativeContributionMapping[] = (request.attributedContributions??[])
    .map(({replayPolicy:_policy,...mapping})=>mapping);
  const contributionMappingSha256 = sha256(
    canonicalExportContributionMappings(contributionMappings),
  );
  const exportNonce = sha256(Buffer.from(
    `TOPOMARE_DRAWPILE_EXPORT_CUT_V1\n${deterministicUuid}\n` +
      `${request.drawingDocumentId}\n${request.drawpileSessionUlid}\n`,
    "utf8",
  ));
  const nativeRequest = {
    schemaVersion: 1 as const,
    commandTopic: "drawpile.export.freeze" as const,
    exportJobId: deterministicUuid,
    drawingExportBundleId: deterministicUuid,
    idempotencyKey,
    payloadSha256: "0".repeat(64),
    drawingDocumentId: request.drawingDocumentId,
    drawpileSessionUlid: request.drawpileSessionUlid,
    sessionAlias: evidence.sessionAlias,
    exportNonce,
    lineMappings,
    lineMappingSha256,
    contributionMappings,
    contributionMappingSha256,
    expectedPolicy: {
      photoLayerId: 1 as const,
      backgroundBlobSha256: verifiedBackgroundBlobSha256,
      backgroundPixelSha256: evidence.backgroundPixelSha256,
      adminDescriptionSha256: evidence.adminDescriptionSha256,
      bootstrapContractSha256: evidence.bootstrapContractSha256,
      routeBrushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY" as const,
      annotationPolicy: "REJECT_AT_EXPORT" as const,
      putImagePolicy: "OPERATOR_ONLY" as const,
    },
  };
  nativeRequest.payloadSha256 = sha256(canonicalExportPayload({
    operation: "revision-checkpoint",
    serverCertificateSha256: certificateSha256,
    ...nativeRequest,
  }));
  return NativeRevisionCheckpointEnvelopeSchema.parse({
    schemaVersion: 1,
    operation: "revision-checkpoint",
    server: {
      url: DRAWPILE_SERVER_URL,
      accountUsername: DRAWPILE_AGENT_ACCOUNT,
      certificateSha256,
    },
    request: nativeRequest,
    limits: {
      maximumRecordingBytes: 536_870_912,
      maximumCanvasPixels: 20_000_000,
      maximumLineMappings: 256,
      maximumContributionMappings: 4_096,
    },
  });
}

export function buildNativeRevisionReleaseEnvelope(
  request: DrawingRevisionRequest,
  provisionEvidence: ProvisionEvidence,
  checkpointNonce: string,
  serverCertificate: Buffer,
  layerNames?: ReadonlyMap<string, string>,
): unknown {
  const checkpoint = buildNativeRevisionCheckpointEnvelope(
    request,
    provisionEvidence,
    serverCertificate,
    layerNames,
  );
  if (checkpoint.request.exportNonce !== Sha256Schema.parse(checkpointNonce)) {
    throw new Error("revision release nonce differs from its deterministic checkpoint");
  }
  const release = {
    ...checkpoint,
    operation: "release-export",
    request: {
      ...checkpoint.request,
      commandTopic: "drawpile.export.release",
    },
  };
  release.request.payloadSha256 = sha256(canonicalExportPayload({
    operation: release.operation,
    serverCertificateSha256: release.server.certificateSha256,
    ...release.request,
  }));
  return release;
}

interface NativeLineMapping {
  lineId: string;
  semanticLayerId: string;
  stableCode: string;
  layerName: string;
  drawpileLayerId: number;
}

interface NativeContributionMapping {
  contributionId: string;
  lineId: string;
  actorUserId: string;
  recordingSha256: string;
  layerName: string;
  drawpileLayerId: number;
}

function canonicalExportLineMappings(lineMappings: readonly NativeLineMapping[]): Buffer {
  const chunks: Buffer[] = [Buffer.from("TOPOMARE_DRAWPILE_LINE_MAPPINGS_V1\n", "utf8")];
  for (const mapping of lineMappings) {
    const values = [
      mapping.lineId,
      mapping.semanticLayerId,
      mapping.stableCode,
      mapping.layerName,
      String(mapping.drawpileLayerId),
    ];
    for (let index = 0; index < values.length; index += 1) {
      const value = Buffer.from(values[index]!, "utf8");
      chunks.push(Buffer.from(`${value.length}:`, "ascii"), value);
      chunks.push(Buffer.from(index === values.length - 1 ? "\n" : "|", "ascii"));
    }
  }
  return Buffer.concat(chunks);
}

function canonicalExportContributionMappings(
  mappings: readonly NativeContributionMapping[],
): Buffer {
  const chunks: Buffer[] = [
    Buffer.from("TOPOMARE_DRAWPILE_CONTRIBUTION_MAPPINGS_V1\n", "utf8"),
  ];
  for (const mapping of mappings) {
    const values = [
      mapping.contributionId,
      mapping.lineId,
      mapping.actorUserId,
      mapping.recordingSha256,
      mapping.layerName,
      String(mapping.drawpileLayerId),
    ];
    for (let index = 0; index < values.length; index += 1) {
      const value = Buffer.from(values[index]!, "utf8");
      chunks.push(Buffer.from(`${value.length}:`, "ascii"), value);
      chunks.push(Buffer.from(index === values.length - 1 ? "\n" : "|", "ascii"));
    }
  }
  return Buffer.concat(chunks);
}

export function canonicalExportPayload(input: {
  operation: string;
  commandTopic: string;
  serverCertificateSha256: string;
  exportJobId: string;
  drawingExportBundleId: string;
  idempotencyKey: string;
  drawingDocumentId: string;
  drawpileSessionUlid: string;
  sessionAlias: string;
  exportNonce: string;
  lineMappingSha256: string;
  lineMappings: readonly NativeLineMapping[];
  contributionMappingSha256: string;
  contributionMappings: readonly NativeContributionMapping[];
  expectedPolicy: {
    photoLayerId: number;
    backgroundBlobSha256: string;
    backgroundPixelSha256: string;
    adminDescriptionSha256: string;
    bootstrapContractSha256: string;
  };
}): Buffer {
  const chunks: Buffer[] = [
    Buffer.from("TOPOMARE_DRAWPILE_EXPORT_NATIVE_PAYLOAD_V1\n", "utf8"),
  ];
  const append = (value: string | Buffer): void => {
    const bytes = typeof value === "string" ? Buffer.from(value, "utf8") : value;
    chunks.push(Buffer.from(`${bytes.length}:`, "ascii"), bytes, Buffer.from("\n", "ascii"));
  };
  for (const value of [
    input.operation,
    input.commandTopic,
    DRAWPILE_SERVER_URL,
    DRAWPILE_AGENT_ACCOUNT,
    input.serverCertificateSha256,
    "536870912",
    "20000000",
    "256",
    "4096",
    input.exportJobId,
    input.drawingExportBundleId,
    input.idempotencyKey,
    input.drawingDocumentId,
    input.drawpileSessionUlid,
    input.sessionAlias,
    input.exportNonce,
    input.lineMappingSha256,
    input.contributionMappingSha256,
    String(input.expectedPolicy.photoLayerId),
    input.expectedPolicy.backgroundBlobSha256,
    input.expectedPolicy.backgroundPixelSha256,
    input.expectedPolicy.adminDescriptionSha256,
    input.expectedPolicy.bootstrapContractSha256,
    "AUTHENTICATED_ROUTE_BRUSH_ONLY",
    "REJECT_AT_EXPORT",
    "OPERATOR_ONLY",
  ]) append(value);
  append(canonicalExportLineMappings(input.lineMappings));
  append(canonicalExportContributionMappings(input.contributionMappings));
  return Buffer.concat(chunks);
}

function sha256(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
