import { describe, expect, it } from "vitest";
import { migrationsThroughTarget, readMigrationFiles } from "../migration-files.js";
import { sqlForRunnerTransaction } from "../migration-transaction.js";

describe("migration transaction ownership", () => {
  it("keeps every fresh Rockdev migration under runner-owned transactions", async () => {
    const migrations = await readMigrationFiles();

    for (const migration of migrations) {
      const runnerSql = sqlForRunnerTransaction(migration.version, migration.sql);
      expect(runnerSql).not.toMatch(/^\s*(?:BEGIN|COMMIT|ROLLBACK)(?:\s+TRANSACTION)?\s*;/imu);
      expect(runnerSql).toBe(migration.sql);
      expect(migration.sha256).toMatch(/^[a-f0-9]{64}$/u);
    }
  });

  it("rejects transaction control in new migrations", () => {
    expect(() =>
      sqlForRunnerTransaction("020_example.sql", "BEGIN;\nSELECT 1;\nCOMMIT;\n"),
    ).toThrow(/contains transaction control/u);
    expect(() => sqlForRunnerTransaction("020_example.sql", "SELECT 1;\nCOMMIT;\n")).toThrow(
      /contains transaction control/u,
    );
    expect(() => sqlForRunnerTransaction("020_example.sql", "ROLLBACK;\n")).toThrow(
      /contains transaction control/u,
    );
    expect(() =>
      sqlForRunnerTransaction("020_example.sql", "START TRANSACTION;\nSELECT 1;"),
    ).toThrow(/contains transaction control/u);
    expect(() =>
      sqlForRunnerTransaction("020_example.sql", "SAVEPOINT migration_owned;\nSELECT 1;"),
    ).toThrow(/contains transaction control/u);
  });

  it("selects only an exact inclusive migration target", async () => {
    const migrations = await readMigrationFiles();
    const readerMigrations = migrationsThroughTarget(
      migrations,
      "037_dgt_acquisition.sql",
    );

    expect(readerMigrations).toHaveLength(37);
    expect(readerMigrations.at(-1)?.version).toBe("037_dgt_acquisition.sql");
    const target044PatchMigrations = migrationsThroughTarget(
      migrations,
      "0441_detector_generation_configuration_validation.sql",
    );
    expect(target044PatchMigrations.at(-2)?.version).toBe("044_hierarchy_cutover.sql");
    expect(target044PatchMigrations.at(-1)?.version)
      .toBe("0441_detector_generation_configuration_validation.sql");
    expect(target044PatchMigrations.some((migration) =>
      migration.version === "045_lneg_detector_context.sql")).toBe(false);
    expect(migrationsThroughTarget(migrations, undefined)).toEqual(migrations);
    expect(() => migrationsThroughTarget(migrations, "037_unknown.sql"))
      .toThrow(/unknown migration target/u);
    expect(() => migrationsThroughTarget(migrations, "latest"))
      .toThrow(/invalid migration target/u);
  });

});
