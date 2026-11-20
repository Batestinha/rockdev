import {SpatialEvidenceSchema} from '@topomare/rockexplorer/climbing/model';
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
import {
  RockdevMapCatalogV1Schema,
  RockdevMapCatalogV2Schema,
  RockdevMapCatalogV3Schema,
  RockdevMapCatalogV4Schema,
  RockdevGeoJsonAreaSchema,
} from "./rockdev-map.js";
import {
  RockdevPlaceKindSchema,
  RockdevPlaceLifecycleSchema,
  RockdevPlaceV2Schema,
  RockdevPlaceV3Schema, RockdevPlaceV4Schema, RockdevPlaceV5Schema, RockdevPhysicalKindSchema,
} from "./rockdev-places.js";
import {
  CharacteristicMutationValueSchema,
  CharacteristicReadValueSchema,
  CharacteristicKeySchema,
} from "./characteristics.js";

export const ROCKDEV_OFFLINE_CONTRACT = "topomare.rockdev.offline.v1" as const;
export const ROCKDEV_OFFLINE_V2_CONTRACT = "topomare.rockdev.offline.v2" as const;
export const ROCKDEV_OFFLINE_V3_CONTRACT = "topomare.rockdev.offline.v3" as const;
export const ROCKDEV_OFFLINE_V4_CONTRACT = "topomare.rockdev.offline.v4" as const;
export const ROCKDEV_OFFLINE_V5_CONTRACT = "topomare.rockdev.offline.v5" as const;
export const ROCKDEV_OFFLINE_V6_CONTRACT = "topomare.rockdev.offline.v6" as const;
export const ROCKDEV_OFFLINE_V8_CONTRACT = "topomare.rockdev.offline.v8" as const;
export const ROCKDEV_OFFLINE_V9_CONTRACT = "topomare.rockdev.offline.v9" as const;
export const ROCKDEV_OFFLINE_V10_CONTRACT = "topomare.rockdev.offline.v10" as const;
export const ROCKDEV_OFFLINE_SYNC_V5_CONTRACT = "topomare.rockdev.offline-sync.v5" as const;
export const ROCKDEV_OFFLINE_SYNC_V6_CONTRACT = "topomare.rockdev.offline-sync.v6" as const;
export const ROCKDEV_OFFLINE_SYNC_V7_CONTRACT = "topomare.rockdev.offline-sync.v7" as const;
export const ROCKDEV_OFFLINE_V7_CONTRACT = "topomare.rockdev.offline.v7" as const;
export const ROCKDEV_OFFLINE_SYNC_V4_CONTRACT = "topomare.rockdev.offline-sync.v4" as const;
export const ROCKDEV_FIELD_PROJECT_CONFIG_V2_CONTRACT = "topomare.rockdev.field-project-config.v2" as const;
export const ROCKDEV_FIELD_PROJECT_CONFIG_V3_CONTRACT = "topomare.rockdev.field-project-config.v3" as const;
export const ROCKDEV_FIELD_PROJECT_CONFIG_V4_CONTRACT = "topomare.rockdev.field-project-config.v4" as const;
export const ROCKDEV_OFFLINE_SYNC_V2_CONTRACT = "topomare.rockdev.offline-sync.v2" as const;
export const ROCKDEV_OFFLINE_SYNC_V3_CONTRACT = "topomare.rockdev.offline-sync.v3" as const;
export const ROCKDEV_FIELD_PROJECT_CONFIG_V1_CONTRACT =
  "topomare.rockdev.field-project-config.v1" as const;
export const ROCKDEV_MAP_PACK_V2_CONTRACT = "topomare.rockdev.map-pack.v2" as const;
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

const OfflinePlaceRenameTargetSchema = z.discriminatedUnion("referenceKind", [
  z.object({
    referenceKind: z.literal("ASSIGNED_PLACE"),
    placeId: UuidSchema,
    sourceFeatureId: UuidSchema,
    expectedAggregateRevision: z.number().int().positive().safe(),
    expectedName: z.string().trim().min(1).max(240),
  }).strict(),
  z.object({
    referenceKind: z.literal("PENDING_CREATION"),
    creationOperationId: UuidSchema,
    expectedName: z.string().trim().min(1).max(240),
  }).strict(),
]);

const OfflinePlaceRenameSchema = z.object({
  kind: z.literal("PLACE_RENAME"),
  operationId: UuidSchema,
  target: OfflinePlaceRenameTargetSchema,
  name: z.string().trim().min(1).max(240),
  observedAt: IsoDateTimeSchema,
}).strict().refine(
  (operation) => operation.target.expectedName !== operation.name,
  { path: ["name"], message: "offline rename must change the expected name" },
);

export const RockdevOfflineOperationV2Schema = z.union([
  RockdevOfflineOperationV1Schema,
  OfflinePlaceRenameSchema,
]);
export type RockdevOfflineOperationV2 = z.infer<typeof RockdevOfflineOperationV2Schema>;

export const RockdevOfflineSyncBatchV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal(ROCKDEV_OFFLINE_SYNC_V2_CONTRACT),
  batchId: UuidSchema,
  deviceId: UuidSchema,
  sequence: z.number().int().positive().safe(),
  projectId: NonEmptyIdentifierSchema,
  baseProjectVersion: z.number().int().nonnegative().safe(),
  createdAt: IsoDateTimeSchema,
  submissionState: z.literal("NEVER_ATTEMPTED"),
  operations: z.array(RockdevOfflineOperationV2Schema).min(1).max(1_000),
  objects: z.array(RockdevOfflineObjectManifestV1Schema).max(1_000),
}).strict().superRefine((batch, context) => {
  const operationIds = new Set<string>();
  const objectIds = new Set(batch.objects.map((object) => object.objectId));
  if (objectIds.size !== batch.objects.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["objects"], message: "offline object IDs must be unique" });
  }
  for (const [index, operation] of batch.operations.entries()) {
    if (operationIds.has(operation.operationId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["operations", index, "operationId"], message: "offline operation IDs must be unique" });
    }
    if (operation.kind === "PLACE_RENAME" && operation.target.referenceKind === "PENDING_CREATION") {
      if (!operationIds.has(operation.target.creationOperationId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["operations", index, "target", "creationOperationId"],
          message: "pending-place renames must follow their creation in the ordered batch",
        });
      }
    }
    operationIds.add(operation.operationId);
    const objectId = operation.kind === "PHOTO_SUBMISSION" ? operation.objectId
      : operation.kind === "TOPO_CONTRIBUTION" ? operation.recordingObjectId
        : undefined;
    if (objectId && !objectIds.has(objectId)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["operations", index], message: "offline operation references an object outside the batch manifest" });
    }
  }
});
export type RockdevOfflineSyncBatchV2 = z.infer<typeof RockdevOfflineSyncBatchV2Schema>;

const OfflinePlaceReferenceV3Schema = z.discriminatedUnion("referenceKind", [
  z.object({
    referenceKind: z.literal("ASSIGNED_PLACE"),
    placeId: UuidSchema,
    sourceFeatureId: UuidSchema,
    expectedAggregateRevision: z.number().int().positive().safe(),
    expectedGeometryRevision: z.number().int().positive().safe(),
  }).strict(),
  z.object({
    referenceKind: z.literal("EARLIER_IN_BATCH"),
    creationOperationId: UuidSchema,
  }).strict(),
]);
export type RockdevOfflinePlaceReferenceV3 = z.infer<
  typeof OfflinePlaceReferenceV3Schema
