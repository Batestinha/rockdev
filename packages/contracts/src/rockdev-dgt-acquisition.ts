import { z } from "zod";
import {
  IsoDateTimeSchema,
  NonEmptyIdentifierSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";

export const ROCKDEV_DGT_ACQUISITION_CONTRACT =
  "topomare.rockdev.dgt-cdd-acquisition.v2" as const;
export const ROCKDEV_DGT_AGENT_CONTRACT =
  "topomare.rockdev.dgt-cdd-agent.v1" as const;
export const PLATFORM_DGT_CREDENTIAL_PATH =
  "/v1/applications/rockdev/provider-credentials/dgt-cdd" as const;
export const PLATFORM_DGT_CREDENTIAL_GRANT_PATH =
  "/internal/v1/rockdev/dgt-credential-grants" as const;
export const PLATFORM_DGT_CREDENTIAL_LEASE_PATH =
  "/internal/v1/rockdev/dgt-credential-leases" as const;

const PositionSchema = z.tuple([
  z.number().min(-180).max(180),
  z.number().min(-90).max(90),
]);

function samePosition(left: [number, number], right: [number, number]): boolean {
  return left[0] === right[0] && left[1] === right[1];
}

export const RockdevDgtAcquisitionPolygonSchema = z.object({
  type: z.literal("Polygon"),
  coordinates: z.tuple([
    z.array(PositionSchema).min(4).max(500).refine(
      (ring) => samePosition(ring[0]!, ring.at(-1)!),
      "DGT acquisition polygon ring must be closed",
    ),
  ]),
}).strict();
export type RockdevDgtAcquisitionPolygon = z.infer<
  typeof RockdevDgtAcquisitionPolygonSchema
>;

export const RockdevDgtCollectionKeySchema = z.enum(["MDT_50CM", "ORTOS_2025", "LIDAR_LAZ"]);
export type RockdevDgtCollectionKey = z.infer<typeof RockdevDgtCollectionKeySchema>;

export const RockdevDgtCollectionReviewStatusSchema = z.enum([
  "DOWNLOADABLE",
  "REVIEW_REQUIRED",
  "POLICY_DRIFT",
  "OUTSIDE_MAINLAND",
]);

export const RockdevDgtCredentialMetadataSchema = z.object({
  configured: z.boolean(),
  credentialVersion: z.number().int().positive().safe().optional(),
  maskedLogin: z.string().trim().min(1).max(255).optional(),
  updatedAt: IsoDateTimeSchema.optional(),
  reauthenticationExpiresAt: IsoDateTimeSchema.optional(),
}).strict().superRefine((metadata, context) => {
  const detailCount = [
    metadata.credentialVersion,
    metadata.maskedLogin,
    metadata.updatedAt,
  ].filter((value) => value !== undefined).length;
  if ((metadata.configured && detailCount !== 3) || (!metadata.configured && detailCount !== 0)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "configured credential metadata must be complete and secret-free",
    });
  }
});

export const RockdevDgtCredentialWriteRequestSchema = z.object({
  login: z.string().trim().min(1).max(255),
  password: z.string().min(1).max(4_096),
}).strict();
export type RockdevDgtCredentialWriteRequest = z.infer<
  typeof RockdevDgtCredentialWriteRequestSchema
>;

export const RockdevDgtCredentialGrantRequestSchema = z.object({
  schemaVersion: z.literal(1),
  requestId: UuidSchema,
  purpose: z.enum(["VALIDATE", "PREVIEW", "DOWNLOAD"]),
  acquisitionJobId: UuidSchema.optional(),
  requestedTtlSeconds: z.number().int().min(30).max(300),
}).strict().refine(
  (request) => (request.purpose === "DOWNLOAD") === (request.acquisitionJobId !== undefined),
  { path: ["acquisitionJobId"], message: "download grants bind exactly one acquisition job" },
);

export const RockdevDgtCredentialGrantResponseSchema = z.object({
  schemaVersion: z.literal(1),
  requestId: UuidSchema,
  grantId: UuidSchema,
  credentialVersion: z.number().int().positive().safe(),
  expiresAt: IsoDateTimeSchema,
}).strict();

export const RockdevDgtCredentialLeaseRequestSchema = z.object({
  schemaVersion: z.literal(1),
  requestId: UuidSchema,
  grantId: UuidSchema,
  workerSubject: z.literal("rockdev.dgt.worker"),
  acquisitionJobId: UuidSchema.optional(),
}).strict();

