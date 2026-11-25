import {characteristicFiltersRequireRemoteSubjects,matchesCharacteristicPath,type CharacteristicFilterQueryV2,type MapHierarchyExpansion} from '@topomare/rockdev-contracts';
import {type RockdevPlaceV4,type RockdevPlaceV5} from './current-places.js';
import type {ContainerPlace} from './place-map-hierarchy.js';
import {liveMapPlace,mapControlsShow,withShownContainers,type MapVectorKind,type MapVectorStage} from './map-vector-filter.js';
import {placePendingReview} from './pending-review.js';

import {hierarchyContext as sharedHierarchyContext,containerFootprintGeoJson} from '@topomare/rockexplorer/map/container-footprints';
export {containerFootprintGeoJson};
export type MapContainerFootprint={place:ContainerPlace;active:boolean;interactive:boolean;faded?:boolean};
export function hierarchyContext(places:readonly RockdevPlaceV4[],selectedId:string|undefined,eligibleIds:ReadonlySet<string>,zoom=0,viewport?:import('@topomare/rockexplorer/map/hierarchy').MapNodeViewportBoundsV1){
  return sharedHierarchyContext(places,selectedId,eligibleIds,zoom,viewport) as {expansion:MapHierarchyExpansion|undefined;footprints:MapContainerFootprint[];accessSectorIds:string[];parkingPlaceIds:string[]};
}

/** Apply exactly the same filters to loaded context and the ordinary feed.
 * Remote characteristic subjects must have an authoritative matching feed row. */
export function filterHierarchyPlaces<T extends RockdevPlaceV4>(places:readonly T[],options:{
  kinds:readonly MapVectorKind[];stages:readonly MapVectorStage[];
  kind?:string;stage?:string;characteristics:CharacteristicFilterQueryV2;remoteMatchedIds:ReadonlySet<string>;
  expansion?:MapHierarchyExpansion;bustedSearchAreas?:boolean;pendingOnly?:boolean;
}):T[]{
  const byId=new Map(places.map(place=>[place.placeId,place])),open=options.expansion&&new Set(options.expansion.openContainerIds);
  const shows=mapControlsShow(options.kinds,options.stages,{bustedSearchAreas:options.bustedSearchAreas===true});
  // Do not expose descendants of a closed sibling just because its parent
  // marker was filtered out or a previous viewport feed still contains it.
  const eligible=places.filter(place=>liveMapPlace(place)&&!(open&&place.parentPlaceId&&!open.has(place.parentPlaceId)));
  const shown=eligible.filter(place=>{
    if(!shows(place))return false;
    if(options.pendingOnly&&!placePendingReview(place))return false;
    if(options.kind&&options.kind!==place.kind&&!(place.kind==='BOULDER'&&options.kind===place.featureKind))return false;
    if(options.stage&&options.stage!==place.lifecycle)return false;
    if(!options.characteristics.length)return true;
    if(characteristicFiltersRequireRemoteSubjects(options.characteristics))return options.remoteMatchedIds.has(place.placeId);
    const path:RockdevPlaceV4[]=[],seen=new Set<string>();let item:RockdevPlaceV4|undefined=place;
    while(item&&!seen.has(item.placeId)&&path.length<33){seen.add(item.placeId);path.push(item);item=item.parentPlaceId?byId.get(item.parentPlaceId):undefined;}
    return matchesCharacteristicPath({places:path.map(p=>'characteristics' in p?(p as RockdevPlaceV5).characteristics:[]),problems:[],approaches:[]},options.characteristics);
  });
  // No filter leaves a shown place containerless (user, 11-21): the legend's kinds and stages, the list's kind and stage,
  // and characteristics all keep the chain above what they show.
  return withShownContainers(eligible,shown);
}
