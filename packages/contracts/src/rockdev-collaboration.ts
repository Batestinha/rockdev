import {z} from "zod";
import {UuidSchema,IsoDateTimeSchema} from "./common.js";
import {RockdevOfflineWorkspaceManifestV10Schema} from "./rockdev-offline.js";
import {ClimbingEditorPlaceSchema} from '@topomare/rockexplorer/climbing/editor-places';

export const ROCKDEV_WORKSPACE_V11_CONTRACT="topomare.rockdev.offline.v11" as const;
export const ROCKDEV_OFFLINE_SYNC_V8_CONTRACT="topomare.rockdev.offline-sync.v8" as const;
export const PLATFORM_MERGIN_SERVICE_WRITER_CONTRACT="topomare.platform.mergin-service-writer.v1" as const;
export const PLATFORM_MERGIN_SERVICE_WRITER_ENDPOINT="/internal/v1/rockdev/mergin-service-writer-leases" as const;
export const PlatformMerginServiceWriterRequestV1Schema=z.object({
  schemaVersion:z.literal(1),contract:z.literal(PLATFORM_MERGIN_SERVICE_WRITER_CONTRACT),
  requestId:UuidSchema,projectId:z.string().min(1).max(255),purpose:z.literal("ROCKDEV_PROJECTION_V6"),
  requestedTtlSeconds:z.literal(120),
}).strict();
export const PlatformMerginServiceWriterResponseV1Schema=z.discriminatedUnion("granted",[
  z.object({schemaVersion:z.literal(1),contract:z.literal(PLATFORM_MERGIN_SERVICE_WRITER_CONTRACT),
    requestId:UuidSchema,granted:z.literal(false),reason:z.enum(["PROJECT_DENIED","LEASE_EXPIRED"])}).strict(),
  z.object({schemaVersion:z.literal(1),contract:z.literal(PLATFORM_MERGIN_SERVICE_WRITER_CONTRACT),
    requestId:UuidSchema,granted:z.literal(true),leaseId:UuidSchema,projectId:z.string().min(1).max(255),
    login:z.string().min(1).max(255),password:z.string().min(32).max(4096),
    issuedAt:IsoDateTimeSchema,expiresAt:IsoDateTimeSchema}).strict(),
]);

export const RockdevFieldTargetSchema=z.object({
  recordKind:z.enum(["PLACE","PROBLEM"]),recordId:UuidSchema,
  fieldKey:z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/u),
}).strict();
export const RockdevFieldRevisionSchema=RockdevFieldTargetSchema.extend({
  revision:z.number().int().positive().safe(),
}).strict();

const WorkspaceV11Fields=RockdevOfflineWorkspaceManifestV10Schema.innerType()
  .extend({schemaVersion:z.literal(11),contract:z.literal(ROCKDEV_WORKSPACE_V11_CONTRACT),
    fieldSchemaVersion:z.literal("rockdev-field-v7"),
    placeHierarchy:RockdevOfflineWorkspaceManifestV10Schema.innerType().shape.placeHierarchy.extend({
      places:z.array(z.union([ClimbingEditorPlaceSchema,RockdevOfflineWorkspaceManifestV10Schema.innerType().shape.placeHierarchy.shape.places.element])).max(50_000),
    }),
    fieldRevisions:z.array(RockdevFieldRevisionSchema).max(500_000),
  }).strict();

export type WorkspaceV11References = Pick<z.output<typeof RockdevOfflineWorkspaceManifestV10Schema>,
  'problems' | 'projectedPlaces' | 'projectId'> & {
  placeHierarchy: {places: {placeId: string; kind: string}[]};
  fieldRevisions: z.output<typeof RockdevFieldRevisionSchema>[];
};

