import pg from "pg";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { migrationsThroughTarget,readMigrationFiles } from "./migration-files.js";

import {inspectSourceTopoPhotoIndex,SOURCE_TOPO_INDEX_MIGRATION} from './source-topo-photo-index.js';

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

try {
  await client.connect();
  const expected = migrationsThroughTarget(await readMigrationFiles(),process.env.ROCKDEV_MIGRATION_TARGET);
  const result = await client.query<{ version: string; sha256: string }>(
    "SELECT version, sha256 FROM rockdev.schema_migrations ORDER BY version",
  );
  const actual = new Map(result.rows.map((row) => [row.version, row.sha256]));

  for (const migration of expected) {
    const hash = actual.get(migration.version);
    if (hash === undefined) {
      throw new Error(`migration not applied: ${migration.version}`);
    }
    if (hash !== migration.sha256) {
      throw new Error(`migration hash mismatch: ${migration.version}`);
    }
    actual.delete(migration.version);
  }

  if (actual.size > 0) {
    throw new Error(`database contains unknown migrations: ${[...actual.keys()].join(", ")}`);
  }

  if(expected.some(m=>m.version===SOURCE_TOPO_INDEX_MIGRATION)&&await inspectSourceTopoPhotoIndex(client)!=='VALID')
    throw Error('source_topo_index_applied_but_not_valid');
  process.stdout.write(`verified ${expected.length} immutable migrations\n`);
} finally {
  await client.end().catch(() => undefined);
}
