import {SpatialEvidenceSchema,FootprintSchema} from '@topomare/rockexplorer/climbing/model';
import { SearchAreaProspectSchema, SearchAreaTargetSchema } from "./discovery-area-types.js";
import { z } from "zod";
import {RockdevIncludeBustedQuerySchema} from "./rockdev-visibility.js";
import {
  GeoJsonPointSchema,
  IsoDateTimeSchema,
  Sha256Schema,
  UuidSchema,
} from "./common.js";
import { RockdevGeoJsonPolygonSchema } from "./rockdev-map.js";
import { CatalogStoredProposalEnvelopeSchema, CatalogVisibilitySchema } from "./catalog.js";
import { CatalogCharacteristicV3Schema, CatalogProposalEnvelopeV3Schema } from "./catalog-v3.js";
import { CatalogProposalEnvelopeV4Schema } from "./catalog-v4.js";
import { CatalogProposalEnvelopeV5Schema } from "./catalog-v5.js";
import { CatalogProposalEnvelopeV6Schema } from "./catalog-v6.js";
import { ApproachRecordSchema } from "./rockdev-access-v2.js";
import { ApproachRecordV3Schema } from "./rockdev-access-v3.js";
import { RockdevParkingRecordSchema, RockdevSectorAccessPointRecordSchema } from "./rockdev-access.js";
import { CharacteristicFilterListSchema, CharacteristicFilterQuerySchema, CharacteristicReadValueSchema, PlaceCharacteristicFilterQuerySchema } from "./characteristics.js";
import { RockdevPhotoRecordSchema } from "./rockdev.js";

export const ROCKDEV_PLACES_V2_CONTRACT = "topomare.rockdev.places.v2" as const;
export const ROCKDEV_PLACE_GEOMETRY_PREVIEW_V2_CONTRACT =
  "topomare.rockdev.place-geometry-preview.v2" as const;
export const ROCKDEV_PLACE_PROMOTION_V2_CONTRACT =
  "topomare.rockdev.place-promotion.v2" as const;
export const ROCKDEV_PARENT_CANDIDATES_V2_CONTRACT =
  "topomare.rockdev.parent-candidates.v2" as const;
export const ROCKDEV_PLACE_MEDIA_V2_CONTRACT =
  "topomare.rockdev.place-media.v2" as const;
export const ROCKDEV_PLACE_MEDIA_V3_CONTRACT =
  "topomare.rockdev.place-media.v3" as const;
export const ROCKDEV_FIELD_PROJECTION_V1_CONTRACT =
  "topomare.rockdev.field-projection.v1" as const;

export const RockdevPlaceKindSchema = z.enum(["REGION", "AREA", "SECTOR", "BOULDER", "SEARCH_AREA"]);
export type RockdevPlaceKind = z.infer<typeof RockdevPlaceKindSchema>;

export const RockdevPlaceLifecycleSchema = z.enum([
  "POTENTIAL_UNVISITED",
  "BUSTED",
  "DEVELOPMENT_STARTED",
  "DEVELOPMENT_ADVANCED",
]);
// Older PostGIS rows keep the pre-photo sentinel for transitions and audit evidence.
// The current editor and its maps group those leads under Early development.
export const RockdevDisplayLifecycleSchema = RockdevPlaceLifecycleSchema.transform(
  stage => stage === "POTENTIAL_UNVISITED" ? "DEVELOPMENT_STARTED" as const : stage,
);
export type RockdevPlaceLifecycle = z.infer<typeof RockdevPlaceLifecycleSchema>;

export const RockdevPlaceSourceSchema = z.enum(["DIRECT", "MERGIN", "DETECTOR", "CATALOG"]);
export const RockdevFootprintModeSchema = z.enum([
  "AUTOMATIC",
  "CURATED",
  "PROVISIONAL",
]);
export const RockdevRenameModeSchema = z.enum(["DIRECT", "MERGIN_SYNC", "NONE"]);

export const RockdevPlaceDeletionBlockerSchema = z.enum([
  "UNAUTHORIZED",
  "SOURCE_OWNED",
  "HAS_CHILD_PLACES",
  "HAS_DISCOVERY_EVIDENCE",
  "HAS_BOULDER_MEDIA",
  "HAS_BOULDER_TOPOS",
  "HAS_PROMOTION_WORK",
  "HAS_CATALOG_SUBMISSION",
  "LEGACY_IMMUTABLE",
  "MERGIN_DELETE_UNSUPPORTED",
  "ALREADY_DELETED",
]);
export type RockdevPlaceDeletionBlocker = z.infer<
  typeof RockdevPlaceDeletionBlockerSchema
>;

const deletionBlockerOrder: readonly RockdevPlaceDeletionBlocker[] = [
  "UNAUTHORIZED",
  "SOURCE_OWNED",
  "HAS_CHILD_PLACES",
  "HAS_DISCOVERY_EVIDENCE",
  "HAS_BOULDER_MEDIA",
  "HAS_BOULDER_TOPOS",
  "HAS_PROMOTION_WORK",
  "HAS_CATALOG_SUBMISSION",
  "LEGACY_IMMUTABLE",
  "MERGIN_DELETE_UNSUPPORTED",
  "ALREADY_DELETED",
];

export const RockdevPlaceManagementSchema = z.object({
  renameMode: RockdevRenameModeSchema,
  deletion: z.union([
    z.object({ status: z.literal("ALLOWED"), blockers: z.tuple([]) }).strict(),
    z.object({
      status: z.literal("BLOCKED"),
      blockers: z.array(RockdevPlaceDeletionBlockerSchema).min(1).max(deletionBlockerOrder.length),
    }).strict().superRefine((deletion, context) => {
      const expected = [...new Set(deletion.blockers)]
        .sort((left, right) => deletionBlockerOrder.indexOf(left) - deletionBlockerOrder.indexOf(right));
      if (expected.length !== deletion.blockers.length ||
          expected.some((value, index) => value !== deletion.blockers[index])) {
        context.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["blockers"],
          message: "deletion blockers must be unique and in deterministic policy order",
        });
      }
    }),
  ]),
}).strict();
export type RockdevPlaceManagement = z.infer<typeof RockdevPlaceManagementSchema>;

const PlaceNameSchema = z.string().trim().min(1).max(240);
// A composed read label may contain every name from a bounded 10,000-group
// reconciliation. Individual authored names and rename commands stay at 240.
export const RockdevPlaceDisplayNameSchema=z.string().trim().min(1).max(2_500_000);
const RevisionSchema = z.number().int().positive().safe();
const PlaceNotesSchema = z.string().trim().max(10_000);
const ExteriorPolygonSchema = RockdevGeoJsonPolygonSchema.refine(
  (polygon) => polygon.coordinates.length === 1,
  "place footprints accept exactly one exterior ring and no holes",
);

const PlaceCommon = {
  placeId: UuidSchema,
  name: RockdevPlaceDisplayNameSchema,
  parentPlaceId: UuidSchema.nullable(),
  depth: z.number().int().min(0).max(32),
  lifecycle: RockdevDisplayLifecycleSchema,
  source: RockdevPlaceSourceSchema,
  aggregateRevision: RevisionSchema,
  management: RockdevPlaceManagementSchema,
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
};