export const RockdevDgtCredentialLeaseResponseSchema = z.object({
  schemaVersion: z.literal(1),
  requestId: UuidSchema,
  leaseId: UuidSchema,
  credentialVersion: z.number().int().positive().safe(),
  login: z.string().min(1).max(255),
  password: z.string().min(1).max(4_096),
  expiresAt: IsoDateTimeSchema,
}).strict();
export type RockdevDgtCredentialLeaseResponse = z.infer<
  typeof RockdevDgtCredentialLeaseResponseSchema
>;

export const RockdevDgtPolicyMetadataEvidenceSchema = z.object({
  kind: z.enum(["COLLECTION_METADATA", "LICENSE", "SAMPLE_ITEM"]),
  sourceUrl: z.string().url().max(2048).refine(value => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.hash &&
      ![...url.searchParams.keys()].some(key => /^(?:access_?token|token|password|authorization|signature|sig|x-amz-.+|x-goog-.+)$/iu.test(key));
  }, "policy evidence must identify its public HTTPS source"),
  fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u),
  sha256: Sha256Schema,
  byteSize: z.number().int().positive().max(8 * 1024 * 1024),
  observedAt: IsoDateTimeSchema,
}).strict();

export const RockdevDgtReleaseApprovalEvidenceSchema = z.object({
  schemaVersion: z.literal(1),
  kind: z.literal("RELEASE_OPERATOR"),
  releaseId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u),
  sourceCommit: z.string().regex(/^[a-f0-9]{40}$/u),
  sourceTree: z.string().regex(/^[a-f0-9]{40}$/u),
  releaseInventorySha256: Sha256Schema,
  previousPolicySha256: Sha256Schema.nullable(),
  reviewSummary: z.string().trim().min(32).max(4000),
  metadataEvidence: z.array(RockdevDgtPolicyMetadataEvidenceSchema).min(3).max(16),
}).strict().superRefine((evidence, context) => {
  if (["COLLECTION_METADATA", "LICENSE", "SAMPLE_ITEM"].some(kind =>
    !evidence.metadataEvidence.some(item => item.kind === kind)))
    context.addIssue({code: z.ZodIssueCode.custom, path: ["metadataEvidence"], message: "collection, licence and sample-item evidence are required"});
  if (new Set(evidence.metadataEvidence.map(item => item.fileName)).size !== evidence.metadataEvidence.length)
    context.addIssue({code: z.ZodIssueCode.custom, path: ["metadataEvidence"], message: "evidence filenames must be unique"});
});
export type RockdevDgtReleaseApprovalEvidence = z.infer<typeof RockdevDgtReleaseApprovalEvidenceSchema>;

export const RockdevDgtCollectionPolicySchema = z.object({
  policyId: UuidSchema,
  collectionKey: RockdevDgtCollectionKeySchema,
  collectionId: NonEmptyIdentifierSchema,
  providerCatalogSha256: Sha256Schema,
  allowedAssetKeys: z.array(NonEmptyIdentifierSchema).min(1).max(32),
  allowedOrigins: z.array(z.string().url().superRefine((value, context) => {
    const url = new URL(value);
    if (value !== url.origin || url.protocol !== "https:" || url.username || url.password) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "allowed origins must be exact HTTPS origins" });
    }
  })).min(1).max(16),
  allowedPathPrefixes: z.array(z.string().startsWith("/").max(512)).min(1).max(32),
  gdalProfile: z.enum(["DGT_MDT_50CM_GEOTIFF_V1", "DGT_ORTOS_2025_GEOTIFF_V1", "DGT_LAZ_14_V1"]),
  licenseSha256: Sha256Schema,
  attribution: z.string().trim().min(1).max(1_000),
  agentImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  policySha256: Sha256Schema,
  approvedAt: IsoDateTimeSchema,
  approvedBy: UuidSchema.nullable(),
  approvalEvidence: RockdevDgtReleaseApprovalEvidenceSchema.optional(),
}).strict().superRefine((policy, context) => {
  if ((policy.approvedBy === null) !== (policy.approvalEvidence !== undefined))
    context.addIssue({code: z.ZodIssueCode.custom, path: ["approvalEvidence"], message: "release approval evidence is required exactly when no human approver is claimed"});
});
export type RockdevDgtCollectionPolicy = z.infer<typeof RockdevDgtCollectionPolicySchema>;

