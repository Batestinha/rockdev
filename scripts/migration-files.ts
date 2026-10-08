import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

export interface MigrationFile {
  version: string;
  path: string;
  sql: string;
  sha256: string;
}

export function migrationsThroughTarget(
  migrations: readonly MigrationFile[],
  target: string | undefined,
): MigrationFile[] {
  if (target === undefined) return [...migrations];
  if (!/^\d{3,}_[a-z0-9_]+\.sql$/u.test(target)) {
    throw new Error(`invalid migration target: ${target}`);
  }
  const targetIndex = migrations.findIndex((migration) => migration.version === target);
  if (targetIndex === -1) throw new Error(`unknown migration target: ${target}`);
  return migrations.slice(0, targetIndex + 1);
}

const currentDirectory = dirname(fileURLToPath(import.meta.url));
export const migrationsDirectory = resolve(currentDirectory, "../db/migrations");

export async function readMigrationFiles(): Promise<MigrationFile[]> {
  const names = (await readdir(migrationsDirectory))
    .filter((name) => name.endsWith(".sql"))
    .sort((left, right) => left.localeCompare(right));

  if (names.length === 0) {
    throw new Error(`no migrations found in ${migrationsDirectory}`);
  }

  const seenPrefixes = new Set<string>();
  const migrations: MigrationFile[] = [];

  for (const name of names) {
    const match = /^(\d{3,})_[a-z0-9_]+\.sql$/u.exec(name);
    if (!match) {
      throw new Error(`invalid migration filename: ${name}`);
    }
    const prefix = match[1];
    if (prefix === undefined || seenPrefixes.has(prefix)) {
      throw new Error(`duplicate or invalid migration prefix: ${name}`);
    }
    seenPrefixes.add(prefix);

    const path = resolve(migrationsDirectory, name);
    const sql = await readFile(path, "utf8");
    migrations.push({
      version: name,
      path,
      sql,
      sha256: createHash("sha256").update(sql).digest("hex"),
    });
  }

  // This deployed grant was assigned a lexical prefix before the migration
  // creating its target table. Preserve both immutable SQL files and hashes;
  // encode the prerequisite in the runner so fresh databases use the same
  // effective order as the original upgrade. Target slicing follows this order.
  const grantIndex=migrations.findIndex(m=>m.version==='20598_discovery_polygon_replacement_lock_privilege.sql');
  if(grantIndex>=0){
    const [grant]=migrations.splice(grantIndex,1);
    const tableIndex=migrations.findIndex(m=>m.version==='233_polygon_scan_exclusions.sql');
    if(tableIndex<0)throw new Error('replacement-request privilege migration is missing its table prerequisite');
    migrations.splice(tableIndex+1,0,grant!);
  }
  return migrations;
}
