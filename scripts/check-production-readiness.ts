import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, normalize } from "node:path";
import pg from "pg";
import { z } from "zod";
import { migrationsThroughTarget, readMigrationFiles } from "./migration-files.js";
import {
  migrationLedgerBlockers,
  mapPackCutoverBlockers,
  PRODUCTION_READINESS_QUERY,
  productionReadinessBacklogBlockers,
  ProductionReadinessSnapshotSchema,
} from "./lib/production-readiness.js";

import {inspectSourceTopoPhotoIndex,SOURCE_TOPO_INDEX_MIGRATION} from './source-topo-photo-index.js';

const { Client } = pg;
const MigrationRowSchema = z.object({
  version: z.string().min(1),
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();

async function readPrivateDatabaseUrl(path: string): Promise<string> {
  let handle;
  try {
    if (!isAbsolute(path) || normalize(path) !== path) {
      throw new Error("invalid database URL path");
    }
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 32 || stat.size > 4_096 || (stat.mode & 0o077) !== 0) {
      throw new Error("invalid database URL file");
    }
    const raw = await handle.readFile("utf8");
    const value = raw.endsWith("\r\n") ? raw.slice(0, -2)
      : raw.endsWith("\n") ? raw.slice(0, -1) : raw;
    if (
      !/^postgresql:\/\/rockdev_api:[^/?#@]+@database:5432\/rockdev$/u.test(value)
      || value !== value.trim()
    ) {
      throw new Error("unexpected database authority");
    }
    return value;
  } catch {
    throw new Error("production readiness database URL is unavailable or invalid");
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

const databaseUrlFile = process.env.ROCKDEV_READINESS_DATABASE_URL_FILE;
if (!databaseUrlFile) throw new Error("ROCKDEV_READINESS_DATABASE_URL_FILE is required");
const requireMapPackIdle = z.enum(["true", "false"])
  .default("false")
  .parse(process.env.ROCKDEV_REQUIRE_MAP_PACK_IDLE) === "true";
const migrationTarget = process.env.ROCKDEV_MIGRATION_TARGET;

const client = new Client({
  connectionString: await readPrivateDatabaseUrl(databaseUrlFile),
  connectionTimeoutMillis: 5_000,
  application_name: "topomare-rockdev-production-readiness",
});

try {
  await client.connect();
  const snapshotResult = await client.query(PRODUCTION_READINESS_QUERY);
  const snapshot = ProductionReadinessSnapshotSchema.parse(snapshotResult.rows[0]);
  const migrationResult = await client.query(
    "SELECT version, sha256 FROM rockdev.schema_migrations ORDER BY version",
  );
  const actualMigrations = new Map(
    z.array(MigrationRowSchema).parse(migrationResult.rows)
      .map((row) => [row.version, row.sha256] as const),
  );
  const expectedMigrationFiles = migrationsThroughTarget(
    await readMigrationFiles(),
    migrationTarget,
  );
  const expectedMigrations = new Map(expectedMigrationFiles
    .map((migration) => [migration.version, migration.sha256] as const));
  const sourceTopoIndex=expectedMigrations.has(SOURCE_TOPO_INDEX_MIGRATION)?await inspectSourceTopoPhotoIndex(client):null;
  const blockers = [
    ...(sourceTopoIndex&&sourceTopoIndex!=='VALID'?['source_topo_index_not_valid:'+sourceTopoIndex]:[]),
    ...migrationLedgerBlockers(expectedMigrations, actualMigrations),
    ...productionReadinessBacklogBlockers(snapshot),
    ...mapPackCutoverBlockers(snapshot, requireMapPackIdle),
  ];
  process.stdout.write(`${JSON.stringify({
    schemaVersion: 1,
    status: blockers.length === 0 ? "ready" : "not_ready",
    checks: {
      migrationCount: actualMigrations.size,
      ...(sourceTopoIndex?{sourceTopoIndex}:{}),
      migrationTarget: expectedMigrationFiles.at(-1)?.version,
      merginSourceReconciliationBacklog: snapshot.mergin_source_reconciliation_backlog,
      drawpileExportPublicationBacklog: snapshot.drawpile_export_publication_backlog,
      mapPackQueuedOrBuilding: snapshot.map_pack_queued_or_building,
      mapPackIdleRequired: requireMapPackIdle,
    },
    blockers,
  })}\n`);
  if (blockers.length > 0) process.exitCode = 1;
} finally {
  await client.end().catch(() => undefined);
}
