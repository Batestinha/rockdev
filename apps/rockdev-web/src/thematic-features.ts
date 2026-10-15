import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {apiRequest} from '@topomare/rockdev-web-ui';
import type {OverlayLayer,OverlayLayerState,OverlayObjectPreview} from '@topomare/rockdev-contracts';
import {osmTiles,type OsmViewport} from './osm-overlay-features.js';
import {landOverlayDefinition} from '@topomare/rockdev-contracts';
export type ThematicFeature={key:string;name:string;geometry:GeoJSON.Polygon|GeoJSON.MultiPolygon|GeoJSON.Point|GeoJSON.LineString|GeoJSON.MultiLineString;
  layerId?:string;snapshotId?:string|null;
  label?:string;
  color:string;opacity:number;highlight:boolean;outline?:GeoJSON.Position[][]};
export const THEMATIC_FEATURE_LIMIT=2000;
export const THEMATIC_COORDINATE_LIMIT=100000;
export type ThematicLayerStatus='LOADING'|'READY'|'EMPTY'|'ZOOM_IN'|'ERROR';
export type ThematicLoadResult={features:ThematicFeature[];limited:boolean;statuses:Record<string,ThematicLayerStatus>};
export function thematicCoordinateCount({geometry,outline}:Pick<ThematicFeature,'geometry'|'outline'>){
  return (geometry.type==='Point'?1:geometry.type==='LineString'?geometry.coordinates.length:
    geometry.type==='Polygon'||geometry.type==='MultiLineString'?geometry.coordinates.reduce((n,r)=>n+r.length,0):
    geometry.coordinates.reduce((n,p)=>n+p.reduce((m,r)=>m+r.length,0),0))+(outline?.reduce((n,r)=>n+r.length,0)??0);
}
export function thematicTileZoom(view:OsmViewport){return osmTiles(view,16)[0]?.z??0;}
export function initialThematicStatuses(layers:readonly OverlayLayer[],states:readonly OverlayLayerState[],view:OsmViewport){
  const zoom=thematicTileZoom(view);
  return Object.fromEntries(layers.filter(layer=>states.some(s=>s.id===layer.id&&s.visible)&&layer.tiles).map(layer=>
    [layer.id,zoom<(landOverlayDefinition(layer.key)?.minimumZoom??0)?'ZOOM_IN':'LOADING'])) as Record<string,ThematicLayerStatus>;
}
/** MVT polygons close along tile edges. Those edges belong to the display
 * clipping rectangle, not the source boundary, and must not be stroked. */
