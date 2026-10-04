import { z } from "zod";
import { GeoJsonPointSchema, IsoDateTimeSchema, Sha256Schema, UuidSchema } from "./common.js";
import { CharacteristicFilterQuerySchema,CharacteristicReadValueSchema, CharacteristicMutationValueSchema } from "./characteristics.js";

const CoordinateSchema = z.tuple([
  z.number().finite().min(-180).max(180),
  z.number().finite().min(-90).max(90),
]);
export const RockdevApproachLineStringSchema = z.object({
  type: z.literal("LineString"),
  coordinates: z.array(CoordinateSchema).min(2).max(4_096),
}).strict().superRefine((line, context) => {
  if (new Set(line.coordinates.map(point => point.join(":"))).size < 2) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "approach geometry must contain two distinct positions" });
  }
});

export const RockdevAccessProvenanceSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("MANUAL") }).strict(),
  z.object({ source: z.literal("GPS"), sourceSha256: Sha256Schema }).strict(),
  z.object({ source: z.literal("GPX"), sourceSha256: Sha256Schema,
    originalFileName: z.string().trim().min(1).max(255).optional() }).strict(),
  z.object({ source: z.literal("OSM"), sourceSha256: Sha256Schema,
    snapshot: z.string().trim().min(1).max(255),
    elementIds: z.array(z.string().regex(/^(?:node|way|relation)\/[1-9][0-9]*$/u)).min(1).max(4_096) }).strict(),
]);

export const RockdevApproachEndpointSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("PARKING"), parkingId: UuidSchema }).strict(),
  z.object({ kind: z.literal("SECTOR_ACCESS_POINT"), accessPointId: UuidSchema }).strict(),
  z.object({ kind: z.literal("BOULDER"), boulderId: UuidSchema }).strict(),
]);
export type RockdevApproachEndpoint = z.infer<typeof RockdevApproachEndpointSchema>;

function endpointIdentity(endpoint: RockdevApproachEndpoint): string {
  if (endpoint.kind === "PARKING") return `PARKING:${endpoint.parkingId}`;
  if (endpoint.kind === "BOULDER") return `BOULDER:${endpoint.boulderId}`;
  return `SECTOR_ACCESS_POINT:${endpoint.accessPointId}`;
}

export const RockdevApproachLegInputSchema = z.object({
  legId: UuidSchema,
  from: RockdevApproachEndpointSchema,
  to: RockdevApproachEndpointSchema,
  direction: z.enum(["BOTH", "A_TO_B", "B_TO_A"]),
  geometry: RockdevApproachLineStringSchema,
}).strict().superRefine((leg, context) => {
  if (endpointIdentity(leg.from) === endpointIdentity(leg.to)) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "approach leg endpoints must differ" });
  }
});

export const RockdevApproachDestinationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("SECTOR_ACCESS_POINT"), accessPointId: UuidSchema }).strict(),
  z.object({ kind: z.literal("BOULDER"), boulderId: UuidSchema }).strict(),
]);
const RockdevSectorApproachDestinationSchema = z.object({
  kind:z.literal("SECTOR_ACCESS_POINT"),accessPointId:UuidSchema,
}).strict();
const RockdevSectorApproachEndpointSchema = z.discriminatedUnion("kind", [
  z.object({kind:z.literal("PARKING"),parkingId:UuidSchema}).strict(),
  RockdevSectorApproachDestinationSchema,
]);
const RockdevSectorApproachLegInputSchema = z.object({
  legId:UuidSchema,from:RockdevSectorApproachEndpointSchema,to:RockdevSectorApproachEndpointSchema,
  direction:z.enum(["BOTH","A_TO_B","B_TO_A"]),geometry:RockdevApproachLineStringSchema,
}).strict().superRefine((leg,context)=>{
  if(endpointIdentity(leg.from)===endpointIdentity(leg.to))
    context.addIssue({code:z.ZodIssueCode.custom,message:"approach leg endpoints must differ"});
});

