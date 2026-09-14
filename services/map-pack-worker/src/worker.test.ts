import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { canonicalJson } from "@topomare/rockdev-contracts";
import type { Pool, PoolClient } from "pg";
import { MapPackWorker } from "./worker.js";
import { RetiredMapPackRetention } from "./retired-map-pack-retention.js";

function workerWithRows(rowsByQuery: unknown[][], dataRoot = "/unused/packs") {
  const statements: string[] = [];
  const parameters: unknown[][] = [];
  let index = 0;
  const client = {
    query: async (statement: string, values: unknown[] = []) => {
      statements.push(statement); parameters.push(values);
      const rows = rowsByQuery[index++] ?? [];
      return { rows, rowCount: statement.includes("INSERT INTO") ? 1 : rows.length };
    }, release: () => undefined,
  } as unknown as PoolClient;
  const retention = new RetiredMapPackRetention({dataRoot});
  return { worker:{runOnce:()=>retention.runOnce(client)}, statements, parameters };
}

describe("current map-pack worker admission", () => {
  it("does no work when another worker owns the store lock", async () => {
    const query=vi.fn().mockResolvedValue({rows:[{locked:false}]}),release=vi.fn();
    const worker=new MapPackWorker({connect:async()=>({query,release})} as unknown as Pool, {
      databaseUrl:"postgresql://unused",pmtilesExecutable:"/unused/pmtiles",archiveRoot:"/unused/maps",dataRoot:"/unused/packs",pollMilliseconds:5000,
    });
    await expect(worker.runOnce()).resolves.toBe(false);
    expect(query).toHaveBeenCalledTimes(1);expect(release).toHaveBeenCalledOnce();
  });
  it("releases the store lock and client when retention fails", async () => {
    const query=vi.fn().mockResolvedValueOnce({rows:[{locked:true}]}).mockRejectedValueOnce(new Error("retention unavailable")).mockResolvedValue({rows:[]}),release=vi.fn();
    const worker=new MapPackWorker({connect:async()=>({query,release})} as unknown as Pool, {
      databaseUrl:"postgresql://unused",pmtilesExecutable:"/unused/pmtiles",archiveRoot:"/unused/maps",dataRoot:"/unused/packs",pollMilliseconds:5000,
    });
    await expect(worker.runOnce()).rejects.toThrow("retention unavailable");
    expect(query.mock.calls.at(-1)?.[0]).toContain("pg_advisory_unlock");expect(release).toHaveBeenCalledOnce();
  });
  it("retention never queries old queued work or publishes a historical pack",async()=>{
    const {worker,statements}=workerWithRows([]);
    await expect(worker.runOnce()).resolves.toBe(false);
    expect(statements.every(sql=>!sql.includes("outbox_work")&&!sql.includes("INSERT INTO"))).toBe(true);
    expect(statements.some(sql=>sql.includes("latest.state='FAILED'"))).toBe(true);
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
    [], [], [], [{ id }], [scheduled],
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
    [], [{ id, file_name: `rockdev-arrabida-${sha256}.rockdev-map-pack`,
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
    [], [], [], [{ id }], [scheduled],
  ], root);
  await expect(worker.runOnce()).rejects.toThrow(/scheduled objects/);
  expect(await readdir(root)).toEqual([name]);
  expect(statements.some((statement) => statement.includes("INSERT INTO"))).toBe(false);
});
