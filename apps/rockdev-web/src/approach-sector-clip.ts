import {approachSectorArrival,clipLineAtArrival,lineMetres,withoutSpurs,type ApproachPoint,type SectorPolygon} from '@topomare/rockexplorer/map/approach-clip';

// Rockexplorer 1.13.39 removed meetSectorEdge: the owner now stores where each approach ends (approachTerminal).
// Until Rockdev draws that stored ending (D12b), this is 1.13.38's step, unchanged, so nothing visible changes.
const EARTH_RADIUS_METRES=6_371_008.8;
function metres(a:ApproachPoint,b:ApproachPoint):number{
  const toRadians=Math.PI/180,f1=a[1]!*toRadians,f2=b[1]!*toRadians,df=f2-f1,dl=(b[0]!-a[0]!)*toRadians;
  const h=Math.sin(df/2)**2+Math.cos(f1)*Math.cos(f2)*Math.sin(dl/2)**2;
  return 2*EARTH_RADIUS_METRES*Math.asin(Math.min(1,Math.sqrt(h)));
}
function project(points:readonly ApproachPoint[],point:ApproachPoint){
  let best:{coordinate:[number,number];edge:number;distance:number}|undefined;
  const x=Math.cos(point[1]!*Math.PI/180);
  for(let edge=0;edge<points.length-1;edge++){
    const a=points[edge]!,b=points[edge+1]!,dx=(b[0]!-a[0]!)*x,dy=b[1]!-a[1]!,length=dx*dx+dy*dy;
    const t=length?Math.max(0,Math.min(1,((point[0]!-a[0]!)*x*dx+(point[1]!-a[1]!)*dy)/length)):0;
    const coordinate:[number,number]=[a[0]!+t*(b[0]!-a[0]!),a[1]!+t*(b[1]!-a[1]!)],distance=metres(coordinate,point);
    if(!best||distance<best.distance)best={coordinate,edge,distance};
  }
  return best;
}
export function meetSectorEdge(polygon:SectorPolygon,coordinates:readonly ApproachPoint[],maxGapMetres=150):[number,number][]|undefined{
  const rings=(polygon.type==='MultiPolygon'?polygon.coordinates.flat():polygon.coordinates) as readonly (readonly ApproachPoint[])[];
  if(coordinates.length<2||!rings.length)return undefined;
  let best:{vertex:number;distance:number;edge:[number,number]}|undefined;
  for(let i=0;i<coordinates.length;i++){
    for(const ring of rings){
      const found=ring.length>1?project(ring,coordinates[i]!):undefined;
      if(found&&(!best||found.distance<best.distance-1e-6))best={vertex:i,distance:found.distance,edge:found.coordinate};
    }
  }
  if(!best||best.distance>maxGapMetres)return undefined;
  const kept=coordinates.slice(0,best.vertex+1).map(c=>[c[0]!,c[1]!] as [number,number]);
  if(best.distance>1e-3)kept.push(best.edge);
  return kept.length>=2?kept:undefined;
}
import type {ApproachCoordinate,ApproachPathRecordV3} from '@topomare/rockdev-contracts';

/** The sector outline the map draws (the owner's current outline), when known. */
export type SectorOutline=SectorPolygon|null|undefined;

/** Where this path first reaches the sector by its stored binding (bound against the outline at save time). */
export function sectorArrival(path:ApproachPathRecordV3,sectorId:string):ApproachCoordinate|undefined{
  const binding=path.sectorBindings?.find(value=>value.sectorId===sectorId&&value.status==='BOUND');
  return binding?.coordinate;
}

/** How a walk ends for its sector, against the outline the map draws. A walk that crosses the border stops at its
 * first crossing (`arrival`, a point on the walk). A walk that stops short is cut where it comes nearest the border
 * (`arrival`, one of its vertices) and joined to the border's nearest point (`meet`) by a straight step, so the
 * approach always ends on the sector's current edge, wherever the outline now runs. Without an outline the stored
 * binding decides, as before. */
export function sectorEnding(walk:readonly ApproachCoordinate[],outline:SectorOutline,fallback?:ApproachCoordinate):{arrival?:ApproachCoordinate;meet?:ApproachCoordinate}{
  if(!outline)return fallback?{arrival:fallback}:{};
  const crossing=approachSectorArrival(outline,walk);
  if(crossing)return {arrival:crossing.coordinate};
  const met=meetSectorEdge(outline,walk);
  if(!met)return {};
  const last=met.at(-1)!,before=met.at(-2)!,kept=walk.findIndex(point=>point[0]===before[0]&&point[1]===before[1]);
  return kept>=0&&(last[0]!==before[0]||last[1]!==before[1])?{arrival:walk[kept]!,meet:last}:{};
}

/** The path as presented for one sector: snapping hooks at its ends are not part of the walk, and it ends on the
 * sector's displayed border (see sectorEnding). The authored geometry stays as stored; only its presentation and the
 * length shown follow the current outline. */
export function sectorPresentedPath(path:ApproachPathRecordV3,sectorId:string,outline?:SectorOutline):ApproachPathRecordV3{
  const walk=withoutSpurs(path.coordinates);
  const ending=sectorEnding(walk,outline,sectorArrival(path,sectorId));
  let coordinates:[number,number][]=walk;
  if(ending.arrival){const clipped=clipLineAtArrival(walk,ending.arrival);if(clipped.reached)coordinates=clipped.coordinates;}
  if(ending.meet)coordinates=[...coordinates,[ending.meet[0]!,ending.meet[1]!]];
  if(coordinates.length<2)return path;
  const distanceMetres=lineMetres(coordinates);
  return distanceMetres>0?{...path,coordinates,distanceMetres}:path;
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
