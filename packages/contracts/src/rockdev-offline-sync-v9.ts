import {z} from "zod";
import {GeoJsonPointSchema,IsoDateTimeSchema,UuidSchema} from "./common.js";
import {RockdevPhysicalKindSchema,RockdevBoulderPositionRequestSchema,
  RockdevPlaceTransitionV2RequestSchema} from "./rockdev-places.js";
import {RockdevFieldTargetSchema} from "./rockdev-collaboration.js";
import {RockdevPhotoUploadIntentRequestSchema,RockdevPhotoUploadIntentResponseSchema} from "./rockdev.js";
import {RockdevOfflineMarkupV1Schema} from "./rockdev-offline-markup.js";
import {RockdevProblemCreateRequestV2Schema} from "./rockdev-topo.js";
import {RockdevOfflineFieldProblemV12Schema} from "./rockdev-offline-workspace-v12.js";

export const ROCKDEV_OFFLINE_SYNC_V9_CONTRACT="topomare.rockdev.offline-sync.v9" as const;

const OperationCommon={operationId:UuidSchema,observedAt:IsoDateTimeSchema,
  dependsOn:z.array(UuidSchema).max(99).optional()};
const PhotoDeclaration=RockdevPhotoUploadIntentRequestSchema.omit({mutationId:true}).extend({
  byteSize:z.number().int().positive().max(33_554_432)}).strict();
export const RockdevOfflineReplacementReferenceV9Schema=z.object({batchId:UuidSchema,operationId:UuidSchema,
  localReplacementId:UuidSchema}).strict();
export const RockdevOfflinePhotoTargetV9Schema=z.discriminatedUnion("referenceKind",[
  z.object({referenceKind:z.literal("PLACE"),placeId:UuidSchema}).strict(),
  z.object({referenceKind:z.literal("LOCAL_PLACE"),localPlaceId:UuidSchema}).strict(),
]);
export const RockdevOfflineMarkupPhotoV9Schema=z.discriminatedUnion("referenceKind",[
  z.object({referenceKind:z.literal("PHOTO"),photoId:UuidSchema}).strict(),
  z.object({referenceKind:z.literal("JOURNAL_PHOTO"),batchId:UuidSchema,operationId:UuidSchema,
    localPhotoId:UuidSchema}).strict(),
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
    photo:PhotoDeclaration}).strict(),
  z.object({...OperationCommon,kind:z.literal("PHOTO_REPLACEMENT"),localPhotoId:UuidSchema,localReplacementId:UuidSchema,
    boulder:z.object({referenceKind:z.literal("PLACE"),placeId:UuidSchema}).strict(),
    sourcePhotoId:UuidSchema,sourceBlobSha256:z.string().regex(/^[a-f0-9]{64}$/u),
    sourceDrawing:z.object({drawingDocumentId:UuidSchema,lifecycleRevision:z.number().int().positive().safe(),
      revisionId:UuidSchema.nullable()}).strict().nullable(),
    sourceProblems:z.array(RockdevOfflineFieldProblemV12Schema).max(256),photo:PhotoDeclaration}).strict(),
  z.object({...OperationCommon,kind:z.literal("PHOTO_REPLACEMENT_CONFIRM"),
    replacement:RockdevOfflineReplacementReferenceV9Schema}).strict(),
  z.object({...OperationCommon,kind:z.literal("TOPO_MARKUP"),localProblemId:UuidSchema,
    provisionalNumber:z.number().int().min(1).max(9999),photo:RockdevOfflineMarkupPhotoV9Schema,
    problemTarget:z.object({referenceKind:z.literal("REPLACEMENT_PROBLEM"),sourceProblemId:UuidSchema}).strict().optional(),
    markup:RockdevOfflineMarkupV1Schema,
    problem:RockdevProblemCreateRequestV2Schema.innerType().omit({mutationId:true,observedAt:true})
      .extend({description:z.string().max(10_000)})
      .strict().superRefine((problem,context)=>{
        if((problem.gradeSystem===undefined)!==(problem.gradeValue===undefined)||
          new Set(problem.characteristics.map(value=>value.key)).size!==problem.characteristics.length)
          context.addIssue({code:"custom",message:"Problem grade and unique characteristics must be complete"});
      }),
  }).strict(),
]);
export type RockdevOfflineOperationV9=z.infer<typeof RockdevOfflineOperationV9Schema>;

