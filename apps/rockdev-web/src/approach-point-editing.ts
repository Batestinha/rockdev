import {ApproachCoordinateSchema,joinApproachCoordinates,type ApproachCoordinate,type ApproachSection,type PathNetworkEdit} from '@topomare/rockdev-contracts';
import {changeApproachDrawing,sameApproachCoordinate,type ApproachDrawing,type ApproachDrawingHistory} from './approach-drawing.js';

export const sectionPoints=(section:ApproachSection)=>section.mode==='FOLLOW'?section.anchors:section.coordinates;
export function savedPointMovable(drawing:ApproachDrawing,section:number,vertex:number,allowStart:boolean,allowEnd:boolean){
 const points=drawing.sections[section]&&sectionPoints(drawing.sections[section]!);
 return !!points&&vertex>=0&&vertex<points.length&&!(section===0&&vertex===0&&!allowStart)&&
   !(section===drawing.sections.length-1&&vertex===points.length-1&&!allowEnd);
}
export type SavedPointEdit={section:number;vertex:number;kind:'move'|'insert'|'remove';coordinate?:ApproachCoordinate};
type Match=(anchors:ApproachCoordinate[],edits:PathNetworkEdit['upserts'])=>Promise<{sections:ApproachSection[];pathEdits:PathNetworkEdit['upserts']}>;
/** A saved route join belongs to both adjacent sections. Rematch referenced
 * trails; never move their source geometry or leave stale OSM edge bindings. */
export async function editSavedApproachPoint(history:ApproachDrawingHistory,edit:SavedPointEdit,
 options:{allowStart:boolean;allowEnd:boolean;match:Match;revise:(section:Extract<ApproachSection,{mode:'FREE'}>)=>void}):Promise<ApproachDrawingHistory>{
 const original=history.present,section=original.sections[edit.section];if(!section)throw Error('Choose a point on the saved path.');
 const points=sectionPoints(section),last=points.length-1;
 if(edit.vertex<0||edit.vertex>last)throw Error('Choose a point on the saved path.');
 if(edit.kind==='move'&&!savedPointMovable(original,edit.section,edit.vertex,options.allowStart,options.allowEnd))throw Error('This endpoint stays attached to its parking or adjoining path.');
 if(edit.kind==='remove'&&(edit.vertex===0||edit.vertex===last))throw Error('Move section joins instead of removing them.');
 if(edit.kind==='insert'&&edit.vertex===last)throw Error('Choose the point before this section ends.');
 const coordinate=edit.kind==='remove'?undefined:ApproachCoordinateSchema.parse(edit.coordinate);
 const edits=new Map<number,{points:ApproachCoordinate[];changed:number;kind:SavedPointEdit['kind']}>();
 const alter=(index:number,vertex:number,kind:SavedPointEdit['kind'])=>{
  const next=structuredClone(sectionPoints(original.sections[index]!));
  if(kind==='move')next[vertex]=coordinate!;else if(kind==='insert')next.splice(vertex+1,0,coordinate!);else next.splice(vertex,1);
  edits.set(index,{points:next,changed:vertex,kind});
 };
 alter(edit.section,edit.vertex,edit.kind);
 if(edit.kind==='move'){
  if(edit.vertex===0&&edit.section>0)alter(edit.section-1,sectionPoints(original.sections[edit.section-1]!).length-1,'move');
  if(edit.vertex===last&&edit.section<original.sections.length-1)alter(edit.section+1,0,'move');
 }
 let pathEdits=original.pathEdits??[];const replacements=new Map<number,ApproachSection[]>();
 for(const [index,update] of [...edits].sort(([a],[b])=>a-b)){
  const old=original.sections[index]!;
  if(old.mode==='FOLLOW'||old.traversal){
   const result=await options.match(update.points,pathEdits);pathEdits=result.pathEdits;replacements.set(index,result.sections);
  }else{
   const next=structuredClone(old);next.coordinates=update.points;
   if(next.topology){const nodes=next.topology.nodeIds,osm=next.topology.osm?.nodeIds;
    if(update.kind==='insert'){nodes.splice(update.changed+1,0,crypto.randomUUID());osm?.splice(update.changed+1,0,null);}
    else if(update.kind==='remove'){nodes.splice(update.changed,1);osm?.splice(update.changed,1);}
    else {nodes[update.changed]=crypto.randomUUID();if(osm)osm[update.changed]=null;}
   }
   options.revise(next);replacements.set(index,[next]);
  }
 }
 const sections=original.sections.flatMap((s,i)=>replacements.get(i)??[s]);
 // Validate continuity before changing the draft. A failed match is atomic.
 const coordinates=joinApproachCoordinates(sections.map(s=>s.coordinates));
 return changeApproachDrawing(history,d=>{
  d.sections=sections;
  const previousEnd=original.sections.at(-1)!.coordinates.at(-1)!;
  if(d.anchors[0]&&sameApproachCoordinate(d.anchors[0],previousEnd))d.anchors[0]=coordinates.at(-1)!;
  if(JSON.stringify(d.pathEdits)!==JSON.stringify(pathEdits)){d.pathEdits=pathEdits;d.pathEditsObservedAt=new Date().toISOString();}
 });
}
