import type {RockdevPlaceV4} from './current-places.js';

/** A record still waiting for a person. Absent review is accepted. */
export function isPendingReview(record:{review?:string|undefined}|null|undefined):boolean{
  return record?.review==='PENDING'||record?.review==='MARKED_PENDING';
}
export function placePendingReview(place:RockdevPlaceV4|undefined):boolean{
  return Boolean(place&&'record' in place&&isPendingReview(place.record));
}