const RockdevContainerPlaceV2Schema = z.object({
  ...PlaceCommon,
  kind: z.enum(["REGION", "AREA", "SECTOR"]),
  labelPoint: GeoJsonPointSchema,
  footprint: ExteriorPolygonSchema,
  footprintMode: RockdevFootprintModeSchema,
  geometryRevision: RevisionSchema,
  revealChildrenAtZoom: z.number().int().min(6).max(18),
  provisionalReason: z.literal("NO_LOCATED_DESCENDANT_BOULDERS").optional(),
}).strict().superRefine((place, context) => {
  if ((place.footprintMode === "PROVISIONAL") !== (place.provisionalReason !== undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["provisionalReason"],
      message: "only provisional footprints require the no-located-descendants reason",
    });
  }
  if (place.kind === "REGION" && (place.parentPlaceId !== null || place.depth !== 0)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["parentPlaceId"],
      message: "Regions have no parent and depth zero",
    });
  }
  if (place.kind !== "REGION" && place.parentPlaceId === null) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["parentPlaceId"],
      message: "Areas and Sectors require a parent",
    });
  }
});

const RockdevBoulderPlaceV2Schema = z.object({
  ...PlaceCommon,
  kind: z.literal("BOULDER"),
  parentPlaceId: UuidSchema,
  depth: z.number().int().min(1).max(32),
  location: GeoJsonPointSchema.nullable(),
  geometryRevision: RevisionSchema,
  positionSource: z.enum(["MANUAL", "GPS", "MERGIN", "DETECTOR", "CATALOG"]).nullable(),
  originatingCandidateId: UuidSchema.nullable(),
  notes: PlaceNotesSchema.optional(),
}).strict().superRefine((place, context) => {
  if ((place.location === null) !== (place.positionSource === null)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["positionSource"],
      message: "unlocated Boulders cannot declare a position source",
    });
  }
});

export const RockdevPlaceV2Schema = z.union([
  RockdevContainerPlaceV2Schema,
  RockdevBoulderPlaceV2Schema,
]);
export type RockdevPlaceV2 = z.infer<typeof RockdevPlaceV2Schema>;

export const ROCKDEV_PLACES_V3_CONTRACT = "topomare.rockdev.places.v3" as const;
// The v2 codecs above remain available for historical snapshots. New places
// may be roots of any kind; grouping never supplies a required identity.
export const RockdevPlaceV3Schema=z.union([
  RockdevContainerPlaceV2Schema.innerType().superRefine((place,context)=>{
    if((place.parentPlaceId===null)!==(place.depth===0))context.addIssue({code:"custom",message:"root places have depth zero"});
    if(place.kind==="REGION"&&place.parentPlaceId!==null)context.addIssue({code:"custom",message:"Regions have no parent"});
    if((place.footprintMode==="PROVISIONAL")!==(place.provisionalReason!==undefined))context.addIssue({code:"custom",message:"provisional footprints require their reason"});
  }),
  RockdevBoulderPlaceV2Schema.innerType().extend({parentPlaceId:UuidSchema.nullable(),depth:z.number().int().min(0).max(32)}).superRefine((place,context)=>{
    if((place.parentPlaceId===null)!==(place.depth===0))context.addIssue({code:"custom",message:"root places have depth zero"});
    if((place.location===null)!==(place.positionSource===null))context.addIssue({code:"custom",message:"location and position source must be supplied together"});
  }),
]);
export type RockdevPlaceV3=z.infer<typeof RockdevPlaceV3Schema>;

// v3 remains the historical, inherited-lifecycle codec. Active places use v4.
export const ROCKDEV_PLACES_V4_CONTRACT = "topomare.rockdev.places.v4" as const;
export const RockdevPhysicalKindSchema = z.enum(["BOULDER"]);
export type RockdevPhysicalKind = z.infer<typeof RockdevPhysicalKindSchema>;
export const RockdevGroupCountsSchema = z.object({
  eligible: z.number().int().nonnegative(), advanced: z.number().int().nonnegative(),
}).strict();
export const RockdevPlaceV4Schema = z.union([
  RockdevContainerPlaceV2Schema.innerType().extend({
    kind: z.enum(["REGION", "AREA", "SECTOR", "SEARCH_AREA"]),
    labelPoint:GeoJsonPointSchema.nullable(),footprint:ExteriorPolygonSchema.nullable(),
    groupCounts: RockdevGroupCountsSchema.optional(),
    groupingMode: z.enum(["AUTOMATIC", "MANUAL"]).optional(),
  }).superRefine((place, context) => {
    if ((place.parentPlaceId === null) !== (place.depth === 0)) context.addIssue({code:"custom", message:"root places have depth zero"});
    if ((place.kind === "REGION" || place.kind === "SEARCH_AREA") && place.parentPlaceId !== null) context.addIssue({code:"custom", message:"Regions and search areas have no parent"});
    if ((place.footprintMode === "PROVISIONAL") !== (place.provisionalReason !== undefined)) context.addIssue({code:"custom", message:"provisional footprints require their reason"});
    if (place.kind === "SEARCH_AREA" && !["DEVELOPMENT_STARTED", "BUSTED"].includes(place.lifecycle)) context.addIssue({code:"custom", message:"search areas can only be active or busted"});
    if (place.kind !== "SEARCH_AREA" && !["DEVELOPMENT_STARTED", "DEVELOPMENT_ADVANCED"].includes(place.lifecycle)) context.addIssue({code:"custom", message:"group stage is derived from its physical descendants"});
  }),
  RockdevBoulderPlaceV2Schema.innerType().extend({
    parentPlaceId: UuidSchema.nullable(), depth: z.number().int().min(0).max(32),
    featureKind: RockdevPhysicalKindSchema.default("BOULDER"),
  }).superRefine((place, context) => {
    if ((place.parentPlaceId === null) !== (place.depth === 0)) context.addIssue({code:"custom", message:"root places have depth zero"});
    if ((place.location === null) !== (place.positionSource === null)) context.addIssue({code:"custom", message:"location and position source must be supplied together"});
  }),
]);
export type RockdevPlaceV4 = z.infer<typeof RockdevPlaceV4Schema>;