export const RockdevDgtCollectionPolicyDocumentSchema = z.object({
  schemaVersion: z.literal(1),
  collectionKey: RockdevDgtCollectionKeySchema,
  collectionId: NonEmptyIdentifierSchema,
  providerCatalogSha256: Sha256Schema,
  allowedAssetKeys: z.array(NonEmptyIdentifierSchema).min(1).max(32),
  allowedOrigins: z.array(z.string().url().superRefine((value, context) => {
    const url = new URL(value);
    if (value !== url.origin || url.protocol !== "https:" || url.username || url.password) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "allowed origins must be exact HTTPS origins" });
    }
  })).min(1).max(16),
  allowedPathPrefixes: z.array(z.string().startsWith("/").max(512).refine(
    (value) => !value.includes("\\") && !value.split("/").includes("..") && !value.includes("?") && !value.includes("#"),
    "allowed path prefixes must be normalized URL paths",
  )).min(1).max(32),
  gdalProfile: z.enum(["DGT_MDT_50CM_GEOTIFF_V1", "DGT_ORTOS_2025_GEOTIFF_V1", "DGT_LAZ_14_V1"]),
  licenseSha256: Sha256Schema,
  attribution: z.string().trim().min(1).max(1_000),
  agentImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
}).strict().superRefine((policy, context) => {
  for (const [key, values] of [
    ["allowedAssetKeys", policy.allowedAssetKeys],
    ["allowedOrigins", policy.allowedOrigins],
    ["allowedPathPrefixes", policy.allowedPathPrefixes],
  ] as const) {
    if (new Set(values).size !== values.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: `${key} must be unique` });
    }
  }
  const expected = policy.collectionKey === "LIDAR_LAZ" ? "DGT_LAZ_14_V1" : policy.collectionKey === "MDT_50CM"
    ? "DGT_MDT_50CM_GEOTIFF_V1"
    : "DGT_ORTOS_2025_GEOTIFF_V1";
  if (policy.gdalProfile !== expected) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["gdalProfile"], message: "GDAL profile must match the reviewed collection" });
  }
});
export type RockdevDgtCollectionPolicyDocument = z.infer<
  typeof RockdevDgtCollectionPolicyDocumentSchema
>;

export const RockdevDgtCollectionPolicyCreateRequestSchema = z.object({
  mutationId: UuidSchema,
  policyId: UuidSchema,
  policy: RockdevDgtCollectionPolicyDocumentSchema,
  policySha256: Sha256Schema,
}).strict();
export type RockdevDgtCollectionPolicyCreateRequest = z.infer<
  typeof RockdevDgtCollectionPolicyCreateRequestSchema
>;

export const RockdevDgtReleasePolicyCreateRequestSchema = RockdevDgtCollectionPolicyCreateRequestSchema.extend({
  approvalEvidence: RockdevDgtReleaseApprovalEvidenceSchema,
}).strict();
export type RockdevDgtReleasePolicyCreateRequest = z.infer<typeof RockdevDgtReleasePolicyCreateRequestSchema>;

export const RockdevDgtCollectionPolicyMutationResponseSchema = z.object({
  policy: RockdevDgtCollectionPolicySchema,
  replayed: z.boolean(),
}).strict();

const MainlandRingSchema = z.array(PositionSchema).min(4).max(5_000).refine(
  (ring) => samePosition(ring[0]!, ring.at(-1)!),
  "mainland boundary rings must be closed",
);
export const RockdevDgtMainlandBoundaryGeometrySchema = z.object({
  type: z.literal("MultiPolygon"),
  coordinates: z.array(z.array(MainlandRingSchema).min(1).max(100)).min(1).max(100),
}).strict().superRefine((geometry, context) => {
  const positions = geometry.coordinates.reduce(
    (total, polygon) => total + polygon.reduce((sum, ring) => sum + ring.length, 0),
    0,
  );
  if (positions > 50_000) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["coordinates"], message: "mainland boundary exceeds 50,000 positions" });
  }
});

export const RockdevDgtMainlandBoundaryCreateRequestSchema = z.object({
  mutationId: UuidSchema,
  boundaryId: UuidSchema,
  boundary: RockdevDgtMainlandBoundaryGeometrySchema,
  sourceSha256: Sha256Schema,
  reviewedAt: IsoDateTimeSchema,
}).strict();
export type RockdevDgtMainlandBoundaryCreateRequest = z.infer<
  typeof RockdevDgtMainlandBoundaryCreateRequestSchema
>;

export const RockdevDgtMainlandBoundaryMetadataSchema = z.object({
  boundaryId: UuidSchema,
  sourceSha256: Sha256Schema,
  reviewedBy: UuidSchema,
  reviewedAt: IsoDateTimeSchema,
}).strict();

export const RockdevDgtMainlandBoundaryMutationResponseSchema = z.object({
  boundary: RockdevDgtMainlandBoundaryMetadataSchema,
  replayed: z.boolean(),
}).strict();

