/** Rigid correction of a sketch-placed cluster: the drawn arrangement is kept, only its ground frame moves.
 * Local metric frame around the centroid (east = Δlon·111320·cos(lat), north = Δlat·110540); scale, then
 * rotation, then translation. Positive rotation turns the cluster clockwise on the map, like a compass bearing. */
export type SketchClusterPoint={placeId:string;coordinate:[number,number]};
export type SketchClusterTransform={east:number;north:number;rotationDegrees:number;scale:number};
export const IDENTITY_SKETCH_TRANSFORM:SketchClusterTransform={east:0,north:0,rotationDegrees:0,scale:1};
export const SKETCH_SCALE_RANGE:[number,number]=[0.25,4];
const METRES_PER_DEGREE_LATITUDE=110_540,METRES_PER_DEGREE_LONGITUDE=111_320;

export function clusterCentroid(points:readonly SketchClusterPoint[]):[number,number]{
  if(!points.length)throw new Error("A sketch cluster needs at least one point");
  return [points.reduce((sum,p)=>sum+p.coordinate[0],0)/points.length,points.reduce((sum,p)=>sum+p.coordinate[1],0)/points.length];
}
export function toLocalMetres(origin:[number,number],coordinate:[number,number]):[number,number]{
  return [(coordinate[0]-origin[0])*METRES_PER_DEGREE_LONGITUDE*Math.cos(origin[1]*Math.PI/180),(coordinate[1]-origin[1])*METRES_PER_DEGREE_LATITUDE];
}
export function fromLocalMetres(origin:[number,number],local:[number,number]):[number,number]{
  return [origin[0]+local[0]/(METRES_PER_DEGREE_LONGITUDE*Math.cos(origin[1]*Math.PI/180)),origin[1]+local[1]/METRES_PER_DEGREE_LATITUDE];
}
export function clampSketchScale(scale:number):number{
  return Number.isFinite(scale)?Math.min(SKETCH_SCALE_RANGE[1],Math.max(SKETCH_SCALE_RANGE[0],scale)):1;
}
function applyLocal(local:[number,number],transform:SketchClusterTransform):[number,number]{
  const scale=clampSketchScale(transform.scale),theta=transform.rotationDegrees*Math.PI/180,cos=Math.cos(theta),sin=Math.sin(theta);
  const east=local[0]*scale,north=local[1]*scale;
  return [east*cos+north*sin+transform.east,-east*sin+north*cos+transform.north];
}
/** Every point moved by the same rigid transform about the cluster centroid. */
export function transformCluster(points:readonly SketchClusterPoint[],transform:SketchClusterTransform):SketchClusterPoint[]{
  const origin=clusterCentroid(points);
  return points.map(point=>({placeId:point.placeId,coordinate:fromLocalMetres(origin,applyLocal(toLocalMetres(origin,point.coordinate),transform))}));
}
/** Where the centroid handle sits after the transform: scale and rotation leave it, only translation moves it. */
export function transformedHandle(points:readonly SketchClusterPoint[],transform:SketchClusterTransform):[number,number]{
  return fromLocalMetres(clusterCentroid(points),[transform.east,transform.north]);
}
/** The translation that puts the centroid handle at a dragged map position. */
export function translationFromHandle(points:readonly SketchClusterPoint[],handle:[number,number]):Pick<SketchClusterTransform,"east"|"north">{
  const [east,north]=toLocalMetres(clusterCentroid(points),handle);
  return {east,north};
}
export function translationMetres(transform:SketchClusterTransform):number{return Math.hypot(transform.east,transform.north);}
