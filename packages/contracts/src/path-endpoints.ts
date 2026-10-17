import {approachMetres,type ApproachCoordinate} from './approach-network.js';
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