export const RockdevDgtCollectionSnapshotSchema = z.object({
  snapshotId: UuidSchema,
  observedAt: IsoDateTimeSchema,
  providerCollectionId: NonEmptyIdentifierSchema,
  normalizedCollectionSha256: Sha256Schema,
  extent: RockdevDgtAcquisitionPolygonSchema.optional(),
  matchedPolicyId: UuidSchema.optional(),
  reviewStatus: RockdevDgtCollectionReviewStatusSchema,
  title: z.string().trim().min(1).max(500),
}).strict().superRefine((snapshot, context) => {
  if ((snapshot.reviewStatus === "DOWNLOADABLE") !== (snapshot.matchedPolicyId !== undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["matchedPolicyId"],
      message: "downloadable collections must bind one reviewed policy",
    });
  }
});

export const RockdevDgtConfigurationResponseSchema = z.object({
  enabled: z.boolean(),
  refreshIntervalSeconds: z.literal(900),
  supportedCollections: z.array(RockdevDgtCollectionKeySchema).length(2),
  policies: z.array(RockdevDgtCollectionPolicySchema).max(64),
  mainlandBoundaries: z.array(RockdevDgtMainlandBoundaryMetadataSchema).max(16),
  collections: z.array(RockdevDgtCollectionSnapshotSchema).max(1_000),
}).strict();

export const RockdevDgtCredentialValidationRequestSchema = z.object({
  mutationId: UuidSchema,
  accountId: UuidSchema.optional(),
  credentialVersion: z.number().int().positive().safe().optional(),
}).strict().refine(v=>(v.accountId===undefined)===(v.credentialVersion===undefined), {message:"Account and version must be provided together"});

export const RockdevDgtCredentialValidationAcceptedSchema = z.object({
  validationId: UuidSchema,
  state: z.literal("QUEUED"),
  requestedAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();

export const RockdevDgtCredentialValidationResponseSchema = z.object({
  validationId: UuidSchema,
  accountId: UuidSchema.optional(),
  credentialVersion: z.number().int().positive().safe(),
  result: z.enum([
    "VALID",
    "INVALID",
    "MFA_REQUIRED",
    "CAPTCHA_REQUIRED",
    "CONSENT_REQUIRED",
    "PROVIDER_DRIFT", "NETWORK_ERROR", "UNKNOWN_ERROR",
  ]),
  checkedAt: IsoDateTimeSchema,
  evidenceSha256: Sha256Schema,
  replayed: z.boolean(),
}).strict();

export const RockdevDgtCredentialValidationStatusSchema = z.discriminatedUnion("state", [
  z.object({
    validationId: UuidSchema,
    state: z.literal("QUEUED"),
    requestedAt: IsoDateTimeSchema,
  }).strict(),
  z.object({
    validationId: UuidSchema,
    state: z.literal("COMPLETED"),
    requestedAt: IsoDateTimeSchema,
    credentialVersion: z.number().int().positive().safe(),
    result: z.enum([
      "VALID", "INVALID", "MFA_REQUIRED", "CAPTCHA_REQUIRED", "CONSENT_REQUIRED",
      "PROVIDER_DRIFT", "NETWORK_ERROR", "UNKNOWN_ERROR",
    ]),
    checkedAt: IsoDateTimeSchema,
    evidenceSha256: Sha256Schema,
  }).strict(),
]);
export type RockdevDgtCredentialValidationStatus = z.infer<
  typeof RockdevDgtCredentialValidationStatusSchema
>;

export const RockdevDgtPreviewCreateRequestSchema = z.object({
  mutationId: UuidSchema,
  geometry: RockdevDgtAcquisitionPolygonSchema,
  collections: z.array(RockdevDgtCollectionKeySchema).min(1).max(8),
}).strict().refine(
  (request) => new Set(request.collections).size === request.collections.length,
  { path: ["collections"], message: "preview collections must be unique" },
);
export type RockdevDgtPreviewCreateRequest = z.infer<typeof RockdevDgtPreviewCreateRequestSchema>;

export const RockdevDgtPreviewAcceptedSchema = z.object({
  previewId: UuidSchema,
  state: z.literal("BUILDING"),
  requestedAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();

export const RockdevDgtInventoryItemSchema = z.object({
  ordinal: z.number().int().nonnegative().safe(),
  collectionId: NonEmptyIdentifierSchema,
  itemId: NonEmptyIdentifierSchema,
  footprint: RockdevDgtAcquisitionPolygonSchema,
  assetKey: NonEmptyIdentifierSchema,
  stableMetadataSha256: Sha256Schema,
  estimatedBytes: z.number().int().nonnegative().max(68_719_476_736),
}).strict();
export type RockdevDgtInventoryItem = z.infer<typeof RockdevDgtInventoryItemSchema>;

export const RockdevDgtPreviewSchema = z.object({
  previewId: UuidSchema,
  state: z.enum(["BUILDING", "READY", "FAILED", "EXPIRED", "CONFIRMED"]),
  geometry: RockdevDgtAcquisitionPolygonSchema,
  polygonAreaSquareMetres: z.number().positive().max(1_000_000_000),
  envelopeAreaSquareMetres: z.number().positive().max(1_000_000_000),
  collections: z.array(RockdevDgtCollectionKeySchema).min(1).max(8),
  inventory: z.array(RockdevDgtInventoryItemSchema).max(5_000),
  inventorySha256: Sha256Schema,
  estimatedBytes: z.number().int().nonnegative().max(137_438_953_472),
  catalogSha256: Sha256Schema,
  policySetSha256: Sha256Schema,
  attribution: z.array(z.string().trim().min(1).max(1_000)).max(8),
  licenseSha256: z.array(Sha256Schema).max(8),
  createdAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema,
}).strict().superRefine((preview, context) => {
  const ordinals = preview.inventory.map((item) => item.ordinal);
  if (ordinals.some((ordinal, index) => ordinal !== index)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["inventory"],
      message: "inventory ordinals must be contiguous and canonical",
    });
  }
  if (Date.parse(preview.expiresAt) - Date.parse(preview.createdAt) !== 3_600_000) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["expiresAt"],
      message: "DGT previews expire exactly 60 minutes after creation",
    });
  }
});
export type RockdevDgtPreview = z.infer<typeof RockdevDgtPreviewSchema>;

