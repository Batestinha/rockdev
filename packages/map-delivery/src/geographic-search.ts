import type { PoolClient } from "pg";
import { canonicalJson, GeographicOfflineRegionSchema, GeographicOfflineRequestSchema,
  GeographicSearchEntrySchema, GeographicSearchSnapshotSchema,
  type GeographicSearchEntry, type GeographicSearchSnapshot } from "@topomare/rockdev-contracts";

interface SnapshotRow {
  snapshot_id: string; source_url: string; source_sha256: string; snapshot_at: Date | string;
  license: string; attribution: string; coverage: { territories?: string[]; state?: string };
}
export interface GeographicEntryRow {
  feature_id: string; name: string; aliases: string[]; category: string; locality: string | null;
  territory: string; location: unknown; bounds: unknown; snapshot_id: string; importance: number;
  properties: { localityRelation?: string };
}
export const geographicEntryFields = `feature_id,name,aliases,category,locality,territory,
  ST_AsGeoJSON(location)::jsonb location,bounds,snapshot_id,importance,properties`;
export const MAX_GEOGRAPHIC_PACK_BYTES = 32 * 1024 ** 2;

export function geographicSearchEntry(row: GeographicEntryRow): GeographicSearchEntry {
  return GeographicSearchEntrySchema.parse({ origin: "GEOGRAPHIC", featureId: row.feature_id,
    name: row.name, aliases: row.aliases, category: row.category, locality: row.locality,
    localityRelation: row.properties?.localityRelation ?? "UNKNOWN", territory: row.territory,
    location: row.location, bounds: row.bounds, sourceSnapshotId: row.snapshot_id, importance: Number(row.importance) });
}

export async function loadGeographicSnapshot(client: Pick<PoolClient, "query">, snapshotId?: string): Promise<GeographicSearchSnapshot> {
  const row = (await client.query<SnapshotRow>(`SELECT snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage
    FROM rockdev.geographic_search_snapshots WHERE ($1::text IS NULL AND active) OR snapshot_id=$1 LIMIT 1`, [snapshotId ?? null])).rows[0];
  if (!row || row.coverage.state !== "READY" || row.coverage.territories?.length !== 3)
    throw new Error("Portugal geographic search is still being prepared. Try the map download again when mainland and island data are ready.");
  return GeographicSearchSnapshotSchema.parse({ snapshotId: row.snapshot_id, sourceUrl: row.source_url,
    sourceSha256: row.source_sha256, snapshotAt: new Date(row.snapshot_at).toISOString(), license: row.license,
    attribution: row.attribution, territories: row.coverage.territories });
}

/** Immutable snapshot reads make a queued download independent of later source activation. */
export async function loadGeographicRegion(client: Pick<PoolClient, "query">, rawBounds: unknown, expected: GeographicSearchSnapshot) {
  const bounds = GeographicOfflineRequestSchema.parse(rawBounds), snapshot = await loadGeographicSnapshot(client, expected.snapshotId);
  if (canonicalJson(snapshot) !== canonicalJson(expected)) throw new Error("The geographic source differs from the frozen map plan");
  const entries: GeographicSearchEntry[] = [];
  let cursor = "", bytes = Buffer.byteLength(canonicalJson({ snapshot, bounds })) + 200;
  for (;;) {
    const result = await client.query<GeographicEntryRow>(`SELECT ${geographicEntryFields} FROM rockdev.geographic_search_entries
      WHERE snapshot_id=$1 AND feature_id>$6 AND (location && ST_MakeEnvelope($2,$3,$4,$5,4326)
        OR (bounds IS NOT NULL AND (bounds->>'west')::double precision<=$4 AND (bounds->>'east')::double precision>=$2
          AND (bounds->>'south')::double precision<=$5 AND (bounds->>'north')::double precision>=$3))
      ORDER BY feature_id LIMIT 500`, [snapshot.snapshotId,bounds.west,bounds.south,bounds.east,bounds.north,cursor]);
    for (const row of result.rows) {
      const entry = geographicSearchEntry(row); bytes += Buffer.byteLength(canonicalJson(entry)) + 1;
      if (entries.length >= 50_000 || bytes > MAX_GEOGRAPHIC_PACK_BYTES)
        throw new Error("This area has too many places for offline search. Select a smaller map extent.");
      entries.push(entry);
    }
    if (result.rows.length < 500) break;
    cursor = result.rows.at(-1)!.feature_id;
  }
  return GeographicOfflineRegionSchema.parse({ schemaVersion: 5, contract: "topomare.rockdev.geographic-search-pack.v5", snapshot, bounds, entries });
}
