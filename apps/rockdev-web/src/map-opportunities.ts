import type {DiscoveryMapMarker} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV4} from './current-places.js';
import type {DiscoveryCandidateChoice} from './DiscoveryCandidateChoices.js';
import {detectorCandidatesGeoJson,isCurrentDetectorCandidate} from './detector-map-policy.js';
import {candidateMapHit,markerHit,placeMapHit} from './map-hits.js';
import {mapMarkerImageId,placeMarkerKey} from './presentation-registry.js';

export type MapOpportunity=({kind:'PLACE';place:Exclude<RockdevPlaceV4,{kind:'BOULDER'}>}|
  {kind:'CANDIDATE';candidate:DiscoveryMapMarker})&{key:string;coordinate:[number,number]};

/** Search areas and machine suggestions share one spatial index. Development
 * places keep the named hierarchy. Prefix identities so different record types
 * cannot overwrite each other, even if their UUIDs happen to match. */
export function mapOpportunities(places:readonly RockdevPlaceV4[],candidates:readonly DiscoveryMapMarker[],candidatesVisible=true):MapOpportunity[]{
  return [...places.flatMap((place):MapOpportunity[]=>place.kind==='SEARCH_AREA'&&place.labelPoint?[
    {kind:'PLACE',place,key:'place:'+place.placeId,coordinate:place.labelPoint.coordinates}]:[]),
    ...(candidatesVisible?candidates.filter(isCurrentDetectorCandidate).map((candidate):MapOpportunity=>({kind:'CANDIDATE',candidate,
      key:'candidate:'+candidate.candidateId,coordinate:candidate.location.coordinates})):[])];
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
export function opportunityGeoJson(places:readonly RockdevPlaceV4[],candidates:readonly DiscoveryMapMarker[],
  selectedPlaceId?:string,selectedCandidateId?:string,candidatesVisible=true):GeoJSON.FeatureCollection<GeoJSON.Point>{
  const saved=places.flatMap((place):GeoJSON.Feature<GeoJSON.Point>[]=>place.kind==='SEARCH_AREA'&&place.labelPoint?[{
    type:'Feature',id:'place:'+place.placeId,geometry:place.labelPoint,properties:{
      opportunityKey:'place:'+place.placeId,id:place.placeId,placeId:place.placeId,name:place.name,
      iconId:mapMarkerImageId(placeMarkerKey(place),place.lifecycle),selected:place.placeId===selectedPlaceId,
    }}]:[]);
  const machine=detectorCandidatesGeoJson([...candidates],selectedCandidateId,candidatesVisible).features.map(feature=>({
    ...feature,id:'candidate:'+feature.id,properties:{...feature.properties,opportunityKey:'candidate:'+feature.id},
  }));
  return {type:'FeatureCollection',features:[...saved,...machine]};
}
