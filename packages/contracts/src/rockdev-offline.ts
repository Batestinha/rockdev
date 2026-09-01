import { z } from "zod";
import {
  GeoJsonPointSchema,
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";
import {
  ProjectRelativeAttachmentPathSchema,
  RockdevProtectedPhotoMimeTypeSchema,
  RockdevSiteStateSchema,
} from "./rockdev.js";
import { RockdevMapCatalogV1Schema, RockdevMapCatalogV2Schema } from "./rockdev-map.js";

export const ROCKDEV_OFFLINE_CONTRACT = "topomare.rockdev.offline.v1" as const;
export const ROCKDEV_OFFLINE_V2_CONTRACT = "topomare.rockdev.offline.v2" as const;
export const ROCKDEV_OFFLINE_V3_CONTRACT = "topomare.rockdev.offline.v3" as const;
export const PLATFORM_MERGIN_CREDENTIAL_LEASE_CONTRACT =
  "topomare.platform.mergin-credential-lease.v1" as const;
export const PLATFORM_MERGIN_CREDENTIAL_LEASE_ENDPOINT =
  "/internal/v1/rockdev/mergin-credential-leases" as const;

export const RockdevOfflineSyncStageSchema = z.enum([
  "LOCAL",
  "QUEUED",
  "PUBLISHING",
  "MERGIN_COMMITTED",
  "INTAKING",
  "APPLIED",
  "QUARANTINED",
  "FAILED",
]);
export type RockdevOfflineSyncStage = z.infer<typeof RockdevOfflineSyncStageSchema>;

export const RockdevOfflineObjectKindSchema = z.enum([
  "PHOTO",
  "DRAWPILE_RECORDING",
]);
export type RockdevOfflineObjectKind = z.infer<typeof RockdevOfflineObjectKindSchema>;

export const RockdevOfflineObjectManifestV1Schema = z
  .object({
    objectId: UuidSchema,
    kind: RockdevOfflineObjectKindSchema,
    relativePath: ProjectRelativeAttachmentPathSchema,
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(33_554_432),
    mimeType: z.string().trim().min(1).max(255),
  })
  .strict()
  .superRefine((object, context) => {
    if (object.kind === "PHOTO") {
      const result = RockdevProtectedPhotoMimeTypeSchema.safeParse(object.mimeType);
      if (!result.success) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["mimeType"],
          message: "offline photos must use a supported protected-photo MIME type",
        });
      }
    } else if (object.mimeType !== "application/x-drawpile-recording") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["mimeType"],
        message: "Drawpile recordings require application/x-drawpile-recording",
      });
    }
  });
export type RockdevOfflineObjectManifestV1 = z.infer<
  typeof RockdevOfflineObjectManifestV1Schema
>;

const OfflineSiteCreateSchema = z
  .object({
    kind: z.literal("SITE_CREATE"),
    operationId: UuidSchema,
    featureId: UuidSchema,
    areaFeatureId: UuidSchema.optional(),
    name: z.string().trim().min(1).max(240),
    location: GeoJsonPointSchema,
    observedAt: IsoDateTimeSchema,
  })
  .strict();

const OfflineSiteTransitionSchema = z
  .object({
    kind: z.literal("SITE_TRANSITION"),
    operationId: UuidSchema,
    siteId: UuidSchema,
    sourceFeatureId: UuidSchema,
    expectedStateVersion: z.number().int().positive().safe(),
    state: RockdevSiteStateSchema,
    potential: z.number().int().min(1).max(3).optional(),
    reason: z.string().trim().min(1).max(2_000),
    observedAt: IsoDateTimeSchema,
  })
  .strict();

const OfflineBoulderCreateSchema = z
  .object({
    kind: z.literal("BOULDER_CREATE"),
    operationId: UuidSchema,
    featureId: UuidSchema,
    siteId: UuidSchema,
    siteFeatureId: UuidSchema,
    name: z.string().trim().min(1).max(240),
    notes: z.string().trim().max(10_000).optional(),
    observedAt: IsoDateTimeSchema,
  })
  .strict();

