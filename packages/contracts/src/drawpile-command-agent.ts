import { z } from "zod";
import { IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";

export const DrawpileSessionUlidSchema = z
  .string()
  .regex(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u);

export const DrawpileLayerIdSchema = z.number().int().min(1).max(8_388_607);

export const DrawpileSessionAliasSchema = z
  .string()
  .regex(/^topo-[0-9a-f]{19}$/u);

export const DrawpileCommandIdempotencyKeySchema = z
  .string()
  .min(1)
  .max(255)
  .regex(
    /^drawpile-(?:provision|layer|rename|contribution|export|retire):[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  );

export const DrawpileStableCodeSchema = z.string().min(4).max(24).regex(/^R[0-9]{3,}$/u);
export const DrawpileRouteLabelSchema = z.string().trim().min(1).max(120);
export const DrawpileLayerNameSchema = z.string().min(1).max(160);

export function drawpileRouteLayerName(stableCodeValue: string, labelValue: string): string {
  const stableCode = DrawpileStableCodeSchema.parse(stableCodeValue);
  const label = DrawpileRouteLabelSchema.parse(labelValue);
  const normalized = label
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!normalized || normalized === stableCode) return stableCode;

  let result = `${stableCode} `;
  for (const codePoint of normalized) {
    if (`${result}${codePoint}`.length > 160) break;
    result += codePoint;
  }
  return DrawpileLayerNameSchema.parse(result.trimEnd());
}

export function drawpileContributionLayerName(
  stableCodeValue: string,
  actorUserIdValue: string,
  contributionIdValue: string,
): string {
  const stableCode = DrawpileStableCodeSchema.parse(stableCodeValue);
  const actorUserId = UuidSchema.parse(actorUserIdValue);
  const contributionId = UuidSchema.parse(contributionIdValue);
  return DrawpileLayerNameSchema.parse(
    `${stableCode} contribution ${actorUserId} ${contributionId.slice(0, 8)}`,
  );
}

const HttpsReadUrlSchema = z.string().url().max(4_096).superRefine((value, context) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "protected-media read URL is invalid",
    });
    return;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "protected-media read URL must be credential-free HTTPS without a fragment",
    });
  }
});

export const DrawpileBootstrapContractSchema = z
  .object({
    schemaVersion: z.literal(2),
    drawingDocumentId: UuidSchema,
    photoId: UuidSchema,
    backgroundBlobId: UuidSchema,
    backgroundBlobSha256: Sha256Schema,
    backgroundPixelSha256: Sha256Schema,
    sessionAlias: DrawpileSessionAliasSchema,
    adminDescription: z.string().min(1).max(2_000),
    adminDescriptionSha256: Sha256Schema,
    resetThreshold: z.literal(0),
    photoLayer: z
      .object({
        role: z.literal("PHOTO"),
        position: z.literal("BOTTOM"),
        writePolicy: z.literal("OPERATOR_ONLY"),
        locked: z.literal(true),
      })
      .strict(),
    routeLayerPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
    annotationPolicy: z.literal("REJECT_AT_EXPORT"),
    putImagePolicy: z.literal("OPERATOR_ONLY"),
  })
  .strict();

export const DrawpileDocumentProvisionOutboxPayloadSchema = z
  .object({
    drawingDocumentId: UuidSchema,
    photoId: UuidSchema,
    backgroundBlobId: UuidSchema,
    backgroundBlobSha256: Sha256Schema,
    backgroundPixelSha256: Sha256Schema,
    idempotencyKey: DrawpileCommandIdempotencyKeySchema,
    bootstrapContract: DrawpileBootstrapContractSchema,
    bootstrapContractSha256: Sha256Schema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.idempotencyKey !== `drawpile-provision:${value.drawingDocumentId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idempotencyKey"],
        message: "provisioning idempotency key must be derived from the document ID",
      });
    }
  });

export const DrawpileRouteLayerOutboxPayloadSchema = z
  .object({
    drawingDocumentId: UuidSchema,
    lineId: UuidSchema,
    stableCode: DrawpileStableCodeSchema,
    semanticLayerId: UuidSchema,
    label: DrawpileRouteLabelSchema,
    layerName: DrawpileLayerNameSchema,
    brushPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
    idempotencyKey: DrawpileCommandIdempotencyKeySchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.idempotencyKey !== `drawpile-layer:${value.lineId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idempotencyKey"],
        message: "route-layer idempotency key must be derived from the line ID",
      });
    }
    if (value.layerName !== drawpileRouteLayerName(value.stableCode, value.label)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["layerName"],
        message: "route-layer name must be the canonical durable name",
      });
    }
  });

