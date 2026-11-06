import { apiRequest } from "@topomare/rockdev-web-ui";
import {canonicalJson,GeographicOfflineRegionSchema,GeographicOfflineRequestSchema,matchesCharacteristicFilters,RockdevSearchQueryV6Schema,RockdevSearchResponseV6Schema,type GeographicOfflineRegion} from '@topomare/rockdev-contracts';
import {type RockdevSearchResponseV6} from './current-places.js';
import {type RockdevPlaceV5} from './current-places.js';
import { offlinePlacePage } from "./hierarchy-model.js";
import { MAXIMUM_GEOGRAPHIC_PACK_BYTES, storeGeographicSearchRegion } from "./geographic-search-offline.js";
import {GlobalGeographicResultSchema} from '@topomare/rockdev-contracts';
import type {GeographicSearchQuery} from '@topomare/rockexplorer';

export async function loadGeographicSearch(query:GeographicSearchQuery,signal:AbortSignal){
  const parameters=new URLSearchParams();
  for(const [key,value] of Object.entries(query))if(value!==undefined)parameters.set(key,String(value));
  const response=await apiRequest('/v2/rockdev/geographic-search?'+parameters,{cache:'no-store',redirect:'error',
    signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])});
  return GlobalGeographicResultSchema.parse(await readJson(response,4*1024**2));
}

async function readJson(response: Response, maximum: number): Promise<unknown> {
  if (!response.ok) throw new Error(`Search request failed (${response.status})`);
  const reader = response.body?.getReader(); if (!reader) throw new Error("Empty search response");
  const decoder = new TextDecoder("utf-8", { fatal: true }); let size = 0, text = "";
  try {
    for (;;) { const part = await reader.read(); if (part.done) break; size += part.value.byteLength;
      if (size > maximum) throw new Error("Search response exceeds its size limit"); text += decoder.decode(part.value, { stream: true }); }
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
}
export async function loadSearch(raw:unknown,signal?:AbortSignal):Promise<RockdevSearchResponseV6>{
  const query=RockdevSearchQueryV6Schema.parse(raw),parameters=new URLSearchParams();
  for(const [key,value] of Object.entries(query))if(value!==undefined)parameters.set(key,
    key==="characteristicFilters"?JSON.stringify(value):String(value));
  const deadline = AbortSignal.timeout(30_000);
  const response = await apiRequest(`/v6/rockdev/search?${parameters}`, { cache: "no-store", redirect: "error",
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
  const result=RockdevSearchResponseV6Schema.parse(await readJson(response,4*1024**2));
  if (canonicalJson(result.query) !== canonicalJson(query)) throw new Error("Search response belongs to a different query");
  return result;
}
export async function loadOfflineSearch(raw:unknown,places:RockdevPlaceV5[]|undefined):Promise<RockdevSearchResponseV6>{
  const query=RockdevSearchQueryV6Schema.parse(raw);
  const result:RockdevSearchResponseV6={schemaVersion:6,contract:"topomare.rockdev.search.v6",query,
    rockdev: { state: "NOT_REQUESTED", entries: [], nextCursor: null, message: null },
    geographic: { state: "NOT_REQUESTED", entries: [], nextCursor: null, message: null, snapshot: null, coverage: "UNAVAILABLE" } };
  if (query.scope !== "GEOGRAPHIC") {
    if (!places) result.rockdev = { state: "UNAVAILABLE", entries: [], nextCursor: null, message: "Download a field workspace to search Rockdev places offline." };
    else {
      const matching=places.filter(place=>matchesCharacteristicFilters(place.characteristics,query.characteristicFilters));
      const page = offlinePlacePage(matching, "SEARCH", { q: query.q, includeArchived: query.includeArchived, limit: query.limit,
        ...(query.includeBusted!==undefined?{includeBusted:query.includeBusted}:{}),
        ...(query.kind ? { kind: query.kind } : {}), ...(query.lifecycle ? { lifecycle: query.lifecycle } : {}),
        ...(query.ancestorPlaceId ? { ancestorPlaceId: query.ancestorPlaceId } : {}), ...(query.rockdevCursor ? { cursor: query.rockdevCursor } : {}) });
      const byId=new Map(matching.map(place=>[place.placeId,place] as const));
      result.rockdev={state:"READY",entries:page.places.map(place=>({origin:"ROCKDEV",place:{...place,
        characteristics:byId.get(place.placeId)?.characteristics??[]}})),nextCursor:page.nextCursor,
        message: "Searching Rockdev places in the downloaded field workspace." };
    }
  }
  // Downloaded geographic search belongs to the shared useGeographicSearch hook.
  return result;
}
export async function downloadGeographicSearchRegion(rawBounds: unknown): Promise<GeographicOfflineRegion> {
  const bounds = GeographicOfflineRequestSchema.parse(rawBounds), parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(bounds)) parameters.set(key, String(value));
  const response = await apiRequest(`/v5/rockdev/search/offline?${parameters}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000) });
  const region = GeographicOfflineRegionSchema.parse(await readJson(response, MAXIMUM_GEOGRAPHIC_PACK_BYTES));
  if (canonicalJson(region.bounds) !== canonicalJson(bounds)) throw new Error("Geographic download belongs to a different map region");
  await storeGeographicSearchRegion(region); return region;
}
