import {RockdevPlaceFeedResponseV2Schema,RockdevPlaceV2Schema,RockdevPlaceDetailV2Schema,
  type RockdevPlaceFeedResponse} from "@topomare/rockdev-contracts";
import type {RockdevPlaceService} from "./place-service.js";
import {RockdevPlaceError} from "./place-service.js";

/** Historical clients receive only hierarchy shapes their retained contract can read. */
export function currentPlaceResponse(version:2|3,value:RockdevPlaceFeedResponse|Awaited<ReturnType<RockdevPlaceService["detail"]>>) {
  if(version===3)return value;
  if("places" in value) {
    const excluded=new Set(value.places.filter(place=>!RockdevPlaceV2Schema.safeParse(place).success).map(place=>place.placeId));
    // Viewport feeds may legitimately omit ancestors. Remove only descendants
    // of an ancestor this response explicitly cannot represent for the reader.
    for(let pass=0;pass<=32;pass++) {
      const before=excluded.size;
      for(const place of value.places)if(place.parentPlaceId!==null&&excluded.has(place.parentPlaceId))excluded.add(place.placeId);
      if(before===excluded.size)break;
    }
    const places=value.places.filter(place=>!excluded.has(place.placeId));
    return RockdevPlaceFeedResponseV2Schema.parse({schemaVersion:2,contract:"topomare.rockdev.places.v2",places,
      truncated:value.truncated||places.length!==value.places.length});
  }
  if(!RockdevPlaceV2Schema.safeParse(value.place).success)throw new RockdevPlaceError("revision_conflict","This standalone place requires the v3 client");
  return RockdevPlaceDetailV2Schema.parse({...value,schemaVersion:2,contract:"topomare.rockdev.place-detail.v2"});
}
