import { z } from "zod";
import {BoulderNumberingContextSchema} from './boulder-numbering.js';
import {RockdevLineColorSchema} from "./rockdev-topo-colors.js";
import { CharacteristicReadValueSchema, CharacteristicMutationValueSchema } from "./characteristics.js";
import { IsoDateTimeSchema, NonEmptyIdentifierSchema, Sha256Schema, UuidSchema } from "./common.js";
import { RockdevPhotoSourceSchema, RockdevTopoStartResponseSchema } from "./rockdev.js";
import { RockdevPlaceArchiveQuerySchema, RockdevPlaceMediaQueryV3Schema, RockdevPlaceSourceSchema,RockdevPlaceDisplayNameSchema } from "./rockdev-places.js";

export const ROCKDEV_PLACE_MEDIA_V4_CONTRACT = "topomare.rockdev.place-media.v4" as const;
export const ROCKDEV_BROWSE_PATH_PAGE_V1_CONTRACT = "topomare.rockdev.browse-path-page.v1" as const;
export const ROCKDEV_BROWSE_TREE_PAGE_V1_CONTRACT = "topomare.rockdev.browse-tree-page.v1" as const;

export const RockdevPlaceMediaQueryV4Schema = RockdevPlaceMediaQueryV3Schema.innerType().extend({
  includeArchived: RockdevPlaceArchiveQuerySchema,
}).strict().superRefine((query, context) => {
  if (query.problemCharacteristicFilters.some((filter) => !["LANDING", "HIGHBALL", "TIDE_DEPENDENT"].includes(filter.key))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["problemCharacteristicFilters"], message: "Problem media filters accept problem characteristics only" });
  }
});
export type RockdevPlaceMediaQueryV4 = z.infer<typeof RockdevPlaceMediaQueryV4Schema>;

export const RockdevTopoStartRequestV2Schema = z.object({}).strict();
export const RockdevTopoStartResponseV2Schema = RockdevTopoStartResponseSchema;

export const RockdevProblemNameSchema = z.string().trim().min(1).max(240).nullable();
export type RockdevProblemName = z.infer<typeof RockdevProblemNameSchema>;

export const RockdevEditorPresentationV1Schema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.editor-presentation.v1"),
  launchId: UuidSchema,
  targetProblemId: UuidSchema,
  strokeWidthPixels: z.number().int().min(8).max(32).optional(),
  layers: z.array(z.object({
    problemId: UuidSchema,
    layerId: z.number().int().min(2).max(8_388_607),
    stableCode: z.string().regex(/^R[0-9]{3,}$/u),
    presentationName: z.string().trim().min(1).max(260),
    lineColor: RockdevLineColorSchema.optional(),
    number:z.number().int().positive().optional(),
    named:z.boolean().optional(),
  }).strict()).min(1).max(1_000),
}).strict();

export const RockdevEditorPresentationV2Schema=RockdevEditorPresentationV1Schema.extend({
  schemaVersion:z.literal(2),contract:z.literal('topomare.rockdev.editor-presentation.v2'),
  numbering:BoulderNumberingContextSchema,
}).strict();
export const RockdevEditorPresentationSchema=z.discriminatedUnion('schemaVersion',[
  RockdevEditorPresentationV1Schema,RockdevEditorPresentationV2Schema,
]);

export function rockdevProblemPresentationName(
  problemName: string | null,
  stableCode: string,
  number?:number,
): string {
  const value = problemName?.trim();
  return value ? value : `Problem ${number??stableCode}`;
}

export const RockdevTopoArchiveStateSchema = z.enum(["ACTIVE", "ARCHIVED"]);
export const RockdevManagedCatalogStateSchema = z.enum([
  "NOT_LINKED",
  "SUBMITTED",
  "LINKED",
  "SYNC_PENDING",
  "ATTENTION_REQUIRED",
  "DISCONNECTED",
]);