export const DrawpileRouteLayerRenameOutboxPayloadSchema = z.object({
  drawingDocumentId: UuidSchema,
  lineId: UuidSchema,
  renameId: UuidSchema,
  semanticLayerId: UuidSchema,
  stableCode: DrawpileStableCodeSchema,
  label: DrawpileRouteLabelSchema,
  newLabel: DrawpileRouteLabelSchema,
  layerName: DrawpileLayerNameSchema,
  newLayerName: DrawpileLayerNameSchema,
  idempotencyKey: DrawpileCommandIdempotencyKeySchema,
}).strict().superRefine((value, context) => {
  if (value.idempotencyKey !== `drawpile-rename:${value.renameId}` ||
      value.layerName !== drawpileRouteLayerName(value.stableCode, value.label) ||
      value.newLayerName !== drawpileRouteLayerName(value.stableCode, value.newLabel)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "rename identity or canonical titles differ" });
  }
});

export const DrawpileTopoContributionOutboxPayloadSchema = z
  .object({
    drawingDocumentId: UuidSchema,
    lineId: UuidSchema,
    contributionId: UuidSchema,
    idempotencyKey: DrawpileCommandIdempotencyKeySchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.idempotencyKey !== `drawpile-contribution:${value.contributionId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idempotencyKey"],
        message: "contribution idempotency key must be derived from the contribution ID",
      });
    }
  });

// A retired photo's live Drawpile session is closed through the server's own
// web-admin API. Its drawing document, lines, contributions and revisions
// remain in Rockdev; only the native session (and the files the server keeps
// for it) goes. One retirement per drawing document.
export const DrawpileDocumentRetireOutboxPayloadSchema = z
  .object({
    drawingDocumentId: UuidSchema,
    drawpileSessionUlid: DrawpileSessionUlidSchema,
    idempotencyKey: DrawpileCommandIdempotencyKeySchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.idempotencyKey !== `drawpile-retire:${value.drawingDocumentId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idempotencyKey"],
        message: "retirement idempotency key must be derived from the document ID",
      });
    }
  });
export type DrawpileDocumentRetireOutboxPayload = z.infer<
  typeof DrawpileDocumentRetireOutboxPayloadSchema
>;

export const DrawpileSessionRetirementDeferralSchema = z.enum([
  "editor_connected",
  "export_frozen",
  "revision_checkpoint_unreleased",
  "server_archive_mode",
  "session_still_listed",
]);
export type DrawpileSessionRetirementDeferral = z.infer<
  typeof DrawpileSessionRetirementDeferralSchema
>;

const CommandEnvelopeSchema = z.object({
  schemaVersion: z.literal(1),
  idempotencyKey: DrawpileCommandIdempotencyKeySchema,
  payloadSha256: Sha256Schema,
});

export const DrawpileDocumentProvisionAgentRequestSchema = CommandEnvelopeSchema.extend({
  commandTopic: z.literal("drawpile.document.provision"),
  drawingDocumentId: UuidSchema,
  bootstrapContract: DrawpileBootstrapContractSchema,
  bootstrapContractSha256: Sha256Schema,
  backgroundReadAuthorization: z
    .object({
      photoId: UuidSchema,
      objectKey: z.string().min(1).max(1_000),
      sha256: Sha256Schema,
      url: HttpsReadUrlSchema,
      expiresAt: IsoDateTimeSchema,
    })
    .strict(),
})
  .strict()
  .superRefine((value, context) => {
    if (value.idempotencyKey !== `drawpile-provision:${value.drawingDocumentId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idempotencyKey"],
        message: "provisioning idempotency key must be derived from the document ID",
      });
    }
  });
export type DrawpileDocumentProvisionAgentRequest = z.infer<
  typeof DrawpileDocumentProvisionAgentRequestSchema
>;

export const DrawpileRouteLayerAgentRequestSchema = CommandEnvelopeSchema.extend({
  commandTopic: z.literal("drawpile.route_layer.create"),
  drawingDocumentId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  lineId: UuidSchema,
  semanticLayerId: UuidSchema,
  stableCode: DrawpileStableCodeSchema,
  label: DrawpileRouteLabelSchema,
  layerName: DrawpileLayerNameSchema,
  brushPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
})
  .strict()
  .superRefine((value, context) => {
    if (value.idempotencyKey !== `drawpile-layer:${value.lineId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idempotencyKey"],
        message: "route-layer idempotency key must be derived from the line ID",
      });
    }
    if (value.layerName !== drawpileRouteLayerName(value.stableCode, value.label)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["layerName"],
        message: "route-layer name must be derived from the original label",
      });
    }
  });