export function validateWorkspaceV11References(workspace: WorkspaceV11References, context: z.RefinementCtx) {
  const places=new Map(workspace.placeHierarchy.places.map(place=>[place.placeId,place] as const));
  const projected=new Map(workspace.projectedPlaces.map(place=>[place.placeId,place] as const));
  if(projected.size!==workspace.projectedPlaces.length)context.addIssue({code:"custom",
    path:["projectedPlaces"],message:"Projected place identities must be unique"});
  for(const [index,place] of workspace.projectedPlaces.entries())
    if(place.projectId!==workspace.projectId||places.get(place.placeId)?.kind!==place.placeKind)
      context.addIssue({code:"custom",path:["projectedPlaces",index],
        message:"Projected place must match this project and hierarchy"});
  for(const [index,problem] of workspace.problems.entries())
    if(problem.projectId!==workspace.projectId||!projected.has(problem.boulderId))
      context.addIssue({code:"custom",path:["problems",index],
        message:"Offline problem requires a projected Boulder"});
  const problemIds=new Set(workspace.problems.map(problem=>problem.problemId));
  const seen=new Set<string>();
  for(const [index,field] of workspace.fieldRevisions.entries()){
    const key=`${field.recordKind}:${field.recordId}:${field.fieldKey}`;
    if(seen.has(key))context.addIssue({code:"custom",path:["fieldRevisions",index],
      message:"Field revisions must be unique"});
    seen.add(key);
    if(field.recordKind==="PLACE"&&!places.has(field.recordId)||
      field.recordKind==="PROBLEM"&&!problemIds.has(field.recordId))
      context.addIssue({code:"custom",path:["fieldRevisions",index],
        message:"Field revision target must be in this workspace"});
  }
}

export const RockdevOfflineWorkspaceManifestV11Schema = WorkspaceV11Fields.superRefine(validateWorkspaceV11References);
export type RockdevOfflineWorkspaceManifestV11=z.infer<typeof RockdevOfflineWorkspaceManifestV11Schema>;

export const RockdevOfflineFieldOperationV8Schema=RockdevFieldTargetSchema.extend({
  mutationId:UuidSchema,expectedFieldRevision:z.number().int().positive().safe(),value:z.unknown(),
  observedAt:IsoDateTimeSchema,
}).strict();
export type RockdevOfflineFieldOperationV8=z.infer<typeof RockdevOfflineFieldOperationV8Schema>;
export const RockdevOfflineSyncBatchV8Schema=z.object({
  schemaVersion:z.literal(8),contract:z.literal(ROCKDEV_OFFLINE_SYNC_V8_CONTRACT),
  batchId:UuidSchema,deviceId:UuidSchema,createdAt:IsoDateTimeSchema,
  operations:z.array(RockdevOfflineFieldOperationV8Schema).min(1).max(100),
}).strict().superRefine((batch,context)=>{
  const ids=new Set<string>();
  for(const [index,operation] of batch.operations.entries()){
    if(ids.has(operation.mutationId))context.addIssue({code:"custom",path:["operations",index,"mutationId"],
      message:"Mutation IDs must be unique within a batch"});
    ids.add(operation.mutationId);
  }
});
export type RockdevOfflineSyncBatchV8=z.infer<typeof RockdevOfflineSyncBatchV8Schema>;

export const RockdevOfflineFieldResultV8Schema=z.object({mutationId:UuidSchema,
  status:z.enum(["APPLIED","DEFERRED","STALE","REVOKED","REJECTED"]),
  fieldRevision:z.number().int().positive().safe().optional(),
  currentValue:z.unknown().optional(),draftValue:z.unknown().optional(),
  reason:z.string().max(200).optional(),
}).strict();
export const RockdevOfflineSyncResponseV8Schema=z.object({
  schemaVersion:z.literal(8),contract:z.literal(ROCKDEV_OFFLINE_SYNC_V8_CONTRACT),
  batchId:UuidSchema,results:z.array(RockdevOfflineFieldResultV8Schema).min(1).max(100),
}).strict();
export type RockdevOfflineSyncResponseV8=z.infer<typeof RockdevOfflineSyncResponseV8Schema>;