>;

const OfflinePlaceCreateV3Schema = z.object({
  kind: z.literal("PLACE_CREATE"),
  operationId: UuidSchema,
  featureId: UuidSchema,
  placeKind: RockdevPlaceKindSchema,
  parent: OfflinePlaceReferenceV3Schema.nullable(),
  name: z.string().trim().min(1).max(240),
  lifecycle: RockdevPlaceLifecycleSchema.default("DEVELOPMENT_STARTED"),
  notes: z.string().trim().max(10_000).optional(),
  location: GeoJsonPointSchema,
  observedAt: IsoDateTimeSchema,
}).strict().superRefine((operation, context) => {
  if ((operation.placeKind === "REGION") !== (operation.parent === null)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["parent"],
      message: "offline Regions have no parent and every other place requires one",
    });
  }
  if (operation.placeKind !== "BOULDER" && operation.notes !== undefined) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["notes"],
      message: "offline notes apply only to Boulders",
    });
  }
});

const OfflinePlaceMutationV3TargetSchema = OfflinePlaceReferenceV3Schema;

const OfflinePlaceRenameV3Schema = z.object({
  kind: z.literal("PLACE_RENAME"),
  operationId: UuidSchema,
  target: OfflinePlaceMutationV3TargetSchema,
  expectedName: z.string().trim().min(1).max(240),
  name: z.string().trim().min(1).max(240),
  observedAt: IsoDateTimeSchema,
}).strict().refine((operation) => operation.expectedName !== operation.name, {
  path: ["name"],
  message: "offline rename must change the expected name",
});

const OfflinePlaceTransitionV3Schema = z.object({
  kind: z.literal("PLACE_TRANSITION"),
  operationId: UuidSchema,
  target: OfflinePlaceMutationV3TargetSchema,
  lifecycle: RockdevPlaceLifecycleSchema,
  reason: z.string().trim().min(1).max(2_000),
  observedAt: IsoDateTimeSchema,
}).strict();

const OfflineBoulderPositionV3Schema = z.object({
  kind: z.literal("BOULDER_POSITION"),
  operationId: UuidSchema,
  target: OfflinePlaceMutationV3TargetSchema,
  location: GeoJsonPointSchema,
  positionSource: z.enum(["MANUAL", "GPS"]),
  accuracyMetres: SpatialEvidenceSchema.innerType().shape.horizontalUncertaintyMetres.unwrap().optional(),
  observedAt: IsoDateTimeSchema,
}).strict();

const OfflineBoulderPhotoV3Schema = z.object({
  kind: z.literal("BOULDER_PHOTO_SUBMISSION"),
  operationId: UuidSchema,
  featureId: UuidSchema,
  boulder: OfflinePlaceReferenceV3Schema,
  objectId: UuidSchema,
  capturedAt: IsoDateTimeSchema,
  width: z.number().int().positive().max(2_147_483_647),
  height: z.number().int().positive().max(2_147_483_647),
}).strict();

const OfflineTopoContributionV3Schema = OfflineTopoContributionSchema.omit({ siteId: true }).extend({
  kind: z.literal("TOPO_CONTRIBUTION"),
  place: OfflinePlaceReferenceV3Schema,
}).strict();

// Several operation schemas carry operation-local refinements. Zod wraps those
// objects in effects, so a plain union preserves the refinements while the
// literal `kind` members still provide a discriminated TypeScript union.
export const RockdevOfflineOperationV3Schema = z.union([
  OfflinePlaceCreateV3Schema,
  OfflinePlaceRenameV3Schema,
  OfflinePlaceTransitionV3Schema,
  OfflineBoulderPositionV3Schema,
  OfflineBoulderPhotoV3Schema,
  OfflineTopoContributionV3Schema,
]);
export type RockdevOfflineOperationV3 = z.infer<typeof RockdevOfflineOperationV3Schema>;

export const RockdevOfflineSyncBatchV3Schema = z.object({
  schemaVersion: z.literal(3),
  contract: z.literal(ROCKDEV_OFFLINE_SYNC_V3_CONTRACT),
  batchId: UuidSchema,
  deviceId: UuidSchema,
  sequence: z.number().int().positive().safe(),
  projectId: NonEmptyIdentifierSchema,
  baseProjectVersion: z.number().int().nonnegative().safe(),
  createdAt: IsoDateTimeSchema,
  submissionState: z.literal("NEVER_ATTEMPTED"),
  operations: z.array(RockdevOfflineOperationV3Schema).min(1).max(1_000),
  objects: z.array(RockdevOfflineObjectManifestV1Schema).max(1_000),
}).strict().superRefine(validateOrderedOfflineBatch);
export type RockdevOfflineSyncBatchV3 = z.infer<typeof RockdevOfflineSyncBatchV3Schema>;

// New work is explicitly tied to field-v3. Retained v3 batches keep their
// original bytes and schema; widening their parent semantics would alter proof.
export const RockdevOfflineOperationV4Schema = z.union([
  OfflinePlaceCreateV3Schema.innerType().superRefine((operation, context) => {
    if (operation.placeKind === "REGION" && operation.parent !== null) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["parent"], message: "Regions have no parent" });
    }
    if (operation.placeKind !== "BOULDER" && operation.notes !== undefined) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["notes"], message: "Notes apply only to Boulders" });
    }
  }),
  OfflinePlaceRenameV3Schema, OfflinePlaceTransitionV3Schema, OfflineBoulderPositionV3Schema,
  OfflineBoulderPhotoV3Schema, OfflineTopoContributionV3Schema,
]);
export type RockdevOfflineOperationV4 = z.infer<typeof RockdevOfflineOperationV4Schema>;
export const RockdevOfflineSyncBatchV4Schema = RockdevOfflineSyncBatchV3Schema.innerType().extend({
  schemaVersion: z.literal(4), contract: z.literal(ROCKDEV_OFFLINE_SYNC_V4_CONTRACT),
  fieldSchemaVersion: z.literal("rockdev-field-v3"),
  operations: z.array(RockdevOfflineOperationV4Schema).min(1).max(1_000),
}).strict().superRefine(validateOrderedOfflineBatch);
export type RockdevOfflineSyncBatchV4 = z.infer<typeof RockdevOfflineSyncBatchV4Schema>;
export const RockdevOfflineOperationV5Schema = z.union([
  OfflinePlaceCreateV3Schema.innerType().extend({featureKind:RockdevPhysicalKindSchema.optional(),lifecycle:RockdevPlaceLifecycleSchema.optional()})
  .transform(operation=>({...operation,lifecycle:operation.lifecycle??("DEVELOPMENT_STARTED" as const)})).superRefine((operation,context)=>{
    if(["REGION","SEARCH_AREA"].includes(operation.placeKind)&&operation.parent!==null)context.addIssue({code:"custom",message:"Regions and search areas have no parent"});
    if(operation.placeKind!=="BOULDER"&&(operation.notes!==undefined||operation.featureKind!==undefined))context.addIssue({code:"custom",message:"Physical type and notes belong to physical objects"});
    if(['REGION','AREA','SECTOR'].includes(operation.placeKind)&&!['DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED'].includes(operation.lifecycle))context.addIssue({code:'custom',message:'Groups use derived Early or Advanced stages'});
    if(operation.placeKind==='SEARCH_AREA'&&!['DEVELOPMENT_STARTED','BUSTED'].includes(operation.lifecycle))context.addIssue({code:"custom",message:"Search areas can only be active or busted"});
  }),
  OfflinePlaceRenameV3Schema, OfflinePlaceTransitionV3Schema.extend({reason:z.string().trim().max(2000).optional()}),
  OfflineBoulderPositionV3Schema, OfflineBoulderPhotoV3Schema, OfflineTopoContributionV3Schema,
]);
export type RockdevOfflineOperationV5 = z.infer<typeof RockdevOfflineOperationV5Schema>;
export const RockdevOfflineSyncBatchV5Schema = RockdevOfflineSyncBatchV4Schema.innerType().extend({
  schemaVersion:z.literal(5),contract:z.literal(ROCKDEV_OFFLINE_SYNC_V5_CONTRACT),fieldSchemaVersion:z.literal("rockdev-field-v4"),
  operations:z.array(RockdevOfflineOperationV5Schema).min(1).max(1000),
}).strict().superRefine(validateOrderedOfflineBatch);
export type RockdevOfflineSyncBatchV5=z.infer<typeof RockdevOfflineSyncBatchV5Schema>;

