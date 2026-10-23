import {approachMetres,type ApproachCoordinate,type ApproachSection} from './approach-network.js';
/** Compact ranges keep connector presentation in sync without duplicating path geometry. */
export function approachConnectorRanges(sections:readonly ApproachSection[]):[number,number][]{
 const ranges:[number,number][]=[];let index=0;
 for(const section of sections){const end=index+section.coordinates.length-1;
  if(section.mode==='FREE'&&section.path?.classification==='OFF_PATH')ranges.push([index,end]);index=end;
 }return ranges;
}
/** Project onto an explicitly selected line; never infer a junction at a crossing. */
export function nearestPathPoint(points:readonly ApproachCoordinate[],point:ApproachCoordinate){
 if(points.length<2)throw Error('A path boundary needs at least two points');
 let best:{coordinate:ApproachCoordinate;edge:number;fraction:number;distanceMetres:number}|undefined;
 const x=Math.cos(point[1]*Math.PI/180);
 for(let edge=0;edge<points.length-1;edge++){
  const a=points[edge]!,b=points[edge+1]!,dx=(b[0]-a[0])*x,dy=b[1]-a[1],length=dx*dx+dy*dy,
   fraction=length?Math.max(0,Math.min(1,((point[0]-a[0])*x*dx+(point[1]-a[1])*dy)/length)):0,
   coordinate:ApproachCoordinate=fraction===0?[...a]:fraction===1?[...b]:[a[0]+fraction*(b[0]-a[0]),a[1]+fraction*(b[1]-a[1])],distanceMetres=approachMetres(coordinate,point);
  if(!best||distanceMetres<best.distanceMetres)best={coordinate,edge,fraction,distanceMetres};
 }return best!;
}
export function nearestSectorBorder(polygon:{type:'Polygon';coordinates:number[][][]},point:ApproachCoordinate){return nearestPathPoint(polygon.coordinates[0] as ApproachCoordinate[],point);}
/** An approach may finish anywhere in its sector, including its boundary.
 * Holes remain outside. The small boundary tolerance handles coordinate roundoff. */
export function approachReachesSector(polygon:{type:'Polygon';coordinates:number[][][]},point:ApproachCoordinate):boolean{
 const inside=(ring:number[][])=>{let contained=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){
   const a=ring[i]!,b=ring[j]!;
   if((a[1]!>point[1])!==(b[1]!>point[1])&&point[0]<(b[0]!-a[0]!)*(point[1]-a[1]!)/(b[1]!-a[1]!)+a[0]!)contained=!contained;
  }return contained;
 };
 if(polygon.coordinates.some(ring=>nearestPathPoint(ring as ApproachCoordinate[],point).distanceMetres<=.02))return true;
 return inside(polygon.coordinates[0]!)&&!polygon.coordinates.slice(1).some(inside);
}
