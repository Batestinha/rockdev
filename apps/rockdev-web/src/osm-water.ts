// The same streams and rivers the 2D map draws, for the 3D maps.
import {OUTDOOR_WATER} from '@topomare/rockexplorer/map/vocabulary';
export const OSM_WATER_COLOR=OUTDOOR_WATER.color;
const LARGE_WATERWAYS=new Set(['river','canal']);
export function osmWaterStyle(properties:Record<string,unknown>){
  const seasonal=properties.intermittent==='yes'||(properties.seasonal!==undefined&&properties.seasonal!=='no');
  const kind=String(properties.waterway??properties.kind_detail??properties.kind??'');
  return {color:OSM_WATER_COLOR,width:LARGE_WATERWAYS.has(kind)?3:1.6,seasonal};
}
/** Streams are dense and have their own allowance, so they never push roads or trails off the map. */
export const OSM_WATER_FEATURE_LIMIT=800;
export const OSM_WATER_COORDINATE_LIMIT=40000;