const OfflineCharacteristicPatchFields = {
  expectedRevision: z.number().int().positive().safe(),
  observedAt: IsoDateTimeSchema,
  upsert: z.array(CharacteristicMutationValueSchema).max(32),
  remove: z.array(CharacteristicKeySchema.exclude(["APPROACH_DISTANCE"])).max(32),
} as const;

function validateOfflineCharacteristicPatch(
  patch: { upsert: Array<{key:string}>; remove: string[] },
  context: z.RefinementCtx,
  applicable: readonly string[],
): void {
  const upserts=patch.upsert.map(value=>value.key);
  if (upserts.length+patch.remove.length===0) context.addIssue({code:"custom",message:"Characteristic patch cannot be empty"});
  if (new Set(upserts).size!==upserts.length || new Set(patch.remove).size!==patch.remove.length)
    context.addIssue({code:"custom",message:"Characteristic patch keys must be unique"});
  if (upserts.some(key=>patch.remove.includes(key))) context.addIssue({code:"custom",message:"A characteristic cannot be upserted and removed together"});
  if ([...upserts,...patch.remove].some(key=>!applicable.includes(key)))
    context.addIssue({code:"custom",message:"Characteristic does not apply to this offline subject"});
}

export const OfflinePlaceCharacteristicsPatchV6Schema = z.object({
  kind: z.literal("PLACE_CHARACTERISTICS_PATCH"),
  operationId: UuidSchema,
  target: OfflinePlaceReferenceV3Schema,
  ...OfflineCharacteristicPatchFields,
}).strict().superRefine((operation,context)=>validateOfflineCharacteristicPatch(
  operation,context,["TIDE_DEPENDENT"],
)).superRefine((operation,context)=>{
  if(operation.target.referenceKind==="ASSIGNED_PLACE"&&
      operation.expectedRevision!==operation.target.expectedAggregateRevision)
    context.addIssue({code:"custom",path:["expectedRevision"],
      message:"Assigned place characteristic revision must match its retained target revision"});
});

export const OfflineProblemCharacteristicsPatchV6Schema = z.object({
  kind: z.literal("PROBLEM_CHARACTERISTICS_PATCH"),
  operationId: UuidSchema,
  problemId: UuidSchema,
  expectedRevision: z.number().int().positive().safe(),
  observedAt: IsoDateTimeSchema,
  upsert: z.array(CharacteristicMutationValueSchema).max(32),
  remove: z.array(CharacteristicKeySchema.exclude(["APPROACH_DISTANCE"])).max(32),
}).strict().superRefine((operation,context)=>validateOfflineCharacteristicPatch(
  operation,context,["LANDING","HIGHBALL","TIDE_DEPENDENT"],
));

export const RockdevOfflineOperationV6Schema = z.union([
  RockdevOfflineOperationV5Schema,
  OfflinePlaceCharacteristicsPatchV6Schema,
  OfflineProblemCharacteristicsPatchV6Schema,
]);
export type RockdevOfflineOperationV6 = z.infer<typeof RockdevOfflineOperationV6Schema>;

export const RockdevOfflineSyncBatchV6Schema = RockdevOfflineSyncBatchV5Schema.innerType().extend({
  schemaVersion:z.literal(6), contract:z.literal(ROCKDEV_OFFLINE_SYNC_V6_CONTRACT),
  fieldSchemaVersion:z.literal("rockdev-field-v5"),
  operations:z.array(RockdevOfflineOperationV6Schema).min(1).max(1000),
}).strict().superRefine((batch,context)=>{
  const operationIds=new Set<string>();
  const creationIds=new Set<string>();
  for(const [index,operation] of batch.operations.entries()) {
    if(operationIds.has(operation.operationId))context.addIssue({code:"custom",path:["operations",index,"operationId"],message:"Offline operation IDs must be unique"});
    operationIds.add(operation.operationId);
    if(operation.kind==="PLACE_CREATE")creationIds.add(operation.operationId);
    if(operation.kind==="PLACE_CHARACTERISTICS_PATCH"&&operation.target.referenceKind==="EARLIER_IN_BATCH"&&!creationIds.has(operation.target.creationOperationId))
      context.addIssue({code:"custom",path:["operations",index,"target"],message:"Earlier-in-batch characteristic targets must follow their place creation"});
  }
  validateOrderedOfflineBatch({operations:batch.operations.filter((operation): operation is RockdevOfflineOperationV5 =>
    operation.kind!=="PLACE_CHARACTERISTICS_PATCH"&&operation.kind!=="PROBLEM_CHARACTERISTICS_PATCH"),objects:batch.objects},context);
});
export type RockdevOfflineSyncBatchV6=z.infer<typeof RockdevOfflineSyncBatchV6Schema>;

function replaceOfflineReferenceKind(value: unknown, from: string, to: string): unknown {
  if (Array.isArray(value)) return value.map((item) => replaceOfflineReferenceKind(item, from, to));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    key === "referenceKind" && item === from ? to : replaceOfflineReferenceKind(item, from, to)]));
}

const RockdevOfflineSyncBatchV7EnvelopeSchema = RockdevOfflineSyncBatchV6Schema.innerType().omit({
  schemaVersion: true, contract: true, fieldSchemaVersion: true, operations: true,
}).extend({
  schemaVersion: z.literal(7),
  contract: z.literal(ROCKDEV_OFFLINE_SYNC_V7_CONTRACT),
  fieldSchemaVersion: z.literal("rockdev-field-v6"),
  operations: z.array(z.unknown()).min(1).max(1_000),
}).strict();

export const RockdevOfflineSyncBatchV7RetainedSchema = RockdevOfflineSyncBatchV6Schema.innerType().extend({
  schemaVersion: z.literal(7),
  contract: z.literal(ROCKDEV_OFFLINE_SYNC_V7_CONTRACT),
  fieldSchemaVersion: z.literal("rockdev-field-v6"),
  operations: z.array(RockdevOfflineOperationV6Schema).min(1).max(1_000),
}).strict();