// v4 remains the immutable pre-characteristics place codec. Active reads use
// v5 so adding registry entries never changes the meaning of retained v4 data.
export const ROCKDEV_PLACES_V5_CONTRACT = "topomare.rockdev.places.v5" as const;
export const RockdevPlaceV5Schema = z.union([
  RockdevPlaceV4Schema.options[0].innerType().extend({
    footprint:RockdevGeoJsonPolygonSchema.nullable(),
    characteristics: z.array(CharacteristicReadValueSchema).max(32),
    prospect: SearchAreaProspectSchema.optional(),
    /** The position is only the arrangement of a guide's sketch around an anchor: drawn so, not surveyed. */
    sketch: z.boolean().optional(),
  }).superRefine((place, context) => {
    if (place.prospect && place.kind !== "SEARCH_AREA") context.addIssue({code:"custom", message:"only search areas describe a prospect"});
    if ((place.parentPlaceId === null) !== (place.depth === 0)) context.addIssue({code:"custom", message:"root places have depth zero"});
    if ((place.kind === "REGION" || place.kind === "SEARCH_AREA") && place.parentPlaceId !== null) context.addIssue({code:"custom", message:"Regions and search areas have no parent"});
    if ((place.footprintMode === "PROVISIONAL") !== (place.provisionalReason !== undefined)) context.addIssue({code:"custom", message:"provisional footprints require their reason"});
    if(place.source!=="CATALOG"&&place.kind!=="SEARCH_AREA"&&place.footprint&&place.footprint.coordinates.length!==1)context.addIssue({code:"custom",message:"Only prospect areas may preserve source exclusion holes"});
    if (place.kind === "SEARCH_AREA" && !["DEVELOPMENT_STARTED", "BUSTED"].includes(place.lifecycle)) context.addIssue({code:"custom", message:"search areas can only be active or busted"});
    if (place.kind !== "SEARCH_AREA" && !["DEVELOPMENT_STARTED", "DEVELOPMENT_ADVANCED"].includes(place.lifecycle)) context.addIssue({code:"custom", message:"group stage is derived from its physical descendants"});
  }),
  RockdevPlaceV4Schema.options[1].innerType().extend({
    characteristics: z.array(CharacteristicReadValueSchema).max(32),
    /** The position is only the arrangement of a guide's sketch around an anchor: drawn so, not surveyed. */
    sketch: z.boolean().optional(),
  }).superRefine((place, context) => {
    if ((place.parentPlaceId === null) !== (place.depth === 0)) context.addIssue({code:"custom", message:"root places have depth zero"});
    if ((place.location === null) !== (place.positionSource === null)) context.addIssue({code:"custom", message:"location and position source must be supplied together"});
  }),
]).superRefine((place, context) => {
  const keys = place.characteristics.map((value) => value.key);
  if (new Set(keys).size !== keys.length || keys.some((key) => key !== "TIDE_DEPENDENT")) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["characteristics"],
      message: "places expose unique applicable characteristics only" });
  }
});
export type RockdevPlaceV5 = z.infer<typeof RockdevPlaceV5Schema>;

export const RockdevPlaceArchiveQuerySchema = z.union([
  z.boolean(), z.enum(["true","false"]).transform(value => value === "true"),
]).default(false);

export const RockdevPlaceTreeQuerySchema = z.object({
  rootPlaceId: UuidSchema.optional(),
  maximumDepth: z.coerce.number().int().min(0).max(32).default(4),
  includeArchived: RockdevPlaceArchiveQuerySchema,
  limit: z.coerce.number().int().min(1).max(5_000).default(1_000),
  characteristicFilters:PlaceCharacteristicFilterQuerySchema,
}).strict();

export const RockdevMapViewportQuerySchema = z.object({
  includeArchived: RockdevPlaceArchiveQuerySchema,
  includeBusted: RockdevIncludeBustedQuerySchema,
  west: z.coerce.number().min(-180).max(180),
  south: z.coerce.number().min(-90).max(90),
  east: z.coerce.number().min(-180).max(180),
  north: z.coerce.number().min(-90).max(90),
  zoom: z.coerce.number().min(0).max(24),
  limit: z.coerce.number().int().min(1).max(5_000).default(2_000),
  characteristicFilters:PlaceCharacteristicFilterQuerySchema,
}).strict().superRefine((query, context) => {
  if (query.west >= query.east || query.south >= query.north) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "place viewport is inverted" });
  }
});

// Detailed inventory calls keep their local query budget. The map has a
// separate, globally bounded overview contract and a fixed result cap.
export const RockdevPlaceViewportQuerySchema = RockdevMapViewportQuerySchema.superRefine((query, context) => {
  if (query.east - query.west > 30 || query.north - query.south > 20) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "place viewport exceeds its bound" });
  }
});

export const RockdevPlaceFeedResponseV2Schema = z.object({
  schemaVersion:z.literal(2),contract:z.literal(ROCKDEV_PLACES_V2_CONTRACT),places:z.array(RockdevPlaceV2Schema).max(5000),truncated:z.boolean(),
}).strict();
export const RockdevPlaceFeedResponseV4Schema = z.object({
  schemaVersion: z.literal(4),
  contract: z.literal(ROCKDEV_PLACES_V4_CONTRACT),
  places: z.array(RockdevPlaceV4Schema).max(5_000),
  truncated: z.boolean(),
}).strict();
export type RockdevPlaceFeedResponseV4 = z.infer<typeof RockdevPlaceFeedResponseV4Schema>;
export const RockdevPlaceFeedResponseSchema = z.object({
  schemaVersion: z.literal(5),
  contract: z.literal(ROCKDEV_PLACES_V5_CONTRACT),
  places: z.array(RockdevPlaceV5Schema).max(5_000),
  truncated: z.boolean(),
}).strict();
export type RockdevPlaceFeedResponse = z.infer<typeof RockdevPlaceFeedResponseSchema>;

/** Immediate, viewport-bounded children for explicit map browsing. Context
 * geometry is independent of presentation filters, not of access/archive rules. */
export const RockdevMapChildrenQuerySchema=z.object({
  parentPlaceId:UuidSchema.optional(),includeArchived:RockdevPlaceArchiveQuerySchema,
  limit:z.coerce.number().int().min(1).max(500).default(200),
  cursor:z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/u).optional(),
  west:z.coerce.number().min(-180).max(180).optional(),east:z.coerce.number().min(-180).max(180).optional(),
  south:z.coerce.number().min(-90).max(90).optional(),north:z.coerce.number().min(-90).max(90).optional(),
}).strict().superRefine((q,ctx)=>{
  const bounds=[q.west,q.south,q.east,q.north],count=bounds.filter(n=>n!==undefined).length;
  if(count!==0&&(count!==4||q.west!>=q.east!||q.south!>=q.north!||q.east!-q.west!>30||q.north!-q.south!>20))
    ctx.addIssue({code:'custom',message:'Map child bounds must be complete, ordered and bounded'});
});
export type RockdevMapChildrenQuery=z.infer<typeof RockdevMapChildrenQuerySchema>;
export const RockdevMapChildrenPageSchema=z.object({
  schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.map-children.v1'),
  parentPlaceId:UuidSchema.nullable(),places:z.array(RockdevPlaceV5Schema).max(500),nextCursor:z.string().max(512).nullable(),
}).strict();

/** Circle drawn around a point-marked search area. Not the rockfall feedback distance. */
export const SEARCH_AREA_RADIUS_MIN_METRES = 5;
export const SEARCH_AREA_RADIUS_MAX_METRES = 500;
export const SEARCH_AREA_RADIUS_DEFAULT_METRES = 25;
/** Vertex distances and area must both look like a buffer before a radius edit can replace the outline. */
export const SEARCH_AREA_CIRCLE_SPAN_RATIO = 1.35;
export const SEARCH_AREA_CIRCLE_AREA_RATIO_MIN = 0.85;
export const SEARCH_AREA_CIRCLE_AREA_RATIO_MAX = 1.15;
export const SearchAreaRadiusMetresSchema = z.number().int()
  .min(SEARCH_AREA_RADIUS_MIN_METRES).max(SEARCH_AREA_RADIUS_MAX_METRES);

const PointProposalCommon = {
  mutationId: UuidSchema,
  name: PlaceNameSchema,
  location: GeoJsonPointSchema,
};