export const RockdevTopoActionCapabilitiesSchema = z.object({
  canAddProblem: z.boolean(),
  canEditProblem: z.boolean(),
  canOpenEditor: z.boolean(),
  canArchiveProblem: z.boolean(),
  canRestoreProblem: z.boolean(),
  canArchiveTopo: z.boolean(),
  canRestoreTopo: z.boolean(),
  canSubmitToCatalog: z.boolean(),
}).strict();

export const RockdevDrawingRevisionSummarySchema = z.object({
  revisionId: UuidSchema,
  revisionNumber: z.number().int().positive().safe(),
  renderedPngSha256: Sha256Schema,
  verifiedAt: IsoDateTimeSchema,
  createdAt: IsoDateTimeSchema,
}).strict();

export const RockdevProblemRecordV2Schema = z.object({
  id: UuidSchema,
  stableCode: z.string().regex(/^R[0-9]{3,}$/u),
  presentationName: z.string().trim().min(1).max(260),
  problemName: RockdevProblemNameSchema,
  gradeSystem: z.string().trim().min(1).max(50).optional(),
  gradeValue: z.string().trim().min(1).max(50).optional(),
  description: z.string().trim().min(1).max(10_000),
  lineDrawn: z.boolean().optional(),
  lineColor: RockdevLineColorSchema.optional(),
  characteristics: z.array(CharacteristicReadValueSchema).max(3),
  metadataRevision: z.number().int().positive().safe(),
  archiveState: RockdevTopoArchiveStateSchema,
  archivedAt: IsoDateTimeSchema.optional(),
  archiveReason: z.string().trim().min(1).max(2_000).optional(),
  layerReady: z.boolean(),
  editorLease: z.object({
    state: z.enum(["AVAILABLE", "PREPARING", "HELD"]),
    editorDisplayName: z.string().trim().min(1).max(240).optional(),
    retryAt: IsoDateTimeSchema.optional(),
  }).strict(),
  catalogState: RockdevManagedCatalogStateSchema,
  capabilities: RockdevTopoActionCapabilitiesSchema,
}).strict().superRefine((problem, context) => {
  if (problem.presentationName !== rockdevProblemPresentationName(problem.problemName, problem.stableCode)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["presentationName"], message: "problem presentation name must use its stable fallback" });
  }
  if ((problem.archiveState === "ARCHIVED") !== (problem.archivedAt !== undefined && problem.archiveReason !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["archiveState"], message: "archived problems require retained archive metadata" });
  }
});
export type RockdevProblemRecordV2 = z.infer<typeof RockdevProblemRecordV2Schema>;

export const RockdevDrawingRecordV2Schema = z.object({
  id: UuidSchema,
  state: z.enum(["PENDING_PROVISION", "ACTIVE", "ARCHIVED", "FAILED"]),
  archiveState: RockdevTopoArchiveStateSchema,
  archivedAt: IsoDateTimeSchema.optional(),
  archiveReason: z.string().trim().min(1).max(2_000).optional(),
  previewUpdating: z.boolean(),
  latestVerifiedRevision: RockdevDrawingRevisionSummarySchema.optional(),
  archivedProblemCount: z.number().int().nonnegative().safe(),
  catalogState: RockdevManagedCatalogStateSchema,
  problems: z.array(RockdevProblemRecordV2Schema).max(1_000),
  capabilities: RockdevTopoActionCapabilitiesSchema,
}).strict();
export type RockdevDrawingRecordV2 = z.infer<typeof RockdevDrawingRecordV2Schema>;

export const RockdevPhotoRecordV4Schema = z.object({
  id: UuidSchema,
  source: RockdevPhotoSourceSchema,
  capturedAt: IsoDateTimeSchema,
  uploadedByCurrentUser: z.boolean(),
  canDelete: z.boolean(),
  canStartTopo: z.boolean(),
  canAddProblem: z.boolean().optional(),
  hasTopo: z.boolean().optional(),
  previewKind: z.enum(["PHOTO", "COMPOSITE"]),
  currentPreviewRevisionId: UuidSchema.optional(),
  drawing: RockdevDrawingRecordV2Schema.optional(),
}).strict();

