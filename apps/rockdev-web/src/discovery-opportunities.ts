import type {DiscoveryMapMarker,OpportunitySource} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV4} from './current-places.js';
import {mapOpportunities,type MapOpportunity} from './map-opportunities.js';
import {placeProspect} from './place-artwork.js';

export const builtInSourceLabels:Record<string,string>={LIDAR_SCANNER:'LiDAR',ESPELEO_PT:'espeleoPT',OSM_FEATURES:'OpenStreetMap',MANUAL:'Marked by people'};
export function candidateSourceKeys(candidate:DiscoveryMapMarker):string[]{
  return candidate.sourceSummaries?.map(s=>s.key)??[candidate.pipeline??'LIDAR_SCANNER'];
}
export function placeSourceKeys(place:RockdevPlaceV4,sources:Readonly<Record<string,OpportunitySource[]>>):string[]{
  if(place.kind!=='SEARCH_AREA')return [];
  return placeProspect(place)?.origin==='CANDIDATE'?(sources[place.placeId]?.map(s=>s.key)??[]):['MANUAL'];
}
export const matchesOpportunitySource=(keys:readonly string[],selected:readonly string[])=>!selected.length||keys.some(key=>selected.includes(key));
/** Distance only orders the loaded viewport; it is never presented as a national nearest search. */
export function orderedOpportunities(places:readonly RockdevPlaceV4[],candidates:readonly DiscoveryMapMarker[],center:[number,number]):MapOpportunity[]{
  const cos=Math.cos(center[1]*Math.PI/180),distance=(item:MapOpportunity)=>((item.coordinate[0]-center[0])*cos)**2+(item.coordinate[1]-center[1])**2;
  return mapOpportunities(places,candidates).sort((a,b)=>distance(a)-distance(b)||a.key.localeCompare(b.key));
}
