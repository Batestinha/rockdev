import { z } from "zod";
import { GeoJsonPointSchema, IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";
import { RockdevActorSchema, RockdevPlatformUserActorSchema } from "./rockdev-actor.js";
import {
  RockdevPlaceGeometryUpdateRequestSchema,
  RockdevPlaceKindSchema,
  RockdevPlaceDisplayNameSchema,
  RockdevPlaceLifecycleSchema, RockdevDisplayLifecycleSchema,
  RockdevPlaceV2Schema, RockdevPlaceV3Schema, RockdevPlaceV4Schema, RockdevPlaceV5Schema,
} from "./rockdev-places.js";

export const ROCKDEV_PLACE_MERGIN_COMMAND_V1_CONTRACT = "topomare.rockdev.place-mergin-command.v1" as const;
export const ROCKDEV_PLACE_ACTION_DETAIL_V1_CONTRACT = "topomare.rockdev.place-action-detail.v1" as const;
const Revision = z.number().int().positive().safe();
const Reason = z.string().trim().min(1).max(2_000);
const CommandBase = {
  mutationId: UuidSchema,
  expectedAggregateRevision: Revision,
  expectedGeometryRevision: Revision,
  expectedSourceProjectVersion: z.number().int().nonnegative().safe(),
  reason: Reason,
};

/** A field GPS fix: never rougher than 100 m. The shared climbing uncertainty allows kilometres for sketch placements, so
 * the field command keeps its own bound rather than inheriting that one. */
const FieldAccuracyMetresSchema = z.number().finite().min(0).max(100);
/** A field-drawn footprint: each ring once. A repeated ring is a malformed drawing, never a hole. */
const FieldFootprintSchema = RockdevPlaceGeometryUpdateRequestSchema.shape.footprint.refine((footprint) => {
  const polygons = footprint.type === "Polygon" ? [footprint.coordinates] : footprint.coordinates;
  return polygons.every((rings) => new Set(rings.map((ring) => JSON.stringify(ring))).size === rings.length);
}, "A footprint repeats a ring");
export const RockdevPlaceMerginCommandRequestSchema = z.discriminatedUnion("operation", [
  z.object({ ...CommandBase, operation: z.literal("RENAME"), name: z.string().trim().min(1).max(240) }).strict(),
  z.object({ ...CommandBase, operation: z.literal("LIFECYCLE"), reason: Reason.optional(), lifecycle: RockdevPlaceLifecycleSchema }).strict(),
  z.object({ ...CommandBase, operation: z.literal("BOULDER_POSITION"), location: GeoJsonPointSchema,
    positionSource: z.enum(["MANUAL", "GPS"]), accuracyMetres: FieldAccuracyMetresSchema.optional(),
    observedAt: IsoDateTimeSchema.optional() }).strict(),
  z.object({ ...CommandBase, operation: z.literal("CONTAINER_GEOMETRY"),
    labelPoint: GeoJsonPointSchema, footprint: FieldFootprintSchema }).strict(),
]);
export type RockdevPlaceMerginCommandRequest = z.infer<typeof RockdevPlaceMerginCommandRequestSchema>;

export const RockdevPlaceMerginCommandStatusSchema = z.enum([
  "queued", "publishing", "committed", "applied", "quarantined", "failed",
]);
export type RockdevPlaceMerginCommandStatus = z.infer<typeof RockdevPlaceMerginCommandStatusSchema>;

export const RockdevPlaceMerginCommandSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_PLACE_MERGIN_COMMAND_V1_CONTRACT),
  commandId: UuidSchema,
  placeId: UuidSchema,
  placeKind: RockdevPlaceKindSchema,
  source: z.object({
    projectId: z.string().min(1).max(255),
    featureId: UuidSchema,
    fieldSchemaVersion: z.enum(["rockdev-field-v2","rockdev-field-v3","rockdev-field-v4"]),
  }).strict(),
  actor: RockdevPlatformUserActorSchema,
  request: RockdevPlaceMerginCommandRequestSchema,
  requestSha256: Sha256Schema,
  status: RockdevPlaceMerginCommandStatusSchema,
  statusRevision: Revision.max(10_000),
  createdAt: IsoDateTimeSchema,
  statusAt: IsoDateTimeSchema,
  sourceProjectVersion: z.number().int().nonnegative().safe().optional(),
  failureCode: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u).optional(),
}).strict().superRefine((command, context) => {
  if ((command.request.operation === "BOULDER_POSITION" && command.placeKind !== "BOULDER") ||
      (command.request.operation === "CONTAINER_GEOMETRY" && command.placeKind === "BOULDER")) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["request", "operation"], message: "command does not apply to this place kind" });
  }
  if ((["quarantined", "failed"].includes(command.status)) !== (command.failureCode !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["failureCode"], message: "terminal failures require a stable failure code" });
  }
  if (["committed", "applied"].includes(command.status) && command.sourceProjectVersion === undefined) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["sourceProjectVersion"], message: "committed commands require a retained source version" });
  }
  if (command.sourceProjectVersion !== undefined &&
      (command.sourceProjectVersion <= command.request.expectedSourceProjectVersion ||
        !["committed", "applied", "quarantined"].includes(command.status))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["sourceProjectVersion"], message: "native publication must advance the frozen source version" });
  }
});
export type RockdevPlaceMerginCommand = z.infer<typeof RockdevPlaceMerginCommandSchema>;

