import type {MapLayerDescriptor,MapLayerInspection} from '@topomare/rockdev-contracts';
import {inspectMapLayer} from './useMapLayers.js';
import {inspectFrozenLayer} from './offline-map-layers.js';
import type {TerrainPointSample,TerrainProfileSample} from './terrain-sampler.js';

/** Measurements always use the retained numeric product, independent of display colour. */
export class PublishedTerrainSampler {
  constructor(private readonly layer:MapLayerDescriptor|undefined,private readonly online:boolean){}
  private async read(coordinates:[number,number][]):Promise<MapLayerInspection['samples']>{
    if(!this.layer||this.layer.availability!=='READY')return coordinates.map(coordinate=>({coordinate,status:'UNAVAILABLE',value:null}));
    const sourceSha=new URL(this.layer.tiles,window.location.origin).searchParams.get('sourceSha256')??undefined;
    try{return (this.online?await inspectMapLayer(this.layer.id,this.layer.revision,coordinates,sourceSha):await inspectFrozenLayer(this.layer.id,coordinates)).samples;}
    catch{return coordinates.map(coordinate=>({coordinate,status:'UNAVAILABLE',value:null}));}
  }
  async point(coordinate:[number,number]):Promise<TerrainPointSample>{
    const sample=(await this.read([coordinate]))[0]!;
    return {coordinate,status:sample.status,...(sample.value===null?{}:{elevationMetres:sample.value}),
      ...(sample.source?{sourceId:sample.source.sourceId,sourceTitle:`${sample.source.sourceVersion} · ${sample.source.acquiredAt??'date unavailable'} · ${sample.source.sourceSha256.slice(0,12)}`,
        nativeResolutionMetres:sample.source.nativeResolutionMetres,verticalDatum:sample.source.verticalDatum??'datum unavailable'}:{}),
      ...(sample.samplingResolutionMetres?{samplingResolutionMetres:sample.samplingResolutionMetres}:{}),surfaceModel:false};
  }
  async profile(from:[number,number],to:[number,number]):Promise<TerrainProfileSample>{
    const coordinates=Array.from({length:64},(_,i):[number,number]=>[from[0]+(to[0]-from[0])*i/63,from[1]+(to[1]-from[1])*i/63]);
    const samples=await this.read(coordinates),complete=samples.filter(s=>s.status==='COMPLETE').length;
    const radians=Math.PI/180,a=Math.sin((to[1]-from[1])*radians/2)**2+Math.cos(from[1]*radians)*Math.cos(to[1]*radians)*Math.sin((to[0]-from[0])*radians/2)**2;
    const distance=2*6371008.8*Math.atan2(Math.sqrt(a),Math.sqrt(1-a));
    return {status:complete===samples.length?'COMPLETE':complete?'PARTIAL':'UNAVAILABLE',sourceTitle:'Retained discovery elevation',
      samples:samples.map((s,i)=>({distanceMetres:distance*i/63,...(s.value===null?{}:{elevationMetres:s.value}),
        ...(s.source?{sourceId:s.source.sourceId,sourceVersion:s.source.sourceVersion,sourceSha256:s.source.sourceSha256,
          acquiredAt:s.source.acquiredAt,nativeResolutionMetres:s.source.nativeResolutionMetres,verticalDatum:s.source.verticalDatum}:{}),
        ...(s.samplingResolutionMetres?{samplingResolutionMetres:s.samplingResolutionMetres}:{})}))};
  }
}
