import type {GoogleMaps3DLibrary} from './google-maps-loader.js';
import {artworkRevision} from './place-artwork.js';
import {markerImage} from './presentation-registry.js';

export const GOOGLE_PARKING_MARKER_SIZE=36;
const icons=new WeakMap<Window,{revision:string;url:string}>();
/** The shared parking pin as a data URL owned by the Google frame, rebuilt once the SVG artwork is decoded. */
function parkingIconUrl(frame:Window&typeof globalThis):string {
  const revision=artworkRevision(),cached=icons.get(frame);
  if(cached&&cached.revision===revision)return cached.url;
  const pixels=markerImage('PARKING','POTENTIAL_UNVISITED'),canvas=frame.document.createElement('canvas');
  canvas.width=pixels.width;canvas.height=pixels.height;
  // Keep every DOM value owned by the isolated Google frame. Firefox enforces Web IDL realms even when cross-frame values serialize alike.
  canvas.getContext('2d')!.putImageData(new frame.ImageData(new Uint8ClampedArray(pixels.data),pixels.width,pixels.height),0,0);
  const url=canvas.toDataURL();icons.set(frame,{revision,url});return url;
}
export function createGoogleParkingMarker(sdk:GoogleMaps3DLibrary,parking:{name:string;coordinate:readonly[number,number]},frame:Window=window){
  const marker=new sdk.Marker3DInteractiveElement({altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,
    label:parking.name,collisionBehavior:'REQUIRED_AND_HIDES_OPTIONAL',sizePreserved:true,drawsWhenOccluded:true});
  marker.position={lng:parking.coordinate[0],lat:parking.coordinate[1]};marker.title=parking.name;marker.zIndex=340;
  marker.setAttribute('aria-label',`Parking: ${parking.name}`);
  // Marker3DElement ignores arbitrary HTML children. The optimized renderer draws an image inside a
  // frame-owned template, the same path the place markers use, so the parking pin is the legend's artwork.
  const image=frame.document.createElement('img');image.src=parkingIconUrl(frame as Window&typeof globalThis);image.alt='';
  image.width=GOOGLE_PARKING_MARKER_SIZE;image.height=GOOGLE_PARKING_MARKER_SIZE;
  const template=frame.document.createElement('template');template.content.append(image);marker.append(template);
  return marker;
}