export const RockdevOfflineSyncBatchV9Schema=z.object({schemaVersion:z.literal(9),
  contract:z.literal(ROCKDEV_OFFLINE_SYNC_V9_CONTRACT),batchId:UuidSchema,deviceId:UuidSchema,
  createdAt:IsoDateTimeSchema,operations:z.array(RockdevOfflineOperationV9Schema).min(1).max(100),
}).strict().superRefine((batch,context)=>{
  if(new TextEncoder().encode(JSON.stringify(batch)).length>1_900_000)
    context.addIssue({code:"custom",message:"This batch is too large to synchronize. Save fewer drawings together."});
  const seen=new Set<string>();
  const photos=new Set<string>();
  const problems=new Set<string>();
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
    if(operation.kind==="PHOTO_ADD"||operation.kind==="PHOTO_REPLACEMENT"){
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
    if(operation.kind==="PHOTO_REPLACEMENT"){
      const ids=new Set<string>();
      for(const problem of operation.sourceProblems){
        if(ids.has(problem.problemId)||problem.photoId!==operation.sourcePhotoId||problem.boulderId!==operation.boulder.placeId||
          problem.archiveState!=="ACTIVE"||problem.drawingDocumentId!==operation.sourceDrawing?.drawingDocumentId)
          context.addIssue({code:"custom",path:["operations",index,"sourceProblems"],message:"Carried problems must match the original active drawing"});
        ids.add(problem.problemId);
      }
    }
    if(operation.kind==="PHOTO_REPLACEMENT_CONFIRM"&&operation.replacement.batchId===batch.batchId){
      const source=batch.operations.slice(0,index).find(item=>item.operationId===operation.replacement.operationId);
      if(source?.kind!=="PHOTO_REPLACEMENT"||source.localReplacementId!==operation.replacement.localReplacementId||
        !operation.dependsOn?.includes(source.operationId))context.addIssue({code:"custom",path:["operations",index,"replacement"],
          message:"Confirmation must depend on its original replacement"});
    }
    if(operation.kind==="TOPO_MARKUP"){
      if(!operation.problemTarget&&!operation.problem.description.trim())context.addIssue({code:"custom",
        path:["operations",index,"problem","description"],message:"Describe the new problem's start and finish"});
      if(problems.has(operation.localProblemId))context.addIssue({code:"custom",path:["operations",index,"localProblemId"],
        message:"Local problem identities must be unique"});
      problems.add(operation.localProblemId);
      if(new TextEncoder().encode(JSON.stringify(operation)).length>131_072)
        context.addIssue({code:"custom",path:["operations",index],message:"A drawing operation must fit its durable journal limit"});
      if(operation.photo.referenceKind==="JOURNAL_PHOTO"&&operation.photo.batchId===batch.batchId){
        const source=operation.photo;
        const photo=batch.operations.slice(0,index).find(item=>item.operationId===source.operationId);
        if((photo?.kind!=="PHOTO_ADD"&&photo?.kind!=="PHOTO_REPLACEMENT")||photo.localPhotoId!==source.localPhotoId||
          photo.photo.sha256!==operation.markup.image.sha256||photo.photo.width!==operation.markup.image.width||
          photo.photo.height!==operation.markup.image.height||!operation.dependsOn?.includes(photo.operationId))
          context.addIssue({code:"custom",path:["operations",index,"photo"],message:"A drawing must depend on its matching earlier photo"});
        if(photo?.kind==="PHOTO_REPLACEMENT"&&(!operation.problemTarget||!photo.sourceProblems.some(problem=>
          problem.problemId===operation.problemTarget?.sourceProblemId))||photo?.kind==="PHOTO_ADD"&&operation.problemTarget)
          context.addIssue({code:"custom",path:["operations",index,"problemTarget"],message:"A replacement drawing must match its original carried problem"});
      }
      if(operation.problemTarget&&operation.photo.referenceKind!=="JOURNAL_PHOTO")context.addIssue({code:"custom",
        path:["operations",index,"problemTarget"],message:"A carried problem requires its original journal replacement"});
    }
  }
});
export type RockdevOfflineSyncBatchV9=z.infer<typeof RockdevOfflineSyncBatchV9Schema>;

export const RockdevOfflineOperationReceiptV9Schema=z.object({operationId:UuidSchema,
  status:z.enum(["APPLIED","DEFERRED","STALE","REVOKED","REJECTED"]),
  recordId:UuidSchema.optional(),localPlaceId:UuidSchema.optional(),localProblemId:UuidSchema.optional(),
  localPhotoId:UuidSchema.optional(),blobSha256:z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  localReplacementId:UuidSchema.optional(),replacementId:UuidSchema.optional(),
  uploadIntent:RockdevPhotoUploadIntentResponseSchema.optional(),
  stableCode:z.string().regex(/^R[0-9]{3,}$/u).optional(),drawingRevisionId:UuidSchema.optional(),
  assignedNumber:z.number().int().min(1).max(256).optional(),
  renderedPngSha256:z.string().regex(/^[a-f0-9]{64}$/u).optional(),
  fieldRevision:z.number().int().positive().safe().optional(),
  aggregateRevision:z.number().int().positive().safe().optional(),
  geometryRevision:z.number().int().positive().safe().optional(),
  lifecycleRevision:z.number().int().positive().safe().optional(),
  currentValue:z.unknown().optional(),draftValue:z.unknown().optional(),
  reason:z.string().min(1).max(200).optional(),
}).strict().refine(receipt=>!receipt.uploadIntent||receipt.status==="DEFERRED",
  "An upload capability is temporary and cannot be part of a terminal receipt")
  .refine(receipt=>!(receipt.drawingRevisionId||receipt.assignedNumber||receipt.renderedPngSha256)||
    receipt.status==="APPLIED"&&Boolean(receipt.recordId&&receipt.localProblemId&&receipt.stableCode&&
      receipt.drawingRevisionId&&receipt.assignedNumber&&receipt.renderedPngSha256),
  "A numbered drawing receipt must bind its applied problem and verified revision");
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
