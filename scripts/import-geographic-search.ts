import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { z } from "zod";
import { GeographicSearchEntrySchema, GeographicSearchSnapshotSchema, normalizeSearchText, type GeographicSearchEntry } from "@topomare/rockdev-contracts";

const MAX_FEATURE_BYTES = 2 * 1024 ** 2, MAX_FEATURE_FILE = 12 * 1024 ** 3;
const Coordinate = z.tuple([z.number().finite().min(-180).max(180), z.number().finite().min(-90).max(90)]);
const Geometry = z.discriminatedUnion("type", [
  z.object({ type: z.literal("Point"), coordinates: Coordinate }).strict(),
  z.object({ type: z.literal("LineString"), coordinates: z.array(Coordinate).min(2).max(100_000) }).strict(),
  z.object({ type: z.literal("Polygon"), coordinates: z.array(z.array(Coordinate).min(4)).min(1) }).strict(),
  z.object({ type: z.literal("MultiPolygon"), coordinates: z.array(z.array(z.array(Coordinate).min(4)).min(1)).min(1) }).strict(),
]);
const Feature = z.object({ type: z.literal("Feature"), id: z.string().max(255),
  geometry: Geometry, properties: z.record(z.string().max(20_000)).refine(value => Object.keys(value).length <= 4096) }).strict();
