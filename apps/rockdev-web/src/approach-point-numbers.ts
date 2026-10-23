import type {ApproachCoordinate} from '@topomare/rockdev-contracts';
import type {ApproachDrawing} from './approach-drawing.js';
/** Number user waypoints, not the intermediate vertices returned by routing.
 * A shared endpoint keeps its number across consecutive sections. */
export function approachPointNumbers(drawing:ApproachDrawing){
  let count=0,last:ApproachCoordinate|undefined;
  const number=(point:ApproachCoordinate)=>{if(!last||last[0]!==point[0]||last[1]!==point[1])count++;last=point;return count;};
  const sections=drawing.sections.map(section=>(section.mode==='FOLLOW'?section.anchors:section.coordinates).map(number));
  const active=drawing.anchors.map(number);return {sections,active,count};
}
