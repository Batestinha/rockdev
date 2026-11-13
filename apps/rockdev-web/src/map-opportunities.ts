import type {DiscoveryMapMarker} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV4} from './current-places.js';
import type {DiscoveryCandidateChoice} from './DiscoveryCandidateChoices.js';
import {detectorCandidatesGeoJson,isCurrentDetectorCandidate} from './detector-map-policy.js';
import {candidateMapHit,markerHit,placeMapHit} from './map-hits.js';
import {mapMarkerImageId,placeMarkerKey} from './presentation-registry.js';

export type MapOpportunity=({kind:'PLACE';place:Exclude<RockdevPlaceV4,{kind:'BOULDER'}>}|
  {kind:'CANDIDATE';candidate:DiscoveryMapMarker})&{key:string;coordinate:[number,number]};

/** The two discovery families a map groups (user, 2026-11-13): search areas group only with search areas, boulder and
 * cliff searches alike, and opportunities only with opportunities. Each family keeps its own cluster index. */
export type DiscoveryFamily='SEARCH_AREA'|'OPPORTUNITY';

/** Search areas someone chose, with a map position. Prefixed keys keep them apart from candidates sharing a UUID. */
export function mapSearchAreas(places:readonly RockdevPlaceV4[]):MapOpportunity[]{
  return places.flatMap((place):MapOpportunity[]=>place.kind==='SEARCH_AREA'&&place.labelPoint?[
    {kind:'PLACE',place,key:'place:'+place.placeId,coordinate:place.labelPoint.coordinates}]:[]);
}
/** Current machine and map-source suggestions, when they are shown. */
export function mapCandidateOpportunities(candidates:readonly DiscoveryMapMarker[],candidatesVisible=true):MapOpportunity[]{
  return candidatesVisible?candidates.filter(isCurrentDetectorCandidate).map((candidate):MapOpportunity=>({kind:'CANDIDATE',candidate,
    key:'candidate:'+candidate.candidateId,coordinate:candidate.location.coordinates})):[];
}
/** Both discovery families, for lists and panels. Maps cluster each family on its own. */
export function mapOpportunities(places:readonly RockdevPlaceV4[],candidates:readonly DiscoveryMapMarker[],candidatesVisible=true):MapOpportunity[]{
  return [...mapSearchAreas(places),...mapCandidateOpportunities(candidates,candidatesVisible)];
}
export function opportunitySelected(item:MapOpportunity,placeId:string|undefined,candidateId:string|undefined):boolean{
  return item.kind==='PLACE'?item.place.placeId===placeId:item.candidate.candidateId===candidateId;
}
export function opportunityHit(item:MapOpportunity){
  return markerHit(item.kind==='PLACE'?placeMapHit(item.place)!:candidateMapHit(item.candidate));
}
export function opportunityChoice(items:readonly MapOpportunity[],coordinate:[number,number],zoom?:number):DiscoveryCandidateChoice{
  const placeIds=items.flatMap(item=>item.kind==='PLACE'?[item.place.placeId]:[]);
  return {ids:items.flatMap(item=>item.kind==='CANDIDATE'?[item.candidate.candidateId]:[]),
    ...(placeIds.length?{placeIds}:{}),coordinate,...(zoom!==undefined?{zoom}:{})};
}
/** The search-area cluster source: one point per located search area. */
export function searchAreaGeoJson(places:readonly RockdevPlaceV4[],selectedPlaceId?:string):GeoJSON.FeatureCollection<GeoJSON.Point>{
  return {type:'FeatureCollection',features:places.flatMap((place):GeoJSON.Feature<GeoJSON.Point>[]=>place.kind==='SEARCH_AREA'&&place.labelPoint?[{
    type:'Feature',id:'place:'+place.placeId,geometry:place.labelPoint,properties:{
      opportunityKey:'place:'+place.placeId,id:place.placeId,placeId:place.placeId,name:place.name,
      iconId:mapMarkerImageId(placeMarkerKey(place),place.lifecycle),selected:place.placeId===selectedPlaceId,
    }}]:[])};
}
/** The opportunity cluster source: current candidates only, empty while they are hidden. */
export function candidateOpportunityGeoJson(candidates:readonly DiscoveryMapMarker[],selectedCandidateId?:string,
  candidatesVisible=true):GeoJSON.FeatureCollection<GeoJSON.Point>{
  return {type:'FeatureCollection',features:detectorCandidatesGeoJson([...candidates],selectedCandidateId,candidatesVisible).features.map(feature=>({
    ...feature,id:'candidate:'+feature.id,properties:{...feature.properties,opportunityKey:'candidate:'+feature.id},
  }))};
}
