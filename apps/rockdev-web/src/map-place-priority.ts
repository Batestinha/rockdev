import type {RockdevPlaceV4} from '@topomare/rockdev-contracts';

/** Human-created and human-promoted records remain places even when their
 * original source was the detector. Source alone must not demote them. */
export function isHumanMapPlace(place:Pick<RockdevPlaceV4,'source'|'lifecycle'>):boolean {
  return place.source!=='DETECTOR'||place.lifecycle!=='POTENTIAL_UNVISITED';
}
export function mapPlacePriority(place:Pick<RockdevPlaceV4,'source'|'lifecycle'>,selected=false):number {
  // Every place is above the candidate layer (including selected clusters).
  // Within places, human work wins over untouched detector-created records.
  return (isHumanMapPlace(place)?300:200)+(selected?20:0);
}
export function priorityMapPlaceId(places:readonly RockdevPlaceV4[],hits:readonly {properties?:{id?:unknown}|null}[]):string|undefined {
  const byId=new Map(places.map(place=>[place.placeId,place]));
  let result:RockdevPlaceV4|undefined;
  for(const hit of hits){const place=typeof hit.properties?.id==='string'?byId.get(hit.properties.id):undefined;
    if(place&&(!result||mapPlacePriority(place)>mapPlacePriority(result)))result=place;
  }
  return result?.placeId;
}