export const RockdevOfflineSyncBatchV7Schema = RockdevOfflineSyncBatchV7EnvelopeSchema.transform((batch, context) => {
  const encoded = JSON.stringify(batch.operations);
  if (encoded.includes('"referenceKind":"ASSIGNED_PLACE"')) {
    context.addIssue({ code: "custom", path: ["operations"], message: "sync v7 does not grant assignment-based references" });
    return z.NEVER;
  }
  const candidate = {
    ...batch,
    schemaVersion: 6,
    contract: ROCKDEV_OFFLINE_SYNC_V6_CONTRACT,
    fieldSchemaVersion: "rockdev-field-v5",
    operations: replaceOfflineReferenceKind(batch.operations, "PROJECTED_PLACE", "ASSIGNED_PLACE"),
  };
  const parsed = RockdevOfflineSyncBatchV6Schema.safeParse(candidate);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) context.addIssue({ ...issue, path: issue.path });
    return z.NEVER;
  }
  return {
    ...parsed.data,
    schemaVersion: 7 as const,
    contract: ROCKDEV_OFFLINE_SYNC_V7_CONTRACT,
    fieldSchemaVersion: "rockdev-field-v6" as const,
    operations: replaceOfflineReferenceKind(parsed.data.operations, "ASSIGNED_PLACE", "PROJECTED_PLACE") as RockdevOfflineOperationV7[],
  };
});
type ReplaceAssignedReference<T> = T extends readonly (infer Item)[] ? ReplaceAssignedReference<Item>[]
  : T extends { referenceKind: "ASSIGNED_PLACE" }
    ? Omit<T, "referenceKind" | "assignmentId"> & { referenceKind: "PROJECTED_PLACE" }
    : T extends object ? { [Key in keyof T]: ReplaceAssignedReference<T[Key]> } : T;
export type RockdevOfflineOperationV7 = ReplaceAssignedReference<RockdevOfflineOperationV6>;
export type RockdevOfflineSyncBatchV7 = z.infer<typeof RockdevOfflineSyncBatchV7Schema>;
export type RockdevOfflineSyncBatchV7Retained = z.infer<typeof RockdevOfflineSyncBatchV7RetainedSchema>;
export function retainRockdevOfflineSyncBatchV7(batch: RockdevOfflineSyncBatchV7): RockdevOfflineSyncBatchV7Retained {
  return RockdevOfflineSyncBatchV7RetainedSchema.parse({
    ...batch,
    operations: replaceOfflineReferenceKind(batch.operations, "PROJECTED_PLACE", "ASSIGNED_PLACE"),
  });
}
export const RockdevRetainedOfflineSyncBatchSchema = z.union([
  RockdevOfflineSyncBatchV3Schema, RockdevOfflineSyncBatchV4Schema, RockdevOfflineSyncBatchV5Schema,
  RockdevOfflineSyncBatchV6Schema, RockdevOfflineSyncBatchV7RetainedSchema,
]);
export type RockdevRetainedOfflineSyncBatch = z.infer<typeof RockdevRetainedOfflineSyncBatchSchema>;

function validateOrderedOfflineBatch(
  batch: { operations: (RockdevOfflineOperationV3 | RockdevOfflineOperationV5)[]; objects: RockdevOfflineObjectManifestV1[] },
  context: z.RefinementCtx,
): void {
  const operationIds = new Set<string>();
  const creationKinds = new Map<string, z.infer<typeof RockdevPlaceKindSchema>>();
  const objectIds = new Set(batch.objects.map((object) => object.objectId));
  if (objectIds.size !== batch.objects.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["objects"],
      message: "offline object IDs must be unique",
    });
  }
  for (const [index, operation] of batch.operations.entries()) {
    if (operationIds.has(operation.operationId)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["operations", index, "operationId"],
        message: "offline operation IDs must be unique",
      });
    }
    const references = operation.kind === "PLACE_CREATE"
      ? operation.parent ? [operation.parent] : []
      : operation.kind === "BOULDER_PHOTO_SUBMISSION" ? [operation.boulder]
        : operation.kind === "TOPO_CONTRIBUTION" ? [operation.place]
          : [operation.target];
    for (const reference of references) {
      if (reference.referenceKind === "EARLIER_IN_BATCH" &&
          !creationKinds.has(reference.creationOperationId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["operations", index],
          message: "earlier-in-batch references must follow their place creation",
        });
      }
    }
    if (operation.kind === "PLACE_CREATE") {
      if (operation.parent?.referenceKind === "EARLIER_IN_BATCH") {
        const parentKind = creationKinds.get(operation.parent.creationOperationId);
        const validParent = operation.placeKind === "AREA"
          ? parentKind === "REGION" || parentKind === "AREA"
          : operation.placeKind === "SECTOR"
            ? parentKind === "AREA" || parentKind === "SECTOR"
            : operation.placeKind === "BOULDER" && parentKind === "SECTOR";
        if (!validParent) {
          context.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["operations", index, "parent"],
            message: "earlier-in-batch parent kind is invalid for the created place",
          });
        }
      }
      creationKinds.set(operation.operationId, operation.placeKind);
    }
    if (operation.kind === "BOULDER_POSITION" &&
        operation.target.referenceKind === "EARLIER_IN_BATCH" &&
        creationKinds.get(operation.target.creationOperationId) !== "BOULDER") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["operations", index, "target"],
        message: "offline Boulder positioning requires an earlier Boulder creation",
      });
    }
    if (operation.kind === "BOULDER_PHOTO_SUBMISSION") {
      if (!objectIds.has(operation.objectId)) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["operations", index, "objectId"],
          message: "offline photo references an object outside the batch manifest",
        });
      }
      if (operation.boulder.referenceKind === "EARLIER_IN_BATCH" &&
          creationKinds.get(operation.boulder.creationOperationId) !== "BOULDER") {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["operations", index, "boulder"],
          message: "offline photos require an earlier Boulder creation",
        });
      }
    }
    if (operation.kind === "TOPO_CONTRIBUTION" && !objectIds.has(operation.recordingObjectId)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["operations", index, "recordingObjectId"],
        message: "offline topo references an object outside the batch manifest",
      });
    }
    if (operation.kind === "TOPO_CONTRIBUTION" &&
        operation.place.referenceKind === "EARLIER_IN_BATCH" &&
        creationKinds.get(operation.place.creationOperationId) !== "BOULDER") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["operations", index, "place"],
        message: "offline topo work requires an earlier Boulder creation",
      });
    }
    operationIds.add(operation.operationId);
  }

}

export const RockdevOfflineBatchCancellationRequestSchema = z.object({
  mutationId: UuidSchema,
  creationOperationId: UuidSchema,
}).strict();
export type RockdevOfflineBatchCancellationRequest = z.infer<
  typeof RockdevOfflineBatchCancellationRequestSchema
>;