export const RockdevPlaceMerginCommandResponseSchema = z.object({
  command: RockdevPlaceMerginCommandSchema,
  replayed: z.boolean(),
}).strict();
export type RockdevPlaceMerginCommandResponse = z.infer<typeof RockdevPlaceMerginCommandResponseSchema>;

export const RockdevPlaceCommandBlockReasonSchema = z.enum([
  "permission_denied", "invalid_place_kind", "place_deleted", "blocked_ancestor", "source_not_mergin",
  "mergin_source_unavailable", "mergin_assignment_required", "command_pending", "relocation_requires_curator",
  "command_workflows_unavailable",
]);
export type RockdevPlaceCommandBlockReason = z.infer<typeof RockdevPlaceCommandBlockReasonSchema>;
export const RockdevPlaceActionCapabilitySchema = z.discriminatedUnion("transport", [
  z.object({ transport: z.literal("DIRECT") }).strict(),
  z.object({ transport: z.literal("MERGIN_COMMAND"), sourceProjectId: z.string().min(1).max(255),
    sourceFeatureId: UuidSchema, expectedSourceProjectVersion: z.number().int().nonnegative().safe() }).strict(),
  z.object({ transport: z.literal("OFFLINE_SYNC_V3"), assignmentId: UuidSchema }).strict(),
  z.object({ transport: z.literal("BLOCKED"), reason: RockdevPlaceCommandBlockReasonSchema,
    pendingCommandId: UuidSchema.optional() }).strict(),
]);
export type RockdevPlaceActionCapability = z.infer<typeof RockdevPlaceActionCapabilitySchema>;
export const RockdevPlaceActionCapabilitiesSchema = z.object({
  rename: RockdevPlaceActionCapabilitySchema, lifecycle: RockdevPlaceActionCapabilitySchema,
  position: RockdevPlaceActionCapabilitySchema, geometry: RockdevPlaceActionCapabilitySchema,
}).strict();
export type RockdevPlaceActionCapabilities = z.infer<typeof RockdevPlaceActionCapabilitiesSchema>;
export const RockdevPlaceDetailV2Schema = z.object({
  schemaVersion: z.literal(2), contract: z.literal("topomare.rockdev.place-detail.v2"),
  place: RockdevPlaceV2Schema, capabilities: RockdevPlaceActionCapabilitiesSchema,
}).strict();
export const RockdevPlaceDetailV3Schema = RockdevPlaceDetailV2Schema.extend({
  schemaVersion:z.literal(3),contract:z.literal("topomare.rockdev.place-detail.v3"),place:RockdevPlaceV3Schema,
});
export const RockdevPlaceDetailV4Schema = RockdevPlaceDetailV2Schema.extend({
  schemaVersion:z.literal(4),contract:z.literal("topomare.rockdev.place-detail.v4"),place:RockdevPlaceV4Schema,
});
export const RockdevPlaceDetailV5Schema = RockdevPlaceDetailV2Schema.extend({
  schemaVersion:z.literal(5),contract:z.literal("topomare.rockdev.place-detail.v5"),place:RockdevPlaceV5Schema,
});
export const RockdevPlaceAncestorSchema = z.object({
  placeId:UuidSchema,name:RockdevPlaceDisplayNameSchema,kind:RockdevPlaceKindSchema,
  lifecycle:RockdevDisplayLifecycleSchema,
}).strict();
export const RockdevPlaceDetailV6Schema = RockdevPlaceDetailV2Schema.extend({
  schemaVersion:z.literal(6),contract:z.literal("topomare.rockdev.place-detail.v6"),place:RockdevPlaceV5Schema,
  ancestorChain:z.array(RockdevPlaceAncestorSchema).max(32),
});
export type RockdevPlaceDetailV6 = z.infer<typeof RockdevPlaceDetailV6Schema>;
export const RockdevPlaceMerginCommandListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50), cursor: z.string().min(1).max(512).optional(),
}).strict();
export const RockdevPlaceMerginCommandListResponseSchema = z.object({
  schemaVersion: z.literal(1), contract: z.literal("topomare.rockdev.place-mergin-command-list.v1"),
  placeId: UuidSchema, commands: z.array(RockdevPlaceMerginCommandSchema).max(100),
  nextCursor: z.string().min(1).max(512).nullable(),
}).strict();

export const RockdevPlaceActionDetailSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal(ROCKDEV_PLACE_ACTION_DETAIL_V1_CONTRACT),
  detailId: UuidSchema,
  actionId: UuidSchema,
  actionSource: z.enum(["PLACE", "BOULDER", "CORRECTION", "MERGIN_COMMAND"]),
  placeId: UuidSchema,
  actor: RockdevActorSchema,
  reason: Reason,
  beforeAggregateRevision: Revision.nullable(),
  afterAggregateRevision: Revision.nullable(),
  requestSha256: Sha256Schema,
  sourceEvidenceSha256: Sha256Schema.nullable(),
  occurredAt: IsoDateTimeSchema,
}).strict().superRefine((detail, context) => {
  if ((detail.beforeAggregateRevision === null && detail.afterAggregateRevision !== 1) ||
      (detail.beforeAggregateRevision !== null && detail.afterAggregateRevision !== null &&
        detail.afterAggregateRevision !== detail.beforeAggregateRevision + 1)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["afterAggregateRevision"], message: "an applied action must advance the retained revision" });
  }
  if ((detail.actionSource === "MERGIN_COMMAND") !== (detail.afterAggregateRevision === null) ||
      detail.actor.kind !== "PLATFORM_USER") {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "action evidence must match its retained human action or pending command" });
  }
});

// A physical edit may also move the object between derived groups. Retain all revisions.
export const RockdevPlaceActionDetailV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal("topomare.rockdev.place-action-detail.v2"),
  detailId: UuidSchema,
  actionId: UuidSchema,
  actionSource: z.enum(["PLACE", "BOULDER", "CORRECTION", "MERGIN_COMMAND"]),
  placeId: UuidSchema,
  actor: RockdevActorSchema,
  reason: Reason,
  beforeAggregateRevision: Revision.nullable(),
  afterAggregateRevision: Revision.nullable(),
  requestSha256: Sha256Schema,
  sourceEvidenceSha256: Sha256Schema.nullable(),
  occurredAt: IsoDateTimeSchema,
}).strict().superRefine((detail, context) => {
  if ((detail.beforeAggregateRevision === null && detail.afterAggregateRevision !== 1) ||
      (detail.beforeAggregateRevision !== null && detail.afterAggregateRevision !== null &&
        detail.afterAggregateRevision <= detail.beforeAggregateRevision)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["afterAggregateRevision"], message: "an applied action must advance the retained revision" });
  }
  if ((detail.actionSource === "MERGIN_COMMAND") !== (detail.afterAggregateRevision === null) ||
      detail.actor.kind !== "PLATFORM_USER") {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "action evidence must match its retained human action or pending command" });
  }
});

export const RockdevRetainedPlaceActionDetailSchema = z.union([RockdevPlaceActionDetailSchema,RockdevPlaceActionDetailV2Schema]);

/** The state graph is shared by status import and UI retry explanations. */
export function placeMerginCommandTransitionAllowed(
  previous: RockdevPlaceMerginCommandStatus | null,
  next: RockdevPlaceMerginCommandStatus,
): boolean {
  if (previous === null) return next === "queued";
  if (previous === "queued") return ["publishing", "failed", "quarantined"].includes(next);
  if (previous === "publishing") return ["publishing", "committed", "failed", "quarantined"].includes(next);
  if (previous === "committed") return ["applied", "quarantined"].includes(next);
  return false;
}
