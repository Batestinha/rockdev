import type {GoogleMaps3DLibrary} from './google-maps-loader.js';
import {createGoogleCoveragePolygon,googleCoverageFillColor} from './google-coverage-polygons.js';
import type {ThematicFeature} from './thematic-features.js';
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