export const RockdevOfflineBatchCancellationResponseSchema = z.object({
  batchId: UuidSchema,
  cancelledOperationIds: z.array(UuidSchema).min(1).max(1_001),
  cancelledAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevOfflineBatchCancellationResponse = z.infer<
  typeof RockdevOfflineBatchCancellationResponseSchema
>;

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

export const RockdevPlaceFieldAssignmentV2Schema = z.object({
  assignmentId: UuidSchema,
  placeId: UuidSchema,
  placeKind: z.enum(["REGION", "AREA", "SECTOR", "BOULDER", "SEARCH_AREA"]),
  projectId: NonEmptyIdentifierSchema,
  sourceFeatureId: UuidSchema,
  projectionId: UuidSchema.optional(),
  assignedAt: IsoDateTimeSchema,
  expiresAt: IsoDateTimeSchema.optional(),
}).strict();
export type RockdevPlaceFieldAssignmentV2 = z.infer<
  typeof RockdevPlaceFieldAssignmentV2Schema
>;

export const RockdevFieldProjectConfigV1Schema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_FIELD_PROJECT_CONFIG_V1_CONTRACT),
  projectId: NonEmptyIdentifierSchema,
  projectPath: z.string().trim().regex(/^[^/\s]+\/[^/\s]+$/u),
  fieldSchemaVersion: z.literal("rockdev-field-v2"),
  acceptsNewWork: z.literal(true),
}).strict();
export type RockdevFieldProjectConfigV1 = z.infer<
  typeof RockdevFieldProjectConfigV1Schema
>;

export const RockdevFieldProjectConfigV2Schema = RockdevFieldProjectConfigV1Schema.extend({
  schemaVersion: z.literal(2), contract: z.literal(ROCKDEV_FIELD_PROJECT_CONFIG_V2_CONTRACT),
  fieldSchemaVersion: z.literal("rockdev-field-v3"),
}).strict();
export type RockdevFieldProjectConfigV2 = z.infer<typeof RockdevFieldProjectConfigV2Schema>;
export const RockdevFieldProjectConfigV3Schema = RockdevFieldProjectConfigV1Schema.extend({
  schemaVersion: z.literal(3), contract: z.literal(ROCKDEV_FIELD_PROJECT_CONFIG_V3_CONTRACT),
  fieldSchemaVersion: z.literal("rockdev-field-v4"),
}).strict();
export type RockdevFieldProjectConfigV3 = z.infer<typeof RockdevFieldProjectConfigV3Schema>;
export const RockdevFieldProjectConfigV4Schema = RockdevFieldProjectConfigV1Schema.extend({
  schemaVersion: z.literal(4), contract: z.literal(ROCKDEV_FIELD_PROJECT_CONFIG_V4_CONTRACT),
  fieldSchemaVersion: z.literal("rockdev-field-v5"),
}).strict();
export type RockdevFieldProjectConfigV4 = z.infer<typeof RockdevFieldProjectConfigV4Schema>;

export const RockdevPlaceFieldAssignmentCreateRequestSchema = z.object({
  assignmentId: UuidSchema,
  placeId: UuidSchema,
  actorUserId: UuidSchema,
  expiresAt: IsoDateTimeSchema.optional(),
}).strict();
export type RockdevPlaceFieldAssignmentCreateRequest = z.infer<
  typeof RockdevPlaceFieldAssignmentCreateRequestSchema
>;

export const RockdevPlaceFieldAssignmentMutationResponseSchema = z.object({
  assignment: RockdevPlaceFieldAssignmentV2Schema.extend({
    actorUserId: UuidSchema,
    revokedAt: IsoDateTimeSchema.optional(),
  }).strict(),
  replayed: z.boolean(),
}).strict();
export type RockdevPlaceFieldAssignmentMutationResponse = z.infer<
  typeof RockdevPlaceFieldAssignmentMutationResponseSchema
>;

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

const PmtilesHeaderBindingSchema = z.object({
  specVersion: z.number().int().min(3).max(3),
  rootOffset: z.number().int().nonnegative().safe(),
  rootLength: z.number().int().positive().safe(),
  tileDataOffset: z.number().int().nonnegative().safe(),
  tileDataLength: z.number().int().nonnegative().safe(),
  minimumZoom: z.number().int().min(0).max(19),
  maximumZoom: z.number().int().min(0).max(19),
}).strict();

const MapPackV2SourceBindingSchema = z.object({
  sourceId: NonEmptyIdentifierSchema,
  sourceVersion: NonEmptyIdentifierSchema,
  role: z.enum(["IMAGERY_BASEMAP", "GEOLOGY_OVERLAY"]),
  path: z.enum(["maps/imagery.pmtiles", "maps/geology.pmtiles"]),
  sha256: Sha256Schema,
  byteSize: z.number().int().positive().max(8_589_934_592),
  header: PmtilesHeaderBindingSchema,
  attribution: z.object({ text: z.string().trim().min(1).max(240), url: z.string().url() }).strict(),
  useRestrictions: z.array(z.literal("NON_COMMERCIAL")).max(1),
}).strict();

export const RockdevMapPackManifestV2BundleSchema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal(ROCKDEV_MAP_PACK_V2_CONTRACT),
  catalogVersion: NonEmptyIdentifierSchema,
  bounds: z.object({
    west: z.number().min(-180).max(180),
    south: z.number().min(-90).max(90),
    east: z.number().min(-180).max(180),
    north: z.number().min(-90).max(90),
  }).strict().refine((bounds) => bounds.west < bounds.east && bounds.south < bounds.north),
  entries: z.union([z.tuple([
    z.literal("manifest.json"),
    z.literal("maps/imagery.pmtiles"),
    z.literal("maps/geology.pmtiles"),
  ]), z.tuple([z.literal("manifest.json"), z.literal("maps/imagery.pmtiles")])]),
  sources: z.union([z.tuple([MapPackV2SourceBindingSchema, MapPackV2SourceBindingSchema]),
    z.tuple([MapPackV2SourceBindingSchema])]),
  usageClass: z.enum(["COMMERCIAL", "NON_COMMERCIAL"]),
  createdAt: IsoDateTimeSchema,
  manifestSha256: Sha256Schema,
}).strict().superRefine((manifest, context) => {
  const [imagery, geology] = manifest.sources;
  if (imagery.role !== "IMAGERY_BASEMAP" || imagery.path !== "maps/imagery.pmtiles") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["sources", 0], message: "first v2 map-pack source must be imagery" });
  }
  if (manifest.entries.length !== manifest.sources.length + 1) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["entries"], message: "map-pack entries must exactly match its sources" });
  }
  if (geology && (geology.role !== "GEOLOGY_OVERLAY" || geology.path !== "maps/geology.pmtiles" ||
      geology.sourceId === imagery.sourceId || !geology.useRestrictions.includes("NON_COMMERCIAL"))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["sources", 1], message: "second v2 map-pack source must be non-commercial geology" });
  }
  if (manifest.sources.some((source) => source.useRestrictions.includes("NON_COMMERCIAL")) &&
      manifest.usageClass !== "NON_COMMERCIAL") {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["usageClass"], message: "map-pack usage must preserve source restrictions" });
  }
});
export type RockdevMapPackManifestV2Bundle = z.infer<
  typeof RockdevMapPackManifestV2BundleSchema
>;

