import {z} from 'zod';
import {UuidSchema,ApproachRecordV3Schema} from '@topomare/rockdev-contracts';
import {ApproachDrawingHistorySchema} from './approach-drawing.js';
export const NewApproachEditorDraftSchema=z.object({approachId:UuidSchema,pathId:UuidSchema,segmentId:UuidSchema,name:z.string().max(240),parkingId:UuidSchema.optional(),history:ApproachDrawingHistorySchema.optional()}).strict();
export const ApproachEditorDraftSchema=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('NEW'),value:NewApproachEditorDraftSchema}).strict(),
 z.object({kind:z.literal('EDIT'),value:z.object({approach:ApproachRecordV3Schema,segmentId:UuidSchema,selectedOwners:z.array(z.object({sectorId:UuidSchema,pathId:UuidSchema}).strict()).min(1).max(4096),history:ApproachDrawingHistorySchema.optional()}).strict()}).strict(),
]);
export type ApproachEditorDraft=z.infer<typeof ApproachEditorDraftSchema>;
