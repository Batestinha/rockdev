import {Credit,Event,WebMercatorTilingScheme,type ImageryProvider} from 'cesium';
import type {MapLayerDescriptor,MapLayerState} from '@topomare/rockdev-contracts';
import {openPersistentPmtiles} from './offline-pmtiles.js';
import {rockTypeProtocol,retainRockTypeRenderer} from './rock-type-protocol.js';
import {mapCreditHtml} from './map-credit.js';
import {MapResourceError,httpMapError,safeMapError,transientMapError,abortMapRequest,mapRetryDelay,mapWithAbort,mapRetryAfter} from './map-resource-error.js';

export function rasterTileUrl(template:string,x:number,y:number,z:number){
  const span=40075016.68557849/2**z,west=-20037508.342789244+x*span,north=20037508.342789244-y*span;
  return template.replaceAll('{z}',String(z)).replaceAll('{x}',String(x)).replaceAll('{y}',String(y))
    .replaceAll('{bbox-epsg-3857}',[west,north-span,west+span,north].join(','));
}
export function compositeRasterStack(layers:readonly MapLayerDescriptor[],states:readonly MapLayerState[]){
  return [...states].reverse().flatMap(state=>{
    const layer=layers.find(l=>l.id===state.id);
    return layer&&state.visible&&state.opacity>0&&layer.availability==='READY'?[{layer,opacity:state.opacity}]:[];
  });
}
const canvas=()=>{const c=document.createElement('canvas');c.width=c.height=256;return c;};
async function imageBytes(url:string,signal:AbortSignal){
  const response=await fetch(new URL(url,window.location.origin),{signal,credentials:'same-origin',redirect:'error'});
  if(response.status===404||response.status===204){await response.body?.cancel();return;}
  if(!response.ok){await response.body?.cancel();const failure=httpMapError(response.status);
    throw new MapResourceError(failure.kind,failure.status,mapRetryAfter(response.headers.get('retry-after')));}
  if(!response.body)throw new MapResourceError('DECODE');
  if(!/^image\/(png|jpeg|webp|avif)(?:;|$)/iu.test(response.headers.get('content-type')??'')){
    await response.body.cancel();throw new MapResourceError('DECODE');
  }
  const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
  try{for(;;){const part=await reader.read();if(part.done)break;
    size+=part.value.byteLength;if(size>8*1024**2)throw new MapResourceError('BUDGET');chunks.push(part.value);}}
  finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  return new Blob(chunks as BlobPart[],{type:response.headers.get('content-type')??'image/png'});
}

/** One immutable provider per stack/revision; replaces just imagery, not the
 * scene or its admission. Provider data is independent of Google's geometry.
 * Native alpha, WMS BBOX, PMTiles, rocktypes:// and overzoom are preserved. */
