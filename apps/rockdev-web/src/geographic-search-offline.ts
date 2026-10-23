import {searchOfflineGeography} from '@topomare/rockexplorer/map/offline-geography';
import {
  canonicalJson, geographicTextScore, GeographicOfflineRegionSchema, normalizeSearchQuery,
  RockdevSearchQuerySchema, RockdevSearchQueryV6Schema, type GeographicOfflineRegion, type GeographicSearchEntry,
  type RockdevSearchQuery, type RockdevSearchResponse,
} from "@topomare/rockdev-contracts";
import { IncrementalSha256 } from "./sha256-incremental.js";

export const GEOGRAPHIC_SEARCH_CACHE = "rockdev-geographic-search-v5";
export const MAXIMUM_GEOGRAPHIC_PACK_BYTES = 32 * 1024 ** 2;
const MAXIMUM_ALL_SEARCH_BYTES = 128 * 1024 ** 2;
const zSearchQuery=RockdevSearchQuerySchema.or(RockdevSearchQueryV6Schema);

export async function storeGeographicSearchRegion(raw: unknown): Promise<void> {
  const region = GeographicOfflineRegionSchema.parse(raw), body = canonicalJson(region);
  const bytes = new TextEncoder().encode(body).byteLength;
  if (bytes > MAXIMUM_GEOGRAPHIC_PACK_BYTES) throw new Error("Geographic search data exceeds the 32 MiB region limit. Choose a smaller area.");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson({
    snapshotId: region.snapshot.snapshotId, bounds: region.bounds,
  })));
  const key = new URL(`/rockdev-offline/geographic-search/${[...new Uint8Array(digest)].map(n => n.toString(16).padStart(2, "0")).join("")}.json`, location.origin);
  const cache = await caches.open(GEOGRAPHIC_SEARCH_CACHE), keys = await cache.keys();
  let total = bytes;
  for (const request of keys) {
    if (request.url === key.href) continue;
    const cached = await cache.match(request);
    if (!cached) continue;
    const size = Number(cached.headers.get("x-rockdev-search-bytes"));
    if (!Number.isSafeInteger(size) || size < 1 || size > MAXIMUM_GEOGRAPHIC_PACK_BYTES)
      throw new Error("Saved place search is incomplete. Remove downloaded place search and reopen your map bundles.");
    total += size;
  }
  if ((keys.length >= 64 && !keys.some(request => request.url === key.href)) || total > MAXIMUM_ALL_SEARCH_BYTES)
    throw new Error("Downloaded geographic search reached its 128 MiB limit. Remove downloaded place search before opening another region.");
  await cache.put(key.href, new Response(body, { headers: { "content-type": "application/json", "x-rockdev-search-bytes": String(bytes) } }));
}

export async function loadGeographicSearchRegions(): Promise<GeographicOfflineRegion[]> {
  const cache = await caches.open(GEOGRAPHIC_SEARCH_CACHE), requests = await cache.keys();
  if (requests.length > 64) throw new Error("Too many saved geographic search regions");
  const regions: GeographicOfflineRegion[] = []; let total = 0;
  for (const request of requests) {
    const response = await cache.match(request); if (!response) continue;
    const size = Number(response.headers.get("x-rockdev-search-bytes"));
    if (!Number.isSafeInteger(size) || size < 1 || size > MAXIMUM_GEOGRAPHIC_PACK_BYTES || (total += size) > MAXIMUM_ALL_SEARCH_BYTES)
      throw new Error("Saved geographic search exceeds its validated size limit");
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength !== size) throw new Error("Saved geographic search data is incomplete");
    regions.push(GeographicOfflineRegionSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))));
  }
  return regions;
}

export async function removeGeographicSearchRegions(): Promise<void> { await caches.delete(GEOGRAPHIC_SEARCH_CACHE); }

export function searchDownloadedGeography(raw:unknown,regions:GeographicOfflineRegion[]):RockdevSearchResponse['geographic']{
  return searchOfflineGeography(zSearchQuery.parse(raw),regions);
}
