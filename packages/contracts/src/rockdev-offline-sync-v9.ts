import {z} from "zod";
import {GeoJsonPointSchema,IsoDateTimeSchema,UuidSchema} from "./common.js";
import {RockdevPhysicalKindSchema,RockdevBoulderPositionRequestSchema,
  RockdevPlaceTransitionV2RequestSchema} from "./rockdev-places.js";
import {RockdevFieldTargetSchema} from "./rockdev-collaboration.js";
import {RockdevPhotoUploadIntentRequestSchema,RockdevPhotoUploadIntentResponseSchema} from "./rockdev.js";

export const ROCKDEV_OFFLINE_SYNC_V9_CONTRACT="topomare.rockdev.offline-sync.v9" as const;

const OperationCommon={operationId:UuidSchema,observedAt:IsoDateTimeSchema,
  dependsOn:z.array(UuidSchema).max(99).optional()};
export const RockdevOfflinePhotoTargetV9Schema=z.discriminatedUnion("referenceKind",[
  z.object({referenceKind:z.literal("PLACE"),placeId:UuidSchema}).strict(),
  z.object({referenceKind:z.literal("LOCAL_PLACE"),localPlaceId:UuidSchema}).strict(),
]);
export const RockdevOfflineOperationV9Schema=z.discriminatedUnion("kind",[
  RockdevFieldTargetSchema.extend({...OperationCommon,kind:z.literal("FIELD_PATCH"),
    expectedFieldRevision:z.number().int().positive().safe(),value:z.unknown()}).strict(),
  z.object({...OperationCommon,kind:z.literal("BOULDER_CREATE"),localPlaceId:UuidSchema,
    name:z.string().trim().min(1).max(240),notes:z.string().trim().max(10_000).optional(),
    featureKind:RockdevPhysicalKindSchema,location:GeoJsonPointSchema,
    positionSource:z.enum(["MANUAL","GPS"])}).strict(),
  RockdevBoulderPositionRequestSchema.omit({mutationId:true}).extend({...OperationCommon,
    kind:z.literal("BOULDER_POSITION"),placeId:UuidSchema}).strict(),
  RockdevPlaceTransitionV2RequestSchema.omit({mutationId:true}).extend({...OperationCommon,
    kind:z.literal("PLACE_TRANSITION"),placeId:UuidSchema}).strict(),
  z.object({...OperationCommon,kind:z.literal("ARCHIVE_STATE"),targetKind:z.enum(["PROBLEM","TOPO"]),
    targetId:UuidSchema,expectedLifecycleRevision:z.number().int().positive().safe(),
    archiveState:z.enum(["ACTIVE","ARCHIVED"]),reason:z.string().trim().min(1).max(2_000)}).strict(),
  z.object({...OperationCommon,kind:z.literal("PHOTO_ADD"),localPhotoId:UuidSchema,
    boulder:RockdevOfflinePhotoTargetV9Schema,
    photo:RockdevPhotoUploadIntentRequestSchema.omit({mutationId:true}).extend({
      byteSize:z.number().int().positive().max(33_554_432)}).strict()}).strict(),
]);
export type RockdevOfflineOperationV9=z.infer<typeof RockdevOfflineOperationV9Schema>;

