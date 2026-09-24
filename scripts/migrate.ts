import pg from "pg";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { reconcilePlaceGroups } from "../services/api/src/rockdev/place-grouping.js";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { migrationsThroughTarget, readMigrationFiles } from "./migration-files.js";
import { sqlForRunnerTransaction } from "./migration-transaction.js";

const { Client } = pg;
const databaseUrlFile = process.env.ROCKDEV_DATABASE_URL_FILE;
if (!databaseUrlFile || !isAbsolute(databaseUrlFile)) {
  throw new Error("ROCKDEV_DATABASE_URL_FILE is required");
}
const databaseUrlHandle = await open(databaseUrlFile, constants.O_RDONLY | constants.O_NOFOLLOW);
const databaseUrlStat = await databaseUrlHandle.stat();
if (!databaseUrlStat.isFile() || databaseUrlStat.size < 32 || databaseUrlStat.size > 4096 || (databaseUrlStat.mode & 0o077) !== 0) {
  await databaseUrlHandle.close();
  throw new Error("ROCKDEV_DATABASE_URL_FILE is not a private bounded file");
}
const databaseUrl = (await databaseUrlHandle.readFile("utf8")).trim();
await databaseUrlHandle.close();

const client = new Client({ connectionString: databaseUrl });
const migrationTarget = process.env.ROCKDEV_MIGRATION_TARGET;
const allMigrations = await readMigrationFiles();
const migrations = migrationsThroughTarget(allMigrations, migrationTarget).map((migration) => ({
  ...migration,
  runnerSql: sqlForRunnerTransaction(migration.version, migration.sql),
}));
const knownMigrations = new Map(allMigrations.map((migration) => [migration.version, migration.sha256]));
const selectedVersions = new Set(migrations.map((migration) => migration.version));

try {
  await client.connect();
  await client.query("SELECT pg_advisory_lock(hashtext('rockdev-migrations'))");
  await client.query(`
    CREATE SCHEMA IF NOT EXISTS rockdev;
    CREATE TABLE IF NOT EXISTS rockdev.schema_migrations (
      version text PRIMARY KEY,
      sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
      applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )
  `);

  const appliedResult = await client.query<{ version: string; sha256: string }>(
    "SELECT version, sha256 FROM rockdev.schema_migrations ORDER BY version",
  );
  const applied = new Map(appliedResult.rows.map((row) => [row.version, row.sha256]));

  for (const [version, sha256] of applied) {
    const expectedHash = knownMigrations.get(version);
    if (expectedHash === undefined) throw new Error(`applied migration ${version} is unknown`);
    if (expectedHash !== sha256) {
      throw new Error(`applied migration ${version} has hash ${sha256}, expected ${expectedHash}`);
    }
    if (!selectedVersions.has(version)) {
      throw new Error(`applied migration ${version} exceeds target ${migrationTarget}`);
    }
  }

  for (const migration of migrations) {
    const recordedHash = applied.get(migration.version);
    if (recordedHash !== undefined) {
      if (recordedHash !== migration.sha256) {
        throw new Error(
          `applied migration ${migration.version} has hash ${recordedHash}, expected ${migration.sha256}`,
        );
      }
      continue;
    }

    await client.query("BEGIN");
    try {
      await client.query(migration.runnerSql);
      if (migration.version === "201_problem_stage_and_automatic_hierarchy.sql") {
        const actor=(await client.query<{activated_by:string}>(
          "SELECT activated_by FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2"
        )).rows[0]?.activated_by;
        if (actor) await reconcilePlaceGroups(client as unknown as PoolClient,actor,randomUUID());
      }
      await client.query(
        "INSERT INTO rockdev.schema_migrations (version, sha256) VALUES ($1, $2)",
        [migration.version, migration.sha256],
      );
      await client.query("COMMIT");
      process.stdout.write(`applied ${migration.version}\n`);
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
} finally {
  if ((client as { _connected?: boolean })._connected === true) {
    await client.query("SELECT pg_advisory_unlock(hashtext('rockdev-migrations'))");
  }
  await client.end().catch(() => undefined);
}
