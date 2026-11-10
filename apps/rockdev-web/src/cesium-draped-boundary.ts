const SPACING_METRES=30,MAXIMUM_POINTS=160,METRES_PER_DEGREE=111_320;

type Coordinate=readonly number[];
const length=(a:Coordinate,b:Coordinate)=>Math.hypot((b[0]!-a[0]!)*Math.cos(a[1]!*Math.PI/180),b[1]!-a[1]!)*METRES_PER_DEGREE;

/** Adds points along a boundary, so its height can follow the 3D surface between
 * the drawn corners. The spacing widens on long rings to bound height sampling. */
export function drapedBoundaryPoints(ring:readonly Coordinate[]):[number,number][] {
  let total=0;for(let i=1;i<ring.length;i++)total+=length(ring[i-1]!,ring[i]!);
  const spacing=Math.max(SPACING_METRES,total/MAXIMUM_POINTS),points:[number,number][]=[];
  for(let i=0;i<ring.length;i++) {
    const point=ring[i]!,next=ring[i+1];
    points.push([point[0]!,point[1]!]);
    if(!next)break;
    const parts=Math.ceil(length(point,next)/spacing);
    for(let part=1;part<parts;part++)points.push([point[0]!+(next[0]!-point[0]!)*part/parts,point[1]!+(next[1]!-point[1]!)*part/parts]);
  }
  return points;
}

/** Each missing height takes the nearest earlier known one, or the first known. Undefined when none is known. */
export function fillMissingHeights(heights:readonly (number|undefined)[]):number[]|undefined {
  let last=heights.find(height=>height!==undefined);
  if(last===undefined)return undefined;
  return heights.map(height=>last=height??last!);
}
