import {z} from "zod";
import {GeoJsonPointSchema,IsoDateTimeSchema,UuidSchema} from "./common.js";
import {RockdevPhysicalKindSchema} from "./rockdev-places.js";
import {RockdevFieldTargetSchema} from "./rockdev-collaboration.js";

export const ROCKDEV_OFFLINE_SYNC_V9_CONTRACT="topomare.rockdev.offline-sync.v9" as const;

const OperationCommon={operationId:UuidSchema,observedAt:IsoDateTimeSchema};
export const RockdevOfflineOperationV9Schema=z.discriminatedUnion("kind",[
  RockdevFieldTargetSchema.extend({...OperationCommon,kind:z.literal("FIELD_PATCH"),
    expectedFieldRevision:z.number().int().positive().safe(),value:z.unknown()}).strict(),
  z.object({...OperationCommon,kind:z.literal("BOULDER_CREATE"),localPlaceId:UuidSchema,
    name:z.string().trim().min(1).max(240),notes:z.string().trim().max(10_000).optional(),
    featureKind:RockdevPhysicalKindSchema,location:GeoJsonPointSchema,
    positionSource:z.enum(["MANUAL","GPS"])}).strict(),
]);
export type RockdevOfflineOperationV9=z.infer<typeof RockdevOfflineOperationV9Schema>;

export const RockdevOfflineSyncBatchV9Schema=z.object({schemaVersion:z.literal(9),
  contract:z.literal(ROCKDEV_OFFLINE_SYNC_V9_CONTRACT),batchId:UuidSchema,deviceId:UuidSchema,
  createdAt:IsoDateTimeSchema,operations:z.array(RockdevOfflineOperationV9Schema).min(1).max(100),
}).strict().superRefine((batch,context)=>{
  const seen=new Set<string>();
  for(const [index,operation] of batch.operations.entries()){
    if(seen.has(operation.operationId))context.addIssue({code:"custom",path:["operations",index,"operationId"],
      message:"Offline operation IDs must be unique"});
    seen.add(operation.operationId);
    if(operation.kind==="FIELD_PATCH"&&
      (!Object.prototype.hasOwnProperty.call(operation,"value")||operation.value===undefined))
      context.addIssue({code:"custom",path:["operations",index,"value"],
        message:"A field patch needs an explicit value; use null to clear it"});
  }
});
export type RockdevOfflineSyncBatchV9=z.infer<typeof RockdevOfflineSyncBatchV9Schema>;

export const RockdevOfflineOperationReceiptV9Schema=z.object({operationId:UuidSchema,
  status:z.enum(["APPLIED","DEFERRED","STALE","REVOKED","REJECTED"]),
  recordId:UuidSchema.optional(),localPlaceId:UuidSchema.optional(),
  fieldRevision:z.number().int().positive().safe().optional(),
  currentValue:z.unknown().optional(),draftValue:z.unknown().optional(),
  reason:z.string().min(1).max(200).optional(),
}).strict();
export type RockdevOfflineOperationReceiptV9=z.infer<typeof RockdevOfflineOperationReceiptV9Schema>;
export const RockdevOfflineSyncReceiptV9Schema=z.object({schemaVersion:z.literal(9),
  contract:z.literal(ROCKDEV_OFFLINE_SYNC_V9_CONTRACT),batchId:UuidSchema,
  stage:z.enum(["COMMITTED","NEEDS_REVIEW","RETRY_PENDING"]),replayed:z.boolean(),
  acceptedAt:IsoDateTimeSchema,
  results:z.array(RockdevOfflineOperationReceiptV9Schema).min(1).max(100),
}).strict();
export type RockdevOfflineSyncReceiptV9=z.infer<typeof RockdevOfflineSyncReceiptV9Schema>;