export class CompositeRasterProvider implements ImageryProvider {
  readonly tileWidth=256;readonly tileHeight=256;readonly minimumLevel=0;
  readonly tilingScheme=new WebMercatorTilingScheme();
  readonly rectangle=this.tilingScheme.rectangle;
  readonly hasAlphaChannel=true;readonly errorEvent=new Event();
  readonly tileDiscardPolicy=undefined!;readonly proxy=undefined!;
  // RockDev branding is optional; actual source attribution remains below.
  readonly credit=undefined!;
  readonly maximumLevel:number;
  private readonly stack:ReturnType<typeof compositeRasterStack>;
  private readonly controllers=new Set<AbortController>();
  private readonly release=retainRockTypeRenderer();
  private disposed=false;
  private readonly failedTiles=new Map<string,string>();
  readonly diagnostics={requested:0,rendered:0,empty:0,failed:0,retries:0,cooldowns:0,pending:0,lastFailure:undefined as ReturnType<typeof safeMapError>|undefined};
  constructor(layers:readonly MapLayerDescriptor[],states:readonly MapLayerState[],
    private readonly onError:(message:string|undefined)=>void){
    this.stack=compositeRasterStack(layers,states);
    this.maximumLevel=Math.max(0,...this.stack.map(s=>s.layer.maximumZoom));
  }
  getTileCredits(){
    return [...new Set(this.stack.flatMap(({layer})=>layer.provider?
      [mapCreditHtml({text:layer.provider.attribution,url:layer.provider.url})]:
      layer.sources.map(source=>mapCreditHtml({text:source.attribution,url:'https://www.dgterritorio.gov.pt/'}))))]
      .map(html=>new Credit(html,true));
  }
  pickFeatures(){return undefined;}
  requestImage(x:number,y:number,z:number):Promise<HTMLCanvasElement>|undefined{
    if(this.disposed)return undefined;
    if(this.controllers.size>=8)return undefined;
    const abort=new AbortController();this.controllers.add(abort);this.diagnostics.requested++;this.diagnostics.pending++;
    let timedOut=false;
    const expire=()=>{timedOut=true;abort.abort();};
    let timeout=setTimeout(expire,20000),cooldownUsed=false;
    const wholeTimeout=setTimeout(expire,100000);
    const wait=async(error:unknown,attempt:number)=>{
      const delay=safeMapError(error).retryAfterMs;
      if(delay!==undefined){
        // The national delivery circuit advertises a 60-second recovery window.
        // Two immediate retries inside it can never recover. Allow one bounded
        // advertised cooldown, without extending a hung transfer/decode.
        if(cooldownUsed||delay>60000)throw error;
        cooldownUsed=true;this.diagnostics.cooldowns++;clearTimeout(timeout);
        try{await mapRetryDelay(delay,abort.signal);}finally{timeout=setTimeout(expire,20000);}
      }else await mapRetryDelay(attempt===0?500:1500,abort.signal);
    };
    const key=`${z}/${x}/${y}`;
    return this.render(x,y,z,abort,wait).then(result=>{
      abortMapRequest(abort.signal);this.failedTiles.delete(key);
      if(!this.failedTiles.size)this.diagnostics.lastFailure=undefined;
      this.onError(this.failedTiles.values().next().value);
      return result;
    }).catch(error=>{
      if(!this.disposed&&(!abort.signal.aborted||timedOut)){
        const failure=timedOut?new MapResourceError('TIMEOUT'):safeMapError(error);
        this.diagnostics.failed++;this.diagnostics.lastFailure=failure;
        // Keep status bounded; an error remains until that tile recovers or the
        // layer generation is replaced, not until an unrelated tile succeeds.
        if(this.failedTiles.size>=64)this.failedTiles.delete(this.failedTiles.keys().next().value!);
        this.failedTiles.set(key,`Map overlay could not render (${failure.kind}). Toggle the layer to retry.`);
        this.onError(this.failedTiles.values().next().value);throw failure;
      }
      throw new DOMException('Map request cancelled','AbortError');
    }).finally(()=>{clearTimeout(timeout);clearTimeout(wholeTimeout);this.controllers.delete(abort);this.diagnostics.pending--;});
  }
  private async render(x:number,y:number,z:number,abort:AbortController,wait:(error:unknown,attempt:number)=>Promise<void>){
    const output=canvas(),context=output.getContext('2d')!;
    for(const {layer,opacity} of this.stack){
      abortMapRequest(abort.signal);
      if(z<layer.minimumZoom)continue;
      const level=Math.min(z,layer.maximumZoom),factor=2**(z-level),
        tileX=Math.floor(x/factor),tileY=Math.floor(y/factor);
      let bitmap:ImageBitmap|undefined;
      try{
        let blob:Blob|undefined;
        for(let attempt=0;;attempt++)try{
        if(layer.tiles.startsWith('pmtiles://')){
          const result=await openPersistentPmtiles(layer.tiles.slice(10),layer.revision).getZxy(level,tileX,tileY,abort.signal);
          if(result){if(result.data.byteLength>8*1024**2)throw new MapResourceError('BUDGET');blob=new Blob([result.data]);}
        }else if(layer.tiles.startsWith('rocktypes://')){
          const result=await rockTypeProtocol({url:rasterTileUrl(layer.tiles,tileX,tileY,level)},abort);
          blob=new Blob([result.data as ArrayBuffer],{type:'image/png'});
        }else blob=await imageBytes(rasterTileUrl(layer.tiles,tileX,tileY,level),abort.signal);
        break;
        }catch(error){
          abortMapRequest(abort.signal);
          if(attempt>=2||!transientMapError(error))throw error;
          this.diagnostics.retries++;await wait(error,attempt);
        }
        abortMapRequest(abort.signal);
        if(!blob){this.diagnostics.empty++;continue;}
        try{bitmap=await mapWithAbort(createImageBitmap(blob).then(value=>{
          if(abort.signal.aborted){value.close();abortMapRequest(abort.signal);}return value;
        }),abort.signal);}catch(error){abortMapRequest(abort.signal);throw new MapResourceError('DECODE');}
        if(!bitmap)throw new MapResourceError('DECODE');
        if(bitmap.width>4096||bitmap.height>4096)throw new MapResourceError('BUDGET');
        abortMapRequest(abort.signal);
        context.save();context.globalAlpha=opacity;context.imageSmoothingEnabled=layer.id!=='lneg-rock-types';
        try{
        if(layer.footprint){
          context.beginPath();
          const polygons=layer.footprint.type==='Polygon'?[layer.footprint.coordinates]:layer.footprint.coordinates;
          for(const polygon of polygons)for(const ring of polygon){
            ring.forEach(([lng,lat],index)=>{
              const px=((lng!+180)/360*2**z-x)*256,
                py=((1-Math.asinh(Math.tan(Math.max(-85.05112878,Math.min(85.05112878,lat!))*Math.PI/180))/Math.PI)/2*2**z-y)*256;
              if(index===0)context.moveTo(px,py);else context.lineTo(px,py);
            });context.closePath();
          }context.clip('evenodd');
        }
        context.drawImage(bitmap,(x%factor)*bitmap.width/factor,(y%factor)*bitmap.height/factor,
          bitmap.width/factor,bitmap.height/factor,0,0,256,256);this.diagnostics.rendered++;
        }finally{context.restore();}
      }
      finally{bitmap?.close();}
    }
    return output;
  }
  destroy(){if(this.disposed)return;this.disposed=true;for(const controller of this.controllers)controller.abort();
    this.controllers.clear();this.release();}
}