const ParentBoundPointProposalCommon = {
  ...PointProposalCommon,
  parentPlaceId: UuidSchema.nullable().default(null),
  expectedParentAggregateRevision: RevisionSchema.nullable().default(null),
};

export const RockdevPointPlaceProposalRequestSchema = z.discriminatedUnion("kind", [
  z.object({ ...PointProposalCommon, kind: z.literal("REGION") }).strict(),
  z.object({
    ...PointProposalCommon,
    kind: z.literal("SEARCH_AREA"),
    radiusMetres: SearchAreaRadiusMetresSchema.default(SEARCH_AREA_RADIUS_DEFAULT_METRES),
    /** Boulders unless the person marks a search for cliffs. */
    searchTarget: SearchAreaTargetSchema.default("BOULDERS"),
  }).strict(),
  z.object({ ...ParentBoundPointProposalCommon, kind: z.literal("AREA") }).strict(),
  z.object({ ...ParentBoundPointProposalCommon, kind: z.literal("SECTOR") }).strict(),
  z.object({
    ...ParentBoundPointProposalCommon,
    kind: z.literal("BOULDER"),
    featureKind: RockdevPhysicalKindSchema.default("BOULDER"),
    notes: PlaceNotesSchema.optional(),
    positionSource: z.enum(["MANUAL", "GPS"]).default("MANUAL"),
  }).strict(),
]).superRefine((request,context)=>{
  if (!(["REGION","SEARCH_AREA"] as string[]).includes(request.kind) && "parentPlaceId" in request && (request.parentPlaceId===null)!==(request.expectedParentAggregateRevision===null)) context.addIssue({code:z.ZodIssueCode.custom,path:["expectedParentAggregateRevision"],message:"Parent and expected revision must be supplied together"});
});
export type RockdevPointPlaceProposalRequest = z.infer<
  typeof RockdevPointPlaceProposalRequestSchema
>;

export const RockdevSearchAreaRadiusRequestSchema = z.object({
  mutationId: UuidSchema,
  expectedAggregateRevision: RevisionSchema,
  expectedGeometryRevision: RevisionSchema,
  radiusMetres: SearchAreaRadiusMetresSchema,
}).strict();
export type RockdevSearchAreaRadiusRequest = z.infer<typeof RockdevSearchAreaRadiusRequestSchema>;
/** Committed through the registered geometry-preview route. Platform rejects a
 * dedicated radius path that is not in its catalogue. */
export const RockdevSearchAreaRadiusCommitSchema = RockdevSearchAreaRadiusRequestSchema.extend({
  operation: z.literal("SEARCH_AREA_RADIUS"),
  placeId: UuidSchema,
}).strict();
export type RockdevSearchAreaRadiusCommit = z.infer<typeof RockdevSearchAreaRadiusCommitSchema>;

export const RockdevParentCandidateQuerySchema = z.object({
  kind: RockdevPlaceKindSchema,
  longitude: z.coerce.number().min(-180).max(180),
  latitude: z.coerce.number().min(-90).max(90),
  selectedParentPlaceId: UuidSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
}).strict();
export type RockdevParentCandidateQuery = z.infer<typeof RockdevParentCandidateQuerySchema>;

export const RockdevParentCandidateBreadcrumbSchema = z.object({
  placeId: UuidSchema,
  kind: z.enum(["REGION", "AREA", "SECTOR"]),
  name: RockdevPlaceDisplayNameSchema,
  aggregateRevision: RevisionSchema,
}).strict();

export const RockdevParentCandidateSchema = z.object({
  placeId: UuidSchema,
  kind: z.enum(["REGION", "AREA", "SECTOR"]),
  name: RockdevPlaceDisplayNameSchema,
  depth: z.number().int().min(0).max(31),
  aggregateRevision: RevisionSchema,
  containmentStatus: z.enum(["COVERS", "OUTSIDE"]),
  distanceMetres: z.number().nonnegative().finite(),
  breadcrumbs: z.array(RockdevParentCandidateBreadcrumbSchema).min(1).max(32),
}).strict();
export type RockdevParentCandidate = z.infer<typeof RockdevParentCandidateSchema>;

export const RockdevParentCandidatesResponseSchema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal(ROCKDEV_PARENT_CANDIDATES_V2_CONTRACT),
  childKind: RockdevPlaceKindSchema,
  location: GeoJsonPointSchema,
  candidates: z.array(RockdevParentCandidateSchema).max(500),
  recommendation: z.object({
    parentPlaceId: UuidSchema,
    basis: z.enum(["SELECTED_CONTEXT", "DEEPEST_COVERING", "NEAREST"]),
    outsideFootprint: z.boolean(),
  }).strict().optional(),
}).strict().superRefine((response, context) => {
  if (response.childKind === "REGION") {
    if (response.candidates.length !== 0 || response.recommendation !== undefined) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["candidates"],
        message: "Regions have no parent candidates or recommendation",
      });
    }
    return;
  }
  if (response.recommendation &&
      !response.candidates.some((candidate) =>
        candidate.placeId === response.recommendation?.parentPlaceId)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["recommendation"],
      message: "a non-Region recommendation must identify one returned candidate",
    });
  }
});
export type RockdevParentCandidatesResponse = z.infer<
  typeof RockdevParentCandidatesResponseSchema
>;

const KnownBoulderContainerBasisSchema = z.object({
  mode: z.literal("KNOWN_BOULDERS"),
  boulderPlaceIds: z.array(UuidSchema).min(1).max(5_000),
}).strict().refine((basis) => new Set(basis.boulderPlaceIds).size === basis.boulderPlaceIds.length, {
  path: ["boulderPlaceIds"],
  message: "known Boulder IDs must be unique",
});

const ProvisionalContainerBasisSchema = z.object({
  mode: z.literal("PROVISIONAL"),
  labelPoint: GeoJsonPointSchema,
  footprint: ExteriorPolygonSchema,
}).strict();

export const RockdevContainerGeometryPreviewRequestSchema = z.object({
  mutationId: UuidSchema,
  parentPlaceId: UuidSchema,
  expectedParentAggregateRevision: RevisionSchema,
  kind: z.enum(["AREA", "SECTOR"]),
  name: PlaceNameSchema,
  basis: z.union([
    KnownBoulderContainerBasisSchema,
    ProvisionalContainerBasisSchema,
  ]),
}).strict();
export type RockdevContainerGeometryPreviewRequest = z.infer<
  typeof RockdevContainerGeometryPreviewRequestSchema
>;

export const RockdevRegionCreateV2RequestSchema = z.object({
  mutationId: UuidSchema,
  name: PlaceNameSchema,
  labelPoint: GeoJsonPointSchema,
  footprint: ExteriorPolygonSchema,
}).strict();
export type RockdevRegionCreateV2Request = z.infer<typeof RockdevRegionCreateV2RequestSchema>;