const Mutation = {
  mutationId: UuidSchema,
  observedAt: IsoDateTimeSchema,
} as const;
const UpdateMutation = {
  ...Mutation,
  expectedRevision: z.number().int().positive().safe(),
} as const;
const Notes = z.string().trim().max(10_000).optional();
const Name = z.string().trim().min(1).max(240);

const RockdevParkingFieldsSchema = z.object({
  ...Mutation,
  name: Name,
  location: GeoJsonPointSchema,
  capacity: z.number().int().positive().safe().optional(),
  notes: Notes,
  provenance: RockdevAccessProvenanceSchema,
  placeIds: z.array(UuidSchema).min(1).max(100),
}).strict();
export const RockdevParkingCreateRequestSchema = RockdevParkingFieldsSchema.superRefine(uniquePlaceIds);
export const RockdevParkingUpdateRequestSchema = RockdevParkingFieldsSchema.omit({ mutationId: true })
  .extend({ ...UpdateMutation }).superRefine(uniquePlaceIds);

function uniquePlaceIds(value: { placeIds: string[] }, context: z.RefinementCtx): void {
  if (new Set(value.placeIds).size !== value.placeIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["placeIds"], message: "parking place links must be unique" });
  }
}

export const RockdevSectorAccessPointCreateRequestSchema = z.object({
  ...Mutation,
  sectorId: UuidSchema,
  name: Name,
  location: GeoJsonPointSchema,
  notes: Notes,
  provenance: RockdevAccessProvenanceSchema,
}).strict();
export const RockdevSectorAccessPointUpdateRequestSchema = RockdevSectorAccessPointCreateRequestSchema
  .omit({ mutationId: true, sectorId: true }).extend({ ...UpdateMutation });

const RockdevApproachRouteFieldsSchema = z.object({
  ...Mutation,
  name: Name,
  parkingId: UuidSchema,
  destination: RockdevSectorApproachDestinationSchema,
  estimatedMinutes: z.number().int().positive().max(24 * 60).optional(),
  notes: Notes,
  provenance: RockdevAccessProvenanceSchema,
  legs: z.array(RockdevSectorApproachLegInputSchema).min(1).max(128),
  characteristics: z.array(CharacteristicMutationValueSchema).max(2).default([]),
}).strict();
export const RockdevApproachRouteCreateRequestSchema = RockdevApproachRouteFieldsSchema.superRefine(validateRoute);
export const RockdevApproachRouteUpdateRequestSchema = RockdevApproachRouteFieldsSchema
  .omit({ mutationId: true }).extend({ ...UpdateMutation }).superRefine(validateRoute);

function validateRoute(route: {
  parkingId: string;
  destination: z.infer<typeof RockdevSectorApproachDestinationSchema>;
  legs: z.infer<typeof RockdevSectorApproachLegInputSchema>[];
  characteristics: z.infer<typeof CharacteristicMutationValueSchema>[];
}, context: z.RefinementCtx): void {
  const legIds = route.legs.map(leg => leg.legId);
  if (new Set(legIds).size !== legIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["legs"], message: "route leg IDs must be unique" });
  }
  const first = route.legs[0];
  const last = route.legs.at(-1);
  if (!first || first.from.kind !== "PARKING" || first.from.parkingId !== route.parkingId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["legs", 0, "from"], message: "route must start at its parking" });
  }
  if (last && endpointIdentity(last.to) !== endpointIdentity(route.destination)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["legs"], message: "route must end at its explicit destination" });
  }
  for (let index = 1; index < route.legs.length; index++) {
    if (endpointIdentity(route.legs[index - 1]!.to) !== endpointIdentity(route.legs[index]!.from)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["legs", index], message: "route legs must form one ordered chain" });
    }
  }
  if (route.characteristics.some(item => !["APPROACH_STEEPNESS", "APPROACH_SAFETY"].includes(item.key)) ||
      new Set(route.characteristics.map(item => item.key)).size !== route.characteristics.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["characteristics"], message: "route creation accepts unique authored approach ratings only" });
  }
}

export const RockdevAccessRetireRequestSchema = z.object({
  ...UpdateMutation,
  reason: z.string().trim().min(1).max(2_000),
}).strict();

