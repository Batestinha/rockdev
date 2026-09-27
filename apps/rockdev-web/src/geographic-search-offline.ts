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

function distance(entry: GeographicSearchEntry, query: RockdevSearchQuery): number {
  if (query.longitude === undefined || query.latitude === undefined) return 0;
  const [lng, lat] = entry.location.coordinates, y = (lat - query.latitude) * 111_320;
  const x = (lng - query.longitude) * 111_320 * Math.cos(query.latitude * Math.PI / 180);
  return Math.hypot(x, y);
}

export function searchDownloadedGeography(raw: unknown, regions: GeographicOfflineRegion[]): RockdevSearchResponse["geographic"] {
  const query = zSearchQuery.parse(raw);
  if (regions.length === 0) return { state: "UNAVAILABLE", entries: [], nextCursor: null, snapshot: null,
    coverage: "UNAVAILABLE", message: "Download a map region to search its places and POIs offline." };
  const byId = new Map<string, GeographicSearchEntry>();
  for (const region of [...regions].sort((a, b) => a.snapshot.snapshotAt.localeCompare(b.snapshot.snapshotAt))) {
    for (const entry of region.entries) byId.set(entry.featureId, entry);
  }
  const matches = [...byId.values()].map(entry => ({ entry, score: geographicTextScore(query.q, entry.name, entry.aliases) }))
    .filter(match => match.score > 0).sort((a, b) => b.score - a.score || b.entry.importance - a.entry.importance ||
      distance(a.entry, query) - distance(b.entry, query) || a.entry.featureId.localeCompare(b.entry.featureId));
  const scope = canonicalJson({ q: normalizeSearchQuery(query.q), longitude: query.longitude ?? null,
    latitude: query.latitude ?? null, regions: regions.map(region => canonicalJson({ snapshotId: region.snapshot.snapshotId,
      bounds: region.bounds })).sort() });
  const prefix = `offline:${new IncrementalSha256().update(new TextEncoder().encode(scope)).digestHex()}:`;
  const cursor = query.geographicCursor;
  const prior = cursor?.startsWith(prefix) ? cursor.slice(prefix.length) : undefined;
  const start = prior ? matches.findIndex(match => match.entry.featureId === prior) + 1 : 0;
  if (cursor && (!prior || start === 0)) throw new Error("Downloaded search changed. Refresh the results.");
  const entries = matches.slice(start, start + query.limit).map(match => match.entry);
  return { state: "READY", entries, nextCursor: start + query.limit < matches.length ? `${prefix}${entries.at(-1)!.featureId}` : null,
    snapshot: null, coverage: "DOWNLOADED", message: `Searching ${regions.length} downloaded map region${regions.length === 1 ? "" : "s"}.` };
}
