import {DrawingRenderedPresentationSchema} from '@topomare/rockdev-contracts';
import {TopoPublicationV2Schema} from '@topomare/rockexplorer/climbing/topo-publication';

type Line={id:string;problem_name:string|null;stable_code:string;grade_value:string|null;grade_system:string|null};
export function hasVisibleTopoInk(proof:unknown):boolean{
  if(!proof||typeof proof!=='object')return false;
  const value=proof as Record<string,unknown>,presentation=DrawingRenderedPresentationSchema.safeParse(value.presentation);
  const ids=value.activeLineIds,counts=value.activeLinePixelCounts as Record<string,unknown>|undefined;
  if(!presentation.success||presentation.data.schemaVersion!==6)return false;
  const rendered=presentation.data;
  return Array.isArray(ids)&&ids.length>0&&
    new Set(ids).size===ids.length&&rendered.routes.length===ids.length&&
    ids.every(id=>typeof id==='string'&&typeof counts?.[id]==='number'&&Number.isSafeInteger(counts[id])&&Number(counts[id])>0&&
      rendered.routes.some(route=>route.lineId===id&&route.labelDrawn&&route.startPosition!==null));
}
/** Only complete shared-renderer output is a published topo. Empty verified drafts
 * remain available to the drawing engine as recording bases, never as publications. */
export function catalogTopoPresentation(drawing:{id:string;photo_id:string;revision_id:string|null;sha256:string|null;
  verification_result?:unknown},lines:readonly Line[]){
  const proof=drawing.verification_result;
  const parsed=DrawingRenderedPresentationSchema.safeParse(proof&&typeof proof==='object'&&'presentation' in proof?proof.presentation:undefined);
  if(!drawing.revision_id||!drawing.sha256||!parsed.success||!hasVisibleTopoInk(proof))return undefined;
  const byId=new Map(lines.map(line=>[line.id,line]));
  return {schemaVersion:1 as const,photoId:drawing.photo_id,documentId:drawing.id,revisionId:drawing.revision_id,sha256:drawing.sha256,
    routes:parsed.data.routes.map(route=>{const line=byId.get(route.lineId);return {
      problemId:route.lineId,number:route.number,color:route.labelColor,labelDrawn:route.labelDrawn,
      name:line?(line.problem_name?.trim()||`Climb ${route.number}`):null,
      grade:line?.grade_value?[line.grade_system,line.grade_value].filter(Boolean).join(' '):null,
    };})};
}

export function catalogTopoPublication(drawing:{photo_id:string;revision_id:string;sha256:string;verification_result:unknown},
  bindings:ReadonlyMap<string,{id:string;kind:'PROBLEM'|'ROUTE'|'PITCH'}>){
  if(!hasVisibleTopoInk(drawing.verification_result))return undefined;
  const proof=drawing.verification_result as {background?:{blobSha256?:string};activeLineIds:string[];activeLinePixelCounts:Record<string,number>;presentation:unknown};
  const p=DrawingRenderedPresentationSchema.parse(proof.presentation);if(p.schemaVersion!==6)return undefined;
  if(proof.activeLineIds.some(id=>!bindings.has(id)))return undefined;
  const result=TopoPublicationV2Schema.safeParse({contract:'rocksuite.topo-publication.v2',renderer:'rocksuite.topo-renderer.v2',
    viewId:drawing.photo_id,revisionId:drawing.revision_id,imageSha256:drawing.sha256,
    photoSha256:proof.background?.blobSha256,originalSha256:proof.background?.blobSha256,
    preparationEvidenceId:null,verificationEvidenceId:drawing.revision_id,
    expectedClimbIds:proof.activeLineIds.map(id=>bindings.get(id)!.id),
    routes:p.routes.map(r=>({climbId:bindings.get(r.lineId)!.id,kind:bindings.get(r.lineId)!.kind,number:r.number,
      color:r.labelColor,start:r.startPosition,inkPixels:proof.activeLinePixelCounts[r.lineId],labelDrawn:r.labelDrawn}))});
  return result.success?result.data:undefined;
}
