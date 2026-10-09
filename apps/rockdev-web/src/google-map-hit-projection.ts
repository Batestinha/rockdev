import type {MapHitProjection} from './map-hit-spatial.js';
import type {GoogleMapElement} from './google-maps-loader.js';
/** Uses the public center/range/tilt/heading/FOV camera, not private SDK state.
 * Relief away from the native picked coordinate can affect nearby-hit accuracy;
 * native picked features are always included explicitly by the caller. */
export function googleMapHitProjection(map:GoogleMapElement,height:number):MapHitProjection {
  const radians=Math.PI/180,heading=map.heading*radians,tilt=Math.min(85,Math.max(0,map.tilt))*radians;
  const longitudeScale=111320*Math.cos(map.center.lat*radians),focal=Math.max(1,height)/(2*Math.tan((map.fov||35)*radians/2));
  return coordinate=>{
    if(coordinate.length<2)return;
    const east=(coordinate[0]!-map.center.lng)*longitudeScale,north=(coordinate[1]!-map.center.lat)*111320;
    const right=east*Math.cos(heading)-north*Math.sin(heading),forward=east*Math.sin(heading)+north*Math.cos(heading);
    const depth=map.range+forward*Math.sin(tilt);if(depth<=0)return;
    return [right*focal/depth,-forward*Math.cos(tilt)*focal/depth];
  };
}