type Geometry = z.infer<typeof Geometry>;
const Receipt = z.object({ schemaVersion: z.union([z.literal(5),z.literal(6)]), contract: z.enum(["topomare.rockdev.osm-geographic-extraction.v5","topomare.rockdev.osm-geographic-extraction.v6"]),
  sourceUrl: z.string().url(), sourceSha256: z.string().regex(/^[a-f0-9]{64}$/u), sourceByteSize: z.number().int().positive().max(1024 ** 3),
  snapshotAt: z.string().datetime(), license: z.literal("ODbL-1.0"), attribution: z.string().max(500),
  featureSha256: z.string().regex(/^[a-f0-9]{64}$/u), featureByteSize: z.number().int().positive().max(MAX_FEATURE_FILE),
  counts: z.object({ points: z.number().int().nonnegative(), lines: z.number().int().nonnegative(), areas: z.number().int().nonnegative(),
    invalidGeometry: z.number().int().nonnegative(), oversizedGeometry: z.number().int().nonnegative(), waterAreas:z.number().int().nonnegative().optional(), invalidWaterGeometry:z.number().int().nonnegative().optional() }).strict(),
  implementationSha256: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();
export type GeographicImportReceipt = z.infer<typeof Receipt>;

function coordinates(geometry: Geometry): [number, number][] {
  if (geometry.type === "Point") return [geometry.coordinates];
  if (geometry.type === "LineString") return geometry.coordinates;
  if (geometry.type === "Polygon") return geometry.coordinates.flat();
  return geometry.coordinates.flat(2);
}
export function geographicTerritory(point: readonly [number, number]): GeographicSearchEntry["territory"] | undefined {
  const [lng, lat] = point;
  if (lng >= -10 && lng <= -6 && lat >= 36.7 && lat <= 42.4) return "MAINLAND";
  if (lng >= -17.5 && lng <= -15.5 && lat >= 29.3 && lat <= 33.3) return "MADEIRA";
  if (lng >= -31.7 && lng <= -24.5 && lat >= 36.5 && lat <= 40) return "AZORES";
  return undefined;
}
const importance: Record<string, number> = { country: 1, city: .95, town: .85, island: .82, village: .7,
  suburb: .65, neighbourhood: .6, hamlet: .5, beach: .65, peak: .55, viewpoint: .5, airport: .7,
  street: .4, locality: .35 };
const genericNames: Record<string, string> = { parking: "Estacionamento", drinking_water: "Água potável", toilets: "Casas de banho",
  shower: "Chuveiro", viewpoint: "Miradouro", picnic_site: "Parque de merendas", shelter: "Abrigo", cave_entrance: "Gruta" };
const surfaces = new Set(["asphalt", "concrete", "concrete:plates", "concrete:lanes", "paving_stones", "sett", "cobblestone", "paved"]);
const roads = new Set(["motorway", "trunk", "primary", "secondary", "tertiary", "residential", "living_street", "service", "unclassified", "pedestrian"]);

export interface GeographicPreparedFeature {
  entry?: GeographicSearchEntry;
  geometry: Geometry;
  exclusion?: { kind: "BUILDING" | "PAVED_AREA" | "ROAD_SURFACE" | "ARTIFICIAL_STRUCTURE" | "SETTLEMENT" | "WATER";
    bufferMetres: number | null; properties: Record<string, unknown> };
  properties: Record<string, unknown>;
  geometryPriority: number;
}
/** Material/width assertions remain traceable; unknown road widths never become verified pavement. */
export function prepareGeographicFeature(raw: unknown, snapshotId: string): GeographicPreparedFeature | undefined {
  const feature = Feature.parse(raw), tags = feature.properties, points = coordinates(feature.geometry);
  let west = 180, south = 90, east = -180, north = -90;
  for (const [lng, lat] of points) { west = Math.min(west, lng); east = Math.max(east, lng); south = Math.min(south, lat); north = Math.max(north, lat); }
  const water=(feature.geometry.type==='Polygon'||feature.geometry.type==='MultiPolygon')&&(tags.natural==='water'||tags.landuse==='reservoir'||tags.waterway==='riverbank');
  // Extracts retain complete large relations (including ocean and international
  // boundaries). Those are not bounded Portuguese place records.
  if (!water&&(west < -32.5 || east > -5.2 || south < 28.5 || north > 43)) return undefined;
  const portugalBoundary = tags.boundary === "administrative" && tags.admin_level === "2" &&
    (tags["ISO3166-1"] === "PT" || tags["ISO3166-1:alpha2"] === "PT");
  const center: [number, number] = [(west + east) / 2, (south + north) / 2];
  const territory = portugalBoundary ? "MAINLAND" : geographicTerritory(center);
  if (!territory&&!water) return undefined;
  const originalId = tags["@id"], originalType = tags["@type"];
  if (!originalId || !/^[0-9]+$/u.test(originalId) || !["node", "way", "relation"].includes(originalType ?? ""))
    throw new Error("Geographic feature lacks a stable original OSM identity");
  const featureId = `osm:${originalType}:${originalId}`;
  const category = portugalBoundary ? "country" : tags.place ?? tags.natural ?? tags.tourism ?? tags.amenity ?? tags.historic ?? tags.leisure ?? (tags.highway ? "street" : "landmark");
  const name = (tags.name ?? tags["name:pt"] ?? genericNames[category])?.trim().slice(0, 240);
  const aliases = [...new Set(Object.entries(tags).filter(([key]) => key === "alt_name" || key === "old_name" || key === "short_name" || key === "official_name" || key.startsWith("name:"))
    .flatMap(([, value]) => value.split(";")).map(value => value.trim().slice(0, 240)).filter(value => value && value !== name))].slice(0, 32);
  const locality = (tags["addr:city"] ?? tags["addr:town"] ?? tags["addr:suburb"])?.trim().slice(0, 240) ?? null;
  const properties: Record<string, unknown> = { osmType: originalType, osmId: originalId, tags,
    localityRelation: locality ? "WITHIN" : "UNKNOWN", generatedName: !tags.name && !tags["name:pt"] };
  const result: GeographicPreparedFeature = { geometry: feature.geometry, geometryPriority: feature.geometry.type === "Point" ? 0 : feature.geometry.type === "LineString" ? 1 : 2, properties };
  if (territory && name && normalizeSearchText(name)) result.entry = GeographicSearchEntrySchema.parse({ origin: "GEOGRAPHIC", featureId, name, aliases,
    category: category.slice(0, 80), locality, localityRelation: properties.localityRelation, territory,
    location: { type: "Point", coordinates: center }, bounds: west < east && south < north ? { west, south, east, north } : null,
    sourceSnapshotId: snapshotId, importance: importance[category] ?? .25 });
  const polygon = feature.geometry.type === "Polygon" || feature.geometry.type === "MultiPolygon";
  if(water) {
    result.exclusion={kind:'WATER',bufferMetres:null,properties:{...properties,verifiedFootprint:true,sourceEvidence:'OSM_OPEN_WATER_AREA'}};
  } else if (polygon && ((tags.building && tags.building !== "no") || (tags["building:part"] && tags["building:part"] !== "no"))) {
    const present = !["construction", "proposed", "planned", "razed", "demolished"].includes(tags.building ?? tags["building:part"] ?? "");
    result.exclusion = { kind: "BUILDING", bufferMetres: null, properties: { ...properties, verifiedFootprint: present, sourceEvidence: "OSM_BUILDING_POLYGON" } };
  } else if (polygon && ["residential","commercial","industrial","retail"].includes(tags.landuse ?? "")) {
    result.exclusion = { kind: "SETTLEMENT", bufferMetres: null, properties: { ...properties,
      verifiedFootprint: true, sourceEvidence: "OSM_SETTLEMENT_LANDUSE" } };
  } else if (polygon && (surfaces.has(tags.surface ?? "") || tags.landuse === "construction") &&
      (tags.highway || tags.amenity === "parking" || tags.area === "yes" || tags.landuse === "construction")) {
    result.exclusion = { kind: "PAVED_AREA", bufferMetres: null, properties: { ...properties,
      verifiedFootprint: surfaces.has(tags.surface ?? ""), sourceEvidence: "OSM_SURFACE_POLYGON" } };
  } else if (feature.geometry.type === "LineString" && roads.has(tags.highway ?? "")) {
    const widthText = tags.width?.trim(), width = widthText && /^\d+(?:\.\d+)?(?:\s*m)?$/u.test(widthText) ? Number.parseFloat(widthText) : undefined;
    const validWidth = width !== undefined && width >= 1 && width <= 60;
    const separated = (tags.tunnel && tags.tunnel !== "no") || (tags.bridge && tags.bridge !== "no") || Number(tags.layer ?? 0) !== 0;
    // A guessed carriageway width is not an observed footprint. Keep the road
    // searchable, but do not spend work constructing a polygon that cannot veto.
    if (validWidth && surfaces.has(tags.surface ?? "") && !separated) result.exclusion = { kind: "ROAD_SURFACE", bufferMetres: width! / 2,
      properties: { ...properties, verifiedFootprint: true,
        widthMetres: width, widthEvidence: "OSM_EXPLICIT_WIDTH", surfaceEvidence: "OSM_EXPLICIT_PAVED_SURFACE",
        gradeSeparated: false, sourceEvidence: "OSM_CARRIAGEWAY" } };
  } else if (polygon && (["pier", "breakwater", "embankment"].includes(tags.man_made ?? "") || ["wall", "retaining_wall"].includes(tags.barrier ?? ""))) {
    result.exclusion = { kind: "ARTIFICIAL_STRUCTURE", bufferMetres: null,
      properties: { ...properties, verifiedFootprint: true, sourceEvidence: "OSM_ARTIFICIAL_POLYGON" } };
  }
  if (result.exclusion) result.exclusion.properties.uncertain = result.exclusion.properties.verifiedFootprint !== true;
  return result.entry || result.exclusion ? result : undefined;
}

async function* featureLines(path: string, receipt: GeographicImportReceipt): AsyncGenerator<unknown> {
  const file = await stat(path); if (!file.isFile() || file.size !== receipt.featureByteSize) throw new Error("Feature bytes differ from their receipt");
  const digest = createHash("sha256"); let pending = Buffer.alloc(0), total = 0;
  for await (const raw of createReadStream(path, { highWaterMark: 64 * 1024 })) {
    const chunk = raw as Buffer; total += chunk.length; if (total > MAX_FEATURE_FILE) throw new Error("Geographic source exceeds its bound");
    digest.update(chunk); pending = Buffer.concat([pending, chunk]);
    let end: number;
    while ((end = pending.indexOf(10)) >= 0) {
      if (end > MAX_FEATURE_BYTES) throw new Error("Geographic feature exceeds 2 MiB");
      const line = pending.subarray(0, end); pending = pending.subarray(end + 1);
      if (line.length) yield JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line)) as unknown;
    }
    if (pending.length > MAX_FEATURE_BYTES) throw new Error("Geographic feature exceeds 2 MiB");
  }
  if (pending.length) throw new Error("Geographic feature stream is truncated");
  if (digest.digest("hex") !== receipt.featureSha256) throw new Error("Geographic feature digest differs from its immutable receipt");
}

