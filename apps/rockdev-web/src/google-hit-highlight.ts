import type {GoogleMaps3DLibrary} from './google-maps-loader.js';
import type {MapHit} from './map-hits.js';
import {createGoogleCoveragePolygon,googleCoverageFillColor} from './google-coverage-polygons.js';
import {mapHitHighlightColor} from './container-footprint-style.js';
import type {ContainerBoundaryColors} from '@topomare/rockdev-contracts';
export function googleHitHighlight(sdk:GoogleMaps3DLibrary,hit:MapHit,colors?:ContainerBoundaryColors):HTMLElement[]{
  const elements:HTMLElement[]=[];
  const draw=(geometry:GeoJSON.Geometry):void=>{
    if(geometry.type==='Point'){
      const marker=new sdk.Marker3DInteractiveElement({position:{lng:geometry.coordinates[0],lat:geometry.coordinates[1]},
        altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',drawsWhenOccluded:true,zIndex:999});
      marker.append(new sdk.PinElement({background:'#facc15',borderColor:'#854d0e',glyphText:'◎'}));elements.push(marker);
    }else if(geometry.type==='LineString'){
      const Constructor=sdk.Polyline3DElement??sdk.Polyline3DInteractiveElement;
      elements.push(new Constructor({path:geometry.coordinates.map(([lng,lat])=>({lng,lat})),altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,
        strokeColor:'#facc15',strokeWidth:7,drawsOccludedSegments:true,zIndex:999}));
    }else if(geometry.type==='Polygon')elements.push(createGoogleCoveragePolygon(sdk,geometry.coordinates,{strokeColor:mapHitHighlightColor(hit,colors),strokeWidth:5,
      fillColor:googleCoverageFillColor(mapHitHighlightColor(hit,colors),.12),zIndex:999,...(sdk.Polygon3DElement?{interactive:false}:{})}).element);
    else if(geometry.type==='MultiPoint')geometry.coordinates.forEach(coordinates=>draw({type:'Point',coordinates}));
    else if(geometry.type==='MultiLineString')geometry.coordinates.forEach(coordinates=>draw({type:'LineString',coordinates}));
    else if(geometry.type==='MultiPolygon')geometry.coordinates.forEach(coordinates=>draw({type:'Polygon',coordinates}));
    else geometry.geometries.forEach(draw);
  };draw(hit.geometry);return elements;
}
