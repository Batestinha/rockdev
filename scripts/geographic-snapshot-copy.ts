import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, mkdir, open, realpath, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { Transform, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import pg from "pg";
import { from as copyFrom, to as copyTo } from "pg-copy-streams";
import { z } from "zod";
import { canonicalJson, GeographicSearchSnapshotSchema } from "@topomare/rockdev-contracts";

const MAXIMUM_FILE = 8 * 1024 ** 3, MAXIMUM_PAYLOAD = 32 * 1024 ** 3;
const Sha = z.string().regex(/^[a-f0-9]{64}$/u), Count = z.number().int().nonnegative().max(20_000_000);
const TerritoryCounts = z.object({ MAINLAND: Count.min(100), MADEIRA: Count.min(100), AZORES: Count.min(100) }).strict();
const ExclusionCounts = z.object({ BUILDING: Count, PAVED_AREA: Count, ROAD_SURFACE: Count, ARTIFICIAL_STRUCTURE: Count,SETTLEMENT:Count.optional(),WATER:Count.optional() }).strict();
const Extraction = z.object({ schemaVersion:z.union([z.literal(5),z.literal(6)]),contract:z.enum(['topomare.rockdev.osm-geographic-extraction.v5','topomare.rockdev.osm-geographic-extraction.v6']),
  sourceUrl: z.string().url(), sourceSha256: Sha, sourceByteSize: z.number().int().positive().max(1024 ** 3),
  snapshotAt: z.string().datetime(), license: z.literal("ODbL-1.0"), attribution: z.string().max(500),
  featureSha256: Sha, featureByteSize: z.number().int().positive().max(12 * 1024 ** 3),
  counts: z.object({ points: Count, lines: Count, areas: Count, invalidGeometry: Count, oversizedGeometry: Count,waterAreas:Count.optional(),invalidWaterGeometry:Count.optional() }).strict(),
  implementationSha256: Sha,
}).strict();
const Coverage = z.object({ state: z.literal("READY"),
  territories: z.array(z.enum(["MAINLAND", "MADEIRA", "AZORES"])).length(3).refine(values => new Set(values).size === 3),
  counts: TerritoryCounts, receipt: Extraction, classifierSha256: Sha }).strict();
const Source = z.object({ snapshot: GeographicSearchSnapshotSchema, coverage: Coverage,
  entryCount: Count.min(300), createdAt: z.string().datetime() }).strict().superRefine((value, ctx) => {
  const { snapshot, coverage } = value;
  const expectedId = `osm-portugal-${coverage.receipt.snapshotAt.slice(0,10)}-${coverage.receipt.sourceSha256.slice(0,12)}-${coverage.receipt.featureSha256.slice(0,12)}-${coverage.classifierSha256.slice(0,12)}`;
  if (snapshot.snapshotId !== expectedId || snapshot.sourceSha256 !== coverage.receipt.sourceSha256 ||
      snapshot.sourceUrl !== coverage.receipt.sourceUrl || snapshot.license !== coverage.receipt.license ||
      snapshot.attribution !== coverage.receipt.attribution || snapshot.snapshotAt !== new Date(coverage.receipt.snapshotAt).toISOString() ||
      canonicalJson([...snapshot.territories].sort()) !== canonicalJson([...coverage.territories].sort()) ||
      value.entryCount !== Object.values(coverage.counts).reduce((sum, count) => sum + count, 0)) {
    ctx.addIssue({ code: "custom", message: "Geographic COPY source differs from its original classifier and extraction evidence" });
  }
});
const FileBinding = z.object({ fileName: z.string().regex(/^[a-z][a-z0-9.-]{0,99}\.copy\.gz$/u),
  sha256: Sha, byteSize: z.number().int().positive().max(MAXIMUM_FILE), payloadSha256: Sha,
  payloadByteSize: z.number().int().nonnegative().max(MAXIMUM_PAYLOAD) }).strict();
export const GeographicCopyReceiptSchema = z.object({ schemaVersion:z.union([z.literal(1),z.literal(2)]),
  contract:z.enum(['topomare.rockdev.geographic-copy.v1','topomare.rockdev.geographic-copy.v2']),format: z.literal("POSTGRES_COPY_TEXT_UTF8_GZIP"),
  columnContract: z.literal("GEOGRAPHIC_ENTRIES_13_EXCLUSIONS_5_EWKB_NDR_V1"), source: Source,
  exportedAt: z.string().datetime(), postgresVersion: z.string().regex(/^\d+(?:\.\d+)*$/u),
  postgisVersion: z.string().min(1).max(120), implementationSha256: Sha,
  exclusionCounts: ExclusionCounts,
  files: z.object({ entries: FileBinding, exclusions: FileBinding }).strict(),
}).strict().superRefine((value, ctx) => {
  if (value.files.entries.fileName === value.files.exclusions.fileName) ctx.addIssue({ code: "custom", message: "Geographic COPY files must be distinct" });
  const receipt=value.source.coverage.receipt;
  if(value.contract!==`topomare.rockdev.geographic-copy.v${value.schemaVersion}`||receipt.contract!==`topomare.rockdev.osm-geographic-extraction.v${receipt.schemaVersion}`||
    receipt.schemaVersion===6&&(value.schemaVersion!==2||receipt.counts.invalidWaterGeometry!==0||receipt.counts.waterAreas!==(value.exclusionCounts.WATER??0)))
    ctx.addIssue({code:'custom',message:'Water inventory differs from its complete extraction evidence'});
});
export type GeographicCopyReceipt = z.infer<typeof GeographicCopyReceiptSchema>;

// SQL and columns are implementation constants, never fields supplied by a bundle.
const ENTRY_COLUMNS = "snapshot_id,feature_id,name,normalized_name,aliases,search_text,category,locality,territory,location,bounds,importance,properties";
const EXCLUSION_COLUMNS = "snapshot_id,feature_id,kind,geometry,properties";
const ENTRY_SELECT = "snapshot_id,feature_id,name,normalized_name,aliases,search_text,category,locality,territory,encode(ST_AsEWKB(location,'NDR'),'hex'),bounds,importance,properties";
const EXCLUSION_SELECT = "snapshot_id,feature_id,kind,encode(ST_AsEWKB(geometry,'NDR'),'hex'),properties";
const COPY_OUT = {
  entries: `COPY (SELECT ${ENTRY_SELECT} FROM rockdev.geographic_search_entries WHERE snapshot_id=current_setting('rockdev.copy_snapshot') ORDER BY feature_id COLLATE "C") TO STDOUT WITH (FORMAT text,ENCODING 'UTF8')`,
  exclusions: `COPY (SELECT ${EXCLUSION_SELECT} FROM rockdev.discovery_exclusion_features WHERE snapshot_id=current_setting('rockdev.copy_snapshot') ORDER BY feature_id COLLATE "C") TO STDOUT WITH (FORMAT text,ENCODING 'UTF8')`,
};
const COPY_IN = {
  entries: `COPY geographic_copy_entries (${ENTRY_COLUMNS}) FROM STDIN WITH (FORMAT text,ENCODING 'UTF8')`,
  exclusions: `COPY geographic_copy_exclusions (${EXCLUSION_COLUMNS}) FROM STDIN WITH (FORMAT text,ENCODING 'UTF8')`,
};
type CopyKind = keyof typeof COPY_OUT;
const kinds: CopyKind[] = ["entries", "exclusions"];

class DigestStream extends Transform {
  readonly hash = createHash("sha256"); byteSize = 0;
  constructor(readonly maximum: number) { super({ highWaterMark: 256 * 1024 }); }
  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null, data?: Buffer) => void) {
    this.byteSize += chunk.length;
    if (this.byteSize > this.maximum) { done(new Error("Geographic COPY data exceeds its size bound")); return; }
    this.hash.update(chunk); done(null, chunk);
  }
  digest() { return { sha256: this.hash.digest("hex"), byteSize: this.byteSize }; }
}
const discard = () => new Writable({ write(_chunk, _encoding, done) { done(); } });

