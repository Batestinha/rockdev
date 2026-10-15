import type {Topology,GeometryCollection} from 'topojson-specification';
import clipping,{type MultiPolygon} from 'polygon-clipping';
import {topology} from 'topojson-server';
import {presimplify,simplify} from 'topojson-simplify';
import {feature as topologyFeature} from 'topojson-client';
import {classifyRockTypeUnit,type OfflineLnegRegion,ROCK_TYPES_OVERLAY_ID} from '@topomare/rockdev-contracts';
import type {OsmViewport} from './osm-overlay-features.js';
import {rockTypeColor} from './rock-type-pattern.js';
import {thematicCoordinateCount,thematicPartCount,type ThematicFeature} from './thematic-features.js';
type Face={types:string[];geometry:MultiPolygon};
const count=(g:MultiPolygon)=>g.reduce((n,p)=>n+p.reduce((m,r)=>m+r.length,0),0);
const box=(w:number,s:number,e:number,n:number):MultiPolygon=>[[[[w,s],[e,s],[e,n],[w,n],[w,s]]]];
const union=(a:MultiPolygon,b:MultiPolygon)=>!a.length?b:!b.length?a:clipping.union(a,b);
/** Precedence and same-scale mixing are computed before category filtering.
 * Shared topology is simplified once, so neighbouring categories keep one edge. */
export function offlineRockVectors(region:OfflineLnegRegion,view:OsmViewport):ThematicFeature[]{
  const deadline=performance.now()+20000;let operations=0;
  const check=()=>{if(++operations>100000||performance.now()>deadline)throw Error('Saved rock geometry exceeded its work budget');};
  const b=region.bounds,w=Math.max(view.west,b.west),s=Math.max(view.south,b.south),e=Math.min(view.east,b.east),n=Math.min(view.north,b.north);
  if(w>=e||s>=n)return [];
  const extent=box(w,s,e,n),groups=new Map<number,Map<string,MultiPolygon>>();let inputCoordinates=0;
  for(const f of region.features){check();
    const input=(f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates) as MultiPolygon;
    inputCoordinates+=count(input);if(inputCoordinates>1_000_000)throw Error('Saved geology exceeds its coordinate budget');
    let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity;
    for(const poly of input)for(const ring of poly)for(const [x,y] of ring){west=Math.min(west,x);east=Math.max(east,x);south=Math.min(south,y);north=Math.max(north,y);}
    if(east<w||west>e||north<s||south>n)continue;
    const clipped=clipping.intersection(input,extent);if(!clipped.length)continue;
    const types=[...classifyRockTypeUnit(f.unit)].sort(),key=types.join(',');
    const byType=groups.get(f.unit.scale)??new Map<string,MultiPolygon>();groups.set(f.unit.scale,byType);
    const merged=union(byType.get(key)??[],clipped);if(count(merged)>300000)throw Error('Saved geology group exceeds its work budget');byType.set(key,merged);
  }
  let covered:MultiPolygon=[];const resolved:Face[]=[];
  for(const [,groupsAtScale] of [...groups].sort(([a],[b])=>a-b)){
    let faces:Face[]=[],scaleCoverage:MultiPolygon=[];
    for(const [key,raw] of groupsAtScale){check();
      const geometry=covered.length?clipping.difference(raw,covered):raw;if(!geometry.length)continue;
      scaleCoverage=union(scaleCoverage,geometry);let remaining=geometry;const next:Face[]=[];
      for(const face of faces){check();
        const overlap=clipping.intersection(face.geometry,geometry),rest=clipping.difference(face.geometry,geometry);
        if(rest.length)next.push({...face,geometry:rest});
        if(overlap.length)next.push({types:[...new Set([...face.types,...key.split(',')])].sort(),geometry:overlap});
        remaining=clipping.difference(remaining,face.geometry);
      }
      if(remaining.length)next.push({types:key.split(','),geometry:remaining});faces=next;
      if(faces.length>5000||faces.reduce((n,f)=>n+count(f.geometry),0)>500000)throw Error('Saved rock intersections exceed their work budget');
    }
    resolved.push(...faces);covered=union(covered,scaleCoverage);
  }
  const dissolved=new Map<string,MultiPolygon>();
  for(const f of resolved){check();const key=f.types.join(',');dissolved.set(key,union(dissolved.get(key)??[],f.geometry));}
  const originals=[...dissolved].map(([key,coordinates],i)=>({type:'Feature' as const,id:i,properties:{rockTypeIds:key.split(',')},geometry:{type:'MultiPolygon' as const,coordinates}}));
  if(!originals.length)return [];
  const collection:GeoJSON.FeatureCollection<GeoJSON.MultiPolygon,{rockTypeIds:string[]}>={type:'FeatureCollection',features:originals};
  const topo=presimplify(topology({rocks:collection}) as Topology<{rocks:GeometryCollection<{rockTypeIds:string[]}>}>);
  const pixel=360/256/2**Math.min(18,Math.floor(view.zoom)),base=pixel*pixel/8;
  for(const threshold of [0,base,base*4,base*16,base*64]){
    check();const geo=topologyFeature(simplify(topo,threshold),topo.objects.rocks) as GeoJSON.FeatureCollection<GeoJSON.MultiPolygon,{rockTypeIds:string[]}>;
    const result=geo.features.filter(f=>f.geometry.coordinates.length).map((f,i):ThematicFeature=>({
      key:`offline-rock:${region.releaseId}:${view.zoom}:${i}`,layerId:ROCK_TYPES_OVERLAY_ID,snapshotId:region.releaseId,displayReleaseId:region.releaseId,
      name:'Rock types',geometry:f.geometry,rockTypeIds:f.properties.rockTypeIds,mixed:f.properties.rockTypeIds.length>1,stack:0,
      color:rockTypeColor(f.properties.rockTypeIds),opacity:1,highlight:false,outline:[]}));
    if(result.reduce((n,f)=>n+thematicCoordinateCount(f),0)<=100000&&result.reduce((n,f)=>n+thematicPartCount(f),0)<=2000)return result;
  }
  throw Error('Saved rock geometry exceeds its display budget');
}