export const RockdevPortableMapPackCreateV2RequestSchema = z.object({
  requestId: UuidSchema,
  catalogVersion: NonEmptyIdentifierSchema,
  imagerySourceId: NonEmptyIdentifierSchema,
  geologySourceId: NonEmptyIdentifierSchema.optional(),
}).strict();
export type RockdevPortableMapPackCreateV2Request = z.infer<
  typeof RockdevPortableMapPackCreateV2RequestSchema
>;

export const RockdevPortableMapPackV2Schema = z.object({
  packId: UuidSchema,
  requestId: UuidSchema,
  state: RockdevPortableMapPackStateSchema,
  catalogVersion: NonEmptyIdentifierSchema,
  imagerySourceId: NonEmptyIdentifierSchema,
  geologySourceId: NonEmptyIdentifierSchema.optional(),
  outerSha256: Sha256Schema.optional(),
  byteSize: z.number().int().nonnegative().max(17_179_869_184),
  fileName: z.string().regex(/^rockdev-arrabida-[a-f0-9]{64}\.rockdev-map-pack$/u).optional(),
  manifest: RockdevMapPackManifestV2BundleSchema.optional(),
  failureCode: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u).optional(),
  requestedAt: IsoDateTimeSchema,
  completedAt: IsoDateTimeSchema.optional(),
}).strict().superRefine((pack, context) => {
  const complete = pack.outerSha256 !== undefined && pack.fileName !== undefined && pack.manifest !== undefined;
  if ((pack.state === "READY") !== complete) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "only ready v2 map packs expose their immutable bundle" });
  }
  if (pack.outerSha256 && pack.fileName && !pack.fileName.includes(pack.outerSha256)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["fileName"], message: "v2 map-pack filename must bind the outer SHA-256" });
  }
  if (pack.state === "FAILED" && !pack.failureCode) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["failureCode"], message: "failed v2 map packs require a sanitized failure code" });
  }
});
export type RockdevPortableMapPackV2 = z.infer<typeof RockdevPortableMapPackV2Schema>;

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

export const RockdevOfflineWorkspaceManifestV4Schema = z.object({
  schemaVersion: z.literal(4),
  contract: z.literal(ROCKDEV_OFFLINE_V4_CONTRACT),
  generatedAt: IsoDateTimeSchema,
  projectId: NonEmptyIdentifierSchema,
  projectVersion: z.number().int().nonnegative().safe(),
  assignments: z.array(RockdevFieldAssignmentV1Schema).max(10_000),
  placeAssignments: z.array(RockdevPlaceFieldAssignmentV2Schema).max(10_000),
  mapCatalog: RockdevMapCatalogV3Schema,
  placeHierarchy: z.object({
    rootPlaceIds: z.array(UuidSchema).max(1_000),
    places: z.array(RockdevPlaceV2Schema).max(50_000),
    coverage: RockdevGeoJsonAreaSchema,
    generatedAt: IsoDateTimeSchema,
  }).strict(),
  limits: z.object({
    maximumPortablePackBytes: z.literal(17_179_869_184),
    maximumPortablePackEntries: z.literal(3),
    maximumRegionalCacheTiles: z.literal(20_000),
    maximumPackZoom: z.literal(19),
    portablePackRetentionDays: z.literal(7),
    routingGraphMaximumBytes: z.literal(67_108_864),
    mobileDataAllowedByDefault: z.literal(false),
  }).strict(),
}).strict().superRefine((workspace, context) => {
  const placeById = new Map(
    workspace.placeHierarchy.places.map((place) => [place.placeId, place] as const),
  );
  const ids = new Set(placeById.keys());
  if (ids.size !== workspace.placeHierarchy.places.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["placeHierarchy", "places"], message: "offline place IDs must be unique" });
  }
  for (const [index, rootId] of workspace.placeHierarchy.rootPlaceIds.entries()) {
    const root = placeById.get(rootId);
    if (!root || root.kind !== "REGION" || root.parentPlaceId !== null) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["placeHierarchy", "rootPlaceIds", index], message: "offline hierarchy roots must identify Regions" });
    }
  }
  for (const [index, assignment] of workspace.placeAssignments.entries()) {
    const place = placeById.get(assignment.placeId);
    if (!place || place.kind !== assignment.placeKind ||
        place?.source !== "MERGIN") {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["placeAssignments", index, "placeId"],
        message: "offline place assignments must reference matching Mergin places in the hierarchy",
      });
    }
  }
});
export type RockdevOfflineWorkspaceManifestV4 = z.infer<
  typeof RockdevOfflineWorkspaceManifestV4Schema
>;

export const RockdevOfflineWorkspaceManifestV5Schema = z.object({
  schemaVersion: z.literal(5),
  contract: z.literal(ROCKDEV_OFFLINE_V5_CONTRACT),
  fieldSchemaVersion: z.literal("rockdev-field-v2"),
  generatedAt: IsoDateTimeSchema,
  projectId: NonEmptyIdentifierSchema,
  projectVersion: z.number().int().nonnegative().safe(),
  assignments: z.array(RockdevFieldAssignmentV1Schema).max(10_000),
  placeAssignments: z.array(RockdevPlaceFieldAssignmentV2Schema).max(10_000),
  mapCatalog: z.union([
    RockdevMapCatalogV1Schema,
    RockdevMapCatalogV2Schema,
    RockdevMapCatalogV3Schema,
  ]),
  placeHierarchy: z.object({
    rootPlaceIds: z.array(UuidSchema).max(1_000),
    places: z.array(RockdevPlaceV2Schema).max(50_000),
    coverage: RockdevGeoJsonAreaSchema.optional(),
    generatedAt: IsoDateTimeSchema,
  }).strict(),
  limits: z.object({
    maximumPortablePackBytes: z.literal(17_179_869_184),
    maximumPortablePackEntries: z.literal(3),
    maximumRegionalCacheTiles: z.literal(20_000),
    maximumPackZoom: z.literal(19),
    portablePackRetentionDays: z.literal(7),
    routingGraphMaximumBytes: z.literal(67_108_864),
    mobileDataAllowedByDefault: z.literal(false),
  }).strict(),
}).strict().superRefine((workspace, context) => {
  const placeById = new Map(
    workspace.placeHierarchy.places.map((place) => [place.placeId, place] as const),
  );
  if (placeById.size !== workspace.placeHierarchy.places.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["placeHierarchy", "places"],
      message: "offline place IDs must be unique",
    });
  }
  for (const [index, rootId] of workspace.placeHierarchy.rootPlaceIds.entries()) {
    const root = placeById.get(rootId);
    if (!root || root.kind !== "REGION" || root.parentPlaceId !== null) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["placeHierarchy", "rootPlaceIds", index],
        message: "offline hierarchy roots must identify Regions",
      });
    }
  }
  for (const [index, assignment] of workspace.placeAssignments.entries()) {
    const place = placeById.get(assignment.placeId);
    if (!place || place.kind !== assignment.placeKind ||
        (place.source === "DIRECT" && assignment.projectionId === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["placeAssignments", index, "placeId"],
        message: "direct place assignments require a matching retained field projection",
      });
    }
  }
});
export type RockdevOfflineWorkspaceManifestV5 = z.infer<
  typeof RockdevOfflineWorkspaceManifestV5Schema
>;

