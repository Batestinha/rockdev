import {approachSectorArrival,clipLineAtArrival,lineMetres,withoutSpurs,type SectorPolygon} from '@topomare/rockexplorer/map/approach-clip';
import type {ApproachCoordinate,ApproachPathRecordV3} from '@topomare/rockdev-contracts';

/** The sector outline the map draws (the owner's current outline), when known. */
export type SectorOutline=SectorPolygon|null|undefined;

/** Where this path first reaches the sector by its stored binding (bound against the outline at save time). */
export function sectorArrival(path:ApproachPathRecordV3,sectorId:string):ApproachCoordinate|undefined{
  const binding=path.sectorBindings?.find(value=>value.sectorId===sectorId&&value.status==='BOUND');
  return binding?.coordinate;
}

/** How a walk ends for its sector when the owner has stored no ending for it: at its first crossing of the outline
 * the map draws, or at its authored end. No connector is drawn (user: "no dashed connector"); the owner's stored
 * ending (path.terminal, path.presentedCoordinates) takes over wherever it exists. */
export function sectorEnding(walk:readonly ApproachCoordinate[],outline:SectorOutline,fallback?:ApproachCoordinate):{arrival?:ApproachCoordinate}{
  if(!outline)return fallback?{arrival:fallback}:{};
  const crossing=approachSectorArrival(outline,walk);
  return crossing?{arrival:crossing.coordinate}:{};
}

/** The path as presented for one sector: snapping hooks at its ends are not part of the walk, and it ends on the
 * sector's displayed border (see sectorEnding). The authored geometry stays as stored; only its presentation and the
 * length shown follow the current outline. */
export function sectorPresentedPath(path:ApproachPathRecordV3,sectorId:string,outline?:SectorOutline):ApproachPathRecordV3{
  // The owner's stored line: cut at its first crossing, or extended onto the outline (Rockexplorer approachGeometry).
  const stored=path.presentedCoordinates;
  if(stored&&stored.length>=2){const distanceMetres=lineMetres(stored);return distanceMetres>0?{...path,coordinates:stored.map(([x,y])=>[x,y] as [number,number]),distanceMetres}:path;}
  const walk=withoutSpurs(path.coordinates);
  const ending=sectorEnding(walk,outline,sectorArrival(path,sectorId));
  let coordinates:[number,number][]=walk;
  if(ending.arrival){const clipped=clipLineAtArrival(walk,ending.arrival);if(clipped.reached)coordinates=clipped.coordinates;}
  if(coordinates.length<2)return path;
  const distanceMetres=lineMetres(coordinates);
  return distanceMetres>0?{...path,coordinates,distanceMetres}:path;
}

/** The generated segment that finishes this path on its sector's outline, when the owner made one. */
export function generatedEnd(path:ApproachPathRecordV3,segments:readonly {segmentId:string;generated?:boolean|undefined}[]):string|undefined{
  const id=path.terminal?.extensionId;
  return id&&path.segmentIds.at(-1)===id&&segments.some(segment=>segment.segmentId===id&&segment.generated)?id:undefined;
}

/** One segment's coordinates without snapping hooks, with its connector ranges moved to the vertices it keeps. */
export function segmentWithoutSpurs(coordinates:readonly ApproachCoordinate[],ranges:readonly [number,number][]){
  const kept=withoutSpurs(coordinates),index:number[]=[];
  for(let from=0,i=0;i<kept.length;i++){
    while(from<coordinates.length&&(coordinates[from]![0]!==kept[i]![0]||coordinates[from]![1]!==kept[i]![1]))from++;
    index.push(from);from++;
  }
  const at=(vertex:number,up:boolean)=>{const found=up?index.findIndex(value=>value>=vertex):index.findLastIndex(value=>value<=vertex);return found;};
  const moved=ranges.flatMap(([from,to]):[number,number][]=>{const a=at(from,true),b=at(to,false);return a>=0&&b>a?[[a,b]]:[];});
  return {coordinates:kept,ranges:moved};
}

/** Clip one segment of a sector's path. Returns undefined once the arrival lies in an earlier segment, so
 * later segments are not drawn; connector ranges are trimmed to the kept vertices. */
export function clipSegmentAtArrival(coordinates:readonly ApproachCoordinate[],ranges:readonly [number,number][],arrival:ApproachCoordinate|undefined){
  if(!arrival)return {coordinates:[...coordinates],ranges:[...ranges],reached:false};
  const clipped=clipLineAtArrival(coordinates,arrival);
  if(!clipped.reached)return {coordinates:[...coordinates],ranges:[...ranges],reached:false};
  const kept=ranges.flatMap(([from,to]):[number,number][]=>from>=clipped.lastVertex?[]:[[from,Math.min(to,clipped.lastVertex)]]);
  return {coordinates:clipped.coordinates,ranges:kept,reached:true};
}