export const RockdevParkingRecordSchema = z.object({
  parkingId: UuidSchema,
  name: Name,
  location: GeoJsonPointSchema,
  capacity: z.number().int().positive().safe().optional(),
  notes: Notes,
  provenance: RockdevAccessProvenanceSchema,
  placeIds: z.array(UuidSchema).max(100),
  aggregateRevision: z.number().int().positive().safe(),
  geometryRevision: z.number().int().positive().safe(),
  tombstonedAt: IsoDateTimeSchema.optional(),
}).strict();

export const RockdevSectorAccessPointRecordSchema = z.object({
  accessPointId: UuidSchema,
  sectorId: UuidSchema,
  name: Name,
  location: GeoJsonPointSchema,
  notes: Notes,
  provenance: RockdevAccessProvenanceSchema,
  aggregateRevision: z.number().int().positive().safe(),
  geometryRevision: z.number().int().positive().safe(),
  tombstonedAt: IsoDateTimeSchema.optional(),
}).strict();

export const RockdevApproachRouteRecordSchema = z.object({
  routeId: UuidSchema,
  name: Name,
  parkingId: UuidSchema,
  destination: RockdevApproachDestinationSchema,
  estimatedMinutes: z.number().int().positive().max(24 * 60).optional(),
  notes: Notes,
  provenance: RockdevAccessProvenanceSchema,
  geometry: RockdevApproachLineStringSchema,
  legs: z.array(RockdevApproachLegInputSchema).min(1).max(128),
  distanceMetres: z.number().finite().positive().max(1_000_000),
  characteristics: z.array(CharacteristicReadValueSchema).max(3),
  staleCharacteristics: z.array(CharacteristicReadValueSchema).max(2).default([]),
  aggregateRevision: z.number().int().positive().safe(),
  geometryRevision: z.number().int().positive().safe(),
  availability: z.enum(["AVAILABLE", "NEEDS_REPAIR"]),
  tombstonedAt: IsoDateTimeSchema.optional(),
}).strict();

export const RockdevAccessMutationResponseSchema = z.object({
  resourceKind: z.enum(["PARKING", "SECTOR_ACCESS_POINT", "APPROACH_ROUTE"]),
  resourceId: UuidSchema,
  resultingRevision: z.number().int().positive().safe(),
  replayed: z.boolean(),
}).strict();

export const RockdevAccessPlaceResponseSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.access.v1"),
  placeId: UuidSchema,
  parkings: z.array(RockdevParkingRecordSchema).max(1_000),
  accessPoints: z.array(RockdevSectorAccessPointRecordSchema).max(1_000),
  routes: z.array(RockdevApproachRouteRecordSchema).max(2_000),
}).strict();
export const RockdevAccessPlaceQuerySchema=z.object({
  characteristicFilters:CharacteristicFilterQuerySchema,
}).strict().superRefine((query,context)=>{
  if(query.characteristicFilters.some(filter=>!["APPROACH_DISTANCE","APPROACH_STEEPNESS","APPROACH_SAFETY"].includes(filter.key)))
    context.addIssue({code:z.ZodIssueCode.custom,path:["characteristicFilters"],message:"Access reads accept approach characteristic filters only"});
});

export type RockdevParkingCreateRequest = z.infer<typeof RockdevParkingCreateRequestSchema>;
export type RockdevParkingUpdateRequest = z.infer<typeof RockdevParkingUpdateRequestSchema>;
export type RockdevSectorAccessPointCreateRequest = z.infer<typeof RockdevSectorAccessPointCreateRequestSchema>;
export type RockdevSectorAccessPointUpdateRequest = z.infer<typeof RockdevSectorAccessPointUpdateRequestSchema>;
export type RockdevApproachRouteCreateRequest = z.infer<typeof RockdevApproachRouteCreateRequestSchema>;
export type RockdevApproachRouteUpdateRequest = z.infer<typeof RockdevApproachRouteUpdateRequestSchema>;
export type RockdevAccessRetireRequest = z.infer<typeof RockdevAccessRetireRequestSchema>;
export type RockdevApproachRouteRecord = z.infer<typeof RockdevApproachRouteRecordSchema>;