// A migrated device may have no current map catalog until its next online refresh.
// It can still inspect and synchronize retained place work; older map codecs never run.
export const RockdevOfflineWorkspaceManifestV6Schema = RockdevOfflineWorkspaceManifestV5Schema
  .innerType().omit({ assignments: true }).extend({
    schemaVersion: z.literal(6),
    contract: z.literal(ROCKDEV_OFFLINE_V6_CONTRACT),
    mapCatalog: RockdevMapCatalogV3Schema.nullable(),
  }).strict().superRefine((workspace, context) => {
  const placeById = new Map(
    workspace.placeHierarchy.places.map((place) => [place.placeId, place] as const),
  );
  if (placeById.size !== workspace.placeHierarchy.places.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["placeHierarchy", "places"],
      message: "offline place IDs must be unique",
    });
  }
  for (const [index, rootId] of workspace.placeHierarchy.rootPlaceIds.entries()) {
    const root = placeById.get(rootId);
    if (!root || root.kind !== "REGION" || root.parentPlaceId !== null) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["placeHierarchy", "rootPlaceIds", index],
        message: "offline hierarchy roots must identify Regions",
      });
    }
  }
  for (const [index, assignment] of workspace.placeAssignments.entries()) {
    const place = placeById.get(assignment.placeId);
    if (!place || place.kind !== assignment.placeKind ||
        (place.source === "DIRECT" && assignment.projectionId === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["placeAssignments", index, "placeId"],
        message: "direct place assignments require a matching retained field projection",
      });
    }
  }
  for (const [index, assignment] of workspace.placeAssignments.entries()) {
    if (assignment.projectId !== workspace.projectId) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["placeAssignments", index, "projectId"],
        message: "offline assignments must belong to this workspace project",
      });
    }
  }
});
export type RockdevOfflineWorkspaceManifestV6 = z.infer<
  typeof RockdevOfflineWorkspaceManifestV6Schema
>;

export const RockdevOfflineWorkspaceManifestV7Schema = RockdevOfflineWorkspaceManifestV6Schema.innerType().extend({
  limits: RockdevOfflineWorkspaceManifestV6Schema.innerType().shape.limits.extend({
    maximumPortablePackEntries: z.literal(58),
  }).strict(),
  schemaVersion: z.literal(7), contract: z.literal(ROCKDEV_OFFLINE_V7_CONTRACT),
  fieldSchemaVersion: z.literal("rockdev-field-v3"),
  projectId: NonEmptyIdentifierSchema.nullable(),
  projectVersion: z.number().int().nonnegative().safe().nullable(),
  mapCatalog: RockdevMapCatalogV4Schema.nullable(),
  placeHierarchy: RockdevOfflineWorkspaceManifestV6Schema.innerType().shape.placeHierarchy.extend({
    rootPlaceIds: z.array(UuidSchema).max(50_000),
    places: z.array(RockdevPlaceV3Schema).max(50_000),
    truncated: z.boolean(),
  }).strict(),
}).strict().superRefine((workspace, context) => {
  const placeById = new Map(
    workspace.placeHierarchy.places.map((place) => [place.placeId, place] as const),
  );
  if (placeById.size !== workspace.placeHierarchy.places.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["placeHierarchy", "places"],
      message: "offline place IDs must be unique",
    });
  }
  for (const [index, rootId] of workspace.placeHierarchy.rootPlaceIds.entries()) {
    const root = placeById.get(rootId);
    if (!root || root.parentPlaceId !== null) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["placeHierarchy", "rootPlaceIds", index],
        message: "offline hierarchy roots must identify places without parents",
      });
    }
  }
  for (const [index, assignment] of workspace.placeAssignments.entries()) {
    const place = placeById.get(assignment.placeId);
    if (!place || place.kind !== assignment.placeKind ||
        (place.source === "DIRECT" && assignment.projectionId === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["placeAssignments", index, "placeId"],
        message: "direct place assignments require a matching retained field projection",
      });
    }
  }
  for (const [index, assignment] of workspace.placeAssignments.entries()) {
    if (assignment.projectId !== workspace.projectId) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["placeAssignments", index, "projectId"],
        message: "offline assignments must belong to this workspace project",
      });
    }
  }

  if ((workspace.projectId === null) !== (workspace.projectVersion === null) ||
      (workspace.projectId === null && workspace.placeAssignments.length > 0)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["projectId"], message: "Field assignments and project version require a project" });
  }
});
export type RockdevOfflineWorkspaceManifestV7 = z.infer<typeof RockdevOfflineWorkspaceManifestV7Schema>;
export const RockdevOfflineWorkspaceManifestV8Schema = RockdevOfflineWorkspaceManifestV6Schema.innerType().extend({
  limits: RockdevOfflineWorkspaceManifestV6Schema.innerType().shape.limits.extend({
    maximumPortablePackEntries: z.literal(58),
  }).strict(),
  schemaVersion: z.literal(8), contract: z.literal(ROCKDEV_OFFLINE_V8_CONTRACT),
  fieldSchemaVersion: z.literal("rockdev-field-v4"),
  projectId: NonEmptyIdentifierSchema.nullable(),
  projectVersion: z.number().int().nonnegative().safe().nullable(),
  mapCatalog: RockdevMapCatalogV4Schema.nullable(),
  placeHierarchy: RockdevOfflineWorkspaceManifestV6Schema.innerType().shape.placeHierarchy.extend({
    rootPlaceIds: z.array(UuidSchema).max(50_000),
    places: z.array(RockdevPlaceV4Schema).max(50_000),
    truncated: z.boolean(),
  }).strict(),
}).strict().superRefine((workspace, context) => {
  const placeById = new Map(
    workspace.placeHierarchy.places.map((place) => [place.placeId, place] as const),
  );
  if (placeById.size !== workspace.placeHierarchy.places.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["placeHierarchy", "places"],
      message: "offline place IDs must be unique",
    });
  }
  for (const [index, rootId] of workspace.placeHierarchy.rootPlaceIds.entries()) {
    const root = placeById.get(rootId);
    if (!root || root.parentPlaceId !== null) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["placeHierarchy", "rootPlaceIds", index],
        message: "offline hierarchy roots must identify places without parents",
      });
    }
  }
  for (const [index, assignment] of workspace.placeAssignments.entries()) {
    const place = placeById.get(assignment.placeId);
    if (!place || place.kind !== assignment.placeKind ||
        (place.source === "DIRECT" && assignment.projectionId === undefined)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["placeAssignments", index, "placeId"],
        message: "direct place assignments require a matching retained field projection",
      });
    }
  }
  for (const [index, assignment] of workspace.placeAssignments.entries()) {
    if (assignment.projectId !== workspace.projectId) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["placeAssignments", index, "projectId"],
        message: "offline assignments must belong to this workspace project",
      });
    }
  }

  if ((workspace.projectId === null) !== (workspace.projectVersion === null) ||
      (workspace.projectId === null && workspace.placeAssignments.length > 0)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["projectId"], message: "Field assignments and project version require a project" });
  }
});
export type RockdevOfflineWorkspaceManifestV8 = z.infer<typeof RockdevOfflineWorkspaceManifestV8Schema>;

