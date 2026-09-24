import { z } from "zod";
import { Sha256Schema, UuidSchema } from "./common.js";

export const CATALOG_PHOTO_REPLACEMENT_V1_CONTRACT = "topomare.rockdb.photo-replacement.v1" as const;
const Version=z.number().int().positive().safe();
export const CatalogPhotoReplacementRequestSchema=z.object({
  schemaVersion:z.literal(1),contract:z.literal(CATALOG_PHOTO_REPLACEMENT_V1_CONTRACT),
  replacementId:UuidSchema,linkId:UuidSchema,idempotencyKey:UuidSchema,
  sourcePhotoId:UuidSchema,candidatePhotoId:UuidSchema,
  sourceDrawingDocumentId:UuidSchema,candidateDrawingDocumentId:UuidSchema,
  sourceSnapshotSha256:Sha256Schema,expectedTopoVersion:Version,
  drawingRevisionId:UuidSchema,
}).strict().superRefine((value,context)=>{
  if(value.sourcePhotoId===value.candidatePhotoId||
    value.sourceDrawingDocumentId===value.candidateDrawingDocumentId)
    context.addIssue({code:"custom",message:"replacement must use a new photo and drawing"});
});
export type CatalogPhotoReplacementRequest=z.infer<typeof CatalogPhotoReplacementRequestSchema>;
export const CatalogPhotoReplacementReceiptSchema=z.object({
  schemaVersion:z.literal(1),contract:z.literal(CATALOG_PHOTO_REPLACEMENT_V1_CONTRACT),
  replacementId:UuidSchema,linkId:UuidSchema,requestSha256:Sha256Schema,
  topoEntityId:UuidSchema,topoVersion:Version,sourcePhotoId:UuidSchema,
  candidatePhotoId:UuidSchema,candidateDrawingDocumentId:UuidSchema,
  drawingRevisionId:UuidSchema,photoAssetId:UuidSchema,renderAssetId:UuidSchema,
  photoCopyReceiptSha256:Sha256Schema,renderCopyReceiptSha256:Sha256Schema,
  problems:z.array(z.object({sourceProblemId:UuidSchema,candidateProblemId:UuidSchema,
    catalogEntityId:UuidSchema,catalogVersion:Version,
    stableCode:z.string().regex(/^R[0-9]{3,}$/u)}).strict()).min(1).max(500),
  publishedAt:z.string().datetime({offset:true}),replayed:z.boolean(),
}).strict();
export type CatalogPhotoReplacementReceipt=z.infer<typeof CatalogPhotoReplacementReceiptSchema>;