export const RockdevDgtPreviewConfirmationRequestSchema = z.object({
  mutationId: UuidSchema,
  inventorySha256: Sha256Schema,
}).strict();

export const RockdevDgtAcquisitionStateSchema = z.enum([
  "QUEUED",
  "DOWNLOADING",
  "VALIDATING",
  "PUBLISHING",
  "COMPLETED",
  "CANCEL_REQUESTED",
  "CANCELLED",
  "FAILED",
  "QUARANTINED",
]);

export const RockdevDgtAcquisitionJobSchema = z.object({
  jobId: UuidSchema,
  previewId: UuidSchema,
  inventorySha256: Sha256Schema,
  state: RockdevDgtAcquisitionStateSchema,
  itemCount: z.number().int().min(0).max(5_000),
  completedItemCount: z.number().int().min(0).max(5_000),
  actualBytes: z.number().int().min(0).max(137_438_953_472),
  queuedAt: IsoDateTimeSchema,
  startedAt: IsoDateTimeSchema.optional(),
  completedAt: IsoDateTimeSchema.optional(),
  failureCode: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u).optional(),
}).strict().refine(
  (job) => job.completedItemCount <= job.itemCount,
  { path: ["completedItemCount"], message: "completed item count cannot exceed inventory" },
);
export type RockdevDgtAcquisitionJob = z.infer<typeof RockdevDgtAcquisitionJobSchema>;

export const RockdevDgtJobMutationRequestSchema = z.object({
  mutationId: UuidSchema,
  reason: z.string().trim().min(1).max(2_000),
}).strict();

export const RockdevDgtAcquisitionHistoryResponseSchema = z.object({
  jobs: z.array(RockdevDgtAcquisitionJobSchema).max(1_000),
  limit: z.number().int().min(1).max(200),
  offset: z.number().int().nonnegative(),
}).strict();

const DgtReceiptObjectSchema = z.object({
  collectionId: NonEmptyIdentifierSchema,
  itemId: NonEmptyIdentifierSchema,
  assetKey: NonEmptyIdentifierSchema,
  sourceMetadataSha256: Sha256Schema,
  byteSize: z.number().int().positive().max(68_719_476_736),
  sha256: Sha256Schema,
  objectKey: z.string().regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u),
  gdalProfile: z.enum(["DGT_MDT_50CM_GEOTIFF_V1", "DGT_ORTOS_2025_GEOTIFF_V1", "DGT_LAZ_14_V1"]),
  validatedAt: IsoDateTimeSchema,
}).strict();

