import {z} from 'zod';
import {RockdevDrawingRecordV2Schema,RockdevPhotoRecordV4Schema,RockdevPlaceMediaResponseV4Schema,
  RockdevProblemRecordV2Schema,RockdevProblemCreateRequestV2Schema,RockdevProblemUpdateRequestV2Schema,
  rockdevProblemPresentationName} from './rockdev-topo.js';
import {RockdevLineCreateRequestSchema,RockdevLineUpdateRequestSchema} from './rockdev.js';
import {RockdevProblemDrawingStatusSchema,rockdevProblemComplete} from './rockdev-topo-completion.js';

export const ROCKDEV_PLACE_MEDIA_V5_CONTRACT='topomare.rockdev.place-media.v5' as const;
export const RockdevProblemRecordV3Schema=RockdevProblemRecordV2Schema.innerType().omit({lineDrawn:true}).extend({
  climb:z.object({id:z.string().min(1).max(512),kind:z.enum(['PROBLEM','ROUTE','PITCH'])}).strict().optional(),
  number:z.number().int().positive().optional(),
  /** The guide's printed number, shown in place of `number` where the boulder is numbered as its guide does. */
  label:z.string().min(1).max(24).optional(),
  description:z.string().max(10_000),drawingStatus:RockdevProblemDrawingStatusSchema,complete:z.boolean(),
  /** The main problem this one is a variant of, read from its owner record (Rockexplorer PROBLEM.variantOfId). */
  variantOfId:z.string().min(1).max(512).nullable().optional(),
}).strict().superRefine((problem,context)=>{
  if(problem.complete!==rockdevProblemComplete(problem.description,problem.drawingStatus))
    context.addIssue({code:'custom',path:['complete'],message:'Completion requires text and verified visible problem drawing'});
  if(problem.presentationName!==rockdevProblemPresentationName(problem.problemName,problem.stableCode,problem.number))
    context.addIssue({code:'custom',path:['presentationName'],message:'Problem presentation name must use its stable fallback'});
  if((problem.archiveState==='ARCHIVED')!==(problem.archivedAt!==undefined&&problem.archiveReason!==undefined))
    context.addIssue({code:'custom',path:['archiveState'],message:'Archived problems require retained archive metadata'});
});
export type RockdevProblemRecordV3=z.infer<typeof RockdevProblemRecordV3Schema>;
/** A variant (sit or stand start, another finish) that shares its main problem's drawn line and has no drawing of its
 * own: listed after its main problem, read from the owner record (Rockexplorer PROBLEM.variantOfId). */
export const RockdevUndrawnVariantSchema=z.object({id:z.string().min(1).max(512),name:z.string().min(1).max(500),
  grade:z.string().min(1).max(64).nullable(),variantOfId:z.string().min(1).max(512)}).strict();
export type RockdevUndrawnVariant=z.infer<typeof RockdevUndrawnVariantSchema>;
export const RockdevDrawingRecordV3Schema=RockdevDrawingRecordV2Schema.extend({
  problems:z.array(RockdevProblemRecordV3Schema).max(1000),
  undrawnVariants:z.array(RockdevUndrawnVariantSchema).max(1000).optional(),
  completedProblemCount:z.number().int().nonnegative().safe(),draftProblemCount:z.number().int().nonnegative().safe(),
}).strict().refine(d=>d.completedProblemCount===d.problems.filter(p=>p.archiveState==='ACTIVE'&&p.complete).length&&
  d.draftProblemCount===d.problems.filter(p=>p.archiveState==='ACTIVE'&&!p.complete).length,'Problem counts must distinguish drafts');
export const RockdevPhotoRecordV5Schema=RockdevPhotoRecordV4Schema.extend({drawing:RockdevDrawingRecordV3Schema.optional(),
  /** The guide's own topo, printed lines and all: shown read-only until its cleaned photo replaces it. */
  provisional:z.literal(true).optional()}).strict();
export const RockdevPlaceMediaResponseV5Schema=RockdevPlaceMediaResponseV4Schema.extend({schemaVersion:z.literal(5),
  contract:z.literal(ROCKDEV_PLACE_MEDIA_V5_CONTRACT),
  boulders:z.array(RockdevPlaceMediaResponseV4Schema.shape.boulders.element.extend({photos:z.array(RockdevPhotoRecordV5Schema).max(1000)}).strict()).max(2000),
}).strict();
export type RockdevPlaceMediaResponseV5=z.infer<typeof RockdevPlaceMediaResponseV5Schema>;

export const RockdevProblemCreateRequestV3Schema=RockdevProblemCreateRequestV2Schema.innerType().extend({description:z.string().max(10_000)})
  .strict().superRefine((v,ctx)=>{
    const checked=RockdevProblemCreateRequestV2Schema.safeParse({...v,description:v.description.trim()||'Draft'});
    if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
  });
export const RockdevProblemUpdateRequestV3Schema=RockdevProblemUpdateRequestV2Schema.innerType().extend({description:z.string().max(10_000)})
  .strict().superRefine((v,ctx)=>{
    const checked=RockdevProblemUpdateRequestV2Schema.safeParse({...v,description:v.description.trim()||'Draft'});
    if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
  });
export const RockdevDraftLineCreateRequestSchema=RockdevLineCreateRequestSchema.innerType().extend({description:z.string().max(10_000)})
  .strict().superRefine((v,ctx)=>{
    const checked=RockdevLineCreateRequestSchema.safeParse({...v,description:v.description.trim()||'Draft'});
    if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
  });
export const RockdevDraftLineUpdateRequestSchema=RockdevLineUpdateRequestSchema.innerType().extend({description:z.string().max(10_000)})
  .strict().superRefine((v,ctx)=>{
    const checked=RockdevLineUpdateRequestSchema.safeParse({...v,description:v.description.trim()||'Draft'});
    if(!checked.success)for(const issue of checked.error.issues)ctx.addIssue(issue);
  });
