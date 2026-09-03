import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, rename, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { spawn } from "node:child_process";
import type { Pool, PoolClient } from "pg";
import { canonicalJson } from "@topomare/rockdev-contracts";
import { z } from "zod";
import type { MapPackWorkerConfig } from "./config.js";
import { buildPortableV2, inspectPmtiles, verifyPortableV2 } from "./portable-v2.js";

interface WorkRow {
  id: string;
  imagery_source_id: string;
  source_version: string;
  west: number;
  south: number;
  east: number;
  north: number;
  maximum_zoom: number;
  estimated_tile_count: number;
}

interface RetentionRow {
  id: string;
  file_name: string;
  sha256: string;
  byte_size: string;
  latest_state: "READY" | "EXPIRED";
}

interface PublicationIntentRow {
  file_name: string;
  sha256: string;
  byte_size: string;
}

interface WorkRowV2 {
  id: string;
  requested_at: Date;
  catalog_version: string;
  imagery_source_id: string;
  imagery_source_version: string;
  imagery_sha256: string;
  imagery_byte_size: string;
  geology_source_id: string;
  geology_source_version: string;
  geology_sha256: string;
  geology_byte_size: string;
  west: number;
  south: number;
  east: number;
  north: number;
  payload: unknown;
  payload_sha256: string;
}

const WorkPayloadV2Schema = z.object({
  schemaVersion: z.literal(2),
  workKind: z.literal("BUILD_PORTABLE_IMAGERY_GEOLOGY_V2"),
  packId: z.string().uuid(),
  catalogVersion: z.string().min(1).max(255),
  imagery: z.object({
    sourceId: z.string().min(1).max(255),
    sourceVersion: z.string().min(1).max(255),
    archiveSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    archiveByteSize: z.number().int().positive().safe(),
    archiveUrl: z.string().url(),
    minimumZoom: z.number().int().min(0).max(19),
    maximumZoom: z.number().int().min(0).max(19),
    attribution: z.object({ text: z.string().min(1).max(240), url: z.string().url() }).strict(),
    useRestrictions: z.array(z.literal("NON_COMMERCIAL")).max(1),
  }).strict(),
  geology: z.object({
    sourceId: z.string().min(1).max(255),
    sourceVersion: z.string().min(1).max(255),
    archiveSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    archiveByteSize: z.number().int().positive().safe(),
    archiveUrl: z.string().url(),
    minimumZoom: z.number().int().min(0).max(19),
    maximumZoom: z.number().int().min(0).max(19),
    attribution: z.object({ text: z.string().min(1).max(240), url: z.string().url() }).strict(),
    useRestrictions: z.array(z.literal("NON_COMMERCIAL")).min(1).max(1),
  }).strict(),
}).strict();

const GIBIBYTE = 1_073_741_824;
export const MAXIMUM_MAP_PACK_BYTES = 8 * GIBIBYTE;
export const MAXIMUM_MAP_PACK_STORE_BYTES = 100 * GIBIBYTE;
const PortableFileName = /^rockdev-ortofotos2025-[a-f0-9]{64}\.pmtiles$/u;
const StagingFileName = /^staging-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.part$/u;
const PortableV2FileName = /^rockdev-arrabida-[a-f0-9]{64}\.rockdev-map-pack$/u;
const StagingV2FileName = /^v2-(?:imagery|geology|bundle)-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.part$/u;

export function mapPackExtractionArguments(
  config: Pick<MapPackWorkerConfig, "masterArchive" | "minimumZoom">,
  outputPath: string,
  work: Pick<WorkRow, "west" | "south" | "east" | "north" | "maximum_zoom">,
): string[] {
  return [
    "extract", config.masterArchive, outputPath,
    `--bbox=${work.west},${work.south},${work.east},${work.north}`,
    `--minzoom=${config.minimumZoom}`, `--maxzoom=${work.maximum_zoom}`, "--overfetch=0",
  ];
}

export function maximumMapPackOutputBytes(currentStoreBytes: number): number {
  if (!Number.isSafeInteger(currentStoreBytes) || currentStoreBytes < 0 ||
      currentStoreBytes >= MAXIMUM_MAP_PACK_STORE_BYTES) {
    throw new Error("portable map pack store has no capacity inside its 100 GiB bound");
  }
  return Math.min(MAXIMUM_MAP_PACK_BYTES, MAXIMUM_MAP_PACK_STORE_BYTES - currentStoreBytes);
}

async function mapPackStoreBytes(root: string): Promise<number> {
  const directory = await opendir(root);
  let total = 0;
  let entries = 0;
  try {
    for await (const entry of directory) {
      entries += 1;
      if (entries > 100_000 || !entry.isFile() ||
          (!PortableFileName.test(entry.name) && !StagingFileName.test(entry.name) &&
            !PortableV2FileName.test(entry.name) && !StagingV2FileName.test(entry.name))) {
        throw new Error("portable map pack store contains an unexpected entry");
      }
      const metadata = await lstat(join(root, entry.name));
      if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size < 0 ||
          !Number.isSafeInteger(metadata.size) || total > MAXIMUM_MAP_PACK_STORE_BYTES - metadata.size) {
        throw new Error("portable map pack store is outside its 100 GiB bound");
      }
      total += metadata.size;
    }
  } finally {
    await directory.close().catch(() => undefined);
  }
  return total;
}