export async function importGeographicSearch(pool: pg.Pool, featuresPath: string, rawReceipt: unknown,options:{activate?:boolean}={}) {
  const receipt = Receipt.parse(rawReceipt);
  if(receipt.contract!==`topomare.rockdev.osm-geographic-extraction.v${receipt.schemaVersion}`)
    throw Error('Geographic extraction version and contract disagree');
  if(receipt.schemaVersion===6&&(receipt.counts.waterAreas===undefined||receipt.counts.invalidWaterGeometry!==0))
    throw Error('Water extraction is incomplete; fix invalid or oversized water polygons before importing');
  const classifierSha256 = createHash("sha256").update(await readFile(fileURLToPath(import.meta.url))).digest("hex");
  const snapshotId = `osm-portugal-${receipt.snapshotAt.slice(0, 10)}-${receipt.sourceSha256.slice(0, 12)}-${receipt.featureSha256.slice(0, 12)}-${classifierSha256.slice(0, 12)}`;
  const snapshot = GeographicSearchSnapshotSchema.parse({ snapshotId, sourceUrl: receipt.sourceUrl, sourceSha256: receipt.sourceSha256,
    snapshotAt: new Date(receipt.snapshotAt).toISOString(), license: receipt.license, attribution: receipt.attribution,
    territories: ["MAINLAND", "MADEIRA", "AZORES"] });
  // Validate every input and the complete source digest before expensive SQL.
  // This also catches late large relations without leaving a partial workload.
  let validatedFeatures = 0; const preflightStarted = Date.now();
  for await (const raw of featureLines(featuresPath, receipt)) {
    prepareGeographicFeature(raw, snapshotId); validatedFeatures += 1;
    if (validatedFeatures % 1_000_000 === 0) console.error(JSON.stringify({ event: "geographic-preflight-progress", validatedFeatures,
      elapsedSeconds: (Date.now() - preflightStarted) / 1000 }));
  }
  if (validatedFeatures !== receipt.counts.points + receipt.counts.lines + receipt.counts.areas)
    throw new Error("Geographic source feature count differs from its extraction receipt");
  console.error(JSON.stringify({ event: "geographic-preflight-complete", validatedFeatures, snapshotId,
    elapsedSeconds: (Date.now() - preflightStarted) / 1000 }));
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtextextended('rockdev:geographic-import',0))");
    const exists = await client.query(`SELECT active,coverage FROM rockdev.geographic_search_snapshots WHERE snapshot_id=$1`, [snapshotId]);
    if (exists.rows[0]?.active) throw new Error("This immutable geographic snapshot is already active");
    await client.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,0) ON CONFLICT(snapshot_id) DO NOTHING`, [snapshotId, snapshot.sourceUrl, snapshot.sourceSha256, snapshot.snapshotAt,
      snapshot.license, snapshot.attribution, JSON.stringify({ territories: [], receipt, classifierSha256, state: "IMPORTING", processedFeatures: 0, preparedFeatures: 0 })]);
    const previous = exists.rows[0]?.coverage;
    const resumedThrough = Number(previous?.processedFeatures ?? 0);
    const retainedPrepared = Number(previous?.preparedFeatures ?? 0);
    if (!Number.isSafeInteger(resumedThrough) || resumedThrough < 0 || resumedThrough > validatedFeatures ||
        !Number.isSafeInteger(retainedPrepared) || retainedPrepared < 0 || retainedPrepared > resumedThrough ||
        (previous && (previous.state !== "IMPORTING" || previous.classifierSha256 !== classifierSha256 ||
          JSON.stringify(Receipt.parse(previous.receipt)) !== JSON.stringify(receipt))))
      throw new Error("Retained geographic staging differs from its classifier evidence");
    let batch: GeographicPreparedFeature[] = [], batchBytes = 0, preparedCount = retainedPrepared;
    let processedFeatures = 0, batchEndFeature = resumedThrough, checkpoint = resumedThrough;
    const importStarted = Date.now();
    const flush = async () => {
      if (!batch.length && batchEndFeature === checkpoint) return;
      await client.query("BEGIN");
      try {
        const unique = new Map<string, GeographicPreparedFeature>();
        for (const value of batch) {
          const key = `${String(value.properties.osmType)}:${String(value.properties.osmId)}`, previous = unique.get(key);
          if (!previous || previous.geometryPriority < value.geometryPriority) unique.set(key, value);
        }
        const values = [...unique.values()].map(value => ({ ...value, entry: value.entry ?? null, exclusion: value.exclusion ?? null }));
        const payload = JSON.stringify(values);
        await client.query(`WITH incoming AS (SELECT item FROM jsonb_array_elements($2::jsonb) item), prepared AS (
          SELECT item,ST_SetSRID(ST_GeomFromGeoJSON(item->'geometry'),4326) geom FROM incoming WHERE item->'entry'<>'null'::jsonb)
          INSERT INTO rockdev.geographic_import_entries AS target(snapshot_id,feature_id,name,normalized_name,aliases,search_text,category,locality,territory,location,bounds,importance,properties)
          SELECT $1,item->'entry'->>'featureId',item->'entry'->>'name',rockdev.normalize_search_text(item->'entry'->>'name'),
            ARRAY(SELECT jsonb_array_elements_text(item->'entry'->'aliases')),
            rockdev.normalize_search_text((item->'entry'->>'name')||' '||coalesce((SELECT string_agg(a,' ') FROM jsonb_array_elements_text(item->'entry'->'aliases') a),'')),
            item->'entry'->>'category',item->'entry'->>'locality',item->'entry'->>'territory',
            CASE WHEN GeometryType(geom)='LINESTRING' THEN ST_LineInterpolatePoint(geom,.5) ELSE ST_PointOnSurface(ST_MakeValid(geom)) END,
            nullif(item->'entry'->'bounds','null'::jsonb),(item->'entry'->>'importance')::real,
            (item->'properties')||jsonb_build_object('geometryPriority',(item->>'geometryPriority')::int)
          FROM prepared WHERE NOT ST_IsEmpty(geom)
          ON CONFLICT(snapshot_id,feature_id) DO UPDATE SET location=EXCLUDED.location,bounds=EXCLUDED.bounds,properties=EXCLUDED.properties
          WHERE coalesce((target.properties->>'geometryPriority')::int,0)<(EXCLUDED.properties->>'geometryPriority')::int`, [snapshotId, payload]);
        await client.query(`WITH incoming AS (SELECT item FROM jsonb_array_elements($2::jsonb) item), prepared AS (
          SELECT item,ST_SetSRID(ST_GeomFromGeoJSON(item->'geometry'),4326) geom FROM incoming WHERE item->'exclusion'<>'null'::jsonb), surfaces AS (
          SELECT item,ST_Multi(ST_CollectionExtract(ST_MakeValid(CASE WHEN item->'exclusion'->>'bufferMetres' IS NULL THEN geom
            ELSE ST_Buffer(geom::geography,(item->'exclusion'->>'bufferMetres')::double precision)::geometry END),3)) geom FROM prepared)
          INSERT INTO rockdev.geographic_import_exclusions AS target(snapshot_id,feature_id,kind,geometry,properties)
          SELECT $1,'osm:'||(item->'properties'->>'osmType')||':'||(item->'properties'->>'osmId'),item->'exclusion'->>'kind',geom,
            (item->'exclusion'->'properties')||jsonb_build_object('geometryPriority',(item->>'geometryPriority')::int)
          FROM surfaces WHERE NOT ST_IsEmpty(geom) ON CONFLICT(snapshot_id,feature_id) DO UPDATE
            SET kind=EXCLUDED.kind,geometry=EXCLUDED.geometry,properties=EXCLUDED.properties
            WHERE coalesce((target.properties->>'geometryPriority')::int,0)<(EXCLUDED.properties->>'geometryPriority')::int`, [snapshotId, payload]);
        await client.query(`UPDATE rockdev.geographic_search_snapshots SET coverage=$2::jsonb WHERE snapshot_id=$1 AND NOT active`,
          [snapshotId, JSON.stringify({ territories: [], receipt, classifierSha256, state: "IMPORTING",
            processedFeatures: batchEndFeature, preparedFeatures: preparedCount })]);
        await client.query("COMMIT");
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      batch = []; batchBytes = 0; checkpoint = batchEndFeature;
    };
    for await (const raw of featureLines(featuresPath, receipt)) {
      processedFeatures += 1;
      if (processedFeatures <= resumedThrough) continue;
      const prepared = prepareGeographicFeature(raw, snapshotId);
      if (prepared) {
        const bytes = Buffer.byteLength(JSON.stringify(prepared));
        if (batchBytes + bytes > 4 * 1024 ** 2) await flush();
        batch.push(prepared); batchBytes += bytes; preparedCount += 1;
      }
      batchEndFeature = processedFeatures;
      if (processedFeatures % 100_000 === 0) console.error(JSON.stringify({ event: "geographic-import-progress", processedFeatures, preparedFeatures: preparedCount,
        resumedThrough, elapsedSeconds: (Date.now() - importStarted) / 1000 }));
      if (batch.length >= 250 || processedFeatures % 10_000 === 0) await flush();
    }
    await flush();
    await client.query("ANALYZE rockdev.geographic_import_entries; ANALYZE rockdev.geographic_import_exclusions");
    // Nearest locality is explicitly labelled 'near'; it is never a fabricated administrative containment.
    await client.query(`UPDATE rockdev.geographic_import_entries entry SET locality=nearby.name,
      properties=entry.properties||jsonb_build_object('localityRelation','NEAR') FROM (
        SELECT item.feature_id,(SELECT locality.name FROM rockdev.geographic_import_entries locality
          WHERE locality.snapshot_id=$1 AND locality.territory=item.territory AND locality.category IN ('city','town','village','hamlet')
            AND locality.feature_id<>item.feature_id AND locality.location && ST_Expand(item.location,.2)
            AND ST_DWithin(locality.location::geography,item.location::geography,15000)
          ORDER BY locality.location<->item.location LIMIT 1) name
        FROM rockdev.geographic_import_entries item WHERE item.snapshot_id=$1 AND item.locality IS NULL AND item.category NOT IN ('country','city','town','village','hamlet')) nearby
      WHERE entry.snapshot_id=$1 AND entry.feature_id=nearby.feature_id AND nearby.name IS NOT NULL`, [snapshotId]);
    const counts = await client.query<{ territory: string; count: string }>(`SELECT territory,count(*)::text FROM rockdev.geographic_import_entries WHERE snapshot_id=$1 GROUP BY territory`, [snapshotId]);
    const byTerritory = Object.fromEntries(counts.rows.map(row => [row.territory, Number(row.count)]));
    for (const territory of snapshot.territories) if ((byTerritory[territory] ?? 0) < 100) throw new Error(`Geographic import lacks verified ${territory} coverage`);
    const count = Object.values(byTerritory).reduce((sum, value) => sum + value, 0);
    if(receipt.schemaVersion===6){
      const water=await client.query<{count:string;invalid:string}>(`SELECT count(*)::text count,count(*) FILTER(WHERE NOT ST_IsValid(geometry) OR ST_IsEmpty(geometry))::text invalid
        FROM rockdev.geographic_import_exclusions WHERE snapshot_id=$1 AND kind='WATER'`,[snapshotId]);
      if(Number(water.rows[0]!.count)!==receipt.counts.waterAreas||Number(water.rows[0]!.invalid)!==0)
        throw Error('Water import differs from the complete extraction receipt; no policy snapshot was activated');
    }
    await client.query("BEGIN");
    try {
      await client.query("SET LOCAL statement_timeout='30min'");
      await client.query(`INSERT INTO rockdev.geographic_search_entries(snapshot_id,feature_id,name,normalized_name,aliases,search_text,category,locality,territory,location,bounds,importance,properties)
        SELECT snapshot_id,feature_id,name,normalized_name,aliases,search_text,category,locality,territory,location,bounds,importance,properties
        FROM rockdev.geographic_import_entries WHERE snapshot_id=$1`, [snapshotId]);
      await client.query(`INSERT INTO rockdev.discovery_exclusion_features(snapshot_id,feature_id,kind,geometry,properties)
        SELECT snapshot_id,feature_id,kind,geometry,properties FROM rockdev.geographic_import_exclusions WHERE snapshot_id=$1`, [snapshotId]);
      if(options.activate!==false)await client.query("UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active");
      await client.query(`UPDATE rockdev.geographic_search_snapshots SET active=$4,entry_count=$2,coverage=$3::jsonb WHERE snapshot_id=$1`,
        [snapshotId, count, JSON.stringify({ territories: snapshot.territories, counts: byTerritory, receipt, classifierSha256, state: "READY" }),options.activate!==false]);
      if(receipt.schemaVersion===6)await client.query(`INSERT INTO rockdev.discovery_water_snapshots(snapshot_id,source_sha256,receipt,territories)
        VALUES($1,$2,$3,$4)`,[snapshotId,receipt.sourceSha256,JSON.stringify(receipt),snapshot.territories]);
      await client.query("DELETE FROM rockdev.geographic_import_entries WHERE snapshot_id=$1", [snapshotId]);
      await client.query("DELETE FROM rockdev.geographic_import_exclusions WHERE snapshot_id=$1", [snapshotId]);
      await client.query("COMMIT");
    } catch (error) { await client.query("ROLLBACK"); throw error; }
    const exclusions = Number((await client.query("SELECT count(*)::text count FROM rockdev.discovery_exclusion_features WHERE snapshot_id=$1", [snapshotId])).rows[0].count);
    return { snapshot, count, exclusions, counts: byTerritory };
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtextextended('rockdev:geographic-import',0))").catch(() => undefined); client.release();
  }
}

async function main() {
  const args = process.argv.slice(2), get = (flag: string) => { const index = args.indexOf(flag); if (index < 0 || !args[index + 1]) throw new Error(`Missing ${flag}`); return resolve(args[index + 1]!); };
  const source = get("--features"), receiptPath = get("--receipt"), metadata = await stat(receiptPath);
  if (!metadata.isFile() || metadata.size > 1024 ** 2) throw new Error("Geographic receipt exceeds its bound");
  const connectionString = process.env.ROCKDEV_GEOGRAPHIC_DATABASE_URL;
  if (!connectionString) throw new Error("Set ROCKDEV_GEOGRAPHIC_DATABASE_URL for the owned Rockdev database");
  const pool = new pg.Pool({ connectionString, max: 1, statement_timeout: 600_000 });
  try { console.log(JSON.stringify(await importGeographicSearch(pool, source, JSON.parse(await readFile(receiptPath, "utf8")),{activate:!args.includes('--prepare')}))); }
  finally { await pool.end(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void main().catch(error => { console.error(error instanceof Error ? error.message : "Geographic import failed"); process.exitCode = 1; });
