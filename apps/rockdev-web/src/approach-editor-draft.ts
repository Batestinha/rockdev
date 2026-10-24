import {z} from 'zod';
import {UuidSchema,ApproachRecordV3Schema,type ApproachRecordV3} from '@topomare/rockdev-contracts';
import {ApproachDrawingHistorySchema,type ApproachDrawingHistory} from './approach-drawing.js';
type NewDraft={approachId:string;pathId:string;segmentId:string;name:string;parkingId?:string|undefined;history?:ApproachDrawingHistory|undefined};
type EditDraft={approach:ApproachRecordV3;segmentId:string;selectedOwners:{sectorId:string;pathId:string}[];history?:ApproachDrawingHistory|undefined};
export type ApproachEditorDraft={kind:'NEW';value:NewDraft}|{kind:'EDIT';value:EditDraft};
export const NewApproachEditorDraftSchema:z.ZodType<NewDraft,z.ZodTypeDef,unknown>=z.object({approachId:UuidSchema,pathId:UuidSchema,segmentId:UuidSchema,name:z.string().max(240),parkingId:UuidSchema.optional(),history:ApproachDrawingHistorySchema.optional()}).strict();
export const ApproachEditorDraftSchema:z.ZodType<ApproachEditorDraft,z.ZodTypeDef,unknown>=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('NEW'),value:NewApproachEditorDraftSchema}).strict(),
 z.object({kind:z.literal('EDIT'),value:z.object({approach:ApproachRecordV3Schema,segmentId:UuidSchema,selectedOwners:z.array(z.object({sectorId:UuidSchema,pathId:UuidSchema}).strict()).min(1).max(4096),history:ApproachDrawingHistorySchema.optional()}).strict()}).strict(),
]);
