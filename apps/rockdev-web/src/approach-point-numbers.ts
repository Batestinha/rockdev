import {approachMetres,type ApproachCoordinate} from '@topomare/rockdev-contracts';
import type {ApproachDrawing} from './approach-drawing.js';
/** Number user waypoints, not the intermediate vertices returned by routing.
 * A shared endpoint keeps its number across consecutive sections. */
export function approachPointNumbers(drawing:ApproachDrawing){
  let count=0,last:ApproachCoordinate|undefined;
  // Routing joins can differ by centimetres (or floating-point roundoff).
  // They are one handle, not several numbers stacked on the same pixel.
  const number=(point:ApproachCoordinate)=>{if(!last||approachMetres(last,point)>.25){count++;last=point;}return count;};
  const sections=drawing.sections.map(section=>{
    const attachment=section.mode==='FREE'&&section.path?.sources.some(s=>s.sourceId==='path-snap-attachment');
    return (section.mode==='FOLLOW'?section.anchors:section.coordinates).map((point,index)=>{
      // The snapped end is derived geometry, not another user waypoint.
      if(attachment&&index>0){last=point;return count;}
      return number(point);
    });
  });
  const active=drawing.anchors.map(number);return {sections,active,count};
}
