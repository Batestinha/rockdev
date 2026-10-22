import {characteristicFiltersRequireRemoteSubjects,matchesCharacteristicPath,mapHierarchyExpansion,
  type CharacteristicFilterQueryV2,type MapHierarchyExpansion,type RockdevPlaceV4,type RockdevPlaceV5} from '@topomare/rockdev-contracts';
import type {ContainerPlace} from './place-map-hierarchy.js';
import {filterMapPlaces,type MapVectorKind,type MapVectorStage} from './map-vector-filter.js';
import {containerFootprintStyle,orderedContainerFootprints} from './container-footprint-style.js';
import type {ContainerBoundaryColors} from '@topomare/rockdev-contracts';

export interface MapContainerFootprint {
  place:ContainerPlace;
  active:boolean;
  interactive:boolean;
}
export function hierarchyContext(places:readonly RockdevPlaceV4[],selectedId:string|undefined,
  eligibleIds:ReadonlySet<string>):{expansion:MapHierarchyExpansion|undefined;footprints:MapContainerFootprint[]}{
  const expansion=mapHierarchyExpansion(places,selectedId);
  const opened=new Set(expansion?.openContainerIds),active=expansion?.openContainerIds.at(-1);
  const footprints=places.filter((place):place is ContainerPlace=>place.kind!=='BOULDER'&&
    // Search areas are map features in their own right, even with details closed.
    // Other containers supply context only while a hierarchy branch is open.
    (place.kind==='SEARCH_AREA'?(eligibleIds.has(place.placeId)||opened.has(place.placeId)):
      !!expansion&&(place.parentPlaceId===null||opened.has(place.parentPlaceId)||opened.has(place.placeId))))
    .map(place=>({place,active:place.placeId===active,
      // Ancestors are navigation context, not another hit under every child.
      interactive:eligibleIds.has(place.placeId)&&!opened.has(place.placeId)}));
  return {expansion,footprints};
}
export function containerFootprintGeoJson(footprints:readonly MapContainerFootprint[],colors?:ContainerBoundaryColors):GeoJSON.FeatureCollection {
  return {type:'FeatureCollection',features:orderedContainerFootprints(footprints).flatMap(({place,active,interactive})=>place.footprint?[{
    type:'Feature',id:place.placeId,geometry:place.footprint,
    properties:{placeId:place.placeId,kind:place.kind,active,interactive,...containerFootprintStyle(place.kind,active,colors)},
  }]:[])};
}

/** Apply exactly the same filters to loaded context and the ordinary feed.
 * Remote characteristic subjects must have an authoritative matching feed row. */
export function filterHierarchyPlaces(places:readonly RockdevPlaceV4[],options:{
  kinds:readonly MapVectorKind[];stages:readonly MapVectorStage[];query:string;
  kind?:string;stage?:string;characteristics:CharacteristicFilterQueryV2;remoteMatchedIds:ReadonlySet<string>;
  expansion?:MapHierarchyExpansion;bustedSearchAreas?:boolean;
}):RockdevPlaceV4[]{
  const byId=new Map(places.map(place=>[place.placeId,place])),open=options.expansion&&new Set(options.expansion.openContainerIds);
  const query=options.query.trim().normalize('NFKC').toLowerCase();
  return filterMapPlaces(places,options.kinds,options.stages,{bustedSearchAreas:options.bustedSearchAreas===true}).filter(place=>{
    // Do not expose descendants of a closed sibling just because its parent
    // marker was filtered out or a previous viewport feed still contains it.
    if(open&&place.parentPlaceId&&!open.has(place.parentPlaceId))return false;
    if(options.kind&&options.kind!==place.kind&&!(place.kind==='BOULDER'&&options.kind===place.featureKind))return false;
    if(options.stage&&options.stage!==place.lifecycle)return false;
    if(query&&!place.name.normalize('NFKC').toLowerCase().includes(query))return false;
    if(!options.characteristics.length)return true;
    if(characteristicFiltersRequireRemoteSubjects(options.characteristics))return options.remoteMatchedIds.has(place.placeId);
    const path:RockdevPlaceV4[]=[],seen=new Set<string>();let item:RockdevPlaceV4|undefined=place;
    while(item&&!seen.has(item.placeId)&&path.length<33){seen.add(item.placeId);path.push(item);item=item.parentPlaceId?byId.get(item.parentPlaceId):undefined;}
    return matchesCharacteristicPath({places:path.map(p=>'characteristics' in p?(p as RockdevPlaceV5).characteristics:[]),problems:[],approaches:[]},options.characteristics);
  });
}
