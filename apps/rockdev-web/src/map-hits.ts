import type {DiscoveryMapMarker} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV4} from './current-places.js';
import {outdoorPoiCategory,outdoorPoiIcon,isViaFerrata} from '@topomare/rockdev-contracts';
import {candidateDisplay,candidateStatusPresentation,lifecyclePresentation} from './presentation-registry.js';
import type {WorkspaceAccessOverlay} from './workspace-approach-map.js';
import {type MapHit} from '@topomare/rockexplorer/map/map-hits';
export * from '@topomare/rockexplorer/map/map-hits';
export function placeMapHit(place:RockdevPlaceV4,activate?:()=>void,parentName?:string):MapHit|undefined {
  const geometry=place.kind==='BOULDER'?place.location:place.kind==='CLIMBING_FACILITY'?place.labelPoint:place.footprint;if(!geometry)return;
  return {key:'place:'+place.placeId,kind:'PLACE',id:place.placeId,name:place.name,objectType:place.kind==='BOULDER'?place.featureKind:place.kind,
    ...(place.kind!=='CLIMBING_FACILITY'?{stage:lifecyclePresentation[place.lifecycle].label}:{}),...(parentName?{context:parentName}:{}),geometry,...(activate?{activate}:{})};
}
export function candidateMapHit(candidate:DiscoveryMapMarker,activate?:()=>void):MapHit {
  return {key:'candidate:'+candidate.candidateId,kind:'CANDIDATE',id:candidate.candidateId,name:candidateDisplay(candidate).label,
    objectType:candidate.candidateKind,stage:candidateStatusPresentation[candidate.status].label,context:'Discovery',geometry:candidate.location,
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
