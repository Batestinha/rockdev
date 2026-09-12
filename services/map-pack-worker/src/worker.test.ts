import { afterEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { canonicalJson } from "@topomare/rockdev-contracts";
import type { Pool } from "pg";
import {
  MapPackWorker,
  MAXIMUM_MAP_PACK_BYTES,
  MAXIMUM_MAP_PACK_STORE_BYTES,
  maximumMapPackOutputBytes,
} from "./worker.js";

function workerWithRows(rowsByQuery: unknown[][], dataRoot = "/unused/packs") {
  const statements: string[] = [];
  const parameters: unknown[][] = [];
  rowsByQuery = [[{ locked: true }], ...rowsByQuery];
  let index = 0;
  const client = {
    query: async (statement: string, values: unknown[] = []) => {
      statements.push(statement);
      parameters.push(values);
      const rows = rowsByQuery[index++] ?? [];
      return { rows, rowCount: statement.includes("INSERT INTO") ? 1 : rows.length };
    },
    release: () => undefined,
  };
  const pool = { connect: async () => client } as unknown as Pool;
  const worker = new MapPackWorker(pool, {
    databaseUrl: "postgresql://unused",
    pmtilesExecutable: "/unused/pmtiles",
    masterArchive: "/unused/master.pmtiles",
    expectedImagerySourceId: "arrabida-ortofotos-2025",
    expectedImagerySourceVersion: "dgt-ortofotos-2025-webp95-z8-19-v2",
    minimumZoom: 8,
    dataRoot,
    geologyArchive: "/unused/geology.pmtiles",
    pollMilliseconds: 5_000,
  });
  return { worker, statements, parameters };
}

describe("map-pack worker state transitions", () => {
  it("recovers an abandoned BUILDING event only after acquiring its advisory lock", async () => {
    const { worker, statements, parameters } = workerWithRows([
      [],
      [{ id: "00000000-0000-4000-8000-000000000001" }],
      [{ locked: true }],
      [{ state: "BUILDING", stale: true }],
      [],
      [],
    ]);
    await expect(worker.runOnce()).resolves.toBe(true);
    expect(parameters.some((values) => values.includes("stale_build"))).toBe(true);
    expect(statements.some((statement) => statement.includes("pg_advisory_unlock"))).toBe(true);
  });

  it("does not overwrite a READY event that won the stale-recovery race", async () => {
    const { worker, statements, parameters } = workerWithRows([
      [],
      [{ id: "00000000-0000-4000-8000-000000000001" }],
      [{ locked: true }],
      [{ state: "READY", stale: false }],
    ]);
    await expect(worker.runOnce()).resolves.toBe(false);
    expect(parameters.some((values) => values.includes("stale_build"))).toBe(false);
    expect(statements.some((statement) => statement.includes("pg_advisory_unlock"))).toBe(true);
  });

  it("is idle when neither queued work nor expired artifacts exist", async () => {
    const { worker, statements } = workerWithRows([[], [], [], []]);
    await expect(worker.runOnce()).resolves.toBe(false);
    expect(statements.some((statement) => statement.includes("latest.state = 'QUEUED'"))).toBe(true);
    expect(statements.some((statement) =>
      statement.includes("public.ST_XMin(public.Box3D(request.bounds))")
    )).toBe(true);
    expect(statements.every((statement) => !statement.includes("ST_Box3D"))).toBe(true);
    expect(statements.some((statement) => statement.includes("ready.expires_at"))).toBe(true);
    expect(statements.some((statement) => /map_pack_outbox_work\s/.test(statement))).toBe(false);
    expect(statements.some((statement) => statement.includes("map_pack_outbox_work_v2"))).toBe(true);
  });

  it("does not restart current work completed before its claim lock was acquired", async () => {
    const { worker, statements } = workerWithRows([
      [], [], [], [{ id: "00000000-0000-4000-8000-000000000003" }],
      [{ locked: true }], [{ state: "READY" }],
    ]);
    await expect(worker.runOnce()).resolves.toBe(false);
    expect(statements.some((statement) => statement.includes("INSERT INTO"))).toBe(false);
    expect(statements.some((statement) => statement.includes("pg_advisory_unlock"))).toBe(true);
  });

  it("fails an invalid current work contract before building", async () => {
    const { worker, statements, parameters } = workerWithRows([
      [], [], [], [{ id: "00000000-0000-4000-8000-000000000003", payload: {} }],
      [{ locked: true }], [{ state: "QUEUED" }], [{ state: "QUEUED" }],
    ]);
    await expect(worker.runOnce()).resolves.toBe(true);
    expect(parameters.some((values) => values.includes("work_contract_invalid"))).toBe(true);
    expect(statements.some((statement) => statement.includes("VALUES ($1, 'BUILDING')"))).toBe(false);
  });

  it("retries an EXPIRED retention event and reconciles a prior scheduled deletion", async () => {
    const sha256 = "a".repeat(64);
    const fileName = `rockdev-ortofotos2025-${sha256}.pmtiles`;
    const { worker, statements, parameters } = workerWithRows([
      [{
        id: "00000000-0000-4000-8000-000000000002",
        file_name: fileName,
        sha256,
        byte_size: "1024",
        latest_state: "EXPIRED",
      }],
      [{ count: "0" }],
      [{ scheduled: true }],
      [],
      [],
      [],
    ]);
    await expect(worker.runOnce()).resolves.toBe(true);
    expect(statements.some((statement) => statement.includes("IN ('READY', 'EXPIRED')"))).toBe(true);
    expect(parameters.some((values) => values.includes("COMPLETED"))).toBe(true);
    expect(statements.some((statement) => statement.includes("'PURGED'"))).toBe(true);
    expect(statements.some((statement) => statement.includes("latest.state = 'QUEUED'"))).toBe(false);
  });

  it("caps one extraction by both the 8 GiB artifact and 100 GiB store bounds", () => {
    expect(maximumMapPackOutputBytes(0)).toBe(MAXIMUM_MAP_PACK_BYTES);
    expect(maximumMapPackOutputBytes(
      MAXIMUM_MAP_PACK_STORE_BYTES - MAXIMUM_MAP_PACK_BYTES - 1,
    )).toBe(MAXIMUM_MAP_PACK_BYTES);
    expect(maximumMapPackOutputBytes(MAXIMUM_MAP_PACK_STORE_BYTES - 123)).toBe(123);
    expect(() => maximumMapPackOutputBytes(MAXIMUM_MAP_PACK_STORE_BYTES)).toThrow(/100 GiB/u);
  });

});

const retentionPrefix = join(tmpdir(), "rockdev-map-pack-retention-");
const retentionRoots: string[] = [];
afterEach(async () => {
  for (const root of retentionRoots.splice(0)) {
    if (!resolve(root).startsWith(resolve(retentionPrefix))) throw new Error("retention fixture escaped its directory");
    await rm(root, { recursive: true, force: true });
  }
});

it.each([0, 1, 3])("acknowledges the original staging group after interruption with %i files remaining", async (remaining) => {
  const root = await mkdtemp(retentionPrefix); retentionRoots.push(root);
  const id = "00000000-0000-4000-8000-000000000009";
  const names = ["bundle", "geology", "imagery"].map((kind) => `v2-${kind}-${id}.part`);
  for (const name of names.slice(0, remaining)) await writeFile(join(root, name), "test");
  const detail = { names, acknowledgedBy: "map-pack-worker" };
  const digest = createHash("sha256").update(canonicalJson(names)).digest("hex");
  const scheduled = { object_name_sha256: digest, outer_sha256: null, byte_size: "12", detail, acknowledged: false };
  const { worker, statements, parameters } = workerWithRows([
    [], [{ id }], [{ locked: true }], [{ state: "BUILDING", stale: true }], [], [scheduled],
  ], root);
  await expect(worker.runOnce()).resolves.toBe(true);
  const acknowledgement = statements.findIndex((statement) => statement.includes("INSERT INTO") && statement.includes("'ACKNOWLEDGED'"));
  expect(acknowledgement).toBeGreaterThan(-1);
  expect(parameters[acknowledgement]).toEqual([id, "STAGING", digest, null, 12, JSON.stringify(detail)]);
  expect(await readdir(root)).toEqual([]);
  expect(statements.some((statement) => statement.includes("INSERT INTO") && statement.includes("'SCHEDULED'"))).toBe(false);
});

it("records unexplained portable-file loss without claiming a scheduled purge", async () => {
  const root = await mkdtemp(retentionPrefix); retentionRoots.push(root);
  const id = "00000000-0000-4000-8000-000000000009";
  const sha256 = "a".repeat(64);
  const { worker, statements, parameters } = workerWithRows([
    [], [], [{ id, file_name: `rockdev-arrabida-${sha256}.rockdev-map-pack`,
      outer_sha256: sha256, outer_byte_size: "1024", state: "EXPIRED" }], [{ count: "0" }], [],
  ], root);
  await expect(worker.runOnce()).resolves.toBe(true);
  expect(statements.some((statement) => statement.includes("INSERT INTO") && statement.includes("'ACKNOWLEDGED'"))).toBe(false);
  expect(statements.some((statement) => statement.includes("'PURGED'"))).toBe(false);
  expect(parameters.some((values) => values.includes("retention_missing_before_schedule"))).toBe(true);
  expect(parameters.some((values) => values.some((value) => typeof value === "string" && value.includes('"failureCode":"missing_before_schedule"')))).toBe(true);
});

it("preserves files when the retained schedule names another pack", async () => {
  const root = await mkdtemp(retentionPrefix); retentionRoots.push(root);
  const id = "00000000-0000-4000-8000-000000000009";
  const name = `v2-imagery-${id}.part`;
  await writeFile(join(root, name), "test");
  const names = ["v2-imagery-00000000-0000-4000-8000-000000000008.part"];
  const scheduled = { object_name_sha256: createHash("sha256").update(canonicalJson(names)).digest("hex"),
    outer_sha256: null, byte_size: "4", detail: { names }, acknowledged: false };
  const { worker, statements } = workerWithRows([
    [], [{ id }], [{ locked: true }], [{ state: "BUILDING", stale: true }], [], [scheduled],
  ], root);
  await expect(worker.runOnce()).rejects.toThrow(/scheduled objects/);
  expect(await readdir(root)).toEqual([name]);
  expect(statements.some((statement) => statement.includes("INSERT INTO"))).toBe(false);
});
