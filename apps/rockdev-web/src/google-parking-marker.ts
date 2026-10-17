import type {GoogleMaps3DLibrary} from './google-maps-loader.js';

export function createGoogleParkingMarker(sdk:GoogleMaps3DLibrary,parking:{name:string;coordinate:readonly[number,number]}){
  const marker=new sdk.Marker3DInteractiveElement({altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,
    label:parking.name,collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',sizePreserved:true,drawsWhenOccluded:true});
  marker.position={lng:parking.coordinate[0],lat:parking.coordinate[1]};marker.title=parking.name;marker.zIndex=340;
  marker.setAttribute('aria-label',`Parking: ${parking.name}`);
  // Marker3DElement ignores arbitrary HTML children. Use its supported glyph
  // representation: https://developers.google.com/maps/documentation/javascript/reference/3d-map-draw
  marker.append(new sdk.PinElement({background:'#1f2937',borderColor:'#ffffff',glyphColor:'#ffffff',glyphText:'P',scale:1}));
  return marker;
}