export const RockdevPlaceGeometryUpdateRequestSchema = z.object({
  mutationId: UuidSchema,
  expectedAggregateRevision: RevisionSchema,
  expectedGeometryRevision: RevisionSchema,
  expectedSourceProjectVersion: z.number().int().nonnegative().safe().optional(),
  labelPoint: GeoJsonPointSchema,
  footprint: FootprintSchema,
  reason: z.string().trim().min(1).max(2_000),
}).strict();
/** Hands a container's drawn boundary back to the outline its members give. Same route as a geometry update. */
export const RockdevPlaceBoundaryResetRequestSchema = z.object({
  mutationId: UuidSchema,
  expectedAggregateRevision: RevisionSchema,
  expectedGeometryRevision: RevisionSchema,
  automatic: z.literal(true),
  reason: z.string().trim().min(1).max(2_000),
}).strict();
export type RockdevPlaceBoundaryResetRequest = z.infer<typeof RockdevPlaceBoundaryResetRequestSchema>;
export type RockdevPlaceGeometryUpdateRequest = z.infer<
  typeof RockdevPlaceGeometryUpdateRequestSchema
>;

export const RockdevGeometryPreviewV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal(ROCKDEV_PLACE_GEOMETRY_PREVIEW_V2_CONTRACT),
  previewId: UuidSchema,
  actorUserId: UuidSchema,
  requestSha256: Sha256Schema,
  expiresAt: IsoDateTimeSchema,
  parentPlaceId: UuidSchema,
  parentAggregateRevision: RevisionSchema,
  childRevisionBindings: z.array(z.object({
    placeId: UuidSchema,
    aggregateRevision: RevisionSchema,
    geometryRevision: RevisionSchema,
  }).strict()).max(5_000),
  computedFootprint: ExteriorPolygonSchema,
  computedLabelPoint: GeoJsonPointSchema,
  directSiblingSubtreeIds: z.array(UuidSchema).max(5_000),
}).strict();
export type RockdevGeometryPreviewV2 = z.infer<typeof RockdevGeometryPreviewV2Schema>;

export const RockdevGeometryPreviewConfirmationRequestSchema = z.object({
  mutationId: UuidSchema,
  previewId: UuidSchema,
  requestSha256: Sha256Schema,
}).strict();

export const RockdevBoulderCreateV2RequestSchema = z.object({
  mutationId: UuidSchema,
  parentPlaceId: UuidSchema,
  expectedParentAggregateRevision: RevisionSchema,
  name: PlaceNameSchema,
  notes: PlaceNotesSchema.optional(),
  location: GeoJsonPointSchema.optional(),
  positionSource: z.enum(["MANUAL", "GPS"]).optional(),
}).strict().refine(
  (request) => (request.location === undefined) === (request.positionSource === undefined),
  { path: ["positionSource"], message: "location and position source must be supplied together" },
);
export type RockdevBoulderCreateV2Request = z.infer<typeof RockdevBoulderCreateV2RequestSchema>;
export const RockdevBoulderCreateV3RequestSchema=RockdevBoulderCreateV2RequestSchema.innerType().extend({
  parentPlaceId:UuidSchema.nullable().default(null),expectedParentAggregateRevision:RevisionSchema.nullable().default(null),
  featureKind: RockdevPhysicalKindSchema.default("BOULDER"),
}).superRefine((request,context)=>{
  if((request.parentPlaceId===null)!==(request.expectedParentAggregateRevision===null))context.addIssue({code:"custom",message:"an optional parent requires its aggregate revision"});
  if((request.location===undefined)!==(request.positionSource===undefined))context.addIssue({code:"custom",message:"location and position source must be supplied together"});
});
export type RockdevBoulderCreateV3Request=z.infer<typeof RockdevBoulderCreateV3RequestSchema>;

export const RockdevPlaceMediaBoulderSchema = z.object({
  id: UuidSchema,
  parentPlaceId: UuidSchema.nullable(),
  name: PlaceNameSchema,
  notes: PlaceNotesSchema.optional(),
  source: z.enum(["DIRECT", "MERGIN"]),
  createdAt: IsoDateTimeSchema,
  photos: z.array(RockdevPhotoRecordSchema).max(1_000),
}).strict();

export const RockdevPlaceMediaResponseV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal(ROCKDEV_PLACE_MEDIA_V2_CONTRACT),
  placeId: UuidSchema,
  scopeKind: z.enum(["SECTOR", "BOULDER"]),
  acceptsNewBoulderMedia: z.boolean(),
  boulders: z.array(RockdevPlaceMediaBoulderSchema).max(2_000),
  capabilities: z.object({
    canAddBoulder: z.boolean(),
    canAddPhoto: z.boolean(),
    canDrawTopo: z.boolean(),
    isAdmin: z.boolean(),
  }).strict(),
}).strict().superRefine((response, context) => {
  if (response.scopeKind === "BOULDER" &&
      (response.boulders.length !== 1 || response.boulders[0]?.id !== response.placeId)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["boulders"],
      message: "a Boulder media response contains only its selected Boulder",
    });
  }
});
export const RockdevPlaceMediaQueryV3Schema=z.object({
  boulderCharacteristicFilters:PlaceCharacteristicFilterQuerySchema,
  problemCharacteristicFilters:CharacteristicFilterQuerySchema,
}).strict().superRefine((query,context)=>{
  if(query.problemCharacteristicFilters.some(filter=>!["LANDING","HIGHBALL","TIDE_DEPENDENT"].includes(filter.key)))
    context.addIssue({code:z.ZodIssueCode.custom,path:["problemCharacteristicFilters"],message:"Problem media filters accept problem characteristics only"});
});
export type RockdevPlaceMediaQueryV3=z.infer<typeof RockdevPlaceMediaQueryV3Schema>;
export const RockdevPlaceMediaBoulderV3Schema=RockdevPlaceMediaBoulderSchema.extend({
  characteristics:z.array(CharacteristicReadValueSchema).max(32),
}).strict();
export const RockdevPlaceMediaResponseV3Schema=RockdevPlaceMediaResponseV2Schema.innerType().extend({
  schemaVersion:z.literal(3),contract:z.literal(ROCKDEV_PLACE_MEDIA_V3_CONTRACT),
  boulders:z.array(RockdevPlaceMediaBoulderV3Schema).max(2_000),
  filters:z.object({boulderCharacteristics:CharacteristicFilterListSchema,
    problemCharacteristics:CharacteristicFilterListSchema}).strict(),
}).strict().superRefine((response,context)=>{
  if(response.scopeKind==="BOULDER"&&(response.boulders.length!==1||response.boulders[0]?.id!==response.placeId))
    context.addIssue({code:z.ZodIssueCode.custom,path:["boulders"],message:"a Boulder media response contains only its selected Boulder"});
});
export const RockdevPlaceMediaResponseSchema=z.union([
  RockdevPlaceMediaResponseV2Schema,RockdevPlaceMediaResponseV3Schema,
]);
export type RockdevPlaceMediaResponse = z.infer<typeof RockdevPlaceMediaResponseSchema>;

export const RockdevFieldProjectionStatusSchema = z.enum([
  "PENDING",
  "PUBLISHING",
  "MERGIN_COMMITTED",
  "APPLIED",
  "BLOCKED",
]);
export type RockdevFieldProjectionStatus = z.infer<typeof RockdevFieldProjectionStatusSchema>;