export const RockdevOfflineProblemV1Schema = z.object({
  problemId: UuidSchema,
  sourceFeatureId: UuidSchema,
  boulderId: UuidSchema,
  sourceBoulderFeatureId: UuidSchema,
  projectId: NonEmptyIdentifierSchema,
  projectionId: UuidSchema,
  stableCode: z.string().regex(/^R[0-9]{3,}$/u),
  name: z.string().trim().min(1).max(240),
  metadataRevision: z.number().int().positive().safe(),
  characteristics: z.array(CharacteristicReadValueSchema).max(32),
}).strict().superRefine((problem,context)=>{
  const keys=problem.characteristics.map(value=>value.key);
  if(new Set(keys).size!==keys.length||keys.some(key=>!["LANDING","HIGHBALL","TIDE_DEPENDENT"].includes(key)))
    context.addIssue({code:"custom",path:["characteristics"],message:"Offline problems expose unique applicable characteristics only"});
});
export type RockdevOfflineProblemV1=z.infer<typeof RockdevOfflineProblemV1Schema>;

export const RockdevOfflineWorkspaceManifestV9Schema = RockdevOfflineWorkspaceManifestV8Schema.innerType().extend({
  schemaVersion:z.literal(9), contract:z.literal(ROCKDEV_OFFLINE_V9_CONTRACT),
  fieldSchemaVersion:z.literal("rockdev-field-v5"),
  placeHierarchy:RockdevOfflineWorkspaceManifestV8Schema.innerType().shape.placeHierarchy.extend({
    places:z.array(RockdevPlaceV5Schema).max(50_000),
  }).strict(),
  problems:z.array(RockdevOfflineProblemV1Schema).max(50_000),
}).strict().superRefine((workspace,context)=>{
  const places=new Map(workspace.placeHierarchy.places.map(place=>[place.placeId,place] as const));
  if(places.size!==workspace.placeHierarchy.places.length)context.addIssue({code:"custom",path:["placeHierarchy","places"],message:"Offline place IDs must be unique"});
  for(const [index,rootId] of workspace.placeHierarchy.rootPlaceIds.entries())if(places.get(rootId)?.parentPlaceId!==null)
    context.addIssue({code:"custom",path:["placeHierarchy","rootPlaceIds",index],message:"Offline hierarchy roots must identify root places"});
  const assignments=new Map<string,(typeof workspace.placeAssignments)[number]>();
  for(const [index,assignment] of workspace.placeAssignments.entries()) {
    const place=places.get(assignment.placeId);
    if(assignment.projectId!==workspace.projectId||place?.kind!==assignment.placeKind||assignment.projectionId===undefined)
      context.addIssue({code:"custom",path:["placeAssignments",index],
        message:"Field-v5 assignments require a matching projected place in this workspace project"});
    assignments.set(assignment.placeId,assignment);
  }
  const problemIds=new Set<string>();
  const problemFeatureIds=new Set<string>();
  const problemProjectionIds=new Set<string>();
  for(const [index,problem] of workspace.problems.entries()) {
    if(problemIds.has(problem.problemId))context.addIssue({code:"custom",path:["problems",index,"problemId"],message:"Offline problem IDs must be unique"});
    problemIds.add(problem.problemId);
    const boulder=places.get(problem.boulderId);
    const assignment=assignments.get(problem.boulderId);
    if(problemFeatureIds.has(problem.sourceFeatureId)||problemProjectionIds.has(problem.projectionId))
      context.addIssue({code:"custom",path:["problems",index],message:"Offline problem projection identities must be unique"});
    problemFeatureIds.add(problem.sourceFeatureId);problemProjectionIds.add(problem.projectionId);
    if(problem.projectId!==workspace.projectId||boulder?.kind!=="BOULDER"||assignment?.placeKind!=="BOULDER"||
      assignment?.sourceFeatureId!==problem.sourceBoulderFeatureId)
      context.addIssue({code:"custom",path:["problems",index],
        message:"Offline problems require the projected identity of an assigned Boulder in this workspace project"});
  }
  if((workspace.projectId===null)!==(workspace.projectVersion===null)||(workspace.projectId===null&&(workspace.placeAssignments.length>0||workspace.problems.length>0)))
    context.addIssue({code:"custom",path:["projectId"],message:"Field assignments, problems and project version require a project"});
});
export type RockdevOfflineWorkspaceManifestV9=z.infer<typeof RockdevOfflineWorkspaceManifestV9Schema>;

export const RockdevProjectedPlaceV1Schema = z.object({
  referenceKind: z.literal("PROJECTED_PLACE"),
  placeId: UuidSchema,
  placeKind: z.enum(["REGION", "AREA", "SECTOR", "BOULDER", "SEARCH_AREA"]),
  projectId: NonEmptyIdentifierSchema,
  sourceFeatureId: UuidSchema,
  projectionId: UuidSchema,
  expectedAggregateRevision: z.number().int().positive().safe(),
  expectedGeometryRevision: z.number().int().positive().safe(),
}).strict();
export type RockdevProjectedPlaceV1 = z.infer<typeof RockdevProjectedPlaceV1Schema>;

// A problem may have no description: Rockdev stores that as '' (topo_lines.description, the catalog importer's default),
// and since 2026-11-03 most imported topo lines have none. Requiring one character rejected the whole national offline
// workspace (400 invalid_request on every download, found 2026-11-20). No name is null; a blank name is projected as null.
export const RockdevOfflineProblemV2Schema = RockdevOfflineProblemV1Schema.innerType().omit({ name: true }).extend({
  name: z.string().trim().min(1).max(240).nullable(),
  description: z.string().trim().max(10_000),
}).strict();

export const RockdevOfflineWorkspaceManifestV10Schema = RockdevOfflineWorkspaceManifestV9Schema.innerType()
  .omit({ placeAssignments: true, problems: true }).extend({
    schemaVersion: z.literal(10),
    contract: z.literal(ROCKDEV_OFFLINE_V10_CONTRACT),
    fieldSchemaVersion: z.literal("rockdev-field-v6"),
    projectedPlaces: z.array(RockdevProjectedPlaceV1Schema).max(50_000),
    problems: z.array(RockdevOfflineProblemV2Schema).max(50_000),
  }).strict().superRefine((workspace, context) => {
    const places = new Map(workspace.placeHierarchy.places.map((place) => [place.placeId, place] as const));
    const projected = new Map(workspace.projectedPlaces.map((place) => [place.placeId, place] as const));
    if (projected.size !== workspace.projectedPlaces.length) {
      context.addIssue({ code: "custom", path: ["projectedPlaces"], message: "Projected place identities must be unique" });
    }
    for (const [index, reference] of workspace.projectedPlaces.entries()) {
      if (reference.projectId !== workspace.projectId || places.get(reference.placeId)?.kind !== reference.placeKind) {
        context.addIssue({ code: "custom", path: ["projectedPlaces", index], message: "Projected place must match this field project and hierarchy" });
      }
    }
    for (const [index, problem] of workspace.problems.entries()) {
      if (problem.projectId !== workspace.projectId || !projected.has(problem.boulderId)) {
        context.addIssue({ code: "custom", path: ["problems", index], message: "Offline problems require a projected Boulder" });
      }
    }
  });
export type RockdevOfflineWorkspaceManifestV10 = z.infer<typeof RockdevOfflineWorkspaceManifestV10Schema>;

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
