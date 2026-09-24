import {geologyContains,type LnegUnit,type RockdevGeoJsonArea} from '@topomare/rockdev-contracts';
import {publishedTileBounds} from './published.js';

type Area=RockdevGeoJsonArea;
export interface LnegCompositeFeature {unit:Pick<LnegUnit,'scale'>;geometry:Area}
export interface LnegCompositeMap {id:string;scale:LnegUnit['scale'];footprint:Area;pixels:Buffer|null}
function bounds(geometry:Area){
  let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity;
  for(const polygon of geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates)
    for(const ring of polygon)for(const [x,y] of ring){west=Math.min(west,x);south=Math.min(south,y);east=Math.max(east,x);north=Math.max(north,y);}
  return [west,south,east,north] as const;
}
/** Both online tiles and frozen v7 packs use this exact pixel rule. */
export function compositeLnegPixels(z:number,x:number,y:number,features:readonly LnegCompositeFeature[],maps:readonly LnegCompositeMap[],
  usageBounds?:{west:number;south:number;east:number;north:number}){
  const [west,south,east,north]=publishedTileBounds(z,x,y);
  const overlaps=([w,s,e,n]:readonly [number,number,number,number])=>w<=east&&e>=west&&s<=north&&n>=south;
  const prepared=features.map(f=>({...f,bounds:bounds(f.geometry)})).filter(f=>overlaps(f.bounds));
  const byScale=new Map(([50000,200000,1000000] as const).map(scale=>
    [scale,prepared.filter(feature=>feature.unit.scale===scale)]));
  const preparedMaps=maps.map((map,index)=>({...map,index,bounds:bounds(map.footprint)}))
    .filter(map=>map.pixels&&overlaps(map.bounds));
  const result=Buffer.alloc(256*256*4),usagePixels=Buffer.alloc(256*256*4),usedIds=new Set<string>();
  for(let py=0;py<256;py++)for(let px=0;px<256;px++){
    const lon=west+(px+0.5)/256*(east-west),mercY=Math.PI*(1-2*(y+(py+0.5)/256)/2**z);
    const lat=Math.atan(Math.sinh(mercY))*180/Math.PI,point:[number,number]=[lon,lat];
    let selected:LnegUnit['scale']|undefined;
    for(const scale of [50000,200000,1000000] as const)if(byScale.get(scale)!.some(f=>
      f.bounds[0]<=lon&&f.bounds[2]>=lon&&f.bounds[1]<=lat&&f.bounds[3]>=lat&&geologyContains(point,f.geometry))){selected=scale;break;}
    if(!selected)continue;
    const offset=(py*256+px)*4;
    for(const map of preparedMaps)if(map.scale===selected&&map.pixels&&
      map.bounds[0]<=lon&&map.bounds[2]>=lon&&map.bounds[1]<=lat&&map.bounds[3]>=lat&&
      geologyContains(point,map.footprint)&&map.pixels[offset+3]!>0){
        map.pixels.copy(result,offset,offset,offset+4);
        usagePixels[offset]=(map.index+1)&255;usagePixels[offset+1]=(map.index+1)>>8;usagePixels[offset+3]=255;
        if(!usageBounds||(lon>=usageBounds.west&&lon<=usageBounds.east&&lat>=usageBounds.south&&lat<=usageBounds.north))usedIds.add(map.id);
        break;
      }
  }
  return {pixels:result,usagePixels,usedMapIds:[...usedIds]};
}