const OfflinePhotoSubmissionSchema = z
  .object({
    kind: z.literal("PHOTO_SUBMISSION"),
    operationId: UuidSchema,
    featureId: UuidSchema,
    siteId: UuidSchema,
    boulderFeatureId: UuidSchema,
    objectId: UuidSchema,
    capturedAt: IsoDateTimeSchema,
    width: z.number().int().positive().max(2_147_483_647),
    height: z.number().int().positive().max(2_147_483_647),
  })
  .strict();

const OfflineTopoContributionSchema = z
  .object({
    kind: z.literal("TOPO_CONTRIBUTION"),
    operationId: UuidSchema,
    contributionId: UuidSchema,
    siteId: UuidSchema,
    drawingDocumentId: UuidSchema,
    lineId: UuidSchema,
    recordingObjectId: UuidSchema,
    baseSessionUlid: z.string().regex(/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u),
    baseResetStartId: z.number().int().min(0).max(4_294_967_295),
    baseHistoryPosition: z.number().int().min(0).max(4_294_967_295),
    backgroundPixelSha256: Sha256Schema,
    recordedAt: IsoDateTimeSchema,
  })
  .strict();

export const RockdevOfflineOperationV1Schema = z.discriminatedUnion("kind", [
  OfflineSiteCreateSchema,
  OfflineSiteTransitionSchema,
  OfflineBoulderCreateSchema,
  OfflinePhotoSubmissionSchema,
  OfflineTopoContributionSchema,
]).superRefine((operation, context) => {
  if (
    operation.kind === "SITE_TRANSITION" &&
    ((operation.state === "SCOUTED") !== (operation.potential !== undefined))
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["potential"],
      message: "potential is required only for SCOUTED transitions",
    });
  }
});
export type RockdevOfflineOperationV1 = z.infer<typeof RockdevOfflineOperationV1Schema>;

export const RockdevOfflineSyncBatchV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    contract: z.literal(ROCKDEV_OFFLINE_CONTRACT),
    batchId: UuidSchema,
    deviceId: UuidSchema,
    sequence: z.number().int().positive().safe(),
    projectId: NonEmptyIdentifierSchema,
    baseProjectVersion: z.number().int().nonnegative().safe(),
    createdAt: IsoDateTimeSchema,
    operations: z.array(RockdevOfflineOperationV1Schema).min(1).max(1_000),
    objects: z.array(RockdevOfflineObjectManifestV1Schema).max(1_000),
  })
  .strict()
  .superRefine((batch, context) => {
    const operationIds = new Set<string>();
    const objectIds = new Set<string>();
    for (const [index, object] of batch.objects.entries()) {
      if (objectIds.has(object.objectId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["objects", index, "objectId"],
          message: "offline object IDs must be unique within a batch",
        });
      }
      objectIds.add(object.objectId);
    }
    for (const [index, operation] of batch.operations.entries()) {
      if (operationIds.has(operation.operationId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["operations", index, "operationId"],
          message: "offline operation IDs must be unique within a batch",
        });
      }
      operationIds.add(operation.operationId);
      const objectId = operation.kind === "PHOTO_SUBMISSION" ? operation.objectId
        : operation.kind === "TOPO_CONTRIBUTION" ? operation.recordingObjectId
          : undefined;
      if (objectId && !objectIds.has(objectId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["operations", index],
          message: "offline operation references an object outside the batch manifest",
        });
      }
    }
  });
export type RockdevOfflineSyncBatchV1 = z.infer<typeof RockdevOfflineSyncBatchV1Schema>;

export const RockdevOfflineSyncReceiptV1Schema = z
  .object({
    batchId: UuidSchema,
    stage: RockdevOfflineSyncStageSchema,
    replayed: z.boolean(),
    acceptedAt: IsoDateTimeSchema,
    merginProjectVersion: z.number().int().nonnegative().safe().optional(),
    failureCode: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u).optional(),
  })
  .strict();
export type RockdevOfflineSyncReceiptV1 = z.infer<typeof RockdevOfflineSyncReceiptV1Schema>;