export type DrawpileRouteLayerAgentRequest = z.infer<
  typeof DrawpileRouteLayerAgentRequestSchema
>;

export const DrawpileRouteLayerRenameAgentRequestSchema = CommandEnvelopeSchema.extend({
  commandTopic: z.literal("drawpile.route_layer.rename"),
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  drawpileLayerId: DrawpileLayerIdSchema,
  drawingDocumentId: UuidSchema,
  lineId: UuidSchema,
  renameId: UuidSchema,
  semanticLayerId: UuidSchema,
  stableCode: DrawpileStableCodeSchema,
  label: DrawpileRouteLabelSchema,
  newLabel: DrawpileRouteLabelSchema,
  layerName: DrawpileLayerNameSchema,
  newLayerName: DrawpileLayerNameSchema,
  idempotencyKey: DrawpileCommandIdempotencyKeySchema,
}).strict().superRefine((value, context) => {
  if (value.idempotencyKey !== `drawpile-rename:${value.renameId}` ||
      value.layerName !== drawpileRouteLayerName(value.stableCode, value.label) ||
      value.newLayerName !== drawpileRouteLayerName(value.stableCode, value.newLabel)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "rename identity or canonical titles differ" });
  }
});
export type DrawpileRouteLayerRenameAgentRequest = z.infer<typeof DrawpileRouteLayerRenameAgentRequestSchema>;

export const DrawpileTopoContributionAgentRequestSchema = CommandEnvelopeSchema.extend({
  commandTopic: z.literal("drawpile.topo_contribution.replay"),
  contributionId: UuidSchema,
  drawingDocumentId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  lineId: UuidSchema,
  semanticLayerId: UuidSchema,
  stableCode: DrawpileStableCodeSchema,
  actorUserId: UuidSchema,
  baseResetStartId: z.number().int().min(0).max(4_294_967_295),
  baseHistoryPosition: z.number().int().min(0).max(4_294_967_295),
  backgroundPixelSha256: Sha256Schema,
  recordingSha256: Sha256Schema,
  recordingByteSize: z.number().int().min(1).max(33_554_432),
  layerName: DrawpileLayerNameSchema,
  replayPolicy: z.enum(["ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1", "SOURCE_IMPORT_ROUTE_LAYER_V1", "SOURCE_IMPORT_EMPTY_ROUTE_LAYER_V1"]),
  targetRouteLayerId: DrawpileLayerIdSchema.optional(),
  recordingReadAuthorization: z
    .object({
      contributionId: UuidSchema,
      sha256: Sha256Schema,
      byteSize: z.number().int().min(1).max(33_554_432),
      url: HttpsReadUrlSchema,
      expiresAt: IsoDateTimeSchema,
    })
    .strict(),
})
  .strict()
  .superRefine((value, context) => {
    if (
      value.idempotencyKey !== `drawpile-contribution:${value.contributionId}` ||
      (value.replayPolicy !== "ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1") !== (value.targetRouteLayerId !== undefined) ||
      value.layerName !== drawpileContributionLayerName(
        value.stableCode,
        value.actorUserId,
        value.contributionId,
      ) ||
      value.recordingReadAuthorization.contributionId !== value.contributionId ||
      value.recordingReadAuthorization.sha256 !== value.recordingSha256 ||
      value.recordingReadAuthorization.byteSize !== value.recordingByteSize
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: "contribution command identity or recording authorization differs",
      });
    }
  });