export const RockdevFieldProjectionRecordSchema = z.object({
  projectionId: UuidSchema,
  placeId: UuidSchema,
  placeKind: RockdevPlaceKindSchema,
  placeAggregateRevision: RevisionSchema,
  projectId: z.string().trim().min(1).max(255),
  fieldSchemaVersion: z.enum(["rockdev-field-v2","rockdev-field-v3","rockdev-field-v4"]),
  sourceFeatureId: UuidSchema,
  status: RockdevFieldProjectionStatusSchema,
  attemptCount: z.number().int().nonnegative().safe(),
  retryAt: IsoDateTimeSchema.optional(),
  blockedReason: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u).optional(),
  merginProjectVersion: z.number().int().nonnegative().safe().optional(),
  updatedAt: IsoDateTimeSchema,
}).strict().superRefine((projection, context) => {
  if ((projection.status === "BLOCKED") !== (projection.blockedReason !== undefined)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["blockedReason"],
      message: "only blocked field projections expose a sanitized reason",
    });
  }
});

export const RockdevFieldProjectionListResponseSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_FIELD_PROJECTION_V1_CONTRACT),
  placeId: UuidSchema,
  projections: z.array(RockdevFieldProjectionRecordSchema).max(1_000),
}).strict();
export type RockdevFieldProjectionListResponse = z.infer<
  typeof RockdevFieldProjectionListResponseSchema
>;

export const RockdevFieldProjectionRetryRequestSchema = z.object({
  mutationId: UuidSchema,
  projectionId: UuidSchema,
}).strict();
export type RockdevFieldProjectionRetryRequest = z.infer<
  typeof RockdevFieldProjectionRetryRequestSchema
>;

export const RockdevFieldProjectionRetryResponseSchema = z.object({
  projection: RockdevFieldProjectionRecordSchema,
  replayed: z.boolean(),
}).strict();

export const RockdevBoulderPositionRequestSchema = z.object({
  mutationId: UuidSchema,
  expectedAggregateRevision: RevisionSchema,
  expectedGeometryRevision: RevisionSchema,
  expectedSourceProjectVersion: z.number().int().nonnegative().safe().optional(),
  reason: z.string().trim().min(1).max(2_000).optional(),
  location: GeoJsonPointSchema,
  positionSource: z.enum(["MANUAL", "GPS"]),
  accuracyMetres: SpatialEvidenceSchema.innerType().shape.horizontalUncertaintyMetres.unwrap().optional(),
  observedAt: IsoDateTimeSchema.optional(),
}).strict();

export const RockdevPlaceTransitionV2RequestSchema = z.object({
  mutationId: UuidSchema,
  expectedAggregateRevision: RevisionSchema,
  expectedGeometryRevision: RevisionSchema.optional(),
  expectedSourceProjectVersion: z.number().int().nonnegative().safe().optional(),
  lifecycle: RockdevPlaceLifecycleSchema,
  reason: z.string().trim().max(2_000).optional(),
}).strict();

export const RockdevPlaceRenameRequestSchema = z.object({
  mutationId: UuidSchema,
  expectedAggregateRevision: RevisionSchema,
  expectedGeometryRevision: RevisionSchema.optional(),
  expectedSourceProjectVersion: z.number().int().nonnegative().safe().optional(),
  reason: z.string().trim().min(1).max(2_000).optional(),
  name: PlaceNameSchema,
}).strict();
export type RockdevPlaceRenameRequest = z.infer<typeof RockdevPlaceRenameRequestSchema>;

export const RockdevPlaceDeleteRequestSchema = z.object({
  mutationId: UuidSchema,
  expectedAggregateRevision: RevisionSchema,
}).strict();
export type RockdevPlaceDeleteRequest = z.infer<typeof RockdevPlaceDeleteRequestSchema>;

export const RockdevPlaceMutationResponseSchema = z.object({
  place: RockdevPlaceV5Schema,
  replayed: z.boolean(),
}).strict();
export type RockdevPlaceMutationResponse = z.infer<typeof RockdevPlaceMutationResponseSchema>;

export const RockdevPlaceDeleteResponseSchema = z.object({
  placeId: UuidSchema,
  tombstoneReason: z.literal("user_confirmed_mistake"),
  aggregateRevision: RevisionSchema,
  deletedAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();

export const RockdevPlacePromotionV2RequestSchema = z.object({
  mutationId: UuidSchema,
  selectedPlaceId: UuidSchema,
  expectedAggregateRevision: RevisionSchema,
  visibility: CatalogVisibilitySchema.default("MEMBERS"),
}).strict();
export type RockdevPlacePromotionV2Request = z.infer<
  typeof RockdevPlacePromotionV2RequestSchema
>;
export const RockdevPlacePromotionV5RequestSchema = RockdevPlacePromotionV2RequestSchema.extend({
  scope: z.enum(["ALL", "APPROACHES"]).default("ALL"),
}).strict();
export type RockdevPlacePromotionV5Request = z.infer<typeof RockdevPlacePromotionV5RequestSchema>;
export const RockdevPlacePromotionV6RequestSchema = RockdevPlacePromotionV5RequestSchema;
export type RockdevPlacePromotionV6Request = z.infer<typeof RockdevPlacePromotionV6RequestSchema>;

export const RockdevPlacePromotionSubmitRequestSchema = z.object({
  mutationId: UuidSchema,
  expectedSnapshotSha256: Sha256Schema,
  expectedAggregateRevision: RevisionSchema,
}).strict();
export type RockdevPlacePromotionSubmitRequest = z.infer<
  typeof RockdevPlacePromotionSubmitRequestSchema
>;

export const RockdevPromotionPlaceV3Schema = z.discriminatedUnion("kind", [
  z.object({
    placeId: UuidSchema,
    kind: z.enum(["REGION", "AREA", "SECTOR"]),
    name: PlaceNameSchema,
    parentPlaceId: UuidSchema.nullable(),
    depth: z.number().int().min(0).max(31),
    lifecycle: RockdevPlaceLifecycleSchema,
    source: RockdevPlaceSourceSchema,
    aggregateRevision: RevisionSchema,
    geometryRevision: RevisionSchema,
    labelPoint: GeoJsonPointSchema,
    footprint: ExteriorPolygonSchema,
    footprintMode: RockdevFootprintModeSchema,
  }).strict(),
  z.object({
    placeId: UuidSchema,
    kind: z.literal("BOULDER"),
    name: PlaceNameSchema,
    parentPlaceId: UuidSchema.nullable(),
    depth: z.number().int().min(0).max(32),
    lifecycle: RockdevPlaceLifecycleSchema,
    source: RockdevPlaceSourceSchema,
    aggregateRevision: RevisionSchema,
    geometryRevision: RevisionSchema,
    location: GeoJsonPointSchema.nullable(),
    positionSource: z.enum(["MANUAL", "GPS", "MERGIN", "DETECTOR", "CATALOG"]).nullable(),
  }).strict(),
]);
export type RockdevPromotionPlaceV3 = z.infer<typeof RockdevPromotionPlaceV3Schema>;
export const RockdevPromotionPlaceSchema = z.discriminatedUnion("kind", [
  RockdevPromotionPlaceV3Schema.options[0],
  RockdevPromotionPlaceV3Schema.options[1].extend({ parentPlaceId: UuidSchema, depth: z.number().int().min(1).max(32) }),
]);
export type RockdevPromotionPlace = z.infer<typeof RockdevPromotionPlaceSchema>;

export const RockdevPlacePromotionMediaSchema = z.object({
  photos: z.array(z.object({
    id: UuidSchema, blobId: UuidSchema, blobSha256: Sha256Schema,
    canonicalPixelSha256: Sha256Schema, drawingDocumentId: UuidSchema.optional(),
  }).strict()).max(1000),
  exports: z.array(z.object({
    id: UuidSchema, drawingDocumentId: UuidSchema, bundleSha256: Sha256Schema,
    manifestSha256: Sha256Schema, lineIds: z.array(UuidSchema).min(1).max(256),
  }).strict()).max(1000),
}).strict().superRefine((media, context) => {
  if (new Set(media.photos.map(photo => photo.id)).size !== media.photos.length ||
      new Set(media.exports.map(bundle => bundle.id)).size !== media.exports.length ||
      new Set(media.exports.map(bundle => bundle.drawingDocumentId)).size !== media.exports.length ||
      media.exports.some(bundle => new Set(bundle.lineIds).size !== bundle.lineIds.length)) {
    context.addIssue({code:z.ZodIssueCode.custom,message:"promotion media identities must be unique"});
  }
});
export type RockdevPlacePromotionMedia = z.infer<typeof RockdevPlacePromotionMediaSchema>;

export const RockdevPlacePromotionSnapshotV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal(ROCKDEV_PLACE_PROMOTION_V2_CONTRACT),
  snapshotId: UuidSchema,
  selectedPlaceId: UuidSchema,
  visibility: CatalogVisibilitySchema,
  ancestorChain: z.array(RockdevPromotionPlaceSchema).max(32),
  subtree: z.array(RockdevPromotionPlaceSchema).min(1).max(50_000),
  // Older sealed snapshots remain readable without changing their digest. New
  // seals always bind media; an older seal cannot start a new submission.
  media: RockdevPlacePromotionMediaSchema.optional(),
  envelope: CatalogStoredProposalEnvelopeSchema,
  snapshotSha256: Sha256Schema,
  sealedAt: IsoDateTimeSchema,
}).strict();
export type RockdevPlacePromotionSnapshotV2 = z.infer<
  typeof RockdevPlacePromotionSnapshotV2Schema
