import {z} from 'zod';
import {IsoDateTimeSchema,Sha256Schema} from './common.js';

export const LnegSheetCodeSchema=z.string().regex(/^[0-9]{2}-[A-D]{1,2}(?:_[0-9]{2}-[A-D])?$/u);
const text=z.string().trim().min(1).max(2000);
export const LnegLegendEntrySchema=z.object({symbolId:z.string().trim().min(1).max(80),
  category:z.enum(['UNIT','STRUCTURE','CARTOGRAPHIC']),originalPt:text,english:text,
  symbolDescriptionPt:text,symbolDescriptionEn:text,unitId:z.string().trim().min(1).max(200).nullable().optional(),
  sourcePageNumber:z.number().int().positive().optional()}).strict();
export const LnegSheetLegendVersionSchema=z.object({code:LnegSheetCodeSchema,version:z.number().int().positive(),
  sourcePdfSha256:Sha256Schema,sourceSymbolCount:z.number().int().min(1).max(500),
  rights:z.object({expression:text,evidenceUrl:z.string().url().max(1000),reviewedBy:text}).strict(),
  reviewedBy:text,reviewedAt:IsoDateTimeSchema,
  entries:z.array(LnegLegendEntrySchema).min(1).max(500)}).strict().superRefine((value,context)=>{
    if(value.entries.length!==value.sourceSymbolCount)context.addIssue({code:z.ZodIssueCode.custom,message:'Source symbol count differs from reviewed entries'});
    if(new Set(value.entries.map(item=>item.symbolId)).size!==value.entries.length)
      context.addIssue({code:z.ZodIssueCode.custom,message:'Legend symbol IDs must be unique'});
    if(!value.entries.some(item=>item.category==='UNIT'))context.addIssue({code:z.ZodIssueCode.custom,message:'Geological units must be represented'});
  });
export type LnegSheetLegendVersion=z.infer<typeof LnegSheetLegendVersionSchema>;
export const LnegSheetLegendResponseSchema=z.object({code:LnegSheetCodeSchema,title:text,year:z.number().int().min(1800).max(2200).nullable(),
  sourcePage:z.string().url(),sourcePdf:z.string().url().nullable(),
  status:z.enum(['UNPUBLISHED','PENDING_REVIEW','REVIEWED']),legend:LnegSheetLegendVersionSchema.nullable()}).strict()
  .refine(value=>value.status==='UNPUBLISHED'?value.sourcePdf===null&&value.legend===null:
    value.sourcePdf!==null&&((value.status==='REVIEWED')===(value.legend!==null)),
  'Sheet publication and review status must agree with its PDF and approved legend');
export type LnegSheetLegendResponse=z.infer<typeof LnegSheetLegendResponseSchema>;