export type DrawpileTopoContributionAgentRequest = z.infer<
  typeof DrawpileTopoContributionAgentRequestSchema
>;

export const DrawpileExportFreezeOutboxPayloadSchema = z
  .object({
    drawingDocumentId: UuidSchema,
    exportJobId: UuidSchema,
    drawpileSessionUlid: DrawpileSessionUlidSchema,
    idempotencyKey: DrawpileCommandIdempotencyKeySchema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.idempotencyKey !== `drawpile-export:${value.exportJobId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idempotencyKey"],
        message: "export-freeze idempotency key must be derived from the export job ID",
      });
    }
  });
export type DrawpileExportFreezeOutboxPayload = z.infer<
  typeof DrawpileExportFreezeOutboxPayloadSchema
>;

export const DrawpileExportFrozenLineSchema = z
  .object({
    lineId: UuidSchema,
    semanticLayerId: UuidSchema,
    stableCode: DrawpileStableCodeSchema,
    layerName: DrawpileLayerNameSchema,
    drawpileLayerId: DrawpileLayerIdSchema,
    brushPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
  })
  .strict();

export const DrawpileExportFrozenContributionSchema = z
  .object({
    contributionId: UuidSchema,
    lineId: UuidSchema,
    actorUserId: UuidSchema,
    recordingSha256: Sha256Schema,
    layerName: DrawpileLayerNameSchema,
    drawpileLayerId: DrawpileLayerIdSchema,
    replayPolicy: z.literal("ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1"),
  })
  .strict();

export const DrawpileExportFreezeContractSchema = z
  .object({
    drawingExportBundleId: UuidSchema,
    sessionAlias: DrawpileSessionAliasSchema,
    photoLayerId: DrawpileLayerIdSchema,
    backgroundBlobSha256: Sha256Schema,
    backgroundPixelSha256: Sha256Schema,
    adminDescriptionSha256: Sha256Schema,
    bootstrapContractSha256: Sha256Schema,
    lineMappings: z.array(DrawpileExportFrozenLineSchema).min(1).max(256),
    contributionMappings: z.array(DrawpileExportFrozenContributionSchema).max(4_096),
    routeBrushPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
    annotationPolicy: z.literal("REJECT_AT_EXPORT"),
    putImagePolicy: z.literal("OPERATOR_ONLY"),
  })
  .strict()
  .superRefine((value, context) => {
    const unique = (items: readonly unknown[]): boolean => new Set(items).size === items.length;
    if (
      value.photoLayerId !== 1 ||
      !unique(value.lineMappings.map((line) => line.lineId)) ||
      !unique(value.lineMappings.map((line) => line.semanticLayerId)) ||
      !unique(value.lineMappings.map((line) => line.stableCode)) ||
      !unique(value.lineMappings.map((line) => line.drawpileLayerId)) ||
      value.lineMappings.some((line) => line.drawpileLayerId === value.photoLayerId) ||
      !unique(value.contributionMappings.map((item) => item.contributionId)) ||
      !unique(value.contributionMappings.map((item) => item.drawpileLayerId)) ||
      value.contributionMappings.some((item) =>
        item.drawpileLayerId === value.photoLayerId ||
        value.lineMappings.some((line) => line.drawpileLayerId === item.drawpileLayerId) ||
        !value.lineMappings.some((line) => line.lineId === item.lineId))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["lineMappings"],
        message: "frozen export policy contains conflicting layer identities",
      });
    }
    for (let index = 0; index < value.lineMappings.length; index += 1) {
      const line = value.lineMappings[index]!;
      if (
        line.layerName.split(" ", 1)[0] !== line.stableCode ||
        (index > 0 && line.drawpileLayerId <= value.lineMappings[index - 1]!.drawpileLayerId)
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["lineMappings", index],
          message: "frozen export layers must use canonical names and ascending layer IDs",
        });
      }
    }
    for (let index = 1; index < value.contributionMappings.length; index += 1) {
      if (
        value.contributionMappings[index]!.drawpileLayerId <=
        value.contributionMappings[index - 1]!.drawpileLayerId
      ) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["contributionMappings", index],
          message: "frozen contribution layers must use ascending layer IDs",
        });
      }
    }
  });
export type DrawpileExportFreezeContract = z.infer<
  typeof DrawpileExportFreezeContractSchema
>;

export const DrawpileExportFreezeAgentRequestSchema = CommandEnvelopeSchema.extend({
  commandTopic: z.literal("drawpile.export.freeze"),
  drawingDocumentId: UuidSchema,
  exportJobId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  freezeContract: DrawpileExportFreezeContractSchema,
})
  .strict()
  .superRefine((value, context) => {
    if (value.idempotencyKey !== `drawpile-export:${value.exportJobId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idempotencyKey"],
        message: "export-freeze idempotency key must be derived from the export job ID",
      });
    }
  });
