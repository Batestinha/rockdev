import {z} from 'zod';
import {ApproachDrawingHistorySchema,approachDrawingHistory} from './approach-drawing.js';
import {MAXIMUM_TRAIL_VERTICES,TRAIL_JOIN_METRES,TrailCoordinateSchema,TrailDifficultySchema,TrailRecordSchema,UuidSchema,approachMetres,
  nearestPathPoint,trailBranchRuns,trailLines,type TrailCoordinate,type TrailRecord} from '@topomare/rockdev-contracts';

const Points=z.array(TrailCoordinateSchema).max(MAXIMUM_TRAIL_VERTICES);
export const TrailDrawingSchema=z.object({coordinates:Points,closed:z.boolean()}).strict();
export type TrailDrawing=z.infer<typeof TrailDrawingSchema>;
export const TrailHistorySchema=z.object({past:z.array(TrailDrawingSchema).max(50),present:TrailDrawingSchema,future:z.array(TrailDrawingSchema).max(50)}).strict();
export type TrailHistory=z.infer<typeof TrailHistorySchema>;
export const TrailDraftSchema=z.object({trailId:UuidSchema,base:TrailRecordSchema.optional(),name:z.string().max(240),notes:z.string().max(10_000),
  pathHistory:ApproachDrawingHistorySchema.optional(),difficulty:TrailDifficultySchema.nullable(),history:TrailHistorySchema,
  /** A new branch drawn from this point of the trail; its sections are added to the trail's own. */branchFrom:TrailCoordinateSchema.optional()}).strict().refine(value=>
    new TextEncoder().encode(JSON.stringify(value)).length<=4_194_304,'This drawing exceeds the saved draft limit.');
export type TrailDraft=z.infer<typeof TrailDraftSchema>;
const same=(a:TrailCoordinate,b:TrailCoordinate)=>a[0]===b[0]&&a[1]===b[1];
export function newTrailDraft(record?:TrailRecord):TrailDraft{
  // A branching trail is edited through its sections; only a single-line trail has drawable points.
  const points=record?.geometry.type==='LineString'?structuredClone(record.geometry.coordinates):[],closed=points.length>2&&same(points[0]!,points.at(-1)!);
  return {trailId:record?.trailId??crypto.randomUUID(),...(record?{base:record}:{}),name:record?.name??'',notes:record?.notes??'',
    ...(record?.sections?{pathHistory:approachDrawingHistory(undefined,record.sections)}:{}),difficulty:record?.difficulty??null,history:{past:[],present:{coordinates:closed?points.slice(0,-1):points,closed},future:[]}};
}
export function trailDrawingCoordinates(drawing:TrailDrawing):TrailCoordinate[]{
  return drawing.closed&&drawing.coordinates.length>=3?[...drawing.coordinates,drawing.coordinates[0]!]:drawing.coordinates;
}
function boundedPast(past:TrailDrawing[]){let count=0;return past.slice(-50).reverse().filter(state=>{count+=state.coordinates.length;return count<=32_768;}).reverse();}
export function changeTrailDrawing(history:TrailHistory,change:(drawing:TrailDrawing)=>void):TrailHistory{
  const present=structuredClone(history.present);change(present);TrailDrawingSchema.parse(present);
  if(present.closed&&present.coordinates.length<3)present.closed=false;
  if(trailDrawingCoordinates(present).length>MAXIMUM_TRAIL_VERTICES)throw Error('This trail has reached its vertex limit.');
  return JSON.stringify(present)===JSON.stringify(history.present)?history:{past:boundedPast([...history.past,history.present]),present,future:[]};
}
export function trailUndo(h:TrailHistory):TrailHistory{return h.past.length?{past:h.past.slice(0,-1),present:h.past.at(-1)!,future:[h.present,...h.future].slice(0,50)}:h;}
export function trailRedo(h:TrailHistory):TrailHistory{return h.future.length?{past:boundedPast([...h.past,h.present]),present:h.future[0]!,future:h.future.slice(1)}:h;}
export function trailAdd(h:TrailHistory,point:TrailCoordinate){TrailCoordinateSchema.parse(point);
  return changeTrailDrawing(h,d=>{if(!d.coordinates.length||!same(d.coordinates.at(-1)!,point))d.coordinates.push(point);});}
