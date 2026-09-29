import {inspectOfflineCartas} from './offline-geology.js';
import {inspectSavedRockTypes} from './rock-type-protocol.js';
import {MapLayerInspectionSchema,type MapLayerCatalog,type DiscoveryScanCoverage} from '@topomare/rockdev-contracts';
import type {PMTiles} from 'pmtiles';
let frozen: {catalog:MapLayerCatalog;coverage:DiscoveryScanCoverage;values:Map<string,PMTiles>}|undefined;
export const FROZEN_MAP_CHANGED='rockdev-frozen-map-changed';
export const frozenMapLayers=()=>frozen;
export function mountFrozenMapLayers(catalog:MapLayerCatalog,coverage:DiscoveryScanCoverage,values:Map<string,PMTiles>) {
  frozen={catalog,coverage,values};window.dispatchEvent(new Event(FROZEN_MAP_CHANGED));
}
function inRing(point:[number,number],ring:number[][]){let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){const a=ring[i]!,b=ring[j]!;
    if((a[1]!>point[1])!==(b[1]!>point[1])&&point[0]<(b[0]!-a[0]!)*(point[1]-a[1]!)/(b[1]!-a[1]!)+a[0]!)inside=!inside;}
  return inside;
}
export async function inspectFrozenLayer(id:string,coordinates:[number,number][]) {
  if(id==='lneg-rock-types'){
    if(coordinates.length!==1)throw Error('Inspect one saved geology location at a time');
    return inspectSavedRockTypes(coordinates[0]!);
  }
  if(id==='lneg-geological-sheets')return inspectOfflineCartas(coordinates);
  const layer=frozen?.catalog.layers.find(l=>l.id===id),archive=frozen?.values.get(id);
  if(!layer||!frozen)throw Error('This layer was not included in the open map bundle');
  const samples=[];
  for(const coordinate of coordinates){
    const z=layer.maximumZoom,world=2**z*256,px=(coordinate[0]+180)/360*world,
      py=(1-Math.asinh(Math.tan(coordinate[1]*Math.PI/180))/Math.PI)/2*world;
    const tile=await archive?.getZxy(z,Math.floor(px/256),Math.floor(py/256));
    let value:number|null=null,valid=false;
    if(tile){if(tile.data.byteLength>2*1024**2)throw Error('Offline sample exceeds its size bound');
      const bitmap=await createImageBitmap(new Blob([tile.data],{type:'image/png'}),{premultiplyAlpha:'none',colorSpaceConversion:'none'});
      try{if(bitmap.width!==256||bitmap.height!==256)throw Error('Offline value tile has invalid dimensions');
        const canvas=document.createElement('canvas');canvas.width=canvas.height=256;const ctx=canvas.getContext('2d',{willReadFrequently:true});
        if(!ctx)throw Error('Numeric layer sampling is unavailable');ctx.drawImage(bitmap,0,0);
        const bytes=ctx.getImageData(Math.floor(px)%256,Math.floor(py)%256,1,1).data;valid=bytes[3]!==0;
        if(valid&&layer.encoding){const packed=bytes[0]!*65536+bytes[1]!*256+bytes[2]!;value=layer.encoding==='TERRARIUM'?packed/256-32768:packed/1000;}
      }finally{bitmap.close();}}
    const cell=layer.cells.find(c=>(c.footprint.type==='Polygon'?[c.footprint.coordinates]:c.footprint.coordinates)
      .some(polygon=>inRing(coordinate,polygon[0]!)&&!polygon.slice(1).some(ring=>inRing(coordinate,ring))));
    const source=layer.sources.find(s=>s.sourceSha256===cell?.sourceSha256);
    samples.push({coordinate,value,status:valid?'COMPLETE':'UNAVAILABLE',...(source?{source,
      samplingResolutionMetres:Math.max(source.nativeResolutionMetres,Math.cos(coordinate[1]*Math.PI/180)*40075016.68557849/world)}:{}),
      units:layer.units??null,note:`Frozen map from ${frozen.catalog.generatedAt}. No live status is implied.`});
  }
  return MapLayerInspectionSchema.parse({layerId:id,revision:layer.revision,samples});
}