>;

export const RockdevPlacePromotionSnapshotV3Schema = RockdevPlacePromotionSnapshotV2Schema.extend({
  schemaVersion: z.literal(3), contract: z.literal("topomare.rockdev.place-promotion.v3"),
  ancestorChain: z.array(RockdevPromotionPlaceV3Schema).max(32),
  subtree: z.array(RockdevPromotionPlaceV3Schema).min(1).max(50_000),
  media: RockdevPlacePromotionMediaSchema,
}).strict();
export type RockdevPlacePromotionSnapshotV3 = z.infer<typeof RockdevPlacePromotionSnapshotV3Schema>;

const PromotionCharacteristicsSchema = z.array(CatalogCharacteristicV3Schema).max(32).superRefine((values, context) => {
  const keys=values.map(value=>value.key);
  if(new Set(keys).size!==keys.length||keys.some((key,index)=>index>0&&keys[index-1]!>=key)){
    context.addIssue({code:z.ZodIssueCode.custom,message:"promotion characteristics must be unique and sorted"});
  }
});
export const RockdevPromotionPlaceV4Schema = z.discriminatedUnion("kind", [
  RockdevPromotionPlaceV3Schema.options[0].extend({characteristics:PromotionCharacteristicsSchema}).strict(),
  RockdevPromotionPlaceV3Schema.options[1].extend({characteristics:PromotionCharacteristicsSchema}).strict(),
]);
export type RockdevPromotionPlaceV4 = z.infer<typeof RockdevPromotionPlaceV4Schema>;

export const RockdevPlacePromotionAccessV1Schema = z.object({
  parkings:z.array(z.object({parkingId:UuidSchema,aggregateRevision:RevisionSchema,
    geometryRevision:RevisionSchema}).strict()).max(1_000),
  accessPoints:z.array(z.object({accessPointId:UuidSchema,aggregateRevision:RevisionSchema,
    geometryRevision:RevisionSchema}).strict()).max(1_000),
  routes:z.array(z.object({routeId:UuidSchema,aggregateRevision:RevisionSchema,
    geometryRevision:RevisionSchema}).strict()).max(1_000),
}).strict().superRefine((value,context)=>{
  for(const [path,ids] of [
    ["parkings",value.parkings.map(item=>item.parkingId)],
    ["accessPoints",value.accessPoints.map(item=>item.accessPointId)],
    ["routes",value.routes.map(item=>item.routeId)],
  ] as const){
    if(new Set(ids).size!==ids.length)context.addIssue({code:z.ZodIssueCode.custom,path:[path],message:"promotion access identities must be unique"});
  }
});
export type RockdevPlacePromotionAccessV1 = z.infer<typeof RockdevPlacePromotionAccessV1Schema>;

