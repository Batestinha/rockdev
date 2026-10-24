import {ApproachCoordinateSchema,joinApproachCoordinates,type ApproachCoordinate,type ApproachSection,type PathNetworkEdit} from '@topomare/rockdev-contracts';
import {changeApproachDrawing,sameApproachCoordinate,type ApproachDrawing,type ApproachDrawingHistory} from './approach-drawing.js';
import {approachPointNumbers} from './approach-point-numbers.js';

export const sectionPoints=(section:ApproachSection)=>section.mode==='FOLLOW'?section.anchors:section.coordinates;
export function savedPointMovable(drawing:ApproachDrawing,section:number,vertex:number,allowStart:boolean,allowEnd:boolean,numbers=approachPointNumbers(drawing)){
 const number=numbers.sections[section]?.[vertex];
 return number!==undefined&&(number>1||allowStart)&&(number<numbers.count||allowEnd);
}
export function savedPointRemovable(drawing:ApproachDrawing,section:number,vertex:number,allowStart:boolean,allowEnd:boolean){
 const numbers=approachPointNumbers(drawing);
 return numbers.count>2&&savedPointMovable(drawing,section,vertex,allowStart,allowEnd,numbers);
}
export type SavedPointEdit={section:number;vertex:number;kind:'move'|'insert'|'remove';coordinate?:ApproachCoordinate};
type Match=(anchors:ApproachCoordinate[],edits:PathNetworkEdit['upserts'])=>Promise<{sections:ApproachSection[];pathEdits:PathNetworkEdit['upserts']}>;
const automatic=(s:ApproachSection)=>s.mode==='FREE'&&!!s.path?.sources.some(p=>p.sourceId==='path-snap-attachment');
const routed=(s:ApproachSection)=>s.mode==='FOLLOW'||!!s.traversal||automatic(s);
/** Edit a shared waypoint once, not independently as the end/start of two
 * routes. Matching both legs together avoids out-and-back snap connectors. */
