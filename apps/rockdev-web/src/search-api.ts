import { apiRequest } from "@topomare/rockdev-web-ui";
import {
  canonicalJson, GeographicOfflineRegionSchema, GeographicOfflineRequestSchema, RockdevSearchQuerySchema, RockdevSearchResponseSchema,
  type GeographicOfflineRegion, type RockdevPlaceV4, type RockdevSearchResponse,
} from "@topomare/rockdev-contracts";
import { offlinePlacePage } from "./hierarchy-model.js";
import { loadGeographicSearchRegions, MAXIMUM_GEOGRAPHIC_PACK_BYTES, searchDownloadedGeography, storeGeographicSearchRegion } from "./geographic-search-offline.js";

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
export async function loadSearch(raw: unknown, signal?: AbortSignal): Promise<RockdevSearchResponse> {
  const query = RockdevSearchQuerySchema.parse(raw), parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) parameters.set(key, String(value));
  const deadline = AbortSignal.timeout(30_000);
  const response = await apiRequest(`/v5/rockdev/search?${parameters}`, { cache: "no-store", redirect: "error",
    signal: signal ? AbortSignal.any([signal, deadline]) : deadline });
  const result = RockdevSearchResponseSchema.parse(await readJson(response, 4 * 1024 ** 2));
  if (canonicalJson(result.query) !== canonicalJson(query)) throw new Error("Search response belongs to a different query");
  return result;
}
export async function loadOfflineSearch(raw: unknown, places: RockdevPlaceV4[] | undefined): Promise<RockdevSearchResponse> {
  const query = RockdevSearchQuerySchema.parse(raw);
  const result: RockdevSearchResponse = { schemaVersion: 5, contract: "topomare.rockdev.search.v5", query,
    rockdev: { state: "NOT_REQUESTED", entries: [], nextCursor: null, message: null },
    geographic: { state: "NOT_REQUESTED", entries: [], nextCursor: null, message: null, snapshot: null, coverage: "UNAVAILABLE" } };
  if (query.scope !== "GEOGRAPHIC") {
    if (!places) result.rockdev = { state: "UNAVAILABLE", entries: [], nextCursor: null, message: "Download a field workspace to search Rockdev places offline." };
    else {
      const page = offlinePlacePage(places, "SEARCH", { q: query.q, includeArchived: query.includeArchived, limit: query.limit,
        ...(query.kind ? { kind: query.kind } : {}), ...(query.lifecycle ? { lifecycle: query.lifecycle } : {}),
        ...(query.ancestorPlaceId ? { ancestorPlaceId: query.ancestorPlaceId } : {}), ...(query.rockdevCursor ? { cursor: query.rockdevCursor } : {}) });
      result.rockdev = { state: "READY", entries: page.places.map(place => ({ origin: "ROCKDEV", place })), nextCursor: page.nextCursor,
        message: "Searching Rockdev places in the downloaded field workspace." };
    }
  }
  if (query.scope !== "ROCKDEV") {
    try { result.geographic = searchDownloadedGeography(query, await loadGeographicSearchRegions()); }
    catch (error) { result.geographic = { state: "UNAVAILABLE", entries: [], nextCursor: null, snapshot: null, coverage: "UNAVAILABLE",
      message: error instanceof Error ? error.message : "Downloaded geographic search is unavailable." }; }
  }
  return RockdevSearchResponseSchema.parse(result);
}
export async function downloadGeographicSearchRegion(rawBounds: unknown): Promise<GeographicOfflineRegion> {
  const bounds = GeographicOfflineRequestSchema.parse(rawBounds), parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(bounds)) parameters.set(key, String(value));
  const response = await apiRequest(`/v5/rockdev/search/offline?${parameters}`, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(30_000) });
  const region = GeographicOfflineRegionSchema.parse(await readJson(response, MAXIMUM_GEOGRAPHIC_PACK_BYTES));
  if (canonicalJson(region.bounds) !== canonicalJson(bounds)) throw new Error("Geographic download belongs to a different map region");
  await storeGeographicSearchRegion(region); return region;
}
