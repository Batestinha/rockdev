import { createHash } from "node:crypto";
import {
  canonicalJson, normalizeSearchText, normalizeSearchQuery, GeographicOfflineRequestSchema,
  RockdevSearchQuerySchema, RockdevSearchResponseSchema,
  type RockdevSearchQuery,
  type RockdevSearchResponse,
} from "@topomare/rockdev-contracts";
import { geographicSearchEntry, geographicEntryFields as entryFields, loadGeographicSnapshot as activeSnapshot, loadGeographicRegion,
  type GeographicEntryRow as EntryRow } from "@topomare/rockdev-map-delivery";
import type { DatabasePool } from "../database.js";
import type { RockdevPlaceService } from "./place-service.js";

export class GeographicSearchError extends Error {
  constructor(readonly code: "search_unavailable" | "invalid_cursor" | "search_extent_too_large", message: string) {
    super(message); this.name = "GeographicSearchError";
  }
}

function cursorScope(query: RockdevSearchQuery): string {
  return createHash("sha256").update(canonicalJson({ q: normalizeSearchQuery(query.q),
    longitude: query.longitude ?? null, latitude: query.latitude ?? null })).digest("hex");
}
function readCursor(cursor: string | undefined, snapshotId: string, scope: string): string | null {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Record<string, unknown>;
    if (Object.keys(value).sort().join(",") !== "featureId,scope,snapshotId" || value.snapshotId !== snapshotId ||
        value.scope !== scope || typeof value.featureId !== "string" || !value.featureId || value.featureId.length > 255) throw new Error();
    return value.featureId;
  } catch { throw new GeographicSearchError("invalid_cursor", "The geographic search source or query changed. Refresh the results."); }
}

/** Called within the API's rockdev.view authorization boundary; the Rockdev branch retains domain authorization. */
export class GeographicSearchService {
  constructor(private readonly pool: DatabasePool, private readonly places: Pick<RockdevPlaceService, "browse">) {}

  async search(actorUserId: string, raw: unknown): Promise<RockdevSearchResponse> {
    const query = RockdevSearchQuerySchema.parse(raw);
    const result: RockdevSearchResponse = { schemaVersion: 5, contract: "topomare.rockdev.search.v5", query,
      rockdev: { state: "NOT_REQUESTED", entries: [], nextCursor: null, message: null },
      geographic: { state: "NOT_REQUESTED", entries: [], nextCursor: null, message: null, snapshot: null, coverage: "UNAVAILABLE" } };
    const branches = await Promise.allSettled([
      query.scope === "GEOGRAPHIC" ? Promise.resolve(undefined) : this.places.browse(actorUserId, "SEARCH", {
        q: query.q, includeArchived: query.includeArchived, limit: query.limit,
        ...(query.kind ? { kind: query.kind } : {}), ...(query.lifecycle ? { lifecycle: query.lifecycle } : {}),
        ...(query.ancestorPlaceId ? { ancestorPlaceId: query.ancestorPlaceId } : {}),
        ...(query.rockdevCursor ? { cursor: query.rockdevCursor } : {}),
      }),
      query.scope === "ROCKDEV" ? Promise.resolve(undefined) : this.geographic(query),
    ]);
    const places = branches[0]!, geographic = branches[1]!;
    if (places.status === "fulfilled" && places.value) result.rockdev = { state: "READY",
      entries: places.value.places.map(place => ({ origin: "ROCKDEV", place })), nextCursor: places.value.nextCursor, message: null };
    else if (places.status === "rejected") {
      if (places.reason?.code === "permission_denied") throw places.reason;
      result.rockdev = { state: "UNAVAILABLE", entries: [], nextCursor: null,
        message: places.reason?.code === "invalid_cursor" ? "The Rockdev results changed. Refresh the search." : "Rockdev place search is temporarily unavailable." };
    }
    if (geographic.status === "fulfilled" && geographic.value) result.geographic = geographic.value;
    else if (geographic.status === "rejected") result.geographic = { state: "UNAVAILABLE", entries: [], nextCursor: null,
      snapshot: null, coverage: "UNAVAILABLE", message: geographic.reason instanceof GeographicSearchError
        ? geographic.reason.message : "Geographic search is temporarily unavailable." };
    return RockdevSearchResponseSchema.parse(result);
  }