export function trailMove(h:TrailHistory,index:number,point:TrailCoordinate){TrailCoordinateSchema.parse(point);
  return changeTrailDrawing(h,d=>{if(!d.coordinates[index])throw Error('Choose a trail vertex.');d.coordinates[index]=point;});}
export function trailRemove(h:TrailHistory,index:number){return changeTrailDrawing(h,d=>{if(!d.coordinates[index])throw Error('Choose a trail vertex.');d.coordinates.splice(index,1);});}
export function trailInsert(h:TrailHistory,index:number,point:TrailCoordinate){TrailCoordinateSchema.parse(point);
  return changeTrailDrawing(h,d=>{if(index<0||index>d.coordinates.length)throw Error('Choose a trail segment.');d.coordinates.splice(index,0,point);});}
/** Draw a new branch of an existing trail, starting from one of its points. */
export function newBranchDraft(record:TrailRecord,from:TrailCoordinate):TrailDraft{
  return {trailId:record.trailId,base:record,name:record.name??'',notes:record.notes,branchFrom:from,pathHistory:approachDrawingHistory(from,[]),
    difficulty:record.difficulty,history:{past:[],present:{coordinates:[from],closed:false},future:[]}};
}
/** The point of a trail nearest to a tap, if it is close enough to mean that trail. An existing vertex within
 * 3 m is preferred; otherwise the point lies on the line, where saving inserts the junction. */
export function nearestTrailVertex(record:TrailRecord,tap:TrailCoordinate,maximumMetres=40):TrailCoordinate|undefined{
  let best:{point:TrailCoordinate;distance:number}|undefined;
  for(const line of trailLines(record.geometry)){if(line.length<2)continue;const hit=nearestPathPoint(line,tap);
    if(hit.distanceMetres<=maximumMetres&&(!best||hit.distanceMetres<best.distance))best={point:hit.coordinate as TrailCoordinate,distance:hit.distanceMetres};}
  if(!best)return undefined;
  let vertex:TrailCoordinate|undefined,near=TRAIL_JOIN_METRES;
  for(const line of trailLines(record.geometry))for(const point of line){const d=approachMetres(point,best.point);if(d<=near){vertex=point;near=d;}}
  return vertex??best.point;
}
/** Live trails that come within joining distance of this one. */
export function touchingTrails(record:TrailRecord,others:readonly TrailRecord[]):TrailRecord[]{
  const lines=trailLines(record.geometry).filter(line=>line.length>1);
  const near=(other:TrailRecord)=>trailLines(other.geometry).some(line=>line.length>1&&(line.some(p=>lines.some(l=>nearestPathPoint(l,p).distanceMetres<=TRAIL_JOIN_METRES))
    ||lines.some(l=>[l[0]!,l.at(-1)!].some(p=>nearestPathPoint(line,p).distanceMetres<=TRAIL_JOIN_METRES))));
  return others.filter(other=>other.trailId!==record.trailId&&!other.retiredAt&&other.sections?.length&&near(other));
}
/** The branch (run of continuing sections) of a trail nearest to a tap. */
export function nearestTrailBranch(record:TrailRecord,tap:TrailCoordinate,maximumMetres=40):string[]|undefined{
  let best:{ids:string[];distance:number}|undefined;
  for(const run of trailBranchRuns(record.sections??[])){
    const line=run.flatMap((s,i)=>i?s.coordinates.slice(1):s.coordinates),ids=run.flatMap(s=>s.mode==='FREE'&&s.path?[s.path.segmentId]:[]);
    if(line.length<2||ids.length!==run.length)continue;const distance=nearestPathPoint(line,tap).distanceMetres;
    if(distance<=maximumMetres&&(!best||distance<best.distance))best={ids,distance};}
  return best?.ids;
}
