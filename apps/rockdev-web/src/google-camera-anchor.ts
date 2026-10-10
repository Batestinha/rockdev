/** Relative-ground flights may adjust the SDK's latitude/longitude while
 * resolving altitude. Preserve that resolved altitude, but restore the exact
 * requested geographic target once the flight is steady. Native gestures
 * cancel this anchor in the owner before they change the camera. */
export function preserveGoogleGroundTarget(map:{center:{lat:number;lng:number;altitude?:number}},center:readonly [number,number]){
  const current=map.center;
  if(![current.lat,current.lng,...center].every(Number.isFinite)||
    Math.max(Math.abs(current.lng-center[0]),Math.abs(current.lat-center[1]))<1e-10)return false;
  // The SDK may expose altitude as a prototype getter, not an enumerable
  // literal property. Read it explicitly instead of spreading the object.
  const altitude=current.altitude;
  map.center={lng:center[0],lat:center[1],...(altitude!==undefined&&Number.isFinite(altitude)?{altitude}:{})};return true;
}