export const RockdevDgtAcquisitionReceiptV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal(ROCKDEV_DGT_ACQUISITION_CONTRACT),
  jobId: UuidSchema,
  previewId: UuidSchema,
  inventorySha256: Sha256Schema,
  catalogSha256: Sha256Schema,
  policySetSha256: Sha256Schema,
  credentialVersion: z.number().int().positive().safe(),
  agentImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  objects: z.array(DgtReceiptObjectSchema).min(1).max(5_000),
  totalBytes: z.number().int().positive().max(137_438_953_472),
  completedAt: IsoDateTimeSchema,
  receiptSha256: Sha256Schema,
}).strict().refine(
  (receipt) => receipt.objects.reduce((sum, object) => sum + object.byteSize, 0) === receipt.totalBytes,
  { path: ["totalBytes"], message: "receipt total must equal the immutable object inventory" },
);
export type RockdevDgtAcquisitionReceiptV2 = z.infer<
  typeof RockdevDgtAcquisitionReceiptV2Schema
>;

// v2 remains byte-for-byte valid; v3 records provenance per verified asset.
export const RockdevDgtAcquisitionReceiptV3Schema = RockdevDgtAcquisitionReceiptV2Schema.innerType()
  .omit({credentialVersion:true}).extend({
    schemaVersion:z.literal(3),contract:z.literal("topomare.rockdev.dgt-cdd-acquisition.v3"),
    objects:z.array(DgtReceiptObjectSchema.extend({
      accountId:UuidSchema,credentialVersion:z.number().int().positive().safe(),
    }).strict()).min(1).max(5000),
  }).strict().refine(v=>v.objects.reduce((sum,item)=>sum+item.byteSize,0)===v.totalBytes,
    {message:"Receipt total must equal its objects"});
export const RockdevDgtAcquisitionReceiptSchema=z.union([RockdevDgtAcquisitionReceiptV2Schema,RockdevDgtAcquisitionReceiptV3Schema]);
export type RockdevDgtAcquisitionReceipt=z.infer<typeof RockdevDgtAcquisitionReceiptSchema>;
export type RockdevDgtAcquisitionReceiptV3=z.infer<typeof RockdevDgtAcquisitionReceiptV3Schema>;

export const RockdevDgtAgentSnapshotSubmissionSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_DGT_AGENT_CONTRACT),
  mutationId: UuidSchema,
  observedAt: IsoDateTimeSchema,
  agentImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  catalogSha256: Sha256Schema,
  collections: z.array(RockdevDgtCollectionSnapshotSchema).max(1_000),
}).strict();
export type RockdevDgtAgentSnapshotSubmission = z.infer<
  typeof RockdevDgtAgentSnapshotSubmissionSchema
>;

export const RockdevDgtAgentJobEventSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_DGT_AGENT_CONTRACT),
  eventId: UuidSchema,
  jobId: UuidSchema,
  event: z.enum([
    "CLAIMED",
    "ITEM_STARTED",
    "ITEM_RESUMED",
    "ITEM_VALIDATED",
    "ITEM_PUBLISHED",
    "COMPLETED",
    "FAILED",
    "CANCELLED",
    "QUARANTINED",
  ]),
  claimId: UuidSchema.optional(),
  itemOrdinal: z.number().int().min(0).max(4_999).optional(),
  evidenceSha256: Sha256Schema,
  sanitizedFailureCode: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u).optional(),
  occurredAt: IsoDateTimeSchema,
}).strict().superRefine((event, context) => {
  const itemEvent = ["ITEM_STARTED", "ITEM_RESUMED", "ITEM_VALIDATED", "ITEM_PUBLISHED"]
    .includes(event.event);
  if (itemEvent !== (event.itemOrdinal !== undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["itemOrdinal"],
      message: "only item-scoped DGT events bind an inventory ordinal",
    });
  }
  if ((event.event === "CLAIMED") !== (event.claimId !== undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["claimId"],
      message: "only a CLAIMED event binds the active acquisition claim",
    });
  }
  const failed = event.event === "FAILED" || event.event === "QUARANTINED";
  if (failed !== (event.sanitizedFailureCode !== undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["sanitizedFailureCode"],
      message: "failed or quarantined DGT events require one sanitized failure code",
    });
  }
});
export type RockdevDgtAgentJobEvent = z.infer<typeof RockdevDgtAgentJobEventSchema>;

export const RockdevDgtWorkerQuerySchema = z.object({
  workerInstanceId: UuidSchema,
  pipeline: z.literal("incremental-files-v1").optional(),
  status:z.literal("1").optional(),jobId:UuidSchema.optional(),claimId:UuidSchema.optional(),
}).strict().refine(v=>Boolean(v.status)===(Boolean(v.jobId)&&Boolean(v.claimId))&&Boolean(v.jobId)===Boolean(v.claimId),
  {message:"Status probes require an exact job and claim identity"});

