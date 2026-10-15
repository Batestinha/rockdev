import type {GoogleMaps3DLibrary} from './google-maps-loader.js';
import {createGoogleCoveragePolygon,googleCoverageFillColor} from './google-coverage-polygons.js';
import type {ThematicFeature} from './thematic-features.js';
/** Retain unchanged native geometry and attach replacements before retiring the
 * previous viewport. React effect cleanup must not blank every dataset. */
export class GoogleThematicScene {
  private host:Pick<HTMLElement,'append'>|undefined;
  private readonly records=new Map<string,{signature:string;elements:HTMLElement[]}>();
  private inspect:(point:[number,number])=>void=()=>{};
  sync(sdk:GoogleMaps3DLibrary,host:Pick<HTMLElement,'append'>,features:readonly ThematicFeature[],inspect:(point:[number,number])=>void){
    if(this.host!==host){this.clear();this.host=host;}this.inspect=inspect;
    const keep=new Set(features.map(feature=>feature.key)),prepared=new Map<string,{signature:string;elements:HTMLElement[]}>();
    try{
      for(const feature of features){
        const signature=JSON.stringify([feature.geometry,feature.outline,feature.color,feature.opacity,feature.highlight,feature.label,feature.name]);
        if(this.records.get(feature.key)?.signature===signature)continue;
        prepared.set(feature.key,{signature,elements:googleThematicFeatures(sdk,[feature],point=>this.inspect(point))});
      }
      for(const record of prepared.values())host.append(...record.elements);
    }catch(error){for(const record of prepared.values())for(const element of record.elements)element.remove();throw error;}
    for(const [key,record] of this.records)if(!keep.has(key)||prepared.has(key)){
      for(const element of record.elements)element.remove();this.records.delete(key);
    }
    for(const [key,record] of prepared)this.records.set(key,record);
  }
  clear(){for(const record of this.records.values())for(const element of record.elements)element.remove();this.records.clear();this.host=undefined;}
}
export function googleThematicFeatures(sdk:GoogleMaps3DLibrary,features:readonly ThematicFeature[],inspect:(point:[number,number])=>void){
  const elements:HTMLElement[]=[];
  try{for(const f of features){
    if(f.geometry.type==='Point'){
      const coordinate=f.geometry.coordinates as [number,number],marker=new sdk.Marker3DInteractiveElement({position:{lng:coordinate[0],lat:coordinate[1]},
        altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,label:f.name,drawsWhenOccluded:true});
      marker.append(new sdk.PinElement({background:f.color,borderColor:'#ffffff',glyphColor:'#ffffff',scale:.65}));
      marker.addEventListener('gmp-click',event=>{event.stopPropagation();inspect(coordinate);});elements.push(marker);
    }else if(f.geometry.type==='LineString'||f.geometry.type==='MultiLineString'){
      for(const line of f.geometry.type==='LineString'?[f.geometry.coordinates]:f.geometry.coordinates)elements.push(new (sdk.Polyline3DElement??sdk.Polyline3DInteractiveElement)({path:line.map(p=>({lng:p[0],lat:p[1]})),altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,drawsOccludedSegments:true,strokeColor:f.color,strokeWidth:f.highlight?3:1.5}));
    }else{
      for(const rings of f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates){
        const polygon=createGoogleCoveragePolygon(sdk,rings,{fillColor:googleCoverageFillColor(f.color,f.opacity),strokeColor:f.color,
          strokeWidth:f.outline!==undefined?0:f.highlight?3:1.5,zIndex:f.highlight?998:-30,interactive:false});elements.push(polygon.element);
      }
      for(const line of f.outline??[])elements.push(new (sdk.Polyline3DElement??sdk.Polyline3DInteractiveElement)({
        path:line.map(p=>({lng:p[0],lat:p[1]})),altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,drawsOccludedSegments:true,
        strokeColor:f.color,strokeWidth:f.highlight?3:1.5,zIndex:f.highlight?998:-30}));
    }
  }}catch(error){for(const element of elements)element.remove();throw error;}
  return elements;
}
