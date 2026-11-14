import type {RockdevPlaceV4} from './current-places.js';

/** Source provenance does not demote a place below the opportunity layer. */
export function mapPlacePriority(_place:Pick<RockdevPlaceV4,'source'|'lifecycle'>,selected=false):number {
  return 300+(selected?20:0);
}
export function priorityMapPlaceId(places:readonly RockdevPlaceV4[],hits:readonly {properties?:{id?:unknown}|null}[]):string|undefined {
  const byId=new Map(places.map(place=>[place.placeId,place]));
  let result:RockdevPlaceV4|undefined;
  for(const hit of hits){const place=typeof hit.properties?.id==='string'?byId.get(hit.properties.id):undefined;
    if(place&&(!result||mapPlacePriority(place)>mapPlacePriority(result)))result=place;
  }
  return result?.placeId;
}
