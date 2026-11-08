import {DrawingRenderedPresentationSchema} from '@topomare/rockdev-contracts';

type Line={id:string;problem_name:string|null;stable_code:string;grade_value:string|null;grade_system:string|null};
export function hasVisibleTopoInk(proof:unknown):boolean{
  if(!proof||typeof proof!=='object'||!('activeLinePixelCounts' in proof))return false;
  const counts=proof.activeLinePixelCounts;
  return Boolean(counts&&typeof counts==='object'&&Object.values(counts).some(value=>
    typeof value==='number'&&Number.isSafeInteger(value)&&value>0));
}
/** Legacy composites remain usable, but never infer their numbering from today's lines. */
export function catalogTopoPresentation(drawing:{id:string;photo_id:string;revision_id:string|null;sha256:string|null;
  verification_result?:unknown},lines:readonly Line[]){
  const proof=drawing.verification_result;
  const parsed=DrawingRenderedPresentationSchema.safeParse(proof&&typeof proof==='object'&&'presentation' in proof?proof.presentation:undefined);
  if(!drawing.revision_id||!drawing.sha256||!parsed.success)return undefined;
  const byId=new Map(lines.map(line=>[line.id,line]));
  return {schemaVersion:1 as const,photoId:drawing.photo_id,documentId:drawing.id,revisionId:drawing.revision_id,sha256:drawing.sha256,
    routes:parsed.data.routes.map(route=>{const line=byId.get(route.lineId);return {
      problemId:route.lineId,number:route.number,color:route.labelColor,labelDrawn:route.labelDrawn,
      ...(route.label!==undefined?{label:route.label}:{}),
      name:line?(line.problem_name?.trim()||`Problem ${route.label??route.number}`):null,
      grade:line?.grade_value?[line.grade_system,line.grade_value].filter(Boolean).join(' '):null,
    };})};
}
