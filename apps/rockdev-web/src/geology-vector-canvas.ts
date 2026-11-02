import {geologyUnitColor} from '@topomare/rockexplorer/map/rock-type-pattern';
import {VectorTile} from '@mapbox/vector-tile';
import Pbf from 'pbf';
import {classifyRockTypeUnit,type MapLayerDescriptor} from '@topomare/rockdev-contracts';
import {openPersistentPmtiles} from './offline-pmtiles.js';
import {MapResourceError,httpMapError} from './map-resource-error.js';
/** The 3D imagery adapter draws the same vector geometry as the 2D map. */
function unitShown(properties:Record<string,unknown>,rockTypes:ReadonlySet<string>|undefined){
  if(!rockTypes)return true;
  const ids=typeof properties.rockTypeIds==='string'?properties.rockTypeIds.split(',').filter(Boolean):
    classifyRockTypeUnit({name:String(properties.name??''),lithology:typeof properties.lithology==='string'?properties.lithology:null});
  return ids.some(id=>rockTypes.has(id));
}
export async function geologyVectorCanvas(layer:MapLayerDescriptor&{visibleRockTypes?:readonly string[]},url:string,z:number,x:number,y:number,signal:AbortSignal){
  let bytes:Uint8Array;
  if(layer.tiles.startsWith('pmtiles://')){
    const result=await openPersistentPmtiles(layer.tiles.slice(10),layer.revision).getZxy(z,x,y,signal);
    bytes=new Uint8Array(result?.data??new ArrayBuffer(0));
  }else{
    const response=await fetch(new URL(url,window.location.origin),{signal,credentials:'same-origin',redirect:'error'});
    if(!response.ok){await response.body?.cancel();throw httpMapError(response.status);}
    const chunks:Uint8Array[]=[];let length=0;const reader=response.body?.getReader();
    if(reader)try{for(;;){const part=await reader.read();if(part.done)break;length+=part.value.length;
      if(length>4*1024**2)throw new MapResourceError('BUDGET');chunks.push(part.value);}}
    finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  }
  if(bytes.length>4*1024**2)throw new MapResourceError('BUDGET');
  const canvas=document.createElement('canvas');canvas.width=canvas.height=256;
  const rockTypes=layer.visibleRockTypes&&new Set(layer.visibleRockTypes);
  const context=canvas.getContext('2d')!;const units=new VectorTile(new Pbf(bytes)).layers.units;
  if(units)for(let i=0;i<units.length;i++){
    signal.throwIfAborted();const feature=units.feature(i);if(!unitShown(feature.properties,rockTypes))continue;const fill=feature.properties.kind==='fill',color=typeof feature.properties.rockTypeIds==='string'?geologyUnitColor(feature.properties.rockTypeIds):String(feature.properties.color);
    if(!/^#[a-f0-9]{6}$/iu.test(color))throw new MapResourceError('DECODE');
    context.beginPath();for(const ring of feature.loadGeometry()){
      ring.forEach((point,index)=>{const x=point.x/units.extent*256,y=point.y/units.extent*256;index?context.lineTo(x,y):context.moveTo(x,y);});if(fill)context.closePath();
    }
    if(fill){context.fillStyle=color;context.fill('evenodd');}else{context.strokeStyle='#49564d';context.lineWidth=.65;context.stroke();}
  }
  return canvas;
}
