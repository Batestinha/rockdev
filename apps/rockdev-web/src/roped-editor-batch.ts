import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {type ClimbingCommandBatch,canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
export type RopedDraft={record:ClimbingRecord;original:ClimbingRecord|null};
const editable=(r:ClimbingRecord)=>({name:r.name,description:r.description,grade:r.ratings?.grade.editableInRockDev?r.gradeConversion?.source??r.grade:r.grade,characteristics:r.characteristics,
 ...(r.roped?{roped:r.roped}:{}),...(r.route?{route:r.route}:{}),...(r.pitch?{pitch:r.pitch}:{}),...(r.cliff?{cliff:r.cliff}:{}),spatial:r.spatial,stage:r.stage});
/** One optimistic transaction saves a route and its edited pitches. Shared
 * pitches stay references; editing a variant never clones or rewrites them. */
export function ropedEditorBatch(drafts:readonly RopedDraft[],mutationId:string):ClimbingCommandBatch{
 const commands:ClimbingCommandBatch['commands']=drafts.flatMap<ClimbingCommandBatch['commands'][number]>(({record,original})=>{
  if(!original)return [{operation:'CREATE' as const,record:ClimbingRecordSchema.parse({...record,gradeConversion:undefined})}];
  const before=editable(original),after=editable(record),patch=Object.fromEntries(Object.entries(after).filter(([key,value])=>canonicalValue(value)!==canonicalValue(before[key as keyof typeof before])));
  return Object.keys(patch).length?[{operation:'EDIT' as const,id:record.id,edit:{expectedRevision:original.revision,patch,reset:[]}}]:[];
 });
 return {mutationId,reason:'Edit roped climbing details',commands};
}
