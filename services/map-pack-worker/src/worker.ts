import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, rename, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { spawn } from "node:child_process";
import type { Pool, PoolClient } from "pg";
import type { MapPackWorkerConfig } from "./config.js";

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

const GIBIBYTE = 1_073_741_824;
export const MAXIMUM_MAP_PACK_BYTES = 8 * GIBIBYTE;
export const MAXIMUM_MAP_PACK_STORE_BYTES = 100 * GIBIBYTE;
const PortableFileName = /^rockdev-ortofotos2025-[a-f0-9]{64}\.pmtiles$/u;
const StagingFileName = /^staging-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.part$/u;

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
          (!PortableFileName.test(entry.name) && !StagingFileName.test(entry.name))) {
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
      if (!work) return false;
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