  private async geographic(query: RockdevSearchQuery): Promise<RockdevSearchResponse["geographic"]> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query("SET LOCAL pg_trgm.word_similarity_threshold='0.3'");
      const snapshot = await activeSnapshot(client), scope = cursorScope(query);
      const cursor = readCursor(query.geographicCursor, snapshot.snapshotId, scope), q = normalizeSearchQuery(query.q);
      const rows = await client.query<EntryRow>(`WITH matched AS (
        SELECT *, CASE WHEN $2='' THEN 1 WHEN $7::boolean THEN 85 WHEN normalized_name=$2 THEN 120
          WHEN $2=ANY(ARRAY(SELECT rockdev.normalize_search_text(alias) FROM unnest(aliases) alias)) THEN 115
          WHEN normalized_name LIKE $2||'%' THEN 95 WHEN search_text LIKE '%'||$2||'%' THEN 85
          ELSE 40+greatest(similarity(normalized_name,$2),word_similarity($2,search_text))*30 END AS text_score
        FROM rockdev.geographic_search_entries WHERE snapshot_id=$1 AND
          (CASE WHEN $7::boolean THEN strpos(lower(normalize(name,NFKC)),$2)>0 OR
            EXISTS(SELECT 1 FROM unnest(aliases) alias WHERE strpos(lower(normalize(alias,NFKC)),$2)>0)
            ELSE $2='' OR search_text LIKE '%'||$2||'%' OR (length($2)>=4 AND search_text %> $2) END)
      ), ranked AS (
        SELECT *, text_score*1000000+importance*1000-CASE WHEN $4::double precision IS NULL THEN 0
          ELSE least(ST_DistanceSphere(location,ST_SetSRID(ST_MakePoint($4,$5),4326)),1000000)/1000000 END AS rank
        FROM matched
      ), anchor AS (SELECT rank,feature_id FROM ranked WHERE feature_id=$3)
      SELECT ${entryFields}, ($3::text IS NULL OR EXISTS(SELECT 1 FROM anchor)) AS cursor_valid
      FROM ranked WHERE $3::text IS NULL OR rank<(SELECT rank FROM anchor)
        OR (rank=(SELECT rank FROM anchor) AND feature_id>(SELECT feature_id FROM anchor))
      ORDER BY rank DESC,feature_id LIMIT $6`, [snapshot.snapshotId, q, cursor,
        query.longitude ?? null, query.latitude ?? null, query.limit + 1, Boolean(q && !normalizeSearchText(query.q))]);
      // An empty page with an obsolete anchor must not masquerade as a successful search.
      if (cursor && rows.rows.length === 0) {
        const exists = await client.query(`SELECT 1 FROM rockdev.geographic_search_entries WHERE snapshot_id=$1 AND feature_id=$2`, [snapshot.snapshotId, cursor]);
        if (!exists.rowCount) throw new GeographicSearchError("invalid_cursor", "The geographic results changed. Refresh the search.");
      }
      const entries = rows.rows.slice(0, query.limit).map(geographicSearchEntry);
      const nextCursor = rows.rows.length > query.limit
        ? Buffer.from(JSON.stringify({ snapshotId: snapshot.snapshotId, scope, featureId: entries.at(-1)!.featureId })).toString("base64url") : null;
      await client.query("COMMIT");
      return { state: "READY", entries, nextCursor, message: null, snapshot,
        coverage: snapshot.territories.length === 3 ? "PORTUGAL" : "UNAVAILABLE" };
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async offlineRegion(_actorUserId: string, rawBounds: unknown) {
    const bounds = GeographicOfflineRequestSchema.parse(rawBounds), client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL statement_timeout='10s'");
      const snapshot = await activeSnapshot(client);
      const region = await loadGeographicRegion(client, bounds, snapshot);
      await client.query("COMMIT"); return region;
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }
}