async function sourceRow(client: pg.PoolClient, snapshotId: string, requireActive: boolean) {
  const result = await client.query(`SELECT snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,created_at,active
    FROM rockdev.geographic_search_snapshots WHERE snapshot_id=$1`, [snapshotId]);
  const row = result.rows[0];
  if (!row || (requireActive && !row.active)) throw new Error("Only the exact active READY geographic snapshot can be exported or replayed");
  return Source.parse({ snapshot: { snapshotId: row.snapshot_id, sourceUrl: row.source_url, sourceSha256: row.source_sha256,
    snapshotAt: new Date(row.snapshot_at).toISOString(), license: row.license, attribution: row.attribution, territories: row.coverage.territories },
    coverage: row.coverage, entryCount: Number(row.entry_count), createdAt: new Date(row.created_at).toISOString() });
}
async function scope(client: pg.PoolClient, snapshotId: string) {
  await client.query("SET LOCAL statement_timeout='30min'; SET LOCAL extra_float_digits=3; SET LOCAL DateStyle='ISO'; SET LOCAL client_encoding='UTF8'");
  await client.query("SELECT set_config('rockdev.copy_snapshot',$1,true)", [snapshotId]);
}
async function directory(path: string) {
  if (!isAbsolute(path) || await realpath(path) !== path) throw new Error("Geographic COPY directory must be absolute and contain no symlinks");
}
async function durableDirectory(path: string) {
  const descriptor = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await descriptor.sync(); } finally { await descriptor.close(); }
}
async function countSource(client: pg.PoolClient, staging: boolean) {
  const entries = staging ? "geographic_copy_entries" : "rockdev.geographic_search_entries";
  const exclusions = staging ? "geographic_copy_exclusions" : "rockdev.discovery_exclusion_features";
  const territories = await client.query(`SELECT territory,count(*)::text count FROM ${entries}
    WHERE snapshot_id=current_setting('rockdev.copy_snapshot') GROUP BY territory`);
  const contexts = await client.query(`SELECT kind,count(*)::text count FROM ${exclusions}
    WHERE snapshot_id=current_setting('rockdev.copy_snapshot') GROUP BY kind`);
  return { territories: TerritoryCounts.parse(Object.fromEntries(territories.rows.map(row => [row.territory, Number(row.count)]))),
    exclusions: ExclusionCounts.parse({ BUILDING: 0, PAVED_AREA: 0, ROAD_SURFACE: 0, ARTIFICIAL_STRUCTURE: 0,
      ...Object.fromEntries(contexts.rows.map(row => [row.kind, Number(row.count)])) }) };
}

