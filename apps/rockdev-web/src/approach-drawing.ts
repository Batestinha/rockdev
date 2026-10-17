import {ApproachCoordinateSchema,ApproachSectionSchema,ApproachFollowSectionSchema,approachLength,joinApproachCoordinates,
  type ApproachCoordinate,type ApproachSection} from '@topomare/rockdev-contracts';
import {z} from 'zod';
import {PathSectionMetadataSchema} from '@topomare/rockdev-contracts';
export const ApproachDrawingSchema=z.object({sections:z.array(ApproachSectionSchema).max(128),anchors:z.array(ApproachCoordinateSchema).max(4096),mode:z.enum(['FREE','FOLLOW']).optional(),activePath:PathSectionMetadataSchema.optional()}).strict();
export type ApproachDrawing=z.infer<typeof ApproachDrawingSchema>;
export const ApproachDrawingHistorySchema=z.object({past:z.array(ApproachDrawingSchema).max(50),present:ApproachDrawingSchema,future:z.array(ApproachDrawingSchema).max(50)}).strict();
export type ApproachDrawingHistory=z.infer<typeof ApproachDrawingHistorySchema>;
export const sameApproachCoordinate=(a:ApproachCoordinate,b:ApproachCoordinate)=>a[0]===b[0]&&a[1]===b[1];
export function approachDrawingHistory(start:ApproachCoordinate|undefined,sections:ApproachSection[]=[]):ApproachDrawingHistory{
  return {past:[],present:{sections:structuredClone(sections),anchors:sections.length?[sections.at(-1)!.coordinates.at(-1)!]:start?[start]:[]},future:[]};
}
export function changeApproachDrawing(history:ApproachDrawingHistory,change:(draft:ApproachDrawing)=>void):ApproachDrawingHistory{
  const next=structuredClone(history.present);change(next);
  if(next.sections.length>128||next.anchors.length>4096||next.sections.reduce((n,s)=>n+s.coordinates.length,0)>65536)
    throw Error('Split this approach into shorter shared segments before adding more vertices.');
  return {past:[...history.past.slice(-49),history.present],present:next,future:[]};
}
export function undoApproachDrawing(h:ApproachDrawingHistory):ApproachDrawingHistory{
  if(!h.past.length)return h;return {past:h.past.slice(0,-1),present:h.past.at(-1)!,future:[h.present,...h.future]};
}
export function redoApproachDrawing(h:ApproachDrawingHistory):ApproachDrawingHistory{
  if(!h.future.length)return h;return {past:[...h.past,h.present],present:h.future[0]!,future:h.future.slice(1)};
}
export function addApproachAnchor(h:ApproachDrawingHistory,coordinate:ApproachCoordinate){
  ApproachCoordinateSchema.parse(coordinate);if(h.present.anchors.length&&sameApproachCoordinate(h.present.anchors.at(-1)!,coordinate))return h;
  return changeApproachDrawing(h,draft=>{draft.anchors.push(coordinate);});
}
export function commitApproachSection(h:ApproachDrawingHistory,mode:'FREE'|'FOLLOW',candidate?:z.infer<typeof ApproachFollowSectionSchema>){
  if(h.present.anchors.length<2)throw Error('Choose the next path point on the map.');
  const section=ApproachSectionSchema.parse(mode==='FREE'?{mode,coordinates:h.present.anchors,...(h.present.activePath?{path:h.present.activePath}:{})}:candidate);
  if(section.mode!==mode||!sameApproachCoordinate(section.coordinates[0]!,h.present.anchors[0]!)||
    !sameApproachCoordinate(section.coordinates.at(-1)!,h.present.anchors.at(-1)!))throw Error('Preview the current Follow anchors before committing.');
  if(section.mode==='FOLLOW'&&JSON.stringify(section.anchors)!==JSON.stringify(h.present.anchors))
    throw Error('Preview every current Follow anchor before committing.');
  if(approachLength(section.coordinates)<=0)throw Error('The section needs visible geometry.');
  return changeApproachDrawing(h,draft=>{draft.sections.push(section);draft.anchors=[section.coordinates.at(-1)!];delete draft.activePath;});
}
export function completeApproachDrawing(draft:ApproachDrawing,start:ApproachCoordinate|undefined,end?:ApproachCoordinate){
  if(draft.anchors.length!==1)throw Error('Commit the current section before saving this path.');
  const sections=draft.sections.map(s=>ApproachSectionSchema.parse(s)),coordinates=joinApproachCoordinates(sections.map(s=>s.coordinates));
  if(start&&!sameApproachCoordinate(coordinates[0]!,start))throw Error('Keep the complete path connected to its exact parking start.');
  if(end&&!sameApproachCoordinate(coordinates.at(-1)!,end))throw Error('Keep this shared segment joined to its exact endpoint.');
  if(approachLength(coordinates)<=0)throw Error('Draw a complete path before saving.');return sections;
}
export function dragFreeApproachVertex(h:ApproachDrawingHistory,sectionIndex:number,vertexIndex:number,coordinate:ApproachCoordinate,
  allowFinalEndpoint=false,allowStart=false){
  ApproachCoordinateSchema.parse(coordinate);
  return changeApproachDrawing(h,draft=>{
    if(sectionIndex===-1){if(vertexIndex<0||vertexIndex===0&&(!allowStart||draft.sections.length>0)||vertexIndex>=draft.anchors.length)throw Error('The section start is fixed.');const closed=draft.anchors.length>2&&sameApproachCoordinate(draft.anchors[0]!,draft.anchors.at(-1)!);draft.anchors[vertexIndex]=coordinate;if(closed&&vertexIndex===0)draft.anchors[draft.anchors.length-1]=coordinate;return;}
    const section=draft.sections[sectionIndex],lastVertex=section?section.coordinates.length-1:-1,
      finalVertex=allowFinalEndpoint&&sectionIndex===draft.sections.length-1&&vertexIndex===lastVertex;
    if(!section||section.mode!=='FREE'||vertexIndex<0||vertexIndex===0&&(!allowStart||sectionIndex>0)||vertexIndex>=section.coordinates.length-1&&!finalVertex)
      throw Error('Shared endpoints and Follow vertices stay fixed. Edit an interior Free vertex.');
    section.coordinates[vertexIndex]=coordinate;if(finalVertex&&draft.anchors.length===1)draft.anchors[0]=coordinate;
  });
}
export function approachSnapRadiusRing(center:ApproachCoordinate,radiusMetres:number):ApproachCoordinate[]{
  if(!Number.isFinite(radiusMetres)||radiusMetres<1||radiusMetres>100)throw Error('Choose a radius from 1 to 100 metres.');
  const latitude=center[1]*Math.PI/180,angular=radiusMetres/6371008.8,ring:ApproachCoordinate[]=[];
  for(let i=0;i<=48;i++){const bearing=i/48*2*Math.PI;
    const lat=Math.asin(Math.sin(latitude)*Math.cos(angular)+Math.cos(latitude)*Math.sin(angular)*Math.cos(bearing));
    const lon=center[0]*Math.PI/180+Math.atan2(Math.sin(bearing)*Math.sin(angular)*Math.cos(latitude),Math.cos(angular)-Math.sin(latitude)*Math.sin(lat));
    ring.push([lon*180/Math.PI,lat*180/Math.PI]);}ring[48]=[...ring[0]!];return ring;
}