async function run(
  command: string,
  arguments_: string[],
  boundedOutput?: { path: string; maximumBytes: number },
): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(command, arguments_, { shell: false, stdio: ["ignore", "ignore", "inherit"] });
    let outputExceeded = false;
    const monitor = boundedOutput ? setInterval(() => {
      void lstat(boundedOutput.path).then((metadata) => {
        if (metadata.size <= boundedOutput.maximumBytes || outputExceeded) return;
        outputExceeded = true;
        child.kill("SIGKILL");
      }).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") child.kill("SIGKILL");
      });
    }, 100) : undefined;
    const finish = () => { if (monitor) clearInterval(monitor); };
    child.once("error", (error) => { finish(); reject(error); });
    child.once("exit", (status, signal) => {
      finish();
      if (outputExceeded) {
        reject(new Error("portable map pack exceeded its 8 GiB artifact or 100 GiB store bound"));
      }
      else if (status === 0) resolvePromise();
      else reject(new Error(`${basename(command)} failed (${status ?? signal ?? "unknown"})`));
    });
  });
}

async function digestFile(path: string, allowEmpty = false): Promise<{ sha256: string; byteSize: number }> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || (!allowEmpty && metadata.size < 1) ||
        metadata.size > MAXIMUM_MAP_PACK_BYTES) {
      throw new Error("portable map pack is outside the 8 GiB artifact bound");
    }
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    return { sha256: digest.digest("hex"), byteSize: metadata.size };
  } finally { await handle.close(); }
}

