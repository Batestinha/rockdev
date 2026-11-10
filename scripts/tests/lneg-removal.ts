import { randomUUID } from "node:crypto";
import {readFile} from 'node:fs/promises';
import pg from "pg";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readMigrationFiles, type MigrationFile } from "../migration-files.js";
import { sqlForRunnerTransaction } from "../migration-transaction.js";
import { DiscoveryService } from "../../services/api/src/rockdev/discovery-service.js";

const databaseUrl = process.env.ROCKDEV_TEST_DATABASE_URL;
const target = "082_remove_lneg_experiment.sql";

async function migrate(client: pg.Client, migrations: MigrationFile[]) {
  await client.query(`CREATE SCHEMA IF NOT EXISTS rockdev;
    CREATE TABLE IF NOT EXISTS rockdev.schema_migrations (
      version text PRIMARY KEY, sha256 text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )`);
  for (const migration of migrations) {
    await client.query("BEGIN");
    try {
      if(migration.version==='236_purge_outside_arrabida_lidar_history.sql')
        await client.query(await readFile(new URL('./migration-boundary-fixture.sql',import.meta.url),'utf8'));
      await client.query(sqlForRunnerTransaction(migration.version, migration.sql));
      await client.query("INSERT INTO rockdev.schema_migrations(version,sha256) VALUES ($1,$2)",
        [migration.version, migration.sha256]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  }
}

async function remainingObjects(client: pg.Client) {
  const objects = (await client.query(`
    SELECT 'relation' AS kind, relname AS name FROM pg_class
      WHERE relnamespace='rockdev'::regnamespace AND relname LIKE '%lneg%'
    UNION ALL SELECT 'function', proname FROM pg_proc
      WHERE pronamespace='rockdev'::regnamespace AND proname LIKE '%lneg%'
    UNION ALL SELECT 'type', typname FROM pg_type
      WHERE typnamespace='rockdev'::regnamespace AND typname LIKE '%lneg%'`)).rows;
  // Later migrations intentionally introduced local Carta and raster releases.
  // This gate owns the detector experiment retired by migration 082.
  const retired = /^(?:current_lneg_|validate_current_lneg_|reject_retired_lneg_write$|lneg_(?:experiment|exposure|experimental|shadow|training|candidate_context|context_|detector_context))/u;
  return objects.filter(({ name }) => retired.test(name));
}

for (const mode of ["fresh", "upgrade"]) {
  test(`removes the experiment on ${mode} databases and keeps current discovery reads usable`, { skip: !databaseUrl, timeout: 60_000 }, async () => {
    const url = new URL(databaseUrl!);
    const expectedPort = process.env.ROCKDEV_TEST_DATABASE_PORT ?? "55487";
    if (!/^55\d{3}$/u.test(expectedPort) || url.hostname !== "127.0.0.1" ||
      url.port !== expectedPort || url.pathname !== "/rockdev") {
      throw new Error("an isolated loopback Rockdev fixture is required");
    }
    const name = `lneg_removal_${randomUUID().replaceAll("-", "")}`;
    const admin = new pg.Client({ connectionString: new URL("/postgres", url).toString() });
    const client = new pg.Client({ connectionString: new URL(`/${name}`, url).toString() });
    let created = false;
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE ${name}`);
      created = true;
      await client.connect();
      const migrations = await readMigrationFiles();
      const index = migrations.findIndex(migration => migration.version === target);
      assert.ok(index > 0);
      const actor = randomUUID();
      if (mode === "fresh") {
        await migrate(client, migrations);
      } else {
        await migrate(client, migrations.slice(0, index));
        const source = randomUUID(), batch = randomUUID(), digest = "a".repeat(64);
        await client.query("SET ROLE rockdev_api");
        await client.query(`INSERT INTO rockdev.lneg_detector_context_sources (
          id,mutation_id,source_metadata_url,lithology_collection_id,lithology_collection_sha256,
          fault_collection_id,fault_collection_sha256,coordinate_reference_system,scale_denominator,
          usage_class,expected_feature_batch_sha256,source_review_sha256,registered_by
        ) VALUES ($1,$2,'https://example.test/geology','lithology',$3,'faults',$3,'EPSG:3763',1000000,
          'NON_COMMERCIAL',$3,$3,$4)`, [source, randomUUID(), digest, actor]);
        await client.query(`INSERT INTO rockdev.lneg_context_feature_batches (
          id,context_source_id,feature_count,page_count,response_bytes,feature_batch_sha256,acquired_at,tool_image_digest
        ) VALUES ($1,$2,1,1,100,$3,clock_timestamp(),$4)`, [batch, source, digest, `sha256:${digest}`]);
        await client.query(`INSERT INTO rockdev.lneg_context_features (
          batch_id,ordinal,provider_feature_id,feature_kind,geometry,lithology,geological_system,
          source_properties_sha256,feature_sha256
        ) VALUES ($1,0,'fixture-lithology','LITHOLOGY',ST_MakeEnvelope(0,0,1000,1000,3763),
          'carbonate','Jurassic',$2,$2)`, [batch, digest]);
        await client.query(`INSERT INTO rockdev.audit_events (actor_user_id,action,target_type,target_id)
          VALUES ($1,'rockdev.detector.review.unsure','detector_candidate',$2)`, [actor, randomUUID()]);
        await client.query(`INSERT INTO rockdev.outbox (topic,aggregate_id,payload)
          VALUES ('rockdev.detector.label.resolved',$1,'{"label":"POSITIVE"}')`, [randomUUID()]);
        await client.query("RESET ROLE");
        const evidence = async () => (await client.query(`
          SELECT 'audit' AS kind,to_jsonb(row) AS value FROM rockdev.audit_events row
          UNION ALL SELECT 'outbox',to_jsonb(row)-ARRAY['settled_at','settlement','settlement_reason'] FROM rockdev.outbox row
          ORDER BY kind,value`)).rows;
        const before = await evidence();
        assert.equal(before.length, 2);
        assert.ok((await remainingObjects(client)).length > 20);
        await migrate(client, migrations.slice(index));
        assert.deepEqual(await evidence(), before);
        // Migration 400 adds the settlement columns; this topic is not settled NO_CONSUMER, so the row stays as it was.
        assert.deepEqual((await client.query("SELECT settled_at,settlement,settlement_reason FROM rockdev.outbox")).rows,
          [{ settled_at: null, settlement: null, settlement_reason: null }]);
      }
      assert.deepEqual(await remainingObjects(client), []);
      const ledger = await client.query<{ version: string; sha256: string }>(
        "SELECT version,sha256 FROM rockdev.schema_migrations",
      );
      assert.deepEqual(new Map(ledger.rows.map(({ version, sha256 }) => [version, sha256])),
        new Map(migrations.map(({ version, sha256 }) => [version, sha256])));
      const pool = {
        query: client.query.bind(client),
        connect: async () => ({ query: client.query.bind(client), release() {} }),
      } as never;
      await client.query("SET ROLE rockdev_api");
      const detector = new DiscoveryService(pool);
      assert.deepEqual((await detector.map({ west: -10, south: 36, east: -6, north: 42, limit: 10 })).candidates, []);
      await client.query("RESET ROLE");
    } finally {
      await client.end().catch(() => undefined);
      if (created) await admin.query(`DROP DATABASE ${name}`);
      await admin.end();
    }
  });
}
