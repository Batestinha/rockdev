import {collectMapHits,type MapHit} from './map-hits.js';
export type MapHitTarget={geometry:GeoJSON.Geometry;pointRadius?:number;hits:()=>MapHit[]};
export type MapHitProjection=(coordinate:readonly number[])=>[number,number]|undefined;
const distanceToSegment=(p:readonly number[],a:readonly number[],b:readonly number[])=>{
  const dx=b[0]!-a[0]!,dy=b[1]!-a[1]!,length=dx*dx+dy*dy;
  const t=length?Math.max(0,Math.min(1,((p[0]!-a[0]!)*dx+(p[1]!-a[1]!)*dy)/length)):0;
  return Math.hypot(p[0]!-a[0]!-t*dx,p[1]!-a[1]!-t*dy);
};
/** Application geometry only. Google exposes a native click coordinate but no
 * drill-pick/projection API. The supplied projection is a ground-plane camera
 * estimate, not a terrain measurement and never an export of provider mesh. */
export function geometryHit(geometry:GeoJSON.Geometry,point:readonly number[],project:MapHitProjection,radius=20):boolean {
  const line=(coordinates:readonly number[][],tolerance=5)=>{
    let previous:[number,number]|undefined;
    for(const coordinate of coordinates){const next=project(coordinate);if(previous&&next&&distanceToSegment(point,previous,next)<=tolerance)return true;previous=next;}
    return false;
  };
  const ring=(coordinates:readonly number[][])=>{
    let inside=false,previous=project(coordinates.at(-1)??[]);
    for(const coordinate of coordinates){const next=project(coordinate);if(previous&&next){
      if((previous[1]>point[1]!)!==(next[1]>point[1]!)&&point[0]!<(next[0]-previous[0])*(point[1]!-previous[1])/(next[1]-previous[1])+previous[0])inside=!inside;
    }previous=next;}return inside;
  };
  switch(geometry.type){
    case 'Point':{const projected=project(geometry.coordinates);return !!projected&&Math.hypot(point[0]!-projected[0],point[1]!-projected[1])<=radius;}
    case 'MultiPoint':return geometry.coordinates.some(coordinates=>geometryHit({type:'Point',coordinates},point,project,radius));
    case 'LineString':return line(geometry.coordinates);
    case 'MultiLineString':return geometry.coordinates.some(coordinates=>line(coordinates));
    case 'Polygon':return geometry.coordinates.some(coordinates=>line(coordinates,3))||!!geometry.coordinates[0]&&ring(geometry.coordinates[0])&&!geometry.coordinates.slice(1).some(ring);
    case 'MultiPolygon':return geometry.coordinates.some(coordinates=>geometryHit({type:'Polygon',coordinates},point,project,radius));
    case 'GeometryCollection':return geometry.geometries.some(part=>geometryHit(part,point,project,radius));
  }
}
export function collectSpatialMapHits(targets:Iterable<MapHitTarget>,coordinate:[number,number],project:MapHitProjection,extra:readonly MapHit[]=[],zoom?:number){
  const point=project(coordinate),hits=[...extra];let count=0,truncated=false;
  if(point)for(const target of targets){if(++count>10_000){truncated=true;break;}
    if(geometryHit(target.geometry,point,project,target.pointRadius))hits.push(...target.hits().slice(0,1001));
    if(hits.length>2000){truncated=true;break;}
  }
  return collectMapHits(hits,{coordinate,truncated,...(zoom!==undefined?{zoom}:{})});
}
