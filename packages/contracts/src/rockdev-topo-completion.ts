import {z} from 'zod';
import {IsoDateTimeSchema,Sha256Schema,UuidSchema} from './common.js';

export const RockdevProblemDrawingStatusSchema=z.object({
  state:z.enum(['UNKNOWN','PENDING','VERIFIED_EMPTY','VERIFIED_VISIBLE']),
  revision:z.object({revisionId:UuidSchema,revisionNumber:z.number().int().positive().safe(),
    renderedPngSha256:Sha256Schema,verifiedAt:IsoDateTimeSchema,
    visiblePixels:z.number().int().nonnegative().safe()}).strict().nullable(),
}).strict().superRefine((status,context)=>{
  const verified=status.state==='VERIFIED_EMPTY'||status.state==='VERIFIED_VISIBLE';
  if(verified!==Boolean(status.revision)||status.revision&&
    (status.state==='VERIFIED_VISIBLE')!==(status.revision.visiblePixels>0))
    context.addIssue({code:'custom',message:'Drawing status must bind verified pixels on the logical problem layer'});
});
export type RockdevProblemDrawingStatus=z.infer<typeof RockdevProblemDrawingStatusSchema>;
export function rockdevProblemComplete(description:string,drawing:RockdevProblemDrawingStatus):boolean{
  return description.trim().length>0&&drawing.state==='VERIFIED_VISIBLE';
}

/** Live edits and unverified revisions cannot establish completion from an old preview. */
export function rockdevProblemDrawingStatus(input:{pending:boolean;revision?:{
  revisionId:string;revisionNumber:number;renderedPngSha256:string;verifiedAt:string};visiblePixels?:number}):RockdevProblemDrawingStatus{
  if(input.pending)return {state:'PENDING',revision:null};
  if(!input.revision||input.visiblePixels===undefined)return {state:'UNKNOWN',revision:null};
  return RockdevProblemDrawingStatusSchema.parse({state:input.visiblePixels>0?'VERIFIED_VISIBLE':'VERIFIED_EMPTY',
    revision:{...input.revision,visiblePixels:input.visiblePixels}});
}
