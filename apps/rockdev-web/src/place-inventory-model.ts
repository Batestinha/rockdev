import {geographicTextScore,matchesCharacteristicFilters,type CharacteristicFilter} from '@topomare/rockdev-contracts';
import {type RockdevPlaceInventoryItem} from './current-places.js';
import {type RockdevPlaceV4,type RockdevPlaceV5} from './current-places.js';

export const inventoryTrail=(entry:RockdevPlaceInventoryItem)=>[...entry.breadcrumbs.map(part=>part.name),entry.name].join(' › ');

export function offlineInventory(places:readonly (RockdevPlaceV4|RockdevPlaceV5)[],query:string,kind:string|undefined,lifecycle:string|undefined,
  characteristicFilters:readonly CharacteristicFilter[]=[]):RockdevPlaceInventoryItem[] {
  const byId=new Map(places.map(place=>[place.placeId,place]));
  return places.filter(place=>{
    if(kind&&place.kind!==kind&&(place.kind!=='BOULDER'||place.featureKind!==kind))return false;
    if(lifecycle&&place.lifecycle!==lifecycle)return false;
    if(query&&geographicTextScore(query,place.name)<=0)return false;
    const characteristics="characteristics" in place
      ?place.characteristics as RockdevPlaceV5["characteristics"]:[];
    if(!matchesCharacteristicFilters(characteristics,characteristicFilters))return false;
    const visited=new Set<string>();let parent=place.parentPlaceId?byId.get(place.parentPlaceId):undefined;
    while(parent){if(visited.has(parent.placeId))return false;
      visited.add(parent.placeId);parent=parent.parentPlaceId?byId.get(parent.parentPlaceId):undefined;}
    return true;
  }).map(place=>{
    const breadcrumbs:Extract<RockdevPlaceInventoryItem,{recordType:'PLACE'}>['breadcrumbs']=[],visited=new Set<string>();
    let parent=place.parentPlaceId?byId.get(place.parentPlaceId):undefined;
    while(parent&&parent.kind!=='BOULDER'&&!visited.has(parent.placeId)&&breadcrumbs.length<32){visited.add(parent.placeId);
      breadcrumbs.unshift({placeId:parent.placeId,name:parent.name,kind:parent.kind});parent=parent.parentPlaceId?byId.get(parent.parentPlaceId):undefined;}
    return {recordType:'PLACE' as const,placeId:place.placeId,name:place.name,kind:place.kind,source:place.source,
      ...(place.kind==='BOULDER'?{featureKind:place.featureKind}:{}),lifecycle:place.lifecycle,parentPlaceId:place.parentPlaceId,
      location:place.kind==='BOULDER'?place.location:place.labelPoint,breadcrumbs,
      characteristics:"characteristics" in place?place.characteristics as RockdevPlaceV5["characteristics"]:[]};
  });
}

export function inventorySections(entries:readonly RockdevPlaceInventoryItem[]) {
  const groups=new Map<string,{key:string;label:string;entries:RockdevPlaceInventoryItem[]}>();
  for(const entry of entries){
    const root=entry.breadcrumbs[0]??(entry.recordType==='PLACE'&&entry.kind==='REGION'&&entry.parentPlaceId===null
      ?{placeId:entry.placeId,name:entry.name,kind:'REGION' as const}:undefined);
    const key=root?.placeId??'ungrouped',label=root?.name??'Standalone and ungrouped';
    const section=groups.get(key)??{key,label,entries:[]};section.entries.push(entry);groups.set(key,section);
  }
  return [...groups.values()].sort((a,b)=>a.key==='ungrouped'?1:b.key==='ungrouped'?-1:a.label.localeCompare(b.label))
    .map(section=>({...section,entries:section.entries.sort((a,b)=>inventoryTrail(a).localeCompare(inventoryTrail(b)))}));
}