/** Export classified immutable rows; this function does not interpret OSM or create geographic truth. */
export async function exportGeographicSnapshot(pool: pg.Pool, snapshotId: string, outputDirectory: string, implementationSha256: string): Promise<GeographicCopyReceipt> {
  await mkdir(outputDirectory, { recursive: true, mode: 0o700 }); await directory(outputDirectory);
  const client = await pool.connect();
  const written: string[] = [];
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"); await scope(client, snapshotId);
    const source = await sourceRow(client, snapshotId, true), counts = await countSource(client, false);
    if (canonicalJson(counts.territories) !== canonicalJson(source.coverage.counts)) throw new Error("Geographic source counts differ from activation evidence");
    const versions = (await client.query("SELECT current_setting('server_version_num') postgres,postgis_lib_version() postgis")).rows[0];
    const files = {} as GeographicCopyReceipt["files"];
    for (const kind of kinds) {
      const fileName = `${kind}.copy.gz`, path = join(outputDirectory, fileName), temporary = join(outputDirectory, `.copy-${randomUUID()}`);
      const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      const destination = file.createWriteStream({ autoClose: false });
      try {
        const payload = new DigestStream(MAXIMUM_PAYLOAD), compressed = new DigestStream(MAXIMUM_FILE);
        await pipeline(client.query(copyTo(COPY_OUT[kind])), payload, createGzip({ level: 1 }), compressed, destination);
        await file.sync(); const compressedDigest = compressed.digest(), payloadDigest = payload.digest();
        files[kind] = { fileName, ...compressedDigest, payloadSha256: payloadDigest.sha256, payloadByteSize: payloadDigest.byteSize };
        await link(temporary, path); written.push(path);
      } finally { destination.destroy(); await file.close(); await unlink(temporary).catch(() => undefined); }
    }
    await client.query("COMMIT");
    const version=source.coverage.receipt.schemaVersion===6?2:1;
    const receipt = GeographicCopyReceiptSchema.parse({ schemaVersion:version, contract:`topomare.rockdev.geographic-copy.v${version}`,
      format: "POSTGRES_COPY_TEXT_UTF8_GZIP", columnContract: "GEOGRAPHIC_ENTRIES_13_EXCLUSIONS_5_EWKB_NDR_V1", source,
      exportedAt: new Date().toISOString(), postgresVersion: versions.postgres, postgisVersion: versions.postgis,
      implementationSha256: Sha.parse(implementationSha256), exclusionCounts: counts.exclusions, files });
    const receiptPath = join(outputDirectory, "geographic-copy.receipt.json"), receiptTemporary = join(outputDirectory, `.receipt-${randomUUID()}`);
    const receiptFile = await open(receiptTemporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      await receiptFile.writeFile(canonicalJson(receipt) + "\n"); await receiptFile.sync();
      await link(receiptTemporary, receiptPath); written.push(receiptPath);
    } finally { await receiptFile.close(); await unlink(receiptTemporary).catch(() => undefined); }
    await durableDirectory(outputDirectory); return receipt;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    // Outputs without a receipt are incomplete; only this export's files are removed.
    for (const path of written) await unlink(path).catch(() => undefined);
    throw error;
  } finally { client.release(); }
}

