import type {ThematicFeature} from './thematic-features.js';
export type MapCoordinate=[number,number];
export function horizontalDistance(from:MapCoordinate,to:MapCoordinate){
  const r=Math.PI/180,a=Math.max(0,Math.min(1,Math.sin((to[1]-from[1])*r/2)**2+
    Math.cos(from[1]*r)*Math.cos(to[1]*r)*Math.sin((to[0]-from[0])*r/2)**2));
  return 2*6371008.8*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));
}
export const formatDistance=(metres:number)=>metres<1000?`${metres.toFixed(1)} m`:`${(metres/1000).toFixed(2)} km`;
export function distanceSegments(points:readonly MapCoordinate[]){return points.slice(1).map((p,i)=>horizontalDistance(points[i]!,p));}
export function distanceFeatures(points:readonly MapCoordinate[]):ThematicFeature[]{
  return [...(points.length>1?[{key:'distance-line',name:'Distance',geometry:{type:'LineString' as const,coordinates:[...points]},color:'#e11d48',opacity:0,highlight:true}]:[]),
    ...points.map((p,i)=>({key:`distance-${i}`,name:String(i+1),label:String(i+1),geometry:{type:'Point' as const,coordinates:p},color:'#e11d48',opacity:1,highlight:true}))];
}