export const RockdevPlacePromotionSnapshotV4Schema = z.object({
  schemaVersion:z.literal(4),
  contract:z.literal("topomare.rockdev.place-promotion.v4"),
  snapshotId:UuidSchema,
  selectedPlaceId:UuidSchema,
  visibility:CatalogVisibilitySchema,
  ancestorChain:z.array(RockdevPromotionPlaceV4Schema).max(32),
  subtree:z.array(RockdevPromotionPlaceV4Schema).min(1).max(50_000),
  includedBoulders:z.number().int().nonnegative().optional(),
  excludedBoulders:z.number().int().nonnegative().optional(),
  eligibilitySha256:Sha256Schema.optional(),
  media:RockdevPlacePromotionMediaSchema,
  access:RockdevPlacePromotionAccessV1Schema,
  envelope:z.union([CatalogProposalEnvelopeV4Schema,CatalogProposalEnvelopeV3Schema]),
  snapshotSha256:Sha256Schema,
  sealedAt:IsoDateTimeSchema,
}).strict();
export type RockdevPlacePromotionSnapshotV4 = z.infer<typeof RockdevPlacePromotionSnapshotV4Schema>;
export const RockdevPlacePromotionAccessV2Schema = z.object({
  parkings: z.array(RockdevParkingRecordSchema).max(128),
  accessPoints: z.array(RockdevSectorAccessPointRecordSchema).max(128),
  approaches: z.array(ApproachRecordSchema).max(128),
}).strict().superRefine((value, context) => {
  for (const [path, ids] of [
    ["parkings", value.parkings.map(p => p.parkingId)],
    ["accessPoints", value.accessPoints.map(p => p.accessPointId)],
    ["approaches", value.approaches.map(p => p.approachId)],
  ] as const) if (new Set(ids).size !== ids.length) context.addIssue({
    code: "custom", path: [path], message: "Publication access identities must be unique",
  });
});
export type RockdevPlacePromotionAccessV2 = z.infer<typeof RockdevPlacePromotionAccessV2Schema>;
export const RockdevPlacePromotionSnapshotV5Schema = RockdevPlacePromotionSnapshotV4Schema.extend({
  schemaVersion: z.literal(5), contract: z.literal("topomare.rockdev.place-promotion.v5"),
  scope: z.enum(["ALL", "APPROACHES"]), access: RockdevPlacePromotionAccessV2Schema,
  envelope: CatalogProposalEnvelopeV5Schema,
}).strict().superRefine((snapshot, context) => {
  if (snapshot.scope === "APPROACHES" && (snapshot.media.photos.length || snapshot.media.exports.length ||
      snapshot.envelope.changes.some(c => !["PLACE", "ACCESS_FEATURE"].includes(c.entityKind)))) {
    context.addIssue({code: "custom", message: "An approach-only snapshot cannot include unrelated media or climbing problems"});
  }
});
export type RockdevPlacePromotionSnapshotV5 = z.infer<typeof RockdevPlacePromotionSnapshotV5Schema>;
export const RockdevPlacePromotionAccessV3Schema = z.object({
  parkings:z.array(RockdevParkingRecordSchema).max(128),
  approaches:z.array(ApproachRecordV3Schema).max(128),
}).strict().superRefine((value,context)=>{
  for(const [path,ids] of [
    ['parkings',value.parkings.map(parking=>parking.parkingId)],
    ['approaches',value.approaches.map(approach=>approach.approachId)],
  ] as const)if(new Set(ids).size!==ids.length)context.addIssue({
    code:'custom',path:[path],message:'Publication access identities must be unique',
  });
});
export type RockdevPlacePromotionAccessV3=z.infer<typeof RockdevPlacePromotionAccessV3Schema>;
export const RockdevPlacePromotionSnapshotV6Schema=RockdevPlacePromotionSnapshotV4Schema.extend({
  schemaVersion:z.literal(6),contract:z.literal('topomare.rockdev.place-promotion.v6'),
  scope:z.enum(['ALL','APPROACHES']),access:RockdevPlacePromotionAccessV3Schema,
  envelope:CatalogProposalEnvelopeV6Schema,
}).strict().superRefine((snapshot,context)=>{
  if(snapshot.scope==='APPROACHES'&&(snapshot.media.photos.length||snapshot.media.exports.length||
      snapshot.envelope.changes.some(change=>!['PLACE','ACCESS_FEATURE'].includes(change.entityKind))))
    context.addIssue({code:'custom',message:'An approach-only snapshot cannot include unrelated media or climbing problems'});
});
export type RockdevPlacePromotionSnapshotV6=z.infer<typeof RockdevPlacePromotionSnapshotV6Schema>;
export type RockdevCurrentPlacePromotionSnapshot = RockdevPlacePromotionSnapshotV4 | RockdevPlacePromotionSnapshotV5 | RockdevPlacePromotionSnapshotV6;
export const RockdevCurrentPlacePromotionSnapshotSchema: z.ZodType<RockdevCurrentPlacePromotionSnapshot,z.ZodTypeDef,unknown> = z.union([
  RockdevPlacePromotionSnapshotV4Schema, RockdevPlacePromotionSnapshotV5Schema, RockdevPlacePromotionSnapshotV6Schema,
]);
export type RockdevRetainedPlacePromotionSnapshot = RockdevPlacePromotionSnapshotV2 |
  RockdevPlacePromotionSnapshotV3 | RockdevPlacePromotionSnapshotV4 | RockdevPlacePromotionSnapshotV5 | RockdevPlacePromotionSnapshotV6;
export const RockdevRetainedPlacePromotionSnapshotSchema: z.ZodType<RockdevRetainedPlacePromotionSnapshot, z.ZodTypeDef, unknown> = z.union([
  RockdevPlacePromotionSnapshotV2Schema,
  RockdevPlacePromotionSnapshotV3Schema,
  RockdevPlacePromotionSnapshotV4Schema,
  RockdevPlacePromotionSnapshotV5Schema,
  RockdevPlacePromotionSnapshotV6Schema,
]);

export const RockdevPlacePromotionSubmissionResponseSchema = z.object({
  snapshotId: UuidSchema,
  snapshotSha256: Sha256Schema,
  catalogProposalId: UuidSchema,
  catalogState: z.literal("SUBMITTED"),
  submittedAt: IsoDateTimeSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevPlacePromotionSubmissionResponse = z.infer<
  typeof RockdevPlacePromotionSubmissionResponseSchema
>;

export const RockdevBootstrapV3Schema = z.object({
  schemaVersion: z.literal(3),
  contract: z.literal("topomare.rockdev.bootstrap.v3"),
  epochs: z.object({
    hierarchy: z.union([z.literal(1), z.literal(2)]),
    activeClients: z.union([z.literal(1), z.literal(2)]),
  }).strict(),
  capabilities: z.object({
    canCreate: z.boolean(), canTransition: z.boolean(), canCurate: z.boolean(), canAdmin: z.boolean(),
    canAddBoulder: z.boolean(), canAddPhoto: z.boolean(), canDeleteOwnUnfrozenPhoto: z.boolean(), canDrawTopo: z.boolean(),
  }).strict(),
  formats: z.object({ workspace: z.literal(6), sync: z.literal(3), mapCatalog: z.literal(3), mapPack: z.literal(2) }).strict(),
}).strict();
export type RockdevBootstrapV3 = z.infer<typeof RockdevBootstrapV3Schema>;

export const RockdevBootstrapV4Schema = RockdevBootstrapV3Schema.extend({
  schemaVersion: z.literal(4), contract: z.literal("topomare.rockdev.bootstrap.v4"),
  formats: z.object({ workspace: z.literal(7), sync: z.literal(4), mapCatalog: z.literal(4), mapPack: z.literal(5) }).strict(),
}).strict();
export type RockdevBootstrapV4 = z.infer<typeof RockdevBootstrapV4Schema>;

// v4 is retained for clients tied to field-v3. Current clients explicitly
// advertise the characteristic-capable field-v5 workspace and access editor.
export const RockdevBootstrapV5Schema = RockdevBootstrapV4Schema.extend({
  schemaVersion:z.literal(5),contract:z.literal("topomare.rockdev.bootstrap.v5"),
  capabilities:RockdevBootstrapV4Schema.shape.capabilities.extend({canEditAccess:z.boolean()}).strict(),
  formats:z.object({workspace:z.literal(9),sync:z.literal(6),mapCatalog:z.literal(4),mapPack:z.literal(5)}).strict(),
}).strict();
export type RockdevBootstrapV5=z.infer<typeof RockdevBootstrapV5Schema>;

export const RockdevPlaceGroupingRequestSchema = z.object({
  mutationId:UuidSchema,
  members:z.array(z.object({placeId:UuidSchema,expectedAggregateRevision:RevisionSchema}).strict()).min(1).max(5000),
  parentPlaceId:UuidSchema.nullable(),expectedParentAggregateRevision:RevisionSchema.nullable(),
  newSectorName:PlaceNameSchema.optional(),
}).strict().superRefine((request,context)=>{
  if((request.parentPlaceId===null)!==(request.expectedParentAggregateRevision===null))context.addIssue({code:'custom',message:'Parent and expected revision must be supplied together'});
  if(new Set(request.members.map(m=>m.placeId)).size!==request.members.length)context.addIssue({code:'custom',message:'Group members must be unique'});
});
export const RockdevPlaceGroupingResponseSchema=z.object({places:z.array(RockdevPlaceV5Schema).max(5001),replayed:z.boolean()}).strict();