async function verifyCopyFile(path: string, binding: z.infer<typeof FileBinding>, target: Writable) {
  const source = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const stream = source.createReadStream({ autoClose: false, highWaterMark: 256 * 1024 });
  try {
    const before = await source.stat();
    if (!before.isFile() || before.size !== binding.byteSize) throw new Error("Geographic COPY file size differs from its receipt");
    const compressed = new DigestStream(binding.byteSize), payload = new DigestStream(binding.payloadByteSize);
    await pipeline(stream, compressed, createGunzip(), payload, target);
    const after = await source.stat(), compressedDigest = compressed.digest(), payloadDigest = payload.digest();
    if (before.dev !== after.dev || before.ino !== after.ino || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || before.size !== after.size ||
        compressedDigest.sha256 !== binding.sha256 || compressedDigest.byteSize !== binding.byteSize ||
        payloadDigest.sha256 !== binding.payloadSha256 || payloadDigest.byteSize !== binding.payloadByteSize) throw new Error("Geographic COPY bytes differ from immutable evidence");
  } finally { stream.destroy(); await source.close(); }
}

/** Restore one exact classified snapshot. All writes remain private until validation and atomic activation. */
export async function installGeographicSnapshot(pool: pg.Pool, inputDirectory: string, raw: unknown,options:{activate?:boolean}={}) {
  const receipt = GeographicCopyReceiptSchema.parse(raw); await directory(inputDirectory);
  const id = receipt.source.snapshot.snapshotId, client = await pool.connect();
  try {
    await client.query("BEGIN"); await scope(client, id);
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:geographic-import',0))");
    const exists = await client.query("SELECT active FROM rockdev.geographic_search_snapshots WHERE snapshot_id=$1", [id]);
    if (exists.rowCount) {
      const existing = await sourceRow(client, id, options.activate!==false);
      if (canonicalJson(existing) !== canonicalJson(receipt.source)) throw new Error("Existing geographic identity binds different source metadata");
      for (const kind of kinds) {
        await verifyCopyFile(join(inputDirectory, receipt.files[kind].fileName), receipt.files[kind], discard());
        const digest = new DigestStream(MAXIMUM_PAYLOAD);
        await pipeline(client.query(copyTo(COPY_OUT[kind])), digest, discard());
        const actual = digest.digest();
        if (actual.sha256 !== receipt.files[kind].payloadSha256 || actual.byteSize !== receipt.files[kind].payloadByteSize)
          throw new Error("Existing geographic identity binds different classified rows");
      }
      const counts = await countSource(client, false);
      if (canonicalJson(counts.territories) !== canonicalJson(receipt.source.coverage.counts) || canonicalJson(counts.exclusions) !== canonicalJson(receipt.exclusionCounts))
        throw new Error("Existing geographic snapshot counts differ");
      await client.query("COMMIT"); return { snapshotId: id, replayed: true };
    }
    await client.query(`CREATE TEMP TABLE geographic_copy_entries (LIKE rockdev.geographic_search_entries INCLUDING DEFAULTS INCLUDING CONSTRAINTS) ON COMMIT DROP;
      ALTER TABLE geographic_copy_entries ADD PRIMARY KEY(snapshot_id,feature_id);
      CREATE TEMP TABLE geographic_copy_exclusions (LIKE rockdev.discovery_exclusion_features INCLUDING DEFAULTS INCLUDING CONSTRAINTS) ON COMMIT DROP;
      ALTER TABLE geographic_copy_exclusions ADD PRIMARY KEY(snapshot_id,feature_id)`);
    for (const kind of kinds) await verifyCopyFile(join(inputDirectory, receipt.files[kind].fileName), receipt.files[kind], client.query(copyFrom(COPY_IN[kind])));
    const invalid = (await client.query(`SELECT
      (SELECT count(*) FROM geographic_copy_entries WHERE snapshot_id<>$1 OR ST_SRID(location)<>4326 OR GeometryType(location)<>'POINT')+
      (SELECT count(*) FROM geographic_copy_exclusions WHERE snapshot_id<>$1 OR ST_SRID(geometry)<>4326 OR GeometryType(geometry)<>'MULTIPOLYGON') invalid`, [id])).rows[0];
    if (Number(invalid.invalid) !== 0) throw new Error("Geographic COPY rows contain foreign identities or geometry types");
    const counts = await countSource(client, true);
    if (canonicalJson(counts.territories) !== canonicalJson(receipt.source.coverage.counts) || canonicalJson(counts.exclusions) !== canonicalJson(receipt.exclusionCounts))
      throw new Error("Geographic COPY rows do not match mainland, island, or exclusion counts");
    const source = receipt.source, snapshot = source.snapshot;
    await client.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,created_at,active)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,false)`, [id,snapshot.sourceUrl,snapshot.sourceSha256,snapshot.snapshotAt,snapshot.license,snapshot.attribution,
      JSON.stringify(source.coverage),source.entryCount,source.createdAt]);
    await client.query(`INSERT INTO rockdev.geographic_search_entries (${ENTRY_COLUMNS}) SELECT ${ENTRY_COLUMNS} FROM geographic_copy_entries;
      INSERT INTO rockdev.discovery_exclusion_features (${EXCLUSION_COLUMNS}) SELECT ${EXCLUSION_COLUMNS} FROM geographic_copy_exclusions`);
    if(receipt.source.coverage.receipt.schemaVersion===6)await client.query(`INSERT INTO rockdev.discovery_water_snapshots(snapshot_id,source_sha256,receipt,territories)
      VALUES($1,$2,$3,$4)`,[id,snapshot.sourceSha256,canonicalJson(receipt.source.coverage.receipt),snapshot.territories]);
    if(options.activate!==false){
      await client.query("UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active");
      await client.query("UPDATE rockdev.geographic_search_snapshots SET active=true WHERE snapshot_id=$1", [id]);
    }
    await client.query("COMMIT"); return { snapshotId: id, replayed: false };
  } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
  finally { client.release(); }
}
