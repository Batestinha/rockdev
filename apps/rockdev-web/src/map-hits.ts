import type {DiscoveryMapMarker} from '@topomare/rockdev-contracts';
import type {RockdevPlaceBrowseEntry,RockdevPlaceV4} from './current-places.js';
import {outdoorPoiCategory,outdoorPoiIcon,isViaFerrata} from '@topomare/rockdev-contracts';
import {candidateDisplay,candidateStageLabel,lifecyclePresentation} from './presentation-registry.js';
import type {WorkspaceAccessOverlay} from './workspace-approach-map.js';
import {type MapHit} from '@topomare/rockexplorer/map/map-hits';
import {fieldVerification} from '@topomare/rockexplorer';
export * from '@topomare/rockexplorer/map/map-hits';
export function placeVerification(place:RockdevPlaceV4|RockdevPlaceBrowseEntry|undefined){
  return place&&('record' in place?place.record.verification:'verification' in place?place.verification:undefined);
}
export function placeNameVerification(place:RockdevPlaceV4|RockdevPlaceBrowseEntry|undefined){
  return fieldVerification({verification:placeVerification(place)},'name');
}
export function placeMapHit(place:RockdevPlaceV4,activate?:()=>void,parentName?:string):MapHit|undefined {
  const geometry=place.kind==='BOULDER'?place.location:place.kind==='CLIMBING_FACILITY'?place.labelPoint:place.footprint??('location' in place?place.location:place.labelPoint);if(!geometry)return;
  const nameMark=placeNameVerification(place);
  return {key:'place:'+place.placeId,kind:'PLACE',id:place.placeId,name:place.name,objectType:place.kind==='BOULDER'?place.featureKind:place.kind,
    ...(place.kind!=='CLIMBING_FACILITY'?{stage:lifecyclePresentation[place.lifecycle].label}:{}),...(parentName?{context:parentName}:{}),geometry,
    ...(nameMark?{properties:{unverified:true,nameUnverifiedReason:nameMark.reason,nameUnverifiedNote:nameMark.note}}:{}),...(activate?{activate}:{})};
}
export function candidateMapHit(candidate:DiscoveryMapMarker,activate?:()=>void):MapHit {
  return {key:'candidate:'+candidate.candidateId,kind:'CANDIDATE',id:candidate.candidateId,name:candidateDisplay(candidate).label,
    objectType:candidate.candidateKind,stage:candidateStageLabel(candidate.status),context:'Discovery',geometry:candidate.location,
    ...(activate?{activate}:{})};
}
export function authorityRouteHit(properties:import('@topomare/rockdev-contracts').AuthorityRouteProperties,geometry:GeoJSON.Geometry):MapHit {
  return {key:'authority:'+properties.routeId,kind:'AUTHORITY_ROUTE',id:properties.routeId,name:properties.name,objectType:'Official route',
    context:properties.authority,geometry,properties:{authorityRoute:properties}};
}
export function accessMapHits(overlay:WorkspaceAccessOverlay):MapHit[]{
  return [...overlay.lines.flatMap(line=>line.choices.map(choice=>({key:`approach:${choice.approachId}:${choice.pathId}`,
    kind:'APPROACH' as const,id:choice.pathId,name:choice.name,objectType:'Approach path',
    geometry:{type:'LineString' as const,coordinates:line.coordinates},activate:()=>overlay.onPaths([choice])}))),
    ...overlay.parkings.map(parking=>({key:'parking:'+parking.parkingId,kind:'PARKING' as const,id:parking.parkingId,
      name:parking.name,objectType:'Parking',geometry:{type:'Point' as const,coordinates:parking.coordinate},activate:()=>overlay.onParking(parking.parkingId)}))];
}
export function scanMapHit(feature:GeoJSON.Feature):MapHit {
  const p=feature.properties??{},id=String(feature.id??p.id??'');
  return {key:'scan:'+id,kind:'SCAN_CELL',id,name:String(p.name??id),objectType:'Scan cell',stage:String(p.stage??''),geometry:feature.geometry,properties:p};
}
