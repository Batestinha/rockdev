import {z} from "zod";
import {UuidSchema,Sha256Schema} from "./common.js";
import {RockdevDgtAcquisitionReceiptV2Schema,RockdevDgtAcquisitionPolygonSchema,RockdevDgtInventoryItemSchema,RockdevDgtCollectionPolicySchema} from "./rockdev-dgt-acquisition.js";
import {RockdevCliffToeApronConfigurationSchema} from "./rockdev-detector-generation.js";
export const NationalAcquisitionConfigurationSchema=z.object({
  algorithmSha256:Sha256Schema,configuration:RockdevCliffToeApronConfigurationSchema,
  maximumQueuedCells:z.number().int().min(1).max(100).default(25),
  maximumDownloadBytes:z.number().int().min(1024**3).max(16*1024**3).default(8*1024**3),
}).strict().refine(c=>c.configuration.analysisResolutionMetres===2,"national analysis must use 2 metres");
export const NationalAcquisitionStartSchema=z.object({boundaryId:UuidSchema,configuration:NationalAcquisitionConfigurationSchema}).strict();
export const NationalAcquisitionWorkSchema=z.object({
  cellId:UuidSchema,leaseId:UuidSchema,cellX:z.number().int(),cellY:z.number().int(),
  geography:RockdevDgtAcquisitionPolygonSchema,coverage:RockdevDgtAcquisitionPolygonSchema,
  configuration:NationalAcquisitionConfigurationSchema,receipt:RockdevDgtAcquisitionReceiptV2Schema,
}).strict();
export type NationalAcquisitionWork=z.infer<typeof NationalAcquisitionWorkSchema>;
const RawObjectSchema=z.object({operationId:UuidSchema,sha256:Sha256Schema,byteSize:z.number().int().positive().max(64*1024**3),
  objectKey:z.string().regex(/^sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u)}).strict();
const exactObjectKey=(v:{objectKey:string;sha256:string})=>v.objectKey===`sha256/${v.sha256.slice(0,2)}/${v.sha256}`;
export const NationalRawEvictionSchema=RawObjectSchema.refine(exactObjectKey,"object key must bind the exact content digest");
export const NationalRawReacquisitionSchema=RawObjectSchema.extend({acquisitionJobId:UuidSchema,publicationIntentId:UuidSchema.optional(),
  inventory:RockdevDgtInventoryItemSchema,policy:RockdevDgtCollectionPolicySchema}).strict().refine(exactObjectKey,"object key must bind the exact content digest");
