import {ApproachCoordinateSchema,ApproachSectionSchema,ApproachFollowSectionSchema,approachLength,joinApproachCoordinates,
  type ApproachCoordinate,type ApproachSection} from '@topomare/rockdev-contracts';
import {z} from 'zod';
import {PathNetworkUpsertSchema,PathSectionMetadataSchema,UuidSchema,PathTopologySchema} from '@topomare/rockdev-contracts';
export const ApproachDrawingSchema=z.object({sections:z.array(ApproachSectionSchema).max(128),pathEdits:z.array(PathNetworkUpsertSchema).max(128).optional(),pathEditsObservedAt:z.string().datetime().optional(),anchors:z.array(ApproachCoordinateSchema).max(4096),mode:z.enum(['FREE','FOLLOW']).optional(),directParking:z.boolean().optional(),activePath:PathSectionMetadataSchema.optional(),anchorNodeIds:z.array(UuidSchema).max(4096).optional(),activeOsm:PathTopologySchema.shape.osm,
  /** Follow-paths choice per point (keyed by anchor node id): snap to a mapped path or start new trail. Absent = automatic. */
  anchorOverrides:z.record(UuidSchema,z.enum(['SNAP','NEW'])).optional()}).strict();
export type ApproachDrawing=z.infer<typeof ApproachDrawingSchema>;
export const ApproachDrawingHistorySchema=z.object({past:z.array(ApproachDrawingSchema).max(50),present:ApproachDrawingSchema,future:z.array(ApproachDrawingSchema).max(50)}).strict();
export type ApproachDrawingHistory=z.infer<typeof ApproachDrawingHistorySchema>;
export const sameApproachCoordinate=(a:ApproachCoordinate,b:ApproachCoordinate)=>a[0]===b[0]&&a[1]===b[1];
export function approachDrawingHistory(start:ApproachCoordinate|undefined,sections:ApproachSection[]=[]):ApproachDrawingHistory{
  const last=sections.at(-1);return {past:[],present:{sections:structuredClone(sections),anchors:last?[last.coordinates.at(-1)!]:start?[start]:[],
    ...(sections[0]?.mode==='FREE'&&sections[0].path?.sources.some(s=>s.sourceId==='parking-attachment')?{directParking:true}:{}),
    ...(last?.mode==='FREE'&&last.topology?{anchorNodeIds:[last.topology.nodeIds.at(-1)!]}:{})},future:[]};
}
export function changeApproachDrawing(history:ApproachDrawingHistory,change:(draft:ApproachDrawing)=>void):ApproachDrawingHistory{
  const next=structuredClone(history.present);next.anchorNodeIds??=next.anchors.map(()=>crypto.randomUUID());change(next);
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
function applyDirectParking(draft:ApproachDrawing){
  if(!draft.directParking||draft.sections.length||draft.anchors.length<2)return;
  const [parking,first]=draft.anchors;
  draft.sections.push({mode:'FREE',coordinates:[parking!,first!],path:{schemaVersion:1,segmentId:crypto.randomUUID(),revision:1,classification:'OFF_PATH',
    sources:[{sourceId:'parking-attachment',edition:'original',kind:'UNKNOWN',permission:'UNKNOWN',recordedAt:new Date().toISOString()}],
    evidence:{method:'UNKNOWN',notes:'Diagrammatic parking connection; the internal walking route is not mapped.',photoIds:[]},attributes:{},derivedFrom:[]},
    topology:{nodeIds:draft.anchorNodeIds!.slice(0,2)}});
  draft.anchors=draft.anchors.slice(1);draft.anchorNodeIds=draft.anchorNodeIds!.slice(1);delete draft.activeOsm;delete draft.activePath;
}
/** Exclude only the selected parking connection from routing; keep all clicked
 * waypoints and their order. One Undo restores the entire operation. */
export function setDirectParkingConnection(h:ApproachDrawingHistory,enabled:boolean){
  return changeApproachDrawing(h,draft=>{
    const first=draft.sections[0];
    if(draft.sections.length){
      if(enabled||draft.sections.length!==1||first?.mode!=='FREE'||!first.path?.sources.some(s=>s.sourceId==='parking-attachment'))
        throw Error('Undo the later sections before changing the parking connection.');
      draft.anchors=[first.coordinates[0]!,...draft.anchors];
      draft.anchorNodeIds=[first.topology?.nodeIds[0]??crypto.randomUUID(),...draft.anchorNodeIds!];draft.sections=[];
    }
    draft.directParking=enabled;applyDirectParking(draft);
  });
}
export function keepMatchedPrefix(h:ApproachDrawingHistory,prefix:z.infer<typeof ApproachFollowSectionSchema>){
  const count=prefix.anchors.length;
  if(count<2||count>=h.present.anchors.length||JSON.stringify(prefix.anchors)!==JSON.stringify(h.present.anchors.slice(0,count)))
    throw Error('The matched path no longer agrees with these points.');
  return changeApproachDrawing(h,draft=>{draft.sections.push(ApproachFollowSectionSchema.parse(prefix));
    draft.anchors=draft.anchors.slice(count-1);draft.anchorNodeIds=draft.anchorNodeIds!.slice(count-1);draft.mode='FREE';delete draft.activePath;delete draft.activeOsm;});
}
export function attachApproachDrawingStart(h:ApproachDrawingHistory,coordinate:ApproachCoordinate){
  const first=h.present.sections[0]?.coordinates[0]??h.present.anchors[0];
  if(first&&sameApproachCoordinate(first,coordinate))return h;
  return changeApproachDrawing(h,d=>{
    if(!first){d.anchors=[coordinate];d.anchorNodeIds=[crypto.randomUUID()];return;}
    const id=crypto.randomUUID(),at=new Date().toISOString();
    d.sections.unshift({mode:'FREE',coordinates:[coordinate,first],path:{schemaVersion:1,segmentId:id,revision:1,classification:'OFF_PATH',
      sources:[{sourceId:'parking-attachment',edition:'original',kind:'UNKNOWN',permission:'UNKNOWN',recordedAt:at}],
      evidence:{method:'UNKNOWN',notes:'Parking connection; verify the actual walking path before contributing.',photoIds:[]},attributes:{},derivedFrom:[]},
      topology:{nodeIds:[crypto.randomUUID(),d.sections[0]?(d.sections[0].mode==='FREE'?d.sections[0].topology?.nodeIds[0]??crypto.randomUUID():crypto.randomUUID()):d.anchorNodeIds?.[0]??crypto.randomUUID()]}});
  });
}
export function addApproachAnchor(h:ApproachDrawingHistory,coordinate:ApproachCoordinate){
  ApproachCoordinateSchema.parse(coordinate);if(h.present.anchors.length&&sameApproachCoordinate(h.present.anchors.at(-1)!,coordinate))return h;
  return changeApproachDrawing(h,draft=>{const loop=draft.anchors.length>2&&sameApproachCoordinate(draft.anchors[0]!,coordinate);draft.anchors.push(coordinate);draft.anchorNodeIds!.push(loop?draft.anchorNodeIds![0]!:crypto.randomUUID());if(draft.activeOsm)draft.activeOsm.nodeIds.push(loop?draft.activeOsm.nodeIds[0]!:null);applyDirectParking(draft);});
}
export function commitApproachSection(h:ApproachDrawingHistory,mode:'FREE'|'FOLLOW',candidate?:z.infer<typeof ApproachFollowSectionSchema>){
  if(h.present.anchors.length<2)throw Error('Choose the next path point on the map.');
  const section=ApproachSectionSchema.parse(mode==='FREE'?{mode,coordinates:h.present.anchors,...(h.present.activePath?{path:h.present.activePath}:{}),
    ...(h.present.anchorNodeIds?{topology:{nodeIds:h.present.anchorNodeIds,...(h.present.activeOsm?{osm:h.present.activeOsm}:{})}}:{})}:candidate);
  if(section.mode!==mode||!sameApproachCoordinate(section.coordinates[0]!,h.present.anchors[0]!)||
    !sameApproachCoordinate(section.coordinates.at(-1)!,h.present.anchors.at(-1)!))throw Error('Preview the current Follow anchors before committing.');
  if(section.mode==='FOLLOW'&&JSON.stringify(section.anchors)!==JSON.stringify(h.present.anchors))
    throw Error('Preview every current Follow anchor before committing.');
  if(approachLength(section.coordinates)<=0)throw Error('The section needs visible geometry.');
  return changeApproachDrawing(h,draft=>{draft.sections.push(section);draft.anchors=[section.coordinates.at(-1)!];draft.anchorNodeIds=[section.mode==='FREE'?section.topology?.nodeIds.at(-1)??crypto.randomUUID():crypto.randomUUID()];delete draft.activePath;delete draft.activeOsm;});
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
    section.coordinates[vertexIndex]=coordinate;if(finalVertex&&draft.anchors.length)draft.anchors[0]=coordinate;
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

/** Commit exactly the combined preview, retaining shared section identities. */
export function commitMatchedApproach(h:ApproachDrawingHistory,match:{sections:ApproachSection[];pathEdits:import('@topomare/rockdev-contracts').PathNetworkEdit['upserts']},prefixCount=h.present.anchors.length){
 const coordinates=joinApproachCoordinates(match.sections.map(s=>s.coordinates));
 if(!sameApproachCoordinate(coordinates[0]!,h.present.anchors[0]!)||!sameApproachCoordinate(coordinates.at(-1)!,h.present.anchors[prefixCount-1]!))throw Error('Preview the current path points before committing.');
 return changeApproachDrawing(h,d=>{d.sections.push(...match.sections);if(JSON.stringify(d.pathEdits)!==JSON.stringify(match.pathEdits))d.pathEditsObservedAt=new Date().toISOString();d.pathEdits=match.pathEdits;d.anchors=d.anchors.slice(prefixCount-1);d.anchorNodeIds=d.anchorNodeIds!.slice(prefixCount-1);delete d.activePath;delete d.activeOsm;});
}
