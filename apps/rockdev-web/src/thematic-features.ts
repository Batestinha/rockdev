import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {apiRequest} from '@topomare/rockdev-web-ui';
import type {OverlayLayer,OverlayLayerState,OverlayObjectPreview} from '@topomare/rockdev-contracts';
import {osmTiles,type OsmViewport} from './osm-overlay-features.js';
import {rockTypeColor} from './rock-type-pattern.js';
import {landOverlayDefinition} from '@topomare/rockdev-contracts';
export type ThematicFeature={key:string;name:string;geometry:GeoJSON.Polygon|GeoJSON.MultiPolygon|GeoJSON.Point|GeoJSON.LineString|GeoJSON.MultiLineString;
  layerId?:string;snapshotId?:string|null;displayReleaseId?:string|null;
  authoredTrail?:import('./trail-map.js').TrailMapInfo;
  authorityRoute?:import('@topomare/rockdev-contracts').AuthorityRouteProperties;lineWidth?:number;
  category?:string;rockTypeIds?:string[];mixed?:boolean;stack?:number;
  label?:string;
  color:string;opacity:number;highlight:boolean;outline?:GeoJSON.Position[][]};
// A categorical land-cover tile contains many small polygon islands. Counting
// every island against the former 2,000-part cap forced regional views onto
// the world overview even while their coordinate budget was mostly unused.
export const THEMATIC_FEATURE_LIMIT=8000;
export const THEMATIC_COORDINATE_LIMIT=100000;
export type ThematicLayerStatus='LOADING'|'READY'|'EMPTY'|'ZOOM_IN'|'ERROR';
export type ThematicLoadResult={features:ThematicFeature[];limited:boolean;statuses:Record<string,ThematicLayerStatus>};
export function thematicCoordinateCount({geometry,outline}:Pick<ThematicFeature,'geometry'|'outline'>){
  return (geometry.type==='Point'?1:geometry.type==='LineString'?geometry.coordinates.length:
    geometry.type==='Polygon'||geometry.type==='MultiLineString'?geometry.coordinates.reduce((n,r)=>n+r.length,0):
    geometry.coordinates.reduce((n,p)=>n+p.reduce((m,r)=>m+r.length,0),0))+(outline?.reduce((n,r)=>n+r.length,0)??0);
}
export function thematicTileZoom(view:OsmViewport){return osmTiles(view,18)[0]?.z??0;}
export function initialThematicStatuses(layers:readonly OverlayLayer[],states:readonly OverlayLayerState[],view:OsmViewport){
  return Object.fromEntries(layers.filter(layer=>states.some(s=>s.id===layer.id&&s.visible)&&layer.tiles)
    .map(layer=>[layer.id,'LOADING'])) as Record<string,ThematicLayerStatus>;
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
export function thematicPartCount(feature:Pick<ThematicFeature,'geometry'>){
  const g=feature.geometry;return g.type==='MultiPolygon'||g.type==='MultiLineString'?g.coordinates.length:1;
}
export function displayIdentity(layer:OverlayLayer){return 'displayReleaseId' in layer?String(layer.displayReleaseId):layer.snapshotId;}
export async function loadThematicFeatures(layers:readonly OverlayLayer[],states:readonly OverlayLayerState[],view:OsmViewport,signal:AbortSignal,
  onProgress?:(result:ThematicLoadResult)=>void):Promise<ThematicLoadResult>{
  const active=layers.filter(layer=>layer.tiles&&states.some(s=>s.id===layer.id&&s.visible));
  const statuses=initialThematicStatuses(layers,states,view),groups=new Map<string,ThematicFeature[]>(),details=new Map<string,number>();let limited=false,next=0;
  const result=():ThematicLoadResult=>({features:layers.flatMap(l=>groups.get(l.id)??[]),limited,statuses:{...statuses}});
  const tiles=osmTiles(view,18),coordinateBudget=Math.floor(THEMATIC_COORDINATE_LIMIT/Math.max(1,active.length)),partBudget=Math.floor(THEMATIC_FEATURE_LIMIT/Math.max(1,active.length));
  async function readLayer(layer:OverlayLayer,detail:number,maxCoordinates=coordinateBudget,maxParts=partBudget){
    const features:ThematicFeature[]=[];let coordinates=0,parts=0;
    const vector=layer.tiles!.startsWith('/v2/rockdev/overlays/');
    for(const tile of tiles){
      signal.throwIfAborted();let url=layer.tiles!.replace('{z}',String(tile.z)).replace('{x}',String(tile.x)).replace('{y}',String(tile.y));
      // Coastal/empty tiles do not need an equal reservation. Give each tile
      // the remaining layer allowance; the decoded total below still enforces
      // the same global bound. Otherwise one dense tile can force a complete
      // viewport onto the national overview while most capacity is unused.
      if(vector)url+=(url.includes('?')?'&':'?')+new URLSearchParams({detail:String(detail),budget:String(Math.max(128,maxCoordinates-coordinates))});
      const response=await apiRequest(url,{signal});if(!response.ok)throw Error('Map layer tiles could not load');
      const returnedDetail=response.headers.get('x-rockdev-map-detail');
      if(vector&&returnedDetail!==null&&/^\d+$/.test(returnedDetail)&&Number(returnedDetail)<detail){
        await response.body?.cancel();
        // Select one complete detail for the viewport. Mixing the server's
        // per-tile fallbacks paints adjacent squares at unrelated scales.
        throw Error('Complete layer needs a coarser detail');
      }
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
        coordinates+=thematicCoordinateCount({geometry,...(outline?{outline}:{})});parts+=thematicPartCount({geometry});
        if(parts>maxParts||coordinates>maxCoordinates)throw Error('Complete layer needs a coarser detail');
        const land=landOverlayDefinition(layer.key),category=String(item.properties.category??'UNKNOWN');
        const rockTypeIds=String(item.properties.rockTypeIds??'').split(',').filter(Boolean),mixed=item.properties.mixed===true;
        const color=rockTypeIds.length?rockTypeColor(rockTypeIds):land?((land.colors as Record<string,string>)[category]??land.colors.UNKNOWN):layer.color;
        features.push({key:`${layer.id}:${displayIdentity(layer)}:${detail}:${tile.z}:${tile.x}:${tile.y}:${index}`,
          layerId:layer.id,snapshotId:layer.snapshotId,displayReleaseId:displayIdentity(layer),category,rockTypeIds,mixed,
          stack:layer.key==='geology.rock-types'?0:layer.key==='land.classification'?1:layer.key==='land.ownership'?2:3,
          name:String(item.properties.name??layer.title),geometry,color,opacity:states.find(s=>s.id===layer.id)!.opacity,highlight:false,...(outline?{outline}:{})});
      }
    }
    return features;
  }
  await Promise.all(Array.from({length:Math.min(4,active.length)},async()=>{
    while(next<active.length){
      const layer=active[next++]!,vector=layer.tiles!.startsWith('/v2/rockdev/overlays/');
      const stage=(features:ThematicFeature[],detail:number)=>{groups.set(layer.id,features);details.set(layer.id,detail);statuses[layer.id]=features.length?'READY':'EMPTY';};
      try{
        const levels=vector?[0,5,8,11,14,18].filter(n=>n<=thematicTileZoom(view)):[thematicTileZoom(view)];
        let complete=false;
        for(const detail of [...levels].reverse()){
          try{stage(await readLayer(layer,detail),detail);complete=true;break;}catch{signal.throwIfAborted();if(!vector)break;}
        }
        if(!complete){limited=true;if(!groups.has(layer.id))statuses[layer.id]='ERROR';}
      }catch{signal.throwIfAborted();statuses[layer.id]='ERROR';}
    }
  }));
  // Empty or inexpensive layers must not permanently reserve an equal share
  // of the display allowance. Reuse spare capacity without raising the total
  // coordinate/part bounds or replacing a complete layer with a partial one.
  if(active.length>1)for(const layer of active){
    if(!layer.tiles!.startsWith('/v2/rockdev/overlays/'))continue;
    const others=[...groups].filter(([id])=>id!==layer.id).flatMap(([,features])=>features);
    const maxCoordinates=THEMATIC_COORDINATE_LIMIT-others.reduce((n,f)=>n+thematicCoordinateCount(f),0);
    const maxParts=THEMATIC_FEATURE_LIMIT-others.reduce((n,f)=>n+thematicPartCount(f),0);
    if(maxCoordinates<=coordinateBudget||maxParts<=partBudget)continue;
    const levels=[0,5,8,11,14,18].filter(n=>n<=thematicTileZoom(view)&&n>(details.get(layer.id)??-1)).reverse();
    for(const detail of levels){
      try{
        const features=await readLayer(layer,detail,maxCoordinates,maxParts);
        groups.set(layer.id,features);details.set(layer.id,detail);statuses[layer.id]=features.length?'READY':'EMPTY';break;
      }catch{signal.throwIfAborted();}
    }
  }
  // Keep the displayed viewport while choosing the replacement's final detail.
  // Publishing a coarse preview, or the initial per-layer budget allocation,
  // briefly replaces detailed polygons with grid cells on every zoom change.
  signal.throwIfAborted();const completed=result();onProgress?.(completed);return completed;
}