export const RockdevFieldAssignmentV1Schema = z
  .object({
    assignmentId: UuidSchema,
    siteId: UuidSchema,
    projectId: NonEmptyIdentifierSchema,
    siteFeatureId: UuidSchema,
    boulders: z.array(z.object({
      boulderId: UuidSchema,
      boulderFeatureId: UuidSchema,
    }).strict()).max(2_000),
    assignedAt: IsoDateTimeSchema,
    expiresAt: IsoDateTimeSchema.optional(),
  })
  .strict();
export type RockdevFieldAssignmentV1 = z.infer<typeof RockdevFieldAssignmentV1Schema>;

export const RockdevFieldAssignmentCreateRequestSchema = z
  .object({
    assignmentId: UuidSchema,
    siteId: UuidSchema,
    actorUserId: UuidSchema,
    expiresAt: IsoDateTimeSchema.optional(),
  })
  .strict();
export type RockdevFieldAssignmentCreateRequest = z.infer<
  typeof RockdevFieldAssignmentCreateRequestSchema
>;

export const RockdevFieldAssignmentMutationResponseSchema = z
  .object({
    assignment: RockdevFieldAssignmentV1Schema.extend({
      actorUserId: UuidSchema,
      revokedAt: IsoDateTimeSchema.optional(),
    }).strict(),
    replayed: z.boolean(),
  })
  .strict();
export type RockdevFieldAssignmentMutationResponse = z.infer<
  typeof RockdevFieldAssignmentMutationResponseSchema
>;

export const RockdevFieldAssignmentRevokeRequestSchema = z
  .object({ reason: z.string().trim().min(1).max(2_000) })
  .strict();

export const RockdevMapPackManifestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    packId: UuidSchema,
    sourceVersion: NonEmptyIdentifierSchema,
    bounds: z
      .object({
        west: z.number().min(-31.6).max(-6),
        south: z.number().min(29).max(42.3),
        east: z.number().min(-31.5).max(-5.9),
        north: z.number().min(29.1).max(42.4),
      })
      .strict()
      .refine((bounds) => bounds.west < bounds.east && bounds.south < bounds.north),
    minimumZoom: z.literal(0),
    maximumZoom: z.number().int().min(8).max(16),
    byteSize: z.number().int().positive().max(1_073_741_824),
    sha256: Sha256Schema,
    url: z.string().url(),
    expiresAt: IsoDateTimeSchema,
  })
  .strict();
export type RockdevMapPackManifestV1 = z.infer<typeof RockdevMapPackManifestV1Schema>;

export const RockdevMapPackManifestV2Schema = z.object({
  schemaVersion: z.literal(2),
  packId: UuidSchema,
  catalogVersion: NonEmptyIdentifierSchema,
  sourceIds: z.array(NonEmptyIdentifierSchema).min(1).max(20),
  sourceVersions: z.record(NonEmptyIdentifierSchema, NonEmptyIdentifierSchema),
  bounds: z.object({
    west: z.number().min(-180).max(180),
    south: z.number().min(-90).max(90),
    east: z.number().min(-180).max(180),
    north: z.number().min(-90).max(90),
  }).strict().refine(
    (bounds) => bounds.west < bounds.east && bounds.south < bounds.north,
    "map pack bounds are invalid",
  ),
  maximumZoom: z.number().int().min(8).max(19),
  byteSize: z.number().int().positive().max(1_073_741_824),
  tileCount: z.number().int().positive().max(20_000),
  createdAt: IsoDateTimeSchema,
}).strict().superRefine((pack, context) => {
  const unique = new Set(pack.sourceIds);
  if (unique.size !== pack.sourceIds.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["sourceIds"],
      message: "map pack source IDs must be unique",
    });
  }
  for (const sourceId of pack.sourceIds) {
    if (pack.sourceVersions[sourceId] === undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["sourceVersions", sourceId],
        message: "every packed source requires its exact source version",
      });
    }
  }
});
export type RockdevMapPackManifestV2 = z.infer<typeof RockdevMapPackManifestV2Schema>;