export function thematicTileOutline(rings:readonly (readonly {x:number;y:number}[])[],extent:number,tile:{x:number;y:number;z:number}){
  const lines:GeoJSON.Position[][]=[],scale=2**tile.z;
  const position=(p:{x:number;y:number}):GeoJSON.Position=>[(tile.x+p.x/extent)/scale*360-180,
    Math.atan(Math.sinh(Math.PI*(1-2*(tile.y+p.y/extent)/scale)))*180/Math.PI];
  for(const ring of rings){let line:GeoJSON.Position[]=[];
    for(let index=1;index<ring.length;index++){
      const a=ring[index-1]!,b=ring[index]!,edge=a.x===b.x&&(a.x===0||a.x===extent)||a.y===b.y&&(a.y===0||a.y===extent);
      if(edge){if(line.length>1)lines.push(line);line=[];continue;}
      if(!line.length)line.push(position(a));line.push(position(b));
    }
    if(line.length>1)lines.push(line);
  }
  return lines;
}
export function overlayPreviewFeatures(preview:OverlayObjectPreview|undefined):ThematicFeature[]{
  if(!preview)return [];
  return [...preview.objects.flatMap((o,i)=>o.geometry?[{key:'object:'+i,name:o.name,geometry:o.geometry,color:'#e11d48',opacity:0,highlight:true}]:[]),
    ...(preview.truncated?[]:preview.cells).map(c=>({key:`preview:${c.x}:${c.y}`,name:`${c.x}, ${c.y}`,geometry:c.geometry,color:'#facc15',opacity:.05,highlight:true}))];
}
export async function loadThematicFeatures(layers:readonly OverlayLayer[],states:readonly OverlayLayerState[],view:OsmViewport,signal:AbortSignal,
  onProgress?:(result:ThematicLoadResult)=>void):Promise<ThematicLoadResult>{
  const features:ThematicFeature[]=[];let coordinates=0,limited=false;
  const statuses=initialThematicStatuses(layers,states,view),counts=new Map<string,number>(),pending=new Map<string,number>();
  const limitedLayers=new Set<string>(),failedLayers=new Set<string>();
  const result=():ThematicLoadResult=>({features:[...features],limited,statuses:{...statuses}});
  // One shared budget across all layers and all three map renderers.
  const work=layers.flatMap(layer=>{const state=states.find(s=>s.id===layer.id);
    const minimumZoom=landOverlayDefinition(layer.key)?.minimumZoom??0;
    return state?.visible&&layer.tiles?osmTiles(view,16).filter(tile=>tile.z>=minimumZoom).map(tile=>({layer,state,tile})):[];});
  for(const {layer} of work)pending.set(layer.id,(pending.get(layer.id)??0)+1);
  let next=0;
  await Promise.all(Array.from({length:Math.min(4,work.length)},async()=>{
    while(next<work.length){
      signal.throwIfAborted();
      const {layer,state,tile}=work[next++]!,url=layer.tiles!.replace('{z}',String(tile.z)).replace('{x}',String(tile.x)).replace('{y}',String(tile.y));
      try{
        if(features.length>=THEMATIC_FEATURE_LIMIT||coordinates>=THEMATIC_COORDINATE_LIMIT){limited=true;limitedLayers.add(layer.id);continue;}
      const response=await apiRequest(url,{signal});if(!response.ok)throw Error('Map layer tiles could not load');
      if(response.headers.get('x-rockdev-map-detail')==='zoom-in'){limited=true;limitedLayers.add(layer.id);await response.body?.cancel();continue;}
      const reader=response.body?.getReader();if(!reader)continue;
      const chunks:Uint8Array[]=[];let size=0;
      try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;
        if(size>2*1024**2)throw Error('Map layer tile exceeds its display budget');chunks.push(part.value);}}
      finally{await reader.cancel();reader.releaseLock();}
      const bytes=new Uint8Array(size);let at=0;for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.length;}
      const decoded=new VectorTile(new Pbf(bytes)).layers.objects;if(!decoded)continue;
      for(let index=0;index<decoded.length;index++){
        if(index%16===0){await new Promise(resolve=>setTimeout(resolve,0));signal.throwIfAborted();}
        const item=decoded.feature(index),geometry=item.toGeoJSON(tile.x,tile.y,tile.z).geometry;
        if(geometry.type!=='Polygon'&&geometry.type!=='MultiPolygon'&&geometry.type!=='Point'&&geometry.type!=='LineString'&&geometry.type!=='MultiLineString')continue;
        const outline=item.properties.kind==='fill'?[]:geometry.type==='Polygon'||geometry.type==='MultiPolygon'?thematicTileOutline(item.loadGeometry(),item.extent,tile):undefined;
        const count=thematicCoordinateCount({geometry,...(outline?{outline}:{})});
        if(features.length>=THEMATIC_FEATURE_LIMIT||coordinates+count>THEMATIC_COORDINATE_LIMIT){limited=true;limitedLayers.add(layer.id);break;}
        const land=landOverlayDefinition(layer.key),category=String(item.properties.category??'UNKNOWN');
        const color=land?((land.colors as Record<string,string>)[category]??land.colors.UNKNOWN):layer.color;
        coordinates+=count;features.push({key:`${layer.id}:${layer.snapshotId}:${tile.z}:${tile.x}:${tile.y}:${index}`,
          layerId:layer.id,snapshotId:layer.snapshotId,name:String(item.properties.name??layer.title),geometry,color,opacity:state.opacity,highlight:false,...(outline?{outline}:{})});
        counts.set(layer.id,(counts.get(layer.id)??0)+1);
      }
      }catch(error){signal.throwIfAborted();failedLayers.add(layer.id);}
      finally{
        const left=pending.get(layer.id)!-1;pending.set(layer.id,left);
        if(!left){statuses[layer.id]=failedLayers.has(layer.id)?'ERROR':limitedLayers.has(layer.id)?'ZOOM_IN':counts.has(layer.id)?'READY':'EMPTY';
          if(!signal.aborted)onProgress?.(result());}
      }
    }
  }));
  return result();
}