export async function editSavedApproachPoint(history:ApproachDrawingHistory,edit:SavedPointEdit,
 options:{allowStart:boolean;allowEnd:boolean;match:Match;revise:(section:Extract<ApproachSection,{mode:'FREE'}>)=>void}):Promise<ApproachDrawingHistory>{
 const original=history.present,numbering=approachPointNumbers(original),number=numbering.sections[edit.section]?.[edit.vertex];
 if(number===undefined)throw Error('Choose a point on the saved path.');
 if(edit.kind!=='insert'&&!savedPointMovable(original,edit.section,edit.vertex,options.allowStart,options.allowEnd))throw Error('This endpoint stays attached to its parking or adjoining path.');
 if(edit.kind==='remove'&&!savedPointRemovable(original,edit.section,edit.vertex,options.allowStart,options.allowEnd))throw Error('Keep at least two path points.');
 const coordinate=edit.kind==='remove'?undefined:ApproachCoordinateSchema.parse(edit.coordinate);
 const affected=new Set<number>();
 numbering.sections.forEach((points,index)=>{if(points.includes(number))affected.add(index);});
 // Include automatic attachments and the routed section they attach to. They
 // are routing output, never independent instructions to visit a point twice.
 for(let index=Math.min(...affected);index<=Math.max(...affected);index++){
  if(automatic(original.sections[index]!)){
   if(index>0&&routed(original.sections[index-1]!))affected.add(index-1);
   if(index+1<original.sections.length&&routed(original.sections[index+1]!))affected.add(index+1);
  }
 }
 const first=Math.min(...affected),last=Math.max(...affected);
 let pathEdits=original.pathEdits??[];
 const replacements:ApproachSection[]=[];
 const editedPoints=(from:number,to:number)=>{
  const points:{number:number;coordinate:ApproachCoordinate}[]=[];
  for(let i=from;i<=to;i++)sectionPoints(original.sections[i]!).forEach((p,v)=>{
   const n=numbering.sections[i]![v]!;if(points.at(-1)?.number!==n)points.push({number:n,coordinate:p});
  });
  return points.flatMap(p=>p.number!==number||edit.kind==='insert'&&(edit.section<from||edit.section>to)?[p.coordinate]:edit.kind==='remove'?[]:edit.kind==='insert'?[p.coordinate,coordinate!]:[coordinate!]);
 };
 for(let index=first;index<=last;){
  const start=index,isRouted=routed(original.sections[index]!);
  while(index<last&&(isRouted||edit.kind==='remove')&&routed(original.sections[index+1]!)===isRouted)index++;
  const end=index++,points=editedPoints(start,end),old=original.sections[start]!;
  if(isRouted){
   // A removed join can leave only the outer endpoint of this run. The adjacent
   // manually drawn connection is extended to it below; no zero-length section.
   if(points.length<2){replacements.push({mode:'FREE',coordinates:points});continue;}
   const result=await options.match(points,pathEdits);pathEdits=result.pathEdits;replacements.push(...result.sections);
  }else{
   const next=structuredClone(old) as Extract<ApproachSection,{mode:'FREE'}>;
   next.coordinates=points;
   if(start!==end&&next.path){
    const sources=original.sections.slice(start,end+1).flatMap(s=>s.mode==='FREE'&&s.path?[s.path]:[]);
    next.path={...next.path,segmentId:crypto.randomUUID(),revision:1,
      sources:[...new Map(sources.flatMap(p=>p.sources).map(s=>[JSON.stringify(s),s])).values()],
      derivedFrom:sources.map(p=>({segmentId:p.segmentId,revision:p.revision}))};
   }
   // Retain unchanged junction identities; moved/inserted nodes get new ids.
   if(next.topology){const oldFree=original.sections.slice(start,end+1).filter((s):s is Extract<ApproachSection,{mode:'FREE'}>=>s.mode==='FREE');
    const nodes=new Map(oldFree.flatMap(s=>s.coordinates.map((p,i)=>[JSON.stringify(p),s.topology?.nodeIds[i]] as const)));
    const osm=next.topology.osm,osmNodes=new Map(old.coordinates.map((p,i)=>[JSON.stringify(p),osm?.nodeIds[i]??null]));
    next.topology={nodeIds:points.map(p=>nodes.get(JSON.stringify(p))??crypto.randomUUID()),
      ...(osm&&start===end?{osm:{...osm,nodeIds:points.map(p=>osmNodes.get(JSON.stringify(p))??null)}}:{})};
   }
   options.revise(next);replacements.push(next);
  }
 }
 // Deleting a join between drawn and routed geometry moves the drawn end to
 // the next surviving waypoint. Parking remains the untouched outer endpoint.
 if(edit.kind==='remove')for(let i=0;i<replacements.length-1;i++){
  const left=replacements[i]!,right=replacements[i+1]!;
  if(!left.coordinates.length||!right.coordinates.length)continue;
  if(sameApproachCoordinate(left.coordinates.at(-1)!,right.coordinates[0]!))continue;
  if(left.mode==='FREE'&&!left.traversal&&!automatic(left)){
   left.coordinates.push(right.coordinates[0]!);left.topology?.nodeIds.push(crypto.randomUUID());
  }else if(right.mode==='FREE'&&!right.traversal&&!automatic(right)){
   right.coordinates.unshift(left.coordinates.at(-1)!);right.topology?.nodeIds.unshift(crypto.randomUUID());
  }else throw Error('Could not reconnect the remaining path points.');
 }
 const sections=[...original.sections.slice(0,first),...replacements.filter(s=>s.coordinates.length>=2),...original.sections.slice(last+1)];
 const coordinates=joinApproachCoordinates(sections.map(s=>s.coordinates));
 return changeApproachDrawing(history,d=>{
  d.sections=sections;
  const previousEnd=original.sections.at(-1)!.coordinates.at(-1)!;
  if(d.anchors[0]&&sameApproachCoordinate(d.anchors[0],previousEnd))d.anchors[0]=coordinates.at(-1)!;
  if(JSON.stringify(d.pathEdits)!==JSON.stringify(pathEdits)){d.pathEdits=pathEdits;d.pathEditsObservedAt=new Date().toISOString();}
 });
}