export const RockdevOfflineSyncBatchV9Schema=z.object({schemaVersion:z.literal(9),
  contract:z.literal(ROCKDEV_OFFLINE_SYNC_V9_CONTRACT),batchId:UuidSchema,deviceId:UuidSchema,
  createdAt:IsoDateTimeSchema,operations:z.array(RockdevOfflineOperationV9Schema).min(1).max(100),
}).strict().superRefine((batch,context)=>{
  const seen=new Set<string>();
  const photos=new Set<string>();
  for(const [index,operation] of batch.operations.entries()){
    const dependencies=new Set<string>();
    for(const dependency of operation.dependsOn??[]){
      if(!seen.has(dependency)||dependencies.has(dependency))context.addIssue({code:"custom",
        path:["operations",index,"dependsOn"],message:"Dependencies must be unique earlier operations in this batch"});
      dependencies.add(dependency);
    }
    if(seen.has(operation.operationId))context.addIssue({code:"custom",path:["operations",index,"operationId"],
      message:"Offline operation IDs must be unique"});
    seen.add(operation.operationId);
    if(operation.kind==="FIELD_PATCH"&&
      (!Object.prototype.hasOwnProperty.call(operation,"value")||operation.value===undefined))
      context.addIssue({code:"custom",path:["operations",index,"value"],
        message:"A field patch needs an explicit value; use null to clear it"});
    if(operation.kind==="PHOTO_ADD"){
      if(photos.has(operation.localPhotoId))context.addIssue({code:"custom",path:["operations",index,"localPhotoId"],
        message:"Local photo identities must be unique"});
      photos.add(operation.localPhotoId);
      if(operation.boulder.referenceKind==="LOCAL_PLACE"){
        const localPlaceId=operation.boulder.localPlaceId;
        const prerequisite=batch.operations.slice(0,index).find(value=>value.kind==="BOULDER_CREATE"&&value.localPlaceId===localPlaceId);
        if(!prerequisite||!operation.dependsOn?.includes(prerequisite.operationId))context.addIssue({code:"custom",
          path:["operations",index,"boulder"],message:"A photo for a local Boulder must depend on its earlier creation in this batch"});
      }
    }
  }
});
export type RockdevOfflineSyncBatchV9=z.infer<typeof RockdevOfflineSyncBatchV9Schema>;

export const RockdevOfflineOperationReceiptV9Schema=z.object({operationId:UuidSchema,
  status:z.enum(["APPLIED","DEFERRED","STALE","REVOKED","REJECTED"]),
  recordId:UuidSchema.optional(),localPlaceId:UuidSchema.optional(),
  localPhotoId:UuidSchema.optional(),blobSha256:z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  uploadIntent:RockdevPhotoUploadIntentResponseSchema.optional(),
  fieldRevision:z.number().int().positive().safe().optional(),
  aggregateRevision:z.number().int().positive().safe().optional(),
  geometryRevision:z.number().int().positive().safe().optional(),
  lifecycleRevision:z.number().int().positive().safe().optional(),
  currentValue:z.unknown().optional(),draftValue:z.unknown().optional(),
  reason:z.string().min(1).max(200).optional(),
}).strict().refine(receipt=>!receipt.uploadIntent||receipt.status==="DEFERRED",
  "An upload capability is temporary and cannot be part of a terminal receipt");
export type RockdevOfflineOperationReceiptV9=z.infer<typeof RockdevOfflineOperationReceiptV9Schema>;
export const RockdevOfflineSyncReceiptV9Schema=z.object({schemaVersion:z.literal(9),
  contract:z.literal(ROCKDEV_OFFLINE_SYNC_V9_CONTRACT),batchId:UuidSchema,
  stage:z.enum(["COMMITTED","NEEDS_REVIEW","RETRY_PENDING"]),replayed:z.boolean(),
  acceptedAt:IsoDateTimeSchema,
  results:z.array(RockdevOfflineOperationReceiptV9Schema).min(1).max(100),
}).strict().superRefine((receipt,context)=>{
  if(receipt.stage==="COMMITTED"&&receipt.results.some(result=>result.status!=="APPLIED")||
    receipt.stage==="NEEDS_REVIEW"&&(receipt.results.some(result=>result.status==="DEFERRED")||receipt.results.every(result=>result.status==="APPLIED")))
    context.addIssue({code:"custom",path:["stage"],message:"A terminal batch must agree with its operation receipts"});
});
export type RockdevOfflineSyncReceiptV9=z.infer<typeof RockdevOfflineSyncReceiptV9Schema>;