export const RockdevDgtAcquisitionClaimSchema = z.object({
  claimId: UuidSchema,
  workerInstanceId: UuidSchema,
  claimedAt: IsoDateTimeSchema,
  leaseExpiresAt: IsoDateTimeSchema,
  claimSha256: Sha256Schema,
}).strict();

export const RockdevDgtClaimHeartbeatRequestSchema = z.object({
  heartbeatId: UuidSchema,
  claimId: UuidSchema,
  jobId: UuidSchema,
  workerInstanceId: UuidSchema,
  occurredAt: IsoDateTimeSchema,
  evidenceSha256: Sha256Schema,
}).strict();
export type RockdevDgtClaimHeartbeatRequest = z.infer<
  typeof RockdevDgtClaimHeartbeatRequestSchema
>;

export const RockdevDgtClaimHeartbeatResponseSchema = z.object({
  heartbeatId: UuidSchema,
  claimId: UuidSchema,
  leaseExpiresAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevDgtClaimHeartbeatResponse = z.infer<
  typeof RockdevDgtClaimHeartbeatResponseSchema
>;

export const RockdevDgtItemValidationEvidenceSchema = z.object({
  accountId: UuidSchema.optional(),
  credentialVersion: z.number().int().positive().safe().optional(),
  validationEvidenceId: UuidSchema,
  jobId: UuidSchema,
  itemOrdinal: z.number().int().min(0).max(4_999),
  refreshedMetadataSha256: Sha256Schema,
  validatorKind: z.enum(["ETAG", "LAST_MODIFIED"]),
  validatorSha256: Sha256Schema,
  gdalProfile: z.enum(["DGT_MDT_50CM_GEOTIFF_V1", "DGT_ORTOS_2025_GEOTIFF_V1", "DGT_LAZ_14_V1"]),
  gdalEvidenceSha256: Sha256Schema,
  byteSize: z.number().int().positive().max(68_719_476_736),
  contentSha256: Sha256Schema,
  validationSha256: Sha256Schema,
  validatedAt: IsoDateTimeSchema,
}).strict().refine(v=>(v.accountId===undefined)===(v.credentialVersion===undefined),
  {message:"Account and version must be provided together"});
export type RockdevDgtItemValidationEvidence = z.infer<
  typeof RockdevDgtItemValidationEvidenceSchema
>;

export const RockdevDgtCredentialBindingEvidenceSchema = z.object({
  accountId: UuidSchema.optional(),
  bindingEvidenceId: UuidSchema,
  jobId: UuidSchema,
  claimId: UuidSchema,
  credentialVersion: z.number().int().positive().safe(),
  boundAt: IsoDateTimeSchema,
  bindingSha256: Sha256Schema,
}).strict();
export type RockdevDgtCredentialBindingEvidence = z.infer<
  typeof RockdevDgtCredentialBindingEvidenceSchema
>;

export const RockdevDgtRetentionEventSchema = z.object({
  retentionEventId: UuidSchema,
  jobId: UuidSchema,
  itemOrdinal: z.number().int().min(0).max(4_999).optional(),
  action: z.enum(["STAGING_RETAINED", "PURGE_REQUESTED", "PURGE_ACKNOWLEDGED"]),
  objectKeySha256: Sha256Schema,
  reasonCode: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u),
  eligibleAt: IsoDateTimeSchema,
  acknowledgedAt: IsoDateTimeSchema.optional(),
  evidenceSha256: Sha256Schema,
}).strict().superRefine((event, context) => {
  if ((event.action === "PURGE_ACKNOWLEDGED") !== (event.acknowledgedAt !== undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["acknowledgedAt"],
      message: "only acknowledged purges carry an acknowledgement time",
    });
  }
});
export type RockdevDgtRetentionEvent = z.infer<typeof RockdevDgtRetentionEventSchema>;

export const RockdevDgtRetentionWorkSchema = z.object({
  kind: z.literal("RETENTION"),
  jobId: UuidSchema,
  state: z.enum(["ELIGIBLE", "PURGE_REQUESTED"]),
  objectKeySha256: Sha256Schema,
  reasonCode: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u),
  eligibleAt: IsoDateTimeSchema,
}).strict();
export type RockdevDgtRetentionWork = z.infer<typeof RockdevDgtRetentionWorkSchema>;

