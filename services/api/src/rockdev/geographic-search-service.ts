import type {GeographyClient} from '@topomare/geography-client';
import { createHash } from "node:crypto";
import {
  canonicalJson, normalizeSearchText, normalizeSearchQuery, GeographicOfflineRequestSchema,
  RockdevSearchQuerySchema, RockdevSearchResponseSchema,
  RockdevSearchQueryV6Schema,RockdevSearchResponseV6Schema,
  type RockdevSearchQuery,
  type RockdevSearchResponse,
  type RockdevSearchResponseV6,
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
function readCursor(cursor: string | undefined, snapshotId: string, scope: string): { featureId: string; rank: number } | null {
  if (!cursor) return null;
  try {
    const value = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Record<string, unknown>;
    if (Object.keys(value).sort().join(",") !== "featureId,rank,scope,snapshotId" || value.snapshotId !== snapshotId ||
        value.scope !== scope || typeof value.featureId !== "string" || !value.featureId || value.featureId.length > 255 ||
        typeof value.rank !== "number" || !Number.isFinite(value.rank) || value.rank < 0 || value.rank > 121_001_000) throw new Error();
    return { featureId: value.featureId, rank: value.rank };
  } catch { throw new GeographicSearchError("invalid_cursor", "The geographic search source or query changed. Refresh the results."); }
}

/** Called within the API's rockdev.view authorization boundary; the Rockdev branch retains domain authorization. */
export class GeographicSearchService {
  constructor(private readonly pool:DatabasePool,private readonly places?:Pick<RockdevPlaceService,"browse"|"browseV3">,private readonly shared?:GeographyClient) {}

  async search(actorUserId: string, raw: unknown): Promise<RockdevSearchResponse> {
    const query = RockdevSearchQuerySchema.parse(raw);
    const result: RockdevSearchResponse = { schemaVersion: 5, contract: "topomare.rockdev.search.v5", query,
      rockdev: { state: "NOT_REQUESTED", entries: [], nextCursor: null, message: null },
      geographic: { state: "NOT_REQUESTED", entries: [], nextCursor: null, message: null, snapshot: null, coverage: "UNAVAILABLE" } };
    const branches = await Promise.allSettled([
      query.scope === "GEOGRAPHIC" ? Promise.resolve(undefined) : this.places!.browse(actorUserId, "SEARCH", {
        q: query.q, includeArchived: query.includeArchived, limit: query.limit,
        ...(query.includeBusted!==undefined?{includeBusted:query.includeBusted}:{}),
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

  async searchV6(actorUserId:string,raw:unknown):Promise<RockdevSearchResponseV6>{
    const query=RockdevSearchQueryV6Schema.parse(raw);
    const result:RockdevSearchResponseV6={schemaVersion:6,contract:"topomare.rockdev.search.v6",query,
      rockdev:{state:"NOT_REQUESTED",entries:[],nextCursor:null,message:null},
      geographic:{state:"NOT_REQUESTED",entries:[],nextCursor:null,message:null,snapshot:null,coverage:"UNAVAILABLE"}};
    const branches=await Promise.allSettled([
      query.scope==="GEOGRAPHIC"?Promise.resolve(undefined):this.places!.browseV3(actorUserId,"SEARCH",{
        q:query.q,includeArchived:query.includeArchived,limit:query.limit,characteristicFilters:query.characteristicFilters,
        ...(query.includeBusted!==undefined?{includeBusted:query.includeBusted}:{}),
        ...(query.kind?{kind:query.kind}:{}),...(query.lifecycle?{lifecycle:query.lifecycle}:{}),
        ...(query.ancestorPlaceId?{ancestorPlaceId:query.ancestorPlaceId}:{}),
        ...(query.rockdevCursor?{cursor:query.rockdevCursor}:{}),
      }),
      query.scope==="ROCKDEV"?Promise.resolve(undefined):this.geographic(query),
    ]);
    const places=branches[0]!,geographic=branches[1]!;
    if(places.status==="fulfilled"&&places.value)result.rockdev={state:"READY",
      entries:places.value.places.map(place=>({origin:"ROCKDEV",place})),nextCursor:places.value.nextCursor,message:null};
    else if(places.status==="rejected"){
      if(places.reason?.code==="permission_denied")throw places.reason;
      result.rockdev={state:"UNAVAILABLE",entries:[],nextCursor:null,
        message:places.reason?.code==="invalid_cursor"?"The Rockdev results changed. Refresh the search.":"Rockdev place search is temporarily unavailable."};
    }
    if(geographic.status==="fulfilled"&&geographic.value)result.geographic=geographic.value;
    else if(geographic.status==="rejected")result.geographic={state:"UNAVAILABLE",entries:[],nextCursor:null,
      snapshot:null,coverage:"UNAVAILABLE",message:geographic.reason instanceof GeographicSearchError
        ?geographic.reason.message:"Geographic search is temporarily unavailable."};
    return RockdevSearchResponseV6Schema.parse(result);
  }

  async geographic(query: RockdevSearchQuery): Promise<RockdevSearchResponse["geographic"]> {
    if(this.shared){const {q,limit,geographicCursor,longitude,latitude}=query;return this.shared.rpc("search.geographic",[{q,limit,geographicCursor,longitude,latitude}]);}
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL statement_timeout='5s'");
      await client.query("SET LOCAL pg_trgm.word_similarity_threshold='0.5'");
      const snapshot = await activeSnapshot(client), scope = cursorScope(query);
      const cursor = readCursor(query.geographicCursor, snapshot.snapshotId, scope), q = normalizeSearchQuery(query.q);
      const literal = Boolean(q && !normalizeSearchText(query.q));
      // A symbol-only literal has no indexable trigrams. Keep its national
      // scan bounded while allowing it to finish under normal concurrent load.
      if (literal) await client.query("SET LOCAL statement_timeout='10s'");
      if (cursor) {
        const exists = await client.query("SELECT 1 FROM rockdev.geographic_search_entries WHERE snapshot_id=$1 AND feature_id=$2", [snapshot.snapshotId, cursor.featureId]);
        if (!exists.rowCount) throw new GeographicSearchError("invalid_cursor", "The geographic results changed. Refresh the search.");
      }
      if (!q) {
        await client.query("COMMIT");
        return { state: "READY", entries: [], nextCursor: null, message: null, snapshot,
          coverage: snapshot.territories.length === 3 ? "PORTUGAL" : "UNAVAILABLE" };
      }
      // The cursor carries the previous score, so PostgreSQL can perform a
      // bounded top-N sort instead of materializing every wide matching row.
      const rows = await client.query<EntryRow & { rank: number }>(`WITH matched AS (
        SELECT *, CASE WHEN $2='' THEN 1 WHEN $7::boolean THEN 85 WHEN normalized_name=$2 THEN 120
          WHEN search_text LIKE '%'||$2||'%' AND $2=ANY(ARRAY(SELECT rockdev.normalize_search_text(alias) FROM unnest(aliases) alias)) THEN 115
          WHEN normalized_name LIKE $2||'%' THEN 95 WHEN search_text LIKE '%'||$2||'%' THEN 85
          ELSE 40+greatest(similarity(normalized_name,$2),word_similarity($2,search_text))*30 END AS text_score
        FROM rockdev.geographic_search_entries WHERE snapshot_id=$1 AND
          (CASE WHEN $7::boolean THEN
            (strpos(name||chr(10)||array_to_string(aliases,chr(10)),$2)>0 OR
              (NOT (name||chr(10)||array_to_string(aliases,chr(10))) IS NFKC NORMALIZED AND
                strpos(normalize(name||chr(10)||array_to_string(aliases,chr(10)),NFKC),$2)>0)) AND
            (strpos(lower(normalize(name,NFKC)),$2)>0 OR
              EXISTS(SELECT 1 FROM unnest(aliases) alias WHERE strpos(lower(normalize(alias,NFKC)),$2)>0))
            ELSE $2='' OR search_text LIKE '%'||$2||'%' OR (length($2)>=4 AND search_text %> $2) END)
      ), ranked AS (
        SELECT feature_id, text_score*1000000+importance*1000-CASE WHEN $4::double precision IS NULL THEN 0
          ELSE least(ST_DistanceSphere(location,ST_SetSRID(ST_MakePoint($4,$5),4326)),1000000)/1000000 END AS rank
        FROM matched
      ), page AS MATERIALIZED (
        SELECT feature_id,rank FROM ranked
        WHERE $3::double precision IS NULL OR rank<$3 OR (rank=$3 AND feature_id>$8)
        ORDER BY rank DESC,feature_id LIMIT $6
      )
      SELECT ${entryFields},page.rank FROM page
      JOIN rockdev.geographic_search_entries USING(feature_id)
      WHERE snapshot_id=$1 ORDER BY page.rank DESC,feature_id`, [snapshot.snapshotId, q, cursor?.rank ?? null,
        query.longitude ?? null, query.latitude ?? null, query.limit + 1, literal, cursor?.featureId ?? null]);
      const entries = rows.rows.slice(0, query.limit).map(geographicSearchEntry);
      const nextCursor = rows.rows.length > query.limit
        ? Buffer.from(JSON.stringify({ snapshotId: snapshot.snapshotId, scope, featureId: entries.at(-1)!.featureId,
          rank: Number(rows.rows[query.limit-1]!.rank) })).toString("base64url") : null;
      await client.query("COMMIT");
      return { state: "READY", entries, nextCursor, message: null, snapshot,
        coverage: snapshot.territories.length === 3 ? "PORTUGAL" : "UNAVAILABLE" };
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async offlineRegion(_actorUserId: string, rawBounds: unknown) {
    if(this.shared)return this.shared.rpc<Awaited<ReturnType<typeof loadGeographicRegion>>>("search.offlineRegion",[rawBounds]);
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