export const RockdevPlaceMediaResponseV4Schema = z.object({
  schemaVersion: z.literal(4),
  contract: z.literal(ROCKDEV_PLACE_MEDIA_V4_CONTRACT),
  placeId: UuidSchema,
  scopeKind: z.enum(["SECTOR", "BOULDER"]),
  acceptsNewBoulderMedia: z.boolean(),
  boulders: z.array(z.object({
    id: UuidSchema,
    parentPlaceId: UuidSchema.nullable(),
    name: z.string().trim().min(1).max(240),
    notes: z.string().trim().max(10_000).optional(),
    source: RockdevPlaceSourceSchema,
    createdAt: IsoDateTimeSchema,
    characteristics: z.array(CharacteristicReadValueSchema).max(32),
    archivedTopoCount: z.number().int().nonnegative().safe(),
    photos: z.array(RockdevPhotoRecordV4Schema).max(1_000),
  }).strict()).max(2_000),
  capabilities: z.object({
    canAddBoulder: z.boolean(),
    canAddPhoto: z.boolean(),
    canDrawTopo: z.boolean(),
    canCurateCatalog: z.boolean(),
  }).strict(),
}).strict();
export type RockdevPlaceMediaResponseV4 = z.infer<typeof RockdevPlaceMediaResponseV4Schema>;

const OptionalFontGrade = {
  gradeSystem: z.literal("Font").optional(),
  gradeValue: z.string().trim().min(1).max(50).optional(),
};
export const RockdevProblemCreateRequestV2Schema = z.object({
  mutationId: UuidSchema,
  problemName: RockdevProblemNameSchema.default(null),
  ...OptionalFontGrade,
  description: z.string().trim().min(1).max(10_000),
  observedAt: IsoDateTimeSchema,
  characteristics: z.array(CharacteristicMutationValueSchema).max(3).default([]),
}).strict().superRefine((problem, context) => {
  if ((problem.gradeSystem === undefined) !== (problem.gradeValue === undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["gradeValue"], message: "Font grade system and value must be supplied together" });
  }
  if (new Set(problem.characteristics.map((value) => value.key)).size !== problem.characteristics.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["characteristics"], message: "problem characteristics must be unique" });
  }
});
export type RockdevProblemCreateRequestV2 = z.infer<typeof RockdevProblemCreateRequestV2Schema>;

export const RockdevProblemUpdateRequestV2Schema = z.object({
  mutationId: UuidSchema,
  expectedRevision: z.number().int().positive().safe(),
  problemName: RockdevProblemNameSchema,
  gradeValue: z.string().trim().min(1).max(50).nullable(),
  description: z.string().trim().min(1).max(10_000),
  characteristics: z.array(CharacteristicMutationValueSchema).max(3).optional(),
}).strict().superRefine((problem, context) => {
  if (problem.characteristics && (
      new Set(problem.characteristics.map((value) => value.key)).size !== problem.characteristics.length ||
      problem.characteristics.some((value) => !["LANDING", "HIGHBALL", "TIDE_DEPENDENT"].includes(value.key)))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["characteristics"],
      message: "problem characteristics must be unique problem values" });
  }
});
export type RockdevProblemUpdateRequestV2 = z.infer<typeof RockdevProblemUpdateRequestV2Schema>;

export const RockdevProblemMutationResponseV2Schema = z.object({
  problemId: UuidSchema,
  stableCode: z.string().regex(/^R[0-9]{3,}$/u),
  presentationName: z.string().trim().min(1).max(260),
  metadataRevision: z.number().int().positive().safe(),
  replayed: z.boolean(),
}).strict();