export const RockdevPortableMapPackStateSchema = z.enum([
  "QUEUED",
  "BUILDING",
  "READY",
  "FAILED",
  "EXPIRED",
  "PURGED",
]);
export type RockdevPortableMapPackState = z.infer<typeof RockdevPortableMapPackStateSchema>;

const PortablePackBoundsSchema = z.object({
  west: z.number().min(-180).max(180),
  south: z.number().min(-90).max(90),
  east: z.number().min(-180).max(180),
  north: z.number().min(-90).max(90),
}).strict().refine(
  (bounds) => bounds.west < bounds.east && bounds.south < bounds.north,
  "map pack bounds are invalid",
);

export const RockdevPortableMapPackCreateRequestSchema = z.object({
  requestId: UuidSchema,
  imagerySourceId: NonEmptyIdentifierSchema,
  bounds: PortablePackBoundsSchema,
  maximumZoom: z.number().int().min(14).max(19),
}).strict();
export type RockdevPortableMapPackCreateRequest = z.infer<
  typeof RockdevPortableMapPackCreateRequestSchema
>;

export const RockdevPortableMapPackSchema = z.object({
  packId: UuidSchema,
  requestId: UuidSchema,
  imagerySourceId: NonEmptyIdentifierSchema,
  sourceVersion: NonEmptyIdentifierSchema,
  bounds: PortablePackBoundsSchema,
  maximumZoom: z.number().int().min(14).max(19),
  state: RockdevPortableMapPackStateSchema,
  tileCount: z.number().int().nonnegative().max(100_000),
  byteSize: z.number().int().nonnegative().max(8 * 1_073_741_824),
  sha256: Sha256Schema.optional(),
  fileName: z.string().regex(/^rockdev-ortofotos2025-[a-f0-9]{64}\.pmtiles$/u).optional(),
  failureCode: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u).optional(),
  requestedAt: IsoDateTimeSchema,
  completedAt: IsoDateTimeSchema.optional(),
  expiresAt: IsoDateTimeSchema.optional(),
}).strict().superRefine((pack, context) => {
  if (pack.state === "READY" && (!pack.sha256 || !pack.fileName || !pack.expiresAt)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "ready map packs require a digest, filename, and expiry",
    });
  }
  if (pack.sha256 && pack.fileName && !pack.fileName.includes(pack.sha256)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["fileName"],
      message: "portable map pack filename must bind its full digest",
    });
  }
}).refine(
  (pack) => pack.state !== "FAILED" || pack.failureCode !== undefined,
  { path: ["failureCode"], message: "failed map packs require a failure code" },
);
export type RockdevPortableMapPack = z.infer<typeof RockdevPortableMapPackSchema>;

export const RockdevOfflineWorkspaceManifestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    contract: z.literal(ROCKDEV_OFFLINE_CONTRACT),
    generatedAt: IsoDateTimeSchema,
    projectId: NonEmptyIdentifierSchema,
    projectVersion: z.number().int().nonnegative().safe(),
    assignments: z.array(RockdevFieldAssignmentV1Schema).max(10_000),
    map: z
      .object({
        sourceVersion: NonEmptyIdentifierSchema,
        pmtilesUrl: z.string().url(),
        attribution: z.string().trim().min(1).max(240),
        coverage: z.literal("PT_MAINLAND_MADEIRA_AZORES"),
        minimumZoom: z.literal(0),
        maximumZoom: z.literal(16),
      })
      .strict()
      .optional(),
    limits: z
      .object({
        maximumPackBytes: z.literal(1_073_741_824),
        maximumWorkspacePackBytes: z.literal(3_221_225_472),
        maximumPackZoom: z.literal(16),
        mobileDataAllowedByDefault: z.literal(false),
      })
      .strict(),
  })
  .strict();
export type RockdevOfflineWorkspaceManifestV1 = z.infer<
  typeof RockdevOfflineWorkspaceManifestV1Schema
>;