export const RockdevDgtPublicationIntentSchema = z.object({
  publicationIntentId: UuidSchema,
  jobId: UuidSchema,
  itemOrdinal: z.number().int().min(0).max(4_999),
  validationEvidenceId: UuidSchema,
  objectKey: z.string().regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u),
  contentSha256: Sha256Schema,
  byteSize: z.number().int().positive().max(68_719_476_736),
  intentSha256: Sha256Schema,
}).strict().superRefine((intent, context) => {
  const digest = intent.objectKey.slice(intent.objectKey.lastIndexOf("/") + 1);
  if (digest !== intent.contentSha256 || intent.objectKey.split("/")[1] !== digest.slice(0, 2)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["objectKey"],
      message: "DGT publication object key must bind the complete content digest",
    });
  }
});
export type RockdevDgtPublicationIntent = z.infer<typeof RockdevDgtPublicationIntentSchema>;

export const RockdevDgtAgentCredentialValidationWorkSchema = z.object({
  kind: z.literal("CREDENTIAL_VALIDATION"),
  accountId: UuidSchema.optional(),
  credentialVersion: z.number().int().positive().safe().optional(),
  validationId: UuidSchema,
  requestedAt: IsoDateTimeSchema,
}).strict().refine(v=>(v.accountId===undefined)===(v.credentialVersion===undefined),
  {message:"Account and version must be provided together"});

export const RockdevDgtAgentPreviewWorkSchema = z.object({
  kind: z.literal("PREVIEW"),
  previewId: UuidSchema,
  geometry: RockdevDgtAcquisitionPolygonSchema,
  polygonAreaSquareMetres: z.number().positive().max(1_000_000_000),
  envelopeAreaSquareMetres: z.number().positive().max(1_000_000_000),
  collections: z.array(RockdevDgtCollectionKeySchema).min(1).max(8),
  catalogSha256: Sha256Schema,
  policies: z.array(RockdevDgtCollectionPolicySchema).min(1).max(8),
  requestedAt: IsoDateTimeSchema,
}).strict().refine(
  (work) => work.policies.length === work.collections.length &&
    work.collections.every((key) => work.policies.some((policy) => policy.collectionKey === key)),
  { path: ["policies"], message: "preview work requires one reviewed policy per collection" },
);

export const RockdevDgtAgentAcquisitionWorkSchema = z.object({
  kind: z.literal("ACQUISITION"),
  pipeline: z.literal("incremental-files-v1").optional(),
  itemOrder: z.array(z.number().int().min(0).max(4999)).max(5000).optional(),
  claim: RockdevDgtAcquisitionClaimSchema,
  job: RockdevDgtAcquisitionJobSchema,
  catalogSha256: Sha256Schema,
  policySetSha256: Sha256Schema,
  agentImageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  credentialVersion: z.number().int().positive().safe().optional(),
  inventory: z.array(RockdevDgtInventoryItemSchema).min(1).max(5_000),
  policies: z.array(RockdevDgtCollectionPolicySchema).min(1).max(8),
  itemValidations: z.array(RockdevDgtItemValidationEvidenceSchema).max(5_000),
  publicationIntents: z.array(RockdevDgtPublicationIntentSchema).max(5_000),
}).strict().superRefine((work, context) => {
  const ordinals = new Set(work.inventory.map((item) => item.ordinal));
  if(work.itemOrder&&(work.pipeline!=='incremental-files-v1'||new Set(work.itemOrder).size!==work.itemOrder.length||
    work.itemOrder.some(ordinal=>!ordinals.has(ordinal))))context.addIssue({code:'custom',path:['itemOrder'],message:'File order must bind unique inventory ordinals and the incremental protocol'});
  const validations = new Map(work.itemValidations.map((item) => [item.itemOrdinal, item]));
  if (validations.size !== work.itemValidations.length ||
      work.itemValidations.some((item) => item.jobId !== work.job.jobId || !ordinals.has(item.itemOrdinal))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["itemValidations"], message: "validation evidence must bind unique work inventory ordinals" });
  }
  if (new Set(work.publicationIntents.map((item) => item.itemOrdinal)).size !==
      work.publicationIntents.length || work.publicationIntents.some((item) => {
        const validation = validations.get(item.itemOrdinal);
        return item.jobId !== work.job.jobId || !validation ||
          item.validationEvidenceId !== validation.validationEvidenceId;
      })) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["publicationIntents"], message: "publication intents must bind unique validation evidence" });
  }
});

export const RockdevDgtAgentWorkSchema = z.union([
  RockdevDgtAgentCredentialValidationWorkSchema,
  RockdevDgtAgentPreviewWorkSchema,
  RockdevDgtAgentAcquisitionWorkSchema,
]);
export type RockdevDgtAgentWork = z.infer<typeof RockdevDgtAgentWorkSchema>;