export const RockdevArchiveRequestSchema = z.object({
  mutationId: UuidSchema,
  reason: z.string().trim().min(1).max(2_000),
  expectedLifecycleRevision:z.number().int().positive().safe().optional(),
}).strict();
export const RockdevRestoreRequestSchema = RockdevArchiveRequestSchema;
export type RockdevArchiveRequest = z.infer<typeof RockdevArchiveRequestSchema>;

export const RockdevArchiveResponseSchema = z.object({
  targetId: UuidSchema,
  targetKind: z.enum(["PROBLEM", "TOPO"]),
  archiveState: RockdevTopoArchiveStateSchema,
  lifecycleRevision: z.number().int().positive().safe(),
  replayed: z.boolean(),
}).strict();

export const RockdevEditorLaunchRequestSchema = z.object({
  mutationId: UuidSchema,
}).strict();
export const RockdevEditorLaunchResponseSchema = z.object({
  launchId: UuidSchema,
  problemId: UuidSchema,
  drawingDocumentId: UuidSchema,
  expiresAt: IsoDateTimeSchema,
  editorUrl: z.string().url().max(2_048),
  preset: z.object({
    color: z.literal("#ff334e"),
    opacity: z.literal(1),
    widthPixels: z.number().int().min(8).max(32),
    dashPaintWidths: z.union([z.literal(3), z.literal(4)]),
    dashGapWidths: z.number().min(1).max(3),
    eraserWidthMultiplier: z.literal(2),
  }).strict(),
}).strict();
export type RockdevEditorLaunchResponse = z.infer<typeof RockdevEditorLaunchResponseSchema>;

export const RockdevEditorLeaseStatusSchema = z.object({
  problemId: UuidSchema,
  state: z.enum(["AVAILABLE", "PENDING", "ACTIVE", "RECONCILING"]),
  editorDisplayName: z.string().trim().min(1).max(240).optional(),
  retryAt: IsoDateTimeSchema.optional(),
}).strict();

export const RockdevEditorDoneRequestSchema = z.object({ launchId: UuidSchema }).strict();
export const RockdevEditorDoneResponseSchema = z.object({
  problemId: UuidSchema,
  released: z.boolean(),
  revisionRequested: z.boolean(),
}).strict();

export const RockdevPreviewAuthorizationResponseSchema = z.object({
  photoId: UuidSchema,
  previewKind: z.enum(["PHOTO", "COMPOSITE"]),
  revisionId: UuidSchema.optional(),
  sha256: Sha256Schema,
  url: z.string().url().max(2_048),
  expiresAt: IsoDateTimeSchema,
}).strict();