export const RockdevOfflineWorkspaceManifestV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal(ROCKDEV_OFFLINE_V2_CONTRACT),
  generatedAt: IsoDateTimeSchema,
  projectId: NonEmptyIdentifierSchema,
  projectVersion: z.number().int().nonnegative().safe(),
  assignments: z.array(RockdevFieldAssignmentV1Schema).max(10_000),
  mapCatalog: RockdevMapCatalogV1Schema,
  limits: z.object({
    maximumPackBytes: z.literal(1_073_741_824),
    maximumWorkspacePackBytes: z.literal(3_221_225_472),
    maximumPackTiles: z.literal(20_000),
    maximumPackZoom: z.literal(19),
    mobileDataAllowedByDefault: z.literal(false),
  }).strict(),
}).strict();
export type RockdevOfflineWorkspaceManifestV2 = z.infer<
  typeof RockdevOfflineWorkspaceManifestV2Schema
>;

export const RockdevOfflineWorkspaceManifestV3Schema = z.object({
  schemaVersion: z.literal(3),
  contract: z.literal(ROCKDEV_OFFLINE_V3_CONTRACT),
  generatedAt: IsoDateTimeSchema,
  projectId: NonEmptyIdentifierSchema,
  projectVersion: z.number().int().nonnegative().safe(),
  assignments: z.array(RockdevFieldAssignmentV1Schema).max(10_000),
  mapCatalog: RockdevMapCatalogV2Schema,
  limits: z.object({
    maximumPortablePackBytes: z.literal(8_589_934_592),
    maximumPortablePackTiles: z.literal(100_000),
    maximumPackZoom: z.literal(19),
    portablePackRetentionDays: z.literal(7),
    routingGraphMaximumBytes: z.literal(67_108_864),
    mobileDataAllowedByDefault: z.literal(false),
  }).strict(),
}).strict();
export type RockdevOfflineWorkspaceManifestV3 = z.infer<
  typeof RockdevOfflineWorkspaceManifestV3Schema
>;

export const RockdevOfflineObjectUploadResponseSchema = z
  .object({
    batchId: UuidSchema,
    objectId: UuidSchema,
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(33_554_432),
    replayed: z.boolean(),
  })
  .strict();
export type RockdevOfflineObjectUploadResponse = z.infer<
  typeof RockdevOfflineObjectUploadResponseSchema
>;

export const PlatformMerginCredentialLeaseRequestV1Schema = z
  .object({
    schemaVersion: z.literal(1),
    contract: z.literal(PLATFORM_MERGIN_CREDENTIAL_LEASE_CONTRACT),
    requestId: UuidSchema,
    actorUserId: UuidSchema,
    projectId: NonEmptyIdentifierSchema,
    purpose: z.literal("ROCKDEV_OFFLINE_SYNC"),
    requestedTtlSeconds: z.literal(120),
  })
  .strict();
export type PlatformMerginCredentialLeaseRequestV1 = z.infer<
  typeof PlatformMerginCredentialLeaseRequestV1Schema
>;

export const PlatformMerginCredentialLeaseResponseV1Schema = z.discriminatedUnion(
  "granted",
  [
    z.object({
      schemaVersion: z.literal(1),
      contract: z.literal(PLATFORM_MERGIN_CREDENTIAL_LEASE_CONTRACT),
      requestId: UuidSchema,
      granted: z.literal(false),
      reason: z.enum(["ACCOUNT_UNAVAILABLE", "PROJECT_DENIED", "LEASE_BUSY"]),
    }).strict(),
    z.object({
      schemaVersion: z.literal(1),
      contract: z.literal(PLATFORM_MERGIN_CREDENTIAL_LEASE_CONTRACT),
      requestId: UuidSchema,
      granted: z.literal(true),
      leaseId: UuidSchema,
      actorUserId: UuidSchema,
      projectId: NonEmptyIdentifierSchema,
      login: z.string().min(1).max(255),
      password: z.string().min(32).max(4_096),
      issuedAt: IsoDateTimeSchema,
      expiresAt: IsoDateTimeSchema,
    }).strict(),
  ],
);
export type PlatformMerginCredentialLeaseResponseV1 = z.infer<
  typeof PlatformMerginCredentialLeaseResponseV1Schema
>;
