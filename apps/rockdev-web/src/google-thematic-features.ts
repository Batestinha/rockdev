import {lineDashFragments} from '@topomare/rockexplorer/map/line-dashes';
import {OUTDOOR_OFFICIAL_ROUTE,OUTDOOR_AUTHORED_DASH,OUTDOOR_LINE_HALO} from '@topomare/rockexplorer/map/vocabulary';
import type {GoogleMaps3DLibrary} from './google-maps-loader.js';
import {createGoogleCoveragePolygon,googleCoverageFillColor} from './google-coverage-polygons.js';
import type {ThematicFeature} from './thematic-features.js';
import {rockPatternMeanColor} from './rock-type-pattern.js';
const routeFragmentBudget=(features:readonly ThematicFeature[])=>Math.max(3,Math.min(48,Math.floor(6000/Math.max(1,
  features.reduce((count,f)=>count+(!(f.authorityRoute||f.authoredTrail)?0:f.geometry.type==='LineString'?1:f.geometry.type==='MultiLineString'?f.geometry.coordinates.length:0),0)))));
/** Retain unchanged native geometry and attach replacements before retiring the
 * previous viewport. React effect cleanup must not blank every dataset. */
export class GoogleThematicScene {
  private host:Pick<HTMLElement,'append'>|undefined;
  private readonly records=new Map<string,{signature:string;elements:HTMLElement[]}>();
  private inspect:(point:[number,number])=>void=()=>{};
  private route:((event:Event,feature:ThematicFeature)=>void)|undefined;
  sync(sdk:GoogleMaps3DLibrary,host:Pick<HTMLElement,'append'>,features:readonly ThematicFeature[],inspect:(point:[number,number])=>void,route?:(event:Event,feature:ThematicFeature)=>void,dashUnitMetres=3){
    this.route=route;
    if(this.host!==host){this.clear();this.host=host;}this.inspect=inspect;
    const keep=new Set(features.map(feature=>feature.key)),prepared=new Map<string,{signature:string;elements:HTMLElement[]}>();
    const fragmentBudget=routeFragmentBudget(features);
    try{
      for(const feature of features){
        const signature=JSON.stringify([feature.geometry,feature.outline,feature.color,feature.opacity,feature.highlight,feature.label,feature.name,feature.stack,feature.lineWidth,feature.authorityRoute,feature.authoredTrail,feature.mixed,feature.rockTypeIds,feature.authorityRoute||feature.authoredTrail?[fragmentBudget,dashUnitMetres]:null]);
        if(this.records.get(feature.key)?.signature===signature)continue;
        prepared.set(feature.key,{signature,elements:googleThematicFeatures(sdk,[feature],point=>this.inspect(point),(event,f)=>this.route?.(event,f),fragmentBudget,dashUnitMetres)});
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
export function googleThematicFeatures(sdk:GoogleMaps3DLibrary,features:readonly ThematicFeature[],inspect:(point:[number,number])=>void,route?:(event:Event,feature:ThematicFeature)=>void,fragmentBudget=routeFragmentBudget(features),dashUnitMetres=3){
  const elements:HTMLElement[]=[];
  try{for(const f of features){
    if(f.geometry.type==='Point'){
      const coordinate=f.geometry.coordinates as [number,number],marker=new sdk.Marker3DInteractiveElement({position:{lng:coordinate[0],lat:coordinate[1]},
        altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,label:f.name,drawsWhenOccluded:true});
      marker.append(new sdk.PinElement({background:f.color,borderColor:'#ffffff',glyphColor:'#ffffff',scale:.65}));
      marker.addEventListener('gmp-click',event=>{event.stopPropagation();inspect(coordinate);});elements.push(marker);
    }else if(f.geometry.type==='LineString'||f.geometry.type==='MultiLineString'){
      const lines=f.geometry.type==='LineString'?[f.geometry.coordinates]:f.geometry.coordinates;
      const dash=f.authorityRoute?OUTDOOR_OFFICIAL_ROUTE.dash:f.authoredTrail?OUTDOOR_AUTHORED_DASH:[1,0];
      for(const line of lines.flatMap(line=>lineDashFragments(line,dash,dashUnitMetres,fragmentBudget))){const element=new ((f.authorityRoute||f.authoredTrail)?sdk.Polyline3DInteractiveElement:sdk.Polyline3DElement??sdk.Polyline3DInteractiveElement)({
        path:line.map(p=>({lng:p[0],lat:p[1]})),altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,drawsOccludedSegments:true,
        strokeColor:f.color,strokeWidth:f.authorityRoute?OUTDOOR_OFFICIAL_ROUTE.width:f.lineWidth??(f.highlight?3:1.5),zIndex:f.highlight?998:f.authorityRoute?100:f.authoredTrail?110:(f.stack??0),
        ...((f.authorityRoute||f.authoredTrail)?{outerColor:OUTDOOR_LINE_HALO,outerWidth:.4}:{})});
        if(f.authorityRoute||f.authoredTrail)element.addEventListener('gmp-click',event=>{event.stopPropagation();route?.(event,f);});elements.push(element);}
      if((f.authorityRoute||f.authoredTrail)&&f.label&&lines[0]?.length){const p=lines[0][Math.floor(lines[0].length/2)]!;
        const label=new sdk.Marker3DInteractiveElement({position:{lng:p[0],lat:p[1]},altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,label:f.label,drawsWhenOccluded:true});
        label.addEventListener('gmp-click',event=>{event.stopPropagation();route?.(event,f);});elements.push(label);}

    }else{
      for(const rings of f.geometry.type==='Polygon'?[f.geometry.coordinates]:f.geometry.coordinates){
        const polygon=createGoogleCoveragePolygon(sdk,rings,{fillColor:googleCoverageFillColor(f.mixed&&f.rockTypeIds?.length?rockPatternMeanColor(f.rockTypeIds):f.color,f.opacity),strokeColor:f.color,
          strokeWidth:f.outline!==undefined?0:f.highlight?3:1.5,zIndex:f.highlight?998:(f.stack??0),interactive:false});elements.push(polygon.element);
      }
      for(const line of f.outline??[])elements.push(new (sdk.Polyline3DElement??sdk.Polyline3DInteractiveElement)({
        path:line.map(p=>({lng:p[0],lat:p[1]})),altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,drawsOccludedSegments:true,
        strokeColor:f.color,strokeWidth:f.highlight?3:1.5,zIndex:f.highlight?998:(f.stack??0)}));
    }
  }}catch(error){for(const element of elements)element.remove();throw error;}
  return elements;
}