export const RockdevTopoPresentationSchema=z.object({schemaVersion:z.literal(1),photoId:UuidSchema,documentId:UuidSchema,revisionId:UuidSchema,sha256:Sha256Schema,
  routes:z.array(z.object({problemId:UuidSchema,number:z.number().int().positive(),color:z.string().regex(/^#[0-9a-f]{6}$/iu),labelDrawn:z.boolean(),
    // The guide's printed number drawn at the route's start, when the topo uses the book's numbers.
    label:z.string().min(1).max(16).optional(),name:z.string().nullable(),grade:z.string().nullable()}).strict()).max(1000)}).strict();
export const RockdevPreviewAuthorizationV2Schema=RockdevPreviewAuthorizationResponseSchema.extend({presentation:RockdevTopoPresentationSchema.optional()}).strict().superRefine((value,ctx)=>{
  if(value.presentation&&(value.previewKind!=='COMPOSITE'||value.photoId!==value.presentation.photoId||value.revisionId!==value.presentation.revisionId||value.sha256!==value.presentation.sha256))
    ctx.addIssue({code:'custom',message:'Route legend must describe the authorized composite bytes'});
});

export const RockdevBrowseModeSchema = z.enum(["FLAT", "TREE"]);
export const RockdevBrowseSortSchema = z.enum(["PATH_ASC", "LAST_EDIT_DESC", "GRADE_ASC"]);
export const RockdevBrowseArchiveFilterSchema = z.enum(["ACTIVE", "ARCHIVED", "ALL"]);
export const RockdevBrowseQuerySchema = z.object({
  q: z.string().trim().max(240).default(""),
  sort: RockdevBrowseSortSchema.default("PATH_ASC"),
  archive: RockdevBrowseArchiveFilterSchema.default("ACTIVE"),
  boulderId: UuidSchema.optional(),
  cursor: z.string().trim().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();
export type RockdevBrowseQuery = z.infer<typeof RockdevBrowseQuerySchema>;

const BrowsePathPlaceSchema = z.object({ id: UuidSchema, name: RockdevPlaceDisplayNameSchema }).strict().nullable();
export const RockdevBrowsePathRowSchema = z.object({
  rowId: NonEmptyIdentifierSchema,
  region: BrowsePathPlaceSchema,
  area: BrowsePathPlaceSchema,
  sector: BrowsePathPlaceSchema,
  boulder: BrowsePathPlaceSchema,
  photo: z.object({ id: UuidSchema, capturedAt: IsoDateTimeSchema, previewKind: z.enum(["PHOTO", "COMPOSITE"]) }).strict().nullable(),
  problem: z.object({
    id: UuidSchema,
    problemName: RockdevProblemNameSchema,
    presentationName: z.string().min(1).max(260),
    stableCode: z.string().regex(/^R[0-9]{3,}$/u),
    grade: z.string().max(100).nullable(),
    description: z.string().trim().min(1).max(10_000),
    characteristics: z.array(CharacteristicReadValueSchema).max(3),
    archiveState: RockdevTopoArchiveStateSchema,
    catalogState: RockdevManagedCatalogStateSchema,
  }).strict().nullable(),
  lifecycleState: z.string().min(1).max(80),
  geology: z.string().max(2_000).nullable(),
  provenance: z.string().max(2_000).nullable(),
  lastEditedAt: IsoDateTimeSchema,
}).strict();

export const RockdevBrowsePathPageSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_BROWSE_PATH_PAGE_V1_CONTRACT),
  rows: z.array(RockdevBrowsePathRowSchema).max(100),
  nextCursor: z.string().min(1).max(512).nullable(),
}).strict();
export type RockdevBrowsePathRow = z.infer<typeof RockdevBrowsePathRowSchema>;
export type RockdevBrowsePathPage = z.infer<typeof RockdevBrowsePathPageSchema>;

export const RockdevBrowseTreeChildrenQuerySchema = z.object({
  parentKind: z.enum(["ROOT", "REGION", "AREA", "SECTOR", "BOULDER"]),
  parentId: UuidSchema.optional(),
  archive: RockdevBrowseArchiveFilterSchema.default("ACTIVE"),
  cursor: z.string().trim().min(1).max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict().superRefine((query, context) => {
  if ((query.parentKind === "ROOT") === (query.parentId !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["parentId"], message: "tree root is the only parent without an ID" });
  }
});

export const RockdevBrowseTreeNodeSchema = z.object({
  kind: z.enum(["REGION", "AREA", "SECTOR", "BOULDER"]),
  id: UuidSchema,
  name: RockdevPlaceDisplayNameSchema,
  archiveState: RockdevTopoArchiveStateSchema,
  hasChildren: z.boolean(),
  photoCount: z.number().int().nonnegative().safe(),
  problemCount: z.number().int().nonnegative().safe(),
  archivedProblemCount: z.number().int().nonnegative().safe(),
}).strict();

export const RockdevBrowseTreePageSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_BROWSE_TREE_PAGE_V1_CONTRACT),
  children: z.array(RockdevBrowseTreeNodeSchema).max(100),
  nextCursor: z.string().min(1).max(512).nullable(),
}).strict();
export type RockdevBrowseTreeNode = z.infer<typeof RockdevBrowseTreeNodeSchema>;
export type RockdevBrowseTreePage = z.infer<typeof RockdevBrowseTreePageSchema>;