export type DrawpileExportFreezeAgentRequest = z.infer<
  typeof DrawpileExportFreezeAgentRequestSchema
>;

export const DrawpileDocumentRetireAgentRequestSchema = CommandEnvelopeSchema.extend({
  commandTopic: z.literal("drawpile.document.retire"),
  drawingDocumentId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
})
  .strict()
  .superRefine((value, context) => {
    if (value.idempotencyKey !== `drawpile-retire:${value.drawingDocumentId}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["idempotencyKey"],
        message: "retirement idempotency key must be derived from the document ID",
      });
    }
  });
export type DrawpileDocumentRetireAgentRequest = z.infer<
  typeof DrawpileDocumentRetireAgentRequestSchema
>;

const CommandSuccessEnvelopeSchema = CommandEnvelopeSchema.extend({
  status: z.literal("succeeded"),
});

export const DrawpileDocumentProvisionAgentResponseSchema =
  CommandSuccessEnvelopeSchema.extend({
    commandTopic: z.literal("drawpile.document.provision"),
    drawingDocumentId: UuidSchema,
    sessionAlias: DrawpileSessionAliasSchema,
    drawpileSessionUlid: DrawpileSessionUlidSchema,
    photoLayerId: DrawpileLayerIdSchema,
    bootstrapContractSha256: Sha256Schema,
    backgroundBlobSha256: Sha256Schema,
    backgroundPixelSha256: Sha256Schema,
    adminDescriptionSha256: Sha256Schema,
    resetThreshold: z.literal(0),
    verification: z
      .object({
        serverRelease: z.literal("2.3.0"),
        protocolVersion: z.literal("25.1"),
        sessionHosted: z.literal(true),
        photoLayerName: z.literal("PHOTO"),
        photoLayerBottom: z.literal(true),
        photoLayerLocked: z.literal(true),
        photoLayerWritePolicy: z.literal("OPERATOR_ONLY"),
        routeLayerPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
        automaticHistoryReset: z.literal(false),
      })
      .strict(),
  }).strict();
export type DrawpileDocumentProvisionAgentResponse = z.infer<
  typeof DrawpileDocumentProvisionAgentResponseSchema
>;

export const DrawpileRouteLayerAgentResponseSchema = CommandSuccessEnvelopeSchema.extend({
  commandTopic: z.literal("drawpile.route_layer.create"),
  drawingDocumentId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  lineId: UuidSchema,
  semanticLayerId: UuidSchema,
  stableCode: DrawpileStableCodeSchema,
  layerName: DrawpileLayerNameSchema,
  drawpileLayerId: DrawpileLayerIdSchema,
  verification: z
    .object({
      serverRelease: z.literal("2.3.0"),
      protocolVersion: z.literal("25.1"),
      layerIdUnique: z.literal(true),
      photoLayerUnchanged: z.literal(true),
      brushPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
      structuralWritesOperatorOnly: z.literal(true),
      automaticHistoryReset: z.literal(false),
    })
    .strict(),
}).strict();
export type DrawpileRouteLayerAgentResponse = z.infer<
  typeof DrawpileRouteLayerAgentResponseSchema
>;

export const DrawpileRouteLayerRenameAgentResponseSchema = CommandSuccessEnvelopeSchema.extend({
  commandTopic: z.literal("drawpile.route_layer.rename"),
  drawingDocumentId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  lineId: UuidSchema,
  renameId: UuidSchema,
  semanticLayerId: UuidSchema,
  stableCode: DrawpileStableCodeSchema,
  layerName: DrawpileLayerNameSchema,
  newLayerName: DrawpileLayerNameSchema,
  drawpileLayerId: DrawpileLayerIdSchema,
  verification: z.object({
    serverRelease: z.literal("2.3.0"),
    protocolVersion: z.literal("25.1"),
    layerIdentityUnchanged: z.literal(true),
    artworkUnchanged: z.literal(true),
    accessPolicyUnchanged: z.literal(true),
    durableSynchronized: z.literal(true),
  }).strict(),
}).strict();
export type DrawpileRouteLayerRenameAgentResponse = z.infer<typeof DrawpileRouteLayerRenameAgentResponseSchema>;

export const DrawpileTopoContributionAgentResponseSchema =
  CommandSuccessEnvelopeSchema.extend({
    commandTopic: z.literal("drawpile.topo_contribution.replay"),
    contributionId: UuidSchema,
    drawingDocumentId: UuidSchema,
    drawpileSessionUlid: DrawpileSessionUlidSchema,
    lineId: UuidSchema,
    actorUserId: UuidSchema,
    recordingSha256: Sha256Schema,
    layerName: DrawpileLayerNameSchema,
    drawpileLayerId: DrawpileLayerIdSchema,
    replayedMessageCount: z.number().int().min(1).max(5_000_000),
    verification: z
      .object({
        serverRelease: z.literal("2.3.0"),
        protocolVersion: z.literal("25.1"),
        recordingDigestVerified: z.literal(true),
        baseSessionAndResetMatched: z.literal(true),
        laterLiveHistoryAccepted: z.literal(true),
        brushMessagesOnly: z.literal(true),
        contributionLayerImmutable: z.literal(true),
        durableSynchronized: z.literal(true),
      })
      .strict(),
  }).strict();
export type DrawpileTopoContributionAgentResponse = z.infer<
  typeof DrawpileTopoContributionAgentResponseSchema
>;

export const DrawpileExportFreezeAgentResponseSchema = CommandSuccessEnvelopeSchema.extend({
  commandTopic: z.literal("drawpile.export.freeze"),
  drawingDocumentId: UuidSchema,
  exportJobId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  exportNonce: Sha256Schema,
  recordingFileName: z.string().regex(/^\.topomare-export-[0-7][0-9a-hjkmnp-tv-z]{25}-[a-f0-9]{64}\.dprec$/u),
  recordingByteSize: z.number().int().min(1).max(536_870_912),
  recordingSha256: Sha256Schema,
  policyBindingSha256: Sha256Schema,
  resetStartId: z.number().int().min(1).max(4_294_967_295),
  firstHistoryPosition: z.number().int().min(0).max(4_294_967_295),
  historyPosition: z.number().int().min(0).max(4_294_967_295),
  sealedAt: IsoDateTimeSchema,
  verification: z
    .object({
      serverRelease: z.literal("2.3.0"),
      protocolVersion: z.literal("25.1"),
      durableSynchronized: z.literal(true),
      editingFrozen: z.literal(true),
      automaticHistoryReset: z.literal(false),
    })
    .strict(),
})
  .strict()
  .superRefine((value, context) => {
    if (
      value.recordingFileName !==
        `.topomare-export-${value.drawpileSessionUlid}-${value.exportNonce}.dprec` ||
      value.historyPosition < value.firstHistoryPosition
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["recordingFileName"],
        message: "sealed recording identity does not match its export cut",
      });
    }
  });
export type DrawpileExportFreezeAgentResponse = z.infer<
  typeof DrawpileExportFreezeAgentResponseSchema
>;

export const DrawpileDocumentRetireAgentResponseSchema = CommandSuccessEnvelopeSchema.extend({
  commandTopic: z.literal("drawpile.document.retire"),
  drawingDocumentId: UuidSchema,
  drawpileSessionUlid: DrawpileSessionUlidSchema,
  sessionAlias: DrawpileSessionAliasSchema,
  // false when the server no longer listed the session (already terminated).
  sessionPresent: z.boolean(),
  verification: z
    .object({
      serverRelease: z.literal("2.3.0"),
      protocolVersion: z.literal("25.1"),
      // DELETE /api/sessions/{id}/ terminates the session; with archive mode
      // off the server removes its recording, journal and thumbnail itself.
      terminationMethod: z.literal("WEB_ADMIN_DELETE_SESSION"),
      serverArchiveMode: z.literal(false),
      editorsConnected: z.literal(false),
      sessionAbsentAfterRetire: z.literal(true),
    })
    .strict(),
}).strict();
export type DrawpileDocumentRetireAgentResponse = z.infer<
  typeof DrawpileDocumentRetireAgentResponseSchema
>;

export const DrawpileCommandAgentRejectionCodeSchema = z.enum([
  "background_unavailable",
  "background_digest_mismatch",
  "session_alias_conflict",
  "session_contract_mismatch",
  "layer_identity_conflict",
  "document_unavailable",
  "durable_sync_unavailable",
  "history_cut_conflict",
  "session_reset_conflict",
  "recording_digest_mismatch",
  "recording_contract_mismatch",
  "contribution_identity_conflict",
]);
export type DrawpileCommandAgentRejectionCode = z.infer<
  typeof DrawpileCommandAgentRejectionCodeSchema
>;

export const DrawpileCommandAgentRejectionSchema = z.discriminatedUnion("commandTopic", [
  CommandEnvelopeSchema.extend({
    status: z.literal("rejected"),
    commandTopic: z.literal("drawpile.route_layer.rename"),
    code: z.enum(["layer_identity_conflict", "session_contract_mismatch", "document_unavailable", "durable_sync_unavailable"]),
  }).strict(),
  CommandEnvelopeSchema.extend({
    status: z.literal("rejected"),
    commandTopic: z.literal("drawpile.document.provision"),
    code: z.enum([
      "background_unavailable",
      "background_digest_mismatch",
      "session_alias_conflict",
      "session_contract_mismatch",
      "document_unavailable",
    ]),
  }).strict(),
  CommandEnvelopeSchema.extend({
    status: z.literal("rejected"),
    commandTopic: z.literal("drawpile.topo_contribution.replay"),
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
  CommandEnvelopeSchema.extend({
    status: z.literal("rejected"),
    commandTopic: z.literal("drawpile.route_layer.create"),
    code: z.enum([
      "layer_identity_conflict",
      "session_contract_mismatch",
      "document_unavailable",
    ]),
  }).strict(),
  CommandEnvelopeSchema.extend({
    status: z.literal("rejected"),
    commandTopic: z.literal("drawpile.document.retire"),
    code: z.enum(["document_unavailable", "session_contract_mismatch"]),
  }).strict(),
  CommandEnvelopeSchema.extend({
    status: z.literal("rejected"),
    commandTopic: z.literal("drawpile.export.freeze"),
    code: z.enum([
      "session_contract_mismatch",
      "document_unavailable",
      "durable_sync_unavailable",
      "history_cut_conflict",
    ]),
  }).strict(),
]);

export const DrawpileCommandAgentContractSchema = z
  .object({
    schemaVersion: z.literal(1),
    service: z.literal("topomare-drawpile-command-agent"),
    drawpileRelease: z.literal("2.3.0"),
    protocolVersion: z.literal("25.1"),
    commands: z.tuple([
      z.literal("drawpile.document.provision"),
      z.literal("drawpile.route_layer.create"),
      z.literal("drawpile.route_layer.rename"),
      z.literal("drawpile.topo_contribution.replay"),
      z.literal("drawpile.export.freeze"),
      z.literal("drawpile.document.retire"),
    ]),
    commandMethod: z.literal("PUT"),
    commandPathTemplate: z.literal("/v1/commands/{idempotencyKey}"),
    idempotencyMode: z.literal("immutable-key-and-payload-sha256"),
    authorizationPersistence: z.literal("ephemeral-not-command-identity"),
    maximumBackgroundReadAuthorizationSeconds: z.literal(300),
    maximumRecordingReadAuthorizationSeconds: z.literal(120),
    authenticationMode: z.literal("bearer-service-token"),
    sessionCreationMode: z.literal("native-protocol-companion"),
    automaticHistoryReset: z.literal(false),
    photoLayerWritePolicy: z.literal("OPERATOR_ONLY"),
    routeLayerPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
    contributionLayerPolicy: z.literal("ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1"),
  })
  .strict();
