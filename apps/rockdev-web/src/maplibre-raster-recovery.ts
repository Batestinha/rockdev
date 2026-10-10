import type {Map as MapLibreMap,RasterTileSource} from 'maplibre-gl';
import {safeMapError,MapResourceError} from './map-resource-error.js';
import {VisibleTileRecovery,type RecoverableTile} from './visible-tile-recovery.js';
type TileEvent={sourceId?:string;tile?:{tileID?:{canonical?:RecoverableTile}};error?:unknown};
/** MapLibre handles expiry of partial HTTP 200 tiles natively. Failed HTTP
 * requests need an explicit bounded recovery probe before reloading a source. */
export function attachMapLibreRasterRecovery(map:MapLibreMap){
  const sources=new Map<string,VisibleTileRecovery>(),templates=new Map<string,string>(),controllers=new Map<AbortController,{tile:RecoverableTile;sourceId:string}>();let disposed=false;
  const visible=(tile:RecoverableTile,sourceId:string)=>{
    if(disposed||!map.getLayer(sourceId)||!map.getSource(sourceId)||map.getLayoutProperty(sourceId,'visibility')==='none')return false;
    const bounds=map.getBounds(),lat=(row:number)=>Math.atan(Math.sinh(Math.PI*(1-2*row/2**tile.z)))*180/Math.PI;
    return tile.x/2**tile.z*360-180<=bounds.getEast()&&(tile.x+1)/2**tile.z*360-180>=bounds.getWest()&&
      lat(tile.y+1)<=bounds.getNorth()&&lat(tile.y)>=bounds.getSouth();
  };
  const error=(event:TileEvent)=>{
    const sourceId=event.sourceId,tile=event.tile?.tileID?.canonical;
    const failure=safeMapError(event.error),network=event.error instanceof MapResourceError&&['NETWORK','TIMEOUT'].includes(event.error.kind)||
      event.error instanceof Error&&/^(Failed to fetch|NetworkError|Load failed|Network request failed)/iu.test(event.error.message);
    if(!sourceId?.startsWith('rockdev-raster-')||!tile||!(network||failure.kind==='HTTP'&&(failure.status??0)>=500))return;
    if(!Number.isInteger(tile.z)||tile.z<0||tile.z>24||!Number.isInteger(tile.x)||!Number.isInteger(tile.y)||tile.x<0||tile.y<0||tile.x>=2**tile.z||tile.y>=2**tile.z)return;
    const source=map.getSource(sourceId) as RasterTileSource|undefined,template=source?.tiles?.[0];
    if(!template?.startsWith(window.location.origin+'/api/'))return;
    let recovery=sources.get(sourceId);
    if(recovery&&templates.get(sourceId)!==template){recovery.destroy();sources.delete(sourceId);recovery=undefined;
      for(const [controller,request] of controllers)if(request.sourceId===sourceId)controller.abort();}
    if(!recovery){recovery=new VisibleTileRecovery(t=>visible(t,sourceId),async target=>{
      if(controllers.size>=4)return false;
      const abort=new AbortController(),timeout=setTimeout(()=>abort.abort(),20000);controllers.set(abort,{tile:target,sourceId});
      try{
        const response=await fetch(template.replaceAll('{z}',String(target.z)).replaceAll('{x}',String(target.x)).replaceAll('{y}',String(target.y)),
          {credentials:'same-origin',redirect:'error',signal:abort.signal});
        const complete=response.ok&&response.headers.get('x-rockdev-imagery')!=='partial';
        await response.body?.cancel();
        if(response.status===401||response.status===403)sources.get(sourceId)?.clear(`${target.z}/${target.x}/${target.y}`);
        return complete;
      }finally{clearTimeout(timeout);controllers.delete(abort);}
    },target=>{const current=map.getSource(sourceId) as RasterTileSource|undefined;
      if(current?.tiles?.[0]===template&&visible(target,sourceId))current.setTiles([...current.tiles]);});sources.set(sourceId,recovery);templates.set(sourceId,template);}
    recovery.mark(tile,safeMapError(event.error).retryAfterMs);
  };
  const refresh=()=>{for(const [id,recovery] of sources){const current=map.getSource(id) as RasterTileSource|undefined;
    if(!current||current.tiles?.[0]!==templates.get(id)){recovery.destroy();sources.delete(id);templates.delete(id);}else recovery.refresh();}
    for(const [controller,{tile,sourceId}] of controllers)if(!sources.has(sourceId)||!visible(tile,sourceId))controller.abort();};
  map.on('error',error);map.on('moveend',refresh);map.on('styledata',refresh);
  return()=>{disposed=true;map.off('error',error);map.off('moveend',refresh);map.off('styledata',refresh);
    for(const recovery of sources.values())recovery.destroy();for(const controller of controllers.keys())controller.abort();sources.clear();};
}
