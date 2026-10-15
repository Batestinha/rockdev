/** Relative-ground flights may adjust the SDK's latitude/longitude while
 * resolving altitude. Preserve that resolved altitude, but restore the exact
 * requested geographic target and distance once the flight is steady. A
 * relative flight near a cliff can otherwise collapse the distance to zero,
 * leaving the next native touch gesture to teleport out of the surface.
 * Native gestures
 * cancel this anchor in the owner before they change the camera. */
export function preserveGoogleGroundTarget(map:{center:{lat:number;lng:number;altitude?:number};range?:number},center:readonly [number,number],range?:number){
  const current=map.center;
  if(![current.lat,current.lng,...center].every(Number.isFinite))return false;
  const moved=Math.max(Math.abs(current.lng-center[0]),Math.abs(current.lat-center[1]))>=1e-10;
  const resized=range!==undefined&&Number.isFinite(range)&&range>0&&
    (map.range===undefined||!Number.isFinite(map.range)||Math.abs(map.range-range)>Math.max(.001,range*1e-6));
  if(!moved&&!resized)return false;
  // The SDK may expose altitude as a prototype getter, not an enumerable
  // literal property. Read it explicitly instead of spreading the object.
  const altitude=current.altitude;
  if(moved)map.center={lng:center[0],lat:center[1],...(altitude!==undefined&&Number.isFinite(altitude)?{altitude}:{})};
  if(resized)map.range=range;
  return true;
}