async function stagingExists(path: string): Promise<boolean> {
  try { return (await lstat(path)).isFile(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export class MapPackWorker {
  constructor(
    private readonly pool: Pool,
    private readonly config: MapPackWorkerConfig,
  ) {}

  async runOnce(): Promise<boolean> {
    const client = await this.pool.connect();
    let work: WorkRow | undefined;
    try {
      if (await this.recoverStaleBuild(client)) return true;
      // Capacity is reclaimed before new work so a steady request stream
      // cannot starve the seven-day retention ledger.
      if (await this.purgeExpired(client)) return true;
      const selected = await client.query<WorkRow>(`
        SELECT request.id, request.imagery_source_id, request.source_version,
               public.ST_XMin(public.Box3D(request.bounds)) AS west,
               public.ST_YMin(public.Box3D(request.bounds)) AS south,
               public.ST_XMax(public.Box3D(request.bounds)) AS east,
               public.ST_YMax(public.Box3D(request.bounds)) AS north,
               request.maximum_zoom, request.estimated_tile_count
        FROM rockdev.map_pack_outbox_work AS outbox
        JOIN rockdev.map_pack_requests AS request ON request.id = outbox.pack_id
        JOIN LATERAL (
          SELECT state FROM rockdev.map_pack_status_events
          WHERE pack_id = request.id ORDER BY id DESC LIMIT 1
        ) AS latest ON true
        WHERE latest.state = 'QUEUED'
        ORDER BY outbox.enqueued_at, outbox.id
        LIMIT 1
      `);
      work = selected.rows[0];
      if (!work) return await this.runV2Once(client);
      const lock = await client.query<{ locked: boolean }>(
        "SELECT pg_try_advisory_lock(hashtextextended($1::text, 0)) AS locked",
        [`rockdev:map-pack:${work.id}`],
      );
      if (!lock.rows[0]?.locked) return false;
      if (work.imagery_source_id !== this.config.expectedImagerySourceId ||
          work.source_version !== this.config.expectedImagerySourceVersion) {
        await client.query(
          `INSERT INTO rockdev.map_pack_status_events (pack_id, state, failure_code, detail)
           VALUES ($1, 'FAILED', 'source_version_mismatch', $2::jsonb)`,
          [work.id, JSON.stringify({
            requestedSourceId: work.imagery_source_id,
            requestedSourceVersion: work.source_version,
            expectedSourceId: this.config.expectedImagerySourceId,
            expectedSourceVersion: this.config.expectedImagerySourceVersion,
          })],
        );
        return true;
      }
      await client.query(
        "INSERT INTO rockdev.map_pack_status_events (pack_id, state) VALUES ($1, 'BUILDING')",
        [work.id],
      );
      await this.build(client, work);
      return true;
    } finally {
      if (work) {
        await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text, 0))", [
          `rockdev:map-pack:${work.id}`,
        ]).catch(() => undefined);
      }
      client.release();
    }
  }

  private async runV2Once(client: PoolClient): Promise<boolean> {
    if (!this.config.geologyArchive) return false;
    if (await this.recoverStaleV2Build(client)) return true;
    if (await this.purgeExpiredV2(client)) return true;
    const selected = await client.query<WorkRowV2>(`
      SELECT request.id, request.requested_at, request.catalog_version,
             request.imagery_source_id, request.imagery_source_version,
             request.imagery_sha256, request.imagery_byte_size,
             request.geology_source_id, request.geology_source_version,
             request.geology_sha256, request.geology_byte_size,
             public.ST_XMin(public.Box3D(request.bounds)) AS west,
             public.ST_YMin(public.Box3D(request.bounds)) AS south,
             public.ST_XMax(public.Box3D(request.bounds)) AS east,
             public.ST_YMax(public.Box3D(request.bounds)) AS north,
             outbox.payload, outbox.payload_sha256
      FROM rockdev.map_pack_outbox_work_v2 AS outbox
      JOIN rockdev.map_pack_requests_v2 AS request ON request.id = outbox.pack_id
      JOIN LATERAL (
        SELECT state FROM rockdev.map_pack_status_events_v2
        WHERE pack_id = request.id ORDER BY id DESC LIMIT 1
      ) AS latest ON true
      WHERE latest.state = 'QUEUED'
      ORDER BY outbox.enqueued_at, outbox.id
      LIMIT 1
    `);
    const work = selected.rows[0];
    if (!work) return false;
    const lockKey = `rockdev:map-pack-v2:${work.id}`;
    const lock = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtextextended($1::text, 0)) AS locked",
      [lockKey],
    );
    if (!lock.rows[0]?.locked) return false;
    try {
      const payload = WorkPayloadV2Schema.parse(work.payload);
      const payloadDigest = createHash("sha256").update(canonicalJson(payload)).digest("hex");
      if (payloadDigest !== work.payload_sha256 || payload.packId !== work.id ||
          payload.catalogVersion !== work.catalog_version ||
          payload.imagery.sourceId !== work.imagery_source_id ||
          payload.imagery.sourceVersion !== work.imagery_source_version ||
          payload.imagery.archiveSha256 !== work.imagery_sha256 ||
          payload.imagery.archiveByteSize !== Number(work.imagery_byte_size) ||
          payload.geology.sourceId !== work.geology_source_id ||
          payload.geology.sourceVersion !== work.geology_source_version ||
          payload.geology.archiveSha256 !== work.geology_sha256 ||
          payload.geology.archiveByteSize !== Number(work.geology_byte_size)) {
        await this.failV2(client, work.id, "work_binding_mismatch");
        return true;
      }
      await client.query(
        "INSERT INTO rockdev.map_pack_status_events_v2 (pack_id, state) VALUES ($1, 'BUILDING')",
        [work.id],
      );
      await this.buildV2(client, work, payload, this.config.geologyArchive);
      return true;
    } catch (error) {
      const latest = await client.query<{ state: string }>(`
        SELECT state FROM rockdev.map_pack_status_events_v2
        WHERE pack_id = $1 ORDER BY id DESC LIMIT 1
      `, [work.id]);
      if (latest.rows[0]?.state === "QUEUED") {
        await this.failV2(client, work.id, "work_contract_invalid", error);
        return true;
      }
      throw error;
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text, 0))", [lockKey])
        .catch(() => undefined);
    }
  }

  private async buildV2(
    client: PoolClient,
    work: WorkRowV2,
    payload: z.infer<typeof WorkPayloadV2Schema>,
    geologyArchive: string,
  ): Promise<void> {
    const names = this.v2StagingNames(work.id);
    const paths = names.map((name) => join(this.config.dataRoot, name));
    let publicationPrepared = false;
    try {
      if ((await Promise.all(paths.map(stagingExists))).some(Boolean)) {
        throw new Error("portable v2 staging exists before a new build");
      }
      const [imageryMaster, geologyMaster] = await Promise.all([
        inspectPmtiles(this.config.masterArchive),
        inspectPmtiles(geologyArchive),
      ]);
      if (imageryMaster.sha256 !== work.imagery_sha256 ||
          imageryMaster.byteSize !== Number(work.imagery_byte_size) ||
          geologyMaster.sha256 !== work.geology_sha256 ||
          geologyMaster.byteSize !== Number(work.geology_byte_size)) {
        throw new Error("portable v2 source archive differs from its catalog binding");
      }
      await run(this.config.pmtilesExecutable, ["verify", this.config.masterArchive]);
      await run(this.config.pmtilesExecutable, ["verify", geologyArchive]);
      const bounds = `${work.west},${work.south},${work.east},${work.north}`;
      await run(this.config.pmtilesExecutable, [
        "extract", this.config.masterArchive, paths[0]!, `--bbox=${bounds}`,
        `--minzoom=${payload.imagery.minimumZoom}`,
        `--maxzoom=${payload.imagery.maximumZoom}`, "--overfetch=0",
      ], { path: paths[0]!, maximumBytes: MAXIMUM_MAP_PACK_BYTES });
      await run(this.config.pmtilesExecutable, [
        "extract", geologyArchive, paths[1]!, `--bbox=${bounds}`,
        `--minzoom=${payload.geology.minimumZoom}`,
        `--maxzoom=${payload.geology.maximumZoom}`, "--overfetch=0",
      ], { path: paths[1]!, maximumBytes: MAXIMUM_MAP_PACK_BYTES });
      await run(this.config.pmtilesExecutable, ["verify", paths[0]!]);
      await run(this.config.pmtilesExecutable, ["verify", paths[1]!]);
      const built = await buildPortableV2({
        outputPath: paths[2]!,
        catalogVersion: work.catalog_version,
        bounds: { west: work.west, south: work.south, east: work.east, north: work.north },
        createdAt: work.requested_at.toISOString(),
        imagery: {
          sourceId: work.imagery_source_id,
          sourceVersion: work.imagery_source_version,
          role: "IMAGERY_BASEMAP",
          path: "maps/imagery.pmtiles",
          filePath: paths[0]!,
          attribution: payload.imagery.attribution,
          useRestrictions: payload.imagery.useRestrictions,
        },
        geology: {
          sourceId: work.geology_source_id,
          sourceVersion: work.geology_source_version,
          role: "GEOLOGY_OVERLAY",
          path: "maps/geology.pmtiles",
          filePath: paths[1]!,
          attribution: payload.geology.attribution,
          useRestrictions: payload.geology.useRestrictions,
        },
      });
      const verified = await verifyPortableV2(paths[2]!);
      if (canonicalJson(verified.manifest) !== canonicalJson(built.manifest)) {
        throw new Error("portable v2 reread manifest differs from the assembled manifest");
      }
      const fileName = `rockdev-arrabida-${verified.outerSha256}.rockdev-map-pack`;
      await client.query(`
        INSERT INTO rockdev.map_pack_bundle_manifests_v2 (
          pack_id, contract, canonical_manifest, manifest_sha256, entry_names,
          imagery_header, geology_header, usage_class, verified_at
        ) VALUES ($1, 'topomare.rockdev.map-pack.v2', $2::jsonb, $3,
          ARRAY['manifest.json','maps/imagery.pmtiles','maps/geology.pmtiles']::text[],
          $4::jsonb, $5::jsonb, 'NON_COMMERCIAL', clock_timestamp())
      `, [work.id, JSON.stringify(verified.manifest), verified.manifestSha256,
        JSON.stringify(verified.manifest.sources[0].header),
        JSON.stringify(verified.manifest.sources[1].header)]);
      await client.query(`
        INSERT INTO rockdev.map_pack_publication_intents_v2 (
          pack_id, manifest_sha256, file_name, outer_sha256,
          outer_byte_size, reread_sha256
        ) VALUES ($1,$2,$3,$4,$5,$4)
      `, [work.id, verified.manifestSha256, fileName,
        verified.outerSha256, verified.outerByteSize]);
      publicationPrepared = true;
      const finalPath = join(this.config.dataRoot, fileName);
      if (await stagingExists(finalPath)) {
        const existing = await verifyPortableV2(finalPath);
        if (existing.outerSha256 !== verified.outerSha256 ||
            existing.outerByteSize !== verified.outerByteSize) {
          throw new Error("portable v2 content-addressed final path contains different bytes");
        }
      } else {
        await rename(paths[2]!, finalPath);
      }
      await this.removeV2FilesWithEvidence(client, work.id, paths, "STAGING");
      await client.query(`
        INSERT INTO rockdev.map_pack_status_events_v2 (
          pack_id, state, outer_byte_size, outer_sha256, file_name,
          manifest_sha256, expires_at
        ) VALUES ($1,'READY',$2,$3,$4,$5,clock_timestamp() + interval '7 days')
      `, [work.id, verified.outerByteSize, verified.outerSha256,
        fileName, verified.manifestSha256]);
    } catch (error) {
      if (publicationPrepared) throw error;
      await this.removeV2FilesWithEvidence(client, work.id, paths, "STAGING");
      await this.failV2(client, work.id, "build_failed", error);
    }
  }

  private async recoverStaleV2Build(client: PoolClient): Promise<boolean> {
    if (!this.config.geologyArchive) return false;
    const selected = await client.query<{ id: string }>(`
      SELECT request.id
      FROM rockdev.map_pack_requests_v2 AS request
      JOIN LATERAL (
        SELECT state, recorded_at FROM rockdev.map_pack_status_events_v2
        WHERE pack_id = request.id ORDER BY id DESC LIMIT 1
      ) AS latest ON true
      WHERE latest.state = 'BUILDING'
        AND latest.recorded_at < clock_timestamp() - interval '2 hours'
      ORDER BY latest.recorded_at, request.id LIMIT 1
    `);
    const work = selected.rows[0];
    if (!work) return false;
    const lockKey = `rockdev:map-pack-v2:${work.id}`;
    const lock = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtextextended($1::text, 0)) AS locked", [lockKey],
    );
    if (!lock.rows[0]?.locked) return false;
    try {
      const intent = await client.query<{
        file_name: string; outer_sha256: string; outer_byte_size: string; manifest_sha256: string;
      }>(`
        SELECT file_name, outer_sha256, outer_byte_size, manifest_sha256
        FROM rockdev.map_pack_publication_intents_v2 WHERE pack_id = $1
      `, [work.id]);
      const names = this.v2StagingNames(work.id);
      const paths = names.map((name) => join(this.config.dataRoot, name));
      if (!intent.rows[0]) {
        await this.removeV2FilesWithEvidence(client, work.id, paths, "STAGING");
        await this.failV2(client, work.id, "stale_build");
        return true;
      }
      const binding = intent.rows[0];
      const finalPath = join(this.config.dataRoot, binding.file_name);
      if (!(await stagingExists(finalPath))) {
        if (!(await stagingExists(paths[2]!))) {
          await this.failV2(client, work.id, "publication_missing");
          return true;
        }
        const staged = await verifyPortableV2(paths[2]!);
        if (staged.outerSha256 !== binding.outer_sha256 ||
            staged.outerByteSize !== Number(binding.outer_byte_size) ||
            staged.manifestSha256 !== binding.manifest_sha256) {
          await this.failV2(client, work.id, "publication_integrity");
          return true;
        }
        await rename(paths[2]!, finalPath);
      }
      const verified = await verifyPortableV2(finalPath);
      if (verified.outerSha256 !== binding.outer_sha256 ||
          verified.outerByteSize !== Number(binding.outer_byte_size) ||
          verified.manifestSha256 !== binding.manifest_sha256) {
        await this.failV2(client, work.id, "publication_integrity");
        return true;
      }
      await this.removeV2FilesWithEvidence(client, work.id, paths, "STAGING");
      await client.query(`
        INSERT INTO rockdev.map_pack_status_events_v2 (
          pack_id, state, outer_byte_size, outer_sha256, file_name,
          manifest_sha256, expires_at
        ) VALUES ($1,'READY',$2,$3,$4,$5,clock_timestamp() + interval '7 days')
      `, [work.id, verified.outerByteSize, verified.outerSha256,
        binding.file_name, verified.manifestSha256]);
      return true;
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text, 0))", [lockKey]);
    }
  }

  private async purgeExpiredV2(client: PoolClient): Promise<boolean> {
    const selected = await client.query<{
      id: string; file_name: string; outer_sha256: string; outer_byte_size: string; state: string;
    }>(`
      SELECT request.id, ready.file_name, ready.outer_sha256, ready.outer_byte_size,
             latest.state
      FROM rockdev.map_pack_requests_v2 AS request
      JOIN rockdev.map_pack_status_events_v2 AS ready
        ON ready.pack_id = request.id AND ready.state = 'READY'
      JOIN LATERAL (
        SELECT state FROM rockdev.map_pack_status_events_v2
        WHERE pack_id = request.id ORDER BY id DESC LIMIT 1
      ) AS latest ON true
      WHERE latest.state IN ('READY','EXPIRED') AND ready.expires_at <= clock_timestamp()
      ORDER BY ready.expires_at, request.id LIMIT 1
    `);
    const pack = selected.rows[0];
    if (!pack) return false;
    if (pack.state === "READY") {
      await client.query(
        "INSERT INTO rockdev.map_pack_status_events_v2 (pack_id, state) VALUES ($1, 'EXPIRED')",
        [pack.id],
      );
    }
    const references = await client.query<{ count: string }>(`
      SELECT count(*)::text AS count
      FROM rockdev.map_pack_status_events_v2 AS ready
      JOIN LATERAL (
        SELECT state FROM rockdev.map_pack_status_events_v2
        WHERE pack_id = ready.pack_id ORDER BY id DESC LIMIT 1
      ) AS latest ON true
      WHERE ready.state = 'READY' AND ready.file_name = $1 AND ready.pack_id <> $2
        AND latest.state = 'READY' AND ready.expires_at > clock_timestamp()
    `, [pack.file_name, pack.id]);
    if (Number(references.rows[0]?.count ?? 0) === 0) {
      const path = join(this.config.dataRoot, pack.file_name);
      await this.removeV2FilesWithEvidence(
        client, pack.id, [path], "PORTABLE_V2", pack.outer_sha256,
      );
    }
    await client.query(
      "INSERT INTO rockdev.map_pack_status_events_v2 (pack_id, state) VALUES ($1, 'PURGED')",
      [pack.id],
    );
    return true;
  }

  private async failV2(
    client: PoolClient,
    packId: string,
    failureCode: string,
    error?: unknown,
  ): Promise<void> {
    await client.query(`
      INSERT INTO rockdev.map_pack_status_events_v2 (pack_id, state, failure_code, detail)
      VALUES ($1,'FAILED',$2,$3::jsonb)
    `, [packId, failureCode, JSON.stringify(error instanceof Error
      ? { message: error.message.slice(0, 1_000) } : {})]);
  }

  private v2StagingNames(packId: string): [string, string, string] {
    return [
      `v2-imagery-${packId}.part`,
      `v2-geology-${packId}.part`,
      `v2-bundle-${packId}.part`,
    ];
  }

  private async removeV2FilesWithEvidence(
    client: PoolClient,
    packId: string,
    paths: string[],
    objectKind: "STAGING" | "PORTABLE_V2",
    outerSha256?: string,
  ): Promise<void> {
    const present: { path: string; name: string; size: number }[] = [];
    for (const path of paths) {
      try {
        const metadata = await lstat(path);
        if (!metadata.isFile() || metadata.isSymbolicLink() || !Number.isSafeInteger(metadata.size)) {
          throw new Error("portable v2 retention target is not a regular bounded file");
        }
        present.push({ path, name: basename(path), size: metadata.size });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    if (present.length === 0) return;
    const names = present.map((entry) => entry.name).sort();
    const nameDigest = createHash("sha256").update(canonicalJson(names)).digest("hex");
    const byteSize = present.reduce((total, entry) => total + entry.size, 0);
    const detail = { names, acknowledgedBy: "map-pack-worker" };
    await client.query(`
      INSERT INTO rockdev.map_pack_retention_evidence_v2 (
        pack_id, object_kind, phase, object_name_sha256, outer_sha256, byte_size, detail
      ) VALUES ($1,$2,'SCHEDULED',$3,$4,$5,$6::jsonb)
      ON CONFLICT (pack_id, object_kind, phase) DO NOTHING
    `, [packId, objectKind, nameDigest, outerSha256 ?? null, byteSize, JSON.stringify(detail)]);
    for (const entry of present) await unlink(entry.path);
    await client.query(`
      INSERT INTO rockdev.map_pack_retention_evidence_v2 (
        pack_id, object_kind, phase, object_name_sha256, outer_sha256, byte_size, detail
      ) VALUES ($1,$2,'ACKNOWLEDGED',$3,$4,$5,$6::jsonb)
      ON CONFLICT (pack_id, object_kind, phase) DO NOTHING
    `, [packId, objectKind, nameDigest, outerSha256 ?? null, byteSize, JSON.stringify(detail)]);
  }

  private async recoverStaleBuild(client: PoolClient): Promise<boolean> {
    const selected = await client.query<{ id: string; estimated_tile_count: number }>(`
      SELECT request.id, request.estimated_tile_count
      FROM rockdev.map_pack_requests AS request
      JOIN LATERAL (
        SELECT state, recorded_at FROM rockdev.map_pack_status_events
        WHERE pack_id = request.id ORDER BY id DESC LIMIT 1
      ) AS latest ON true
      WHERE latest.state = 'BUILDING'
        AND latest.recorded_at < clock_timestamp() - interval '2 hours'
      ORDER BY latest.recorded_at, request.id
      LIMIT 1
    `);
    const pack = selected.rows[0];
    if (!pack) return false;
    const lockKey = `rockdev:map-pack:${pack.id}`;
    const lock = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_lock(hashtextextended($1::text, 0)) AS locked",
      [lockKey],
    );
    if (!lock.rows[0]?.locked) return false;
    try {
      const current = await client.query<{ state: string; stale: boolean }>(`
        SELECT state,
               recorded_at < clock_timestamp() - interval '2 hours' AS stale
        FROM rockdev.map_pack_status_events
        WHERE pack_id = $1 ORDER BY id DESC LIMIT 1
      `, [pack.id]);
      if (current.rows[0]?.state !== "BUILDING" || current.rows[0].stale !== true) return false;
      const intent = await client.query<PublicationIntentRow>(`
        SELECT file_name, sha256, byte_size
        FROM rockdev.map_pack_publication_intents
        WHERE pack_id = $1
      `, [pack.id]);
      if (intent.rows[0]) {
        await this.reconcilePublication(
          client, pack.id, pack.estimated_tile_count, intent.rows[0],
        );
        return true;
      }
      const stagingName = `staging-${pack.id}.part`;
      const stagingPath = join(this.config.dataRoot, stagingName);
      if (await stagingExists(stagingPath)) {
        await this.removeWithEvidence(client, pack.id, "STAGING", stagingName, stagingPath);
      }
      await client.query(
        `INSERT INTO rockdev.map_pack_status_events (pack_id, state, failure_code, detail)
         VALUES ($1, 'FAILED', 'stale_build', '{"recoveredBy":"map-pack-worker"}'::jsonb)`,
        [pack.id],
      );
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text, 0))", [lockKey]);
    }
    return true;
  }

  private async build(client: PoolClient, work: WorkRow): Promise<void> {
    const stagingName = `staging-${work.id}.part`;
    const stagingPath = join(this.config.dataRoot, stagingName);
    if (await stagingExists(stagingPath)) {
      await this.removeWithEvidence(client, work.id, "STAGING", stagingName, stagingPath);
    }
    let publicationPrepared = false;
    try {
      const maximumOutputBytes = maximumMapPackOutputBytes(
        await mapPackStoreBytes(this.config.dataRoot),
      );
      await run(this.config.pmtilesExecutable, mapPackExtractionArguments(
        this.config,
        stagingPath,
        work,
      ), { path: stagingPath, maximumBytes: maximumOutputBytes });
      await run(this.config.pmtilesExecutable, ["verify", stagingPath]);
      const artifact = await digestFile(stagingPath);
      const fileName = `rockdev-ortofotos2025-${artifact.sha256}.pmtiles`;
      const finalPath = join(this.config.dataRoot, fileName);
      await client.query(
        `INSERT INTO rockdev.map_pack_publication_intents
         (pack_id, file_name, sha256, byte_size) VALUES ($1, $2, $3, $4)`,
        [work.id, fileName, artifact.sha256, artifact.byteSize],
      );
      publicationPrepared = true;
      if (await stagingExists(finalPath)) {
        const existing = await digestFile(finalPath);
        if (existing.sha256 !== artifact.sha256 || existing.byteSize !== artifact.byteSize) {
          throw new Error("content-addressed portable pack filename is already bound to different bytes");
        }
        await this.removeWithEvidence(client, work.id, "STAGING", stagingName, stagingPath);
      } else await rename(stagingPath, finalPath);
      await client.query(
        `
          INSERT INTO rockdev.map_pack_status_events (
            pack_id, state, tile_count, byte_size, sha256, file_name, expires_at
          ) VALUES ($1, 'READY', $2, $3, $4, $5, clock_timestamp() + interval '7 days')
        `,
        [work.id, work.estimated_tile_count, artifact.byteSize, artifact.sha256, fileName],
      );
    } catch (error) {
      // Once an immutable publication intent exists, preserve whichever side of
      // the atomic rename survived. Stale recovery verifies and reconciles it;
      // converting the job to FAILED here would strand a valid final archive.
      if (publicationPrepared) throw error;
      if (await stagingExists(stagingPath)) {
        await this.removeWithEvidence(client, work.id, "STAGING", stagingName, stagingPath);
      }
      await client.query(
        `INSERT INTO rockdev.map_pack_status_events (pack_id, state, failure_code, detail)
         VALUES ($1, 'FAILED', 'build_failed', $2::jsonb)`,
        [work.id, JSON.stringify({ message: error instanceof Error ? error.message.slice(0, 1_000) : "unknown" })],
      );
    }
  }

  private async reconcilePublication(
    client: PoolClient,
    packId: string,
    estimatedTileCount: number,
    intent: PublicationIntentRow,
  ): Promise<void> {
    if (!/^rockdev-ortofotos2025-[a-f0-9]{64}\.pmtiles$/u.test(intent.file_name) ||
        intent.file_name !== `rockdev-ortofotos2025-${intent.sha256}.pmtiles` ||
        !Number.isSafeInteger(Number(intent.byte_size)) || Number(intent.byte_size) < 1 ||
        Number(intent.byte_size) > MAXIMUM_MAP_PACK_BYTES ||
        !Number.isSafeInteger(estimatedTileCount) || estimatedTileCount < 1 ||
        estimatedTileCount > 100_000) {
      throw new Error("portable map publication intent is invalid");
    }
    const stagingName = `staging-${packId}.part`;
    const stagingPath = join(this.config.dataRoot, stagingName);
    const finalPath = join(this.config.dataRoot, intent.file_name);
    const expected = { sha256: intent.sha256, byteSize: Number(intent.byte_size) };
    const finalExists = await stagingExists(finalPath);
    const stagingPresent = await stagingExists(stagingPath);
    const fail = async (failureCode: string, message: string) => {
      await client.query(
        `INSERT INTO rockdev.map_pack_status_events (pack_id, state, failure_code, detail)
         VALUES ($1, 'FAILED', $2, $3::jsonb)`,
        [packId, failureCode, JSON.stringify({ message })],
      );
    };
    if (!finalExists && !stagingPresent) {
      await fail("publication_missing", "neither the staged nor final publication-intent file exists");
      return;
    }
    if (finalExists) {
      const actual = await digestFile(finalPath);
      if (actual.sha256 !== expected.sha256 || actual.byteSize !== expected.byteSize) {
        await fail("publication_integrity", "the final publication-intent file differs from its binding");
        return;
      }
      if (stagingPresent) {
        const staged = await digestFile(stagingPath);
        if (staged.sha256 !== expected.sha256 || staged.byteSize !== expected.byteSize) {
          await fail("publication_integrity", "the staged publication-intent file differs from its binding");
          return;
        }
        await this.removeWithEvidence(client, packId, "STAGING", stagingName, stagingPath);
      }
    } else {
      const staged = await digestFile(stagingPath);
      if (staged.sha256 !== expected.sha256 || staged.byteSize !== expected.byteSize) {
        await fail("publication_integrity", "the staged publication-intent file differs from its binding");
        return;
      }
      await rename(stagingPath, finalPath);
    }
    await client.query(
      `INSERT INTO rockdev.map_pack_status_events
       (pack_id, state, tile_count, byte_size, sha256, file_name, expires_at)
       VALUES ($1, 'READY', $2, $3, $4, $5, clock_timestamp() + interval '7 days')`,
      [packId, estimatedTileCount, expected.byteSize, expected.sha256, intent.file_name],
    );
  }

  private async purgeExpired(client: PoolClient): Promise<boolean> {
    const selected = await client.query<RetentionRow>(`
      SELECT request.id, ready.file_name, ready.sha256, ready.byte_size,
             latest.state AS latest_state
      FROM rockdev.map_pack_requests AS request
      JOIN rockdev.map_pack_status_events AS ready
        ON ready.pack_id = request.id AND ready.state = 'READY'
      JOIN LATERAL (
        SELECT state FROM rockdev.map_pack_status_events
        WHERE pack_id = request.id ORDER BY id DESC LIMIT 1
      ) AS latest ON true
      WHERE latest.state IN ('READY', 'EXPIRED') AND ready.expires_at <= clock_timestamp()
      ORDER BY ready.expires_at, request.id
      LIMIT 1
    `);
    const pack = selected.rows[0];
    if (!pack) return false;
    if (pack.latest_state === "READY") {
      await client.query(
        "INSERT INTO rockdev.map_pack_status_events (pack_id, state) VALUES ($1, 'EXPIRED')",
        [pack.id],
      );
    }
    const references = await client.query<{ count: string }>(`
      SELECT count(*)::text AS count
      FROM rockdev.map_pack_status_events AS ready
      JOIN LATERAL (
        SELECT state FROM rockdev.map_pack_status_events
        WHERE pack_id = ready.pack_id ORDER BY id DESC LIMIT 1
      ) AS latest ON true
      WHERE ready.state = 'READY' AND ready.file_name = $1
        AND ready.pack_id <> $2 AND latest.state = 'READY'
        AND ready.expires_at > clock_timestamp()
    `, [pack.file_name, pack.id]);
    const portablePath = join(this.config.dataRoot, pack.file_name);
    if (Number(references.rows[0]?.count ?? 0) === 0) {
      const known = { sha256: pack.sha256, byteSize: Number(pack.byte_size) };
      if (await stagingExists(portablePath)) {
        await this.removeWithEvidence(
          client, pack.id, "PORTABLE", pack.file_name, portablePath, known,
        );
      } else {
        await this.reconcileAbsentRetention(client, pack.id, pack.file_name, known);
      }
    }
    await client.query(
      "INSERT INTO rockdev.map_pack_status_events (pack_id, state) VALUES ($1, 'PURGED')",
      [pack.id],
    );
    return true;
  }

  private async reconcileAbsentRetention(
    client: PoolClient,
    packId: string,
    fileName: string,
    artifact: { sha256: string; byteSize: number },
  ): Promise<void> {
    const prior = await client.query<{ scheduled: boolean }>(`
      SELECT EXISTS (
        SELECT 1 FROM rockdev.map_pack_retention_evidence
        WHERE pack_id = $1 AND object_kind = 'PORTABLE' AND phase = 'SCHEDULED'
      ) AS scheduled
    `, [packId]);
    await client.query(
      `INSERT INTO rockdev.map_pack_retention_evidence
       (pack_id, object_kind, phase, file_name, sha256, byte_size, detail)
       VALUES ($1, 'PORTABLE', 'SCHEDULED', $2, $3, $4, $5::jsonb)
       ON CONFLICT (pack_id, object_kind, phase) DO NOTHING`,
      [packId, fileName, artifact.sha256, artifact.byteSize,
        JSON.stringify({ reconciled: prior.rows[0]?.scheduled === true })],
    );
    const phase = prior.rows[0]?.scheduled === true ? "COMPLETED" : "FAILED";
    await client.query(
      `INSERT INTO rockdev.map_pack_retention_evidence
       (pack_id, object_kind, phase, file_name, sha256, byte_size, detail)
       VALUES ($1, 'PORTABLE', $2, $3, $4, $5, $6::jsonb)
       ON CONFLICT (pack_id, object_kind, phase) DO NOTHING`,
      [packId, phase, fileName, artifact.sha256, artifact.byteSize,
        JSON.stringify(prior.rows[0]?.scheduled === true
          ? { reconciledAfterScheduledDeletion: true }
          : { missingBeforeRetentionSchedule: true })],
    );
  }

  private async removeWithEvidence(
    client: PoolClient,
    packId: string,
    objectKind: "STAGING" | "PORTABLE",
    fileName: string,
    path: string,
    known?: { sha256: string; byteSize: number },
  ): Promise<void> {
    const artifact = known ?? await digestFile(path, objectKind === "STAGING");
    await client.query(
      `INSERT INTO rockdev.map_pack_retention_evidence
       (pack_id, object_kind, phase, file_name, sha256, byte_size)
       VALUES ($1, $2, 'SCHEDULED', $3, $4, $5)
       ON CONFLICT (pack_id, object_kind, phase) DO NOTHING`,
      [packId, objectKind, fileName, artifact.sha256, artifact.byteSize],
    );
    try {
      await unlink(path);
      await client.query(
        `INSERT INTO rockdev.map_pack_retention_evidence
         (pack_id, object_kind, phase, file_name, sha256, byte_size)
         VALUES ($1, $2, 'COMPLETED', $3, $4, $5)
         ON CONFLICT (pack_id, object_kind, phase) DO NOTHING`,
        [packId, objectKind, fileName, artifact.sha256, artifact.byteSize],
      );
    } catch (error) {
      await client.query(
        `INSERT INTO rockdev.map_pack_retention_evidence
         (pack_id, object_kind, phase, file_name, sha256, byte_size, detail)
         VALUES ($1, $2, 'FAILED', $3, $4, $5, $6::jsonb)
         ON CONFLICT (pack_id, object_kind, phase) DO NOTHING`,
        [packId, objectKind, fileName, artifact.sha256, artifact.byteSize,
          JSON.stringify({ message: error instanceof Error ? error.message.slice(0, 1_000) : "unknown" })],
      );
      throw error;
    }
  }
}
