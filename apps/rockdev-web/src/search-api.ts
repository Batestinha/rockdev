import { apiRequest } from "@topomare/rockdev-web-ui";
import {canonicalJson,GeographicOfflineRegionSchema,GeographicOfflineRequestSchema,matchesCharacteristicFilters,RockdevSearchQueryV6Schema,RockdevSearchResponseV6Schema,RockdevPlacePageResponseV3Schema,rockdevPlacePageScopeV3,type GeographicOfflineRegion} from '@topomare/rockdev-contracts';
import {z} from 'zod';
import {ClimbingEditorPlaceListSchema,ClimbingEditorPlaceKindSchema} from '@topomare/rockexplorer/climbing/editor-places';
import {RecordIdSchema,DevelopmentStageSchema} from '@topomare/rockexplorer/climbing/model';
import {normalizePlaceBrowseEntry,type RockdevSearchResponseV6} from './current-places.js';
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
// The shared editor-place list uses a revision-bound opaque cursor and
// canonical owner identities. Keep those intact instead of converting to an
// old local UUID cursor. Combined historical search remains unchanged.
const OwnerPlaceSearchQuery=RockdevSearchQueryV6Schema.innerType().extend({
  scope:z.literal('ROCKDEV'),ancestorPlaceId:RecordIdSchema.optional(),kind:ClimbingEditorPlaceKindSchema.optional(),lifecycle:DevelopmentStageSchema.optional(),
  rockdevCursor:z.string().min(1).max(512).optional(),
}).strict().refine(q=>(q.longitude===undefined)===(q.latitude===undefined),'Search proximity requires both coordinates');

export async function loadSearch(raw:unknown,signal?:AbortSignal):Promise<RockdevSearchResponseV6>{
  const ownerQuery=OwnerPlaceSearchQuery.safeParse(raw);
  if(ownerQuery.success){
    const query=ownerQuery.data,{scope:_scope,rockdevCursor,geographicCursor:_geo,longitude:_lon,latitude:_lat,...filters}=query;
    const requestQuery={...filters,...(rockdevCursor?{cursor:rockdevCursor}:{})},parameters=new URLSearchParams();
    for(const [key,value] of Object.entries(requestQuery))if(value!==undefined)parameters.set(key,key==='characteristicFilters'?JSON.stringify(value):String(value));
    const deadline=AbortSignal.timeout(30_000);
    const response=await apiRequest('/v5/rockdev/places/search?'+parameters,{cache:'no-store',redirect:'error',
      signal:signal?AbortSignal.any([signal,deadline]):deadline});
    const page=z.union([ClimbingEditorPlaceListSchema,RockdevPlacePageResponseV3Schema]).parse(await readJson(response,4*1024**2));
    if('scope' in page&&canonicalJson(page.scope)!==canonicalJson(rockdevPlacePageScopeV3('SEARCH',requestQuery)))
      throw new Error('Search response belongs to a different query');
    if(page.places.length>query.limit||new Set(page.places.map(place=>place.placeId)).size!==page.places.length||
      page.places.some(place=>(query.kind!==undefined&&query.kind!==place.kind)||(query.lifecycle!==undefined&&query.lifecycle!==place.lifecycle)||
        (query.ancestorPlaceId!==undefined&&query.ancestorPlaceId!==place.placeId&&!place.breadcrumbs.some(parent=>parent.placeId===query.ancestorPlaceId))))
      throw new Error('Search response belongs to a different query');
    return {schemaVersion:6,contract:'topomare.rockdev.search.v6',query,
      rockdev:{state:'READY',entries:page.places.map(place=>({origin:'ROCKDEV',place:{...normalizePlaceBrowseEntry(place),characteristics:place.characteristics}})),nextCursor:page.nextCursor,message:null},
      geographic:{state:'NOT_REQUESTED',entries:[],nextCursor:null,message:null,snapshot:null,coverage:'UNAVAILABLE'}};
  }
  const query=RockdevSearchQueryV6Schema.parse(raw),parameters=new URLSearchParams();
  for(const [key,value] of Object.entries(query))if(value!==undefined)parameters.set(key,
    key==="characteristicFilters"?JSON.stringify(value):String(value));
  const deadline = AbortSignal.timeout(30_000);
  const response = await apiRequest(`/v6/rockdev/search?${parameters}`, { cache: "no-store", redirect: "error",
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
  const result=RockdevSearchResponseV6Schema.parse(await readJson(response,4*1024**2));
  if (canonicalJson(result.query) !== canonicalJson(query)) throw new Error("Search response belongs to a different query");
  return {...result,rockdev:{...result.rockdev,entries:result.rockdev.entries.map(({origin,place})=>({origin,place:{...normalizePlaceBrowseEntry(place),characteristics:place.characteristics}}))}};
}
export async function loadOfflineSearch(raw:unknown,places:RockdevPlaceV5[]|undefined):Promise<RockdevSearchResponseV6>{
  const ownerQuery=OwnerPlaceSearchQuery.safeParse(raw),query=ownerQuery.success?ownerQuery.data:RockdevSearchQueryV6Schema.parse(raw);
  const result:RockdevSearchResponseV6={schemaVersion:6,contract:"topomare.rockdev.search.v6",query,
    rockdev: { state: "NOT_REQUESTED", entries: [], nextCursor: null, message: null },
    geographic: { state: "NOT_REQUESTED", entries: [], nextCursor: null, message: null, snapshot: null, coverage: "UNAVAILABLE" } };
  if (query.scope !== "GEOGRAPHIC") {
    if (!places) result.rockdev = { state: "UNAVAILABLE", entries: [], nextCursor: null, message: "Download a field workspace to search Rockdev places offline." };
    else {
      // Filtering result rows must not discard their actual ancestors. In
      // particular a sector may carry pending guide-map work even when only
      // its child satisfies a characteristic filter.
      const page = offlinePlacePage(places, "SEARCH", { q: query.q, includeArchived: query.includeArchived, limit: query.limit,
        ...(query.includeBusted!==undefined?{includeBusted:query.includeBusted}:{}),
        ...(query.kind ? { kind: query.kind } : {}), ...(query.lifecycle ? { lifecycle: query.lifecycle } : {}),
        ...(query.ancestorPlaceId ? { ancestorPlaceId: query.ancestorPlaceId } : {}), ...(query.rockdevCursor ? { cursor: query.rockdevCursor } : {}) },
        place=>matchesCharacteristicFilters(place.characteristics,query.characteristicFilters));
      const byId=new Map(places.map(place=>[place.placeId,place] as const));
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
