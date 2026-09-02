import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Pool } from "pg";
import {
  MapPackWorker,
  MAXIMUM_MAP_PACK_BYTES,
  MAXIMUM_MAP_PACK_STORE_BYTES,
  mapPackExtractionArguments,
  maximumMapPackOutputBytes,
} from "./worker.js";

function workerWithRows(rowsByQuery: unknown[][], dataRoot = "/unused/packs") {
  const statements: string[] = [];
  const parameters: unknown[][] = [];
  let index = 0;
  const client = {
    query: async (statement: string, values: unknown[] = []) => {
      statements.push(statement);
      parameters.push(values);
      return { rows: rowsByQuery[index++] ?? [] };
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
    pollMilliseconds: 5_000,
  });
  return { worker, statements, parameters };
}

describe("map-pack worker state transitions", () => {
  it("recovers an abandoned BUILDING event only after acquiring its advisory lock", async () => {
    const { worker, statements } = workerWithRows([
      [{ id: "00000000-0000-4000-8000-000000000001" }],
      [{ locked: true }],
      [{ state: "BUILDING", stale: true }],
      [],
      [],
    ]);
    await expect(worker.runOnce()).resolves.toBe(true);
    expect(statements.some((statement) => statement.includes("'stale_build'"))).toBe(true);
    expect(statements.some((statement) => statement.includes("pg_advisory_unlock"))).toBe(true);
  });

  it("does not overwrite a READY event that won the stale-recovery race", async () => {
    const { worker, statements } = workerWithRows([
      [{ id: "00000000-0000-4000-8000-000000000001" }],
      [{ locked: true }],
      [{ state: "READY", stale: false }],
    ]);
    await expect(worker.runOnce()).resolves.toBe(false);
    expect(statements.some((statement) => statement.includes("'stale_build'"))).toBe(false);
    expect(statements.some((statement) => statement.includes("pg_advisory_unlock"))).toBe(true);
  });

  it("is idle when neither queued work nor expired artifacts exist", async () => {
    const { worker, statements } = workerWithRows([[], [], []]);
    await expect(worker.runOnce()).resolves.toBe(false);
    expect(statements.some((statement) => statement.includes("latest.state = 'QUEUED'"))).toBe(true);
    expect(statements.some((statement) =>
      statement.includes("public.ST_XMin(public.Box3D(request.bounds))")
    )).toBe(true);
    expect(statements.every((statement) => !statement.includes("ST_Box3D"))).toBe(true);
    expect(statements.some((statement) => statement.includes("ready.expires_at"))).toBe(true);
  });

  it("fails a queued request closed when its imagery source version is stale", async () => {
    const { worker, statements, parameters } = workerWithRows([
      [],
      [],
      [{
        id: "00000000-0000-4000-8000-000000000003",
        imagery_source_id: "arrabida-ortofotos-2025",
        source_version: "dgt-ortofotos-2025-webp95-v1",
        west: -9.1,
        south: 38.4,
        east: -8.9,
        north: 38.6,
        maximum_zoom: 19,
        estimated_tile_count: 100,
      }],
      [{ locked: true }],
      [],
      [],
    ]);
    await expect(worker.runOnce()).resolves.toBe(true);
    expect(statements.some((statement) => statement.includes("'source_version_mismatch'")))
      .toBe(true);
    expect(statements.some((statement) => statement.includes("VALUES ($1, 'BUILDING')")))
      .toBe(false);
    expect(parameters.some((values) => values.some((value) =>
      typeof value === "string" && value.includes("dgt-ortofotos-2025-webp95-z8-19-v2"))))
      .toBe(true);
  });

  it("reconciles a verified final file from an immutable publication intent", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-map-pack-recovery-"));
    const bytes = Buffer.from("verified portable pack");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const fileName = `rockdev-ortofotos2025-${sha256}.pmtiles`;
    await writeFile(join(root, fileName), bytes);
    try {
      const { worker, statements } = workerWithRows([
        [{ id: "00000000-0000-4000-8000-000000000001", estimated_tile_count: 42 }],
        [{ locked: true }],
        [{ state: "BUILDING", stale: true }],
        [{ file_name: fileName, sha256, byte_size: String(bytes.byteLength) }],
        [],
      ], root);
      await expect(worker.runOnce()).resolves.toBe(true);
      expect(statements.some((statement) => statement.includes("state, tile_count") &&
        statement.includes("'READY'"))).toBe(true);
      await expect(writeFile(join(root, fileName), bytes, { flag: "wx" })).rejects.toThrow();
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("retries an EXPIRED retention event and reconciles a prior scheduled deletion", async () => {
    const sha256 = "a".repeat(64);
    const fileName = `rockdev-ortofotos2025-${sha256}.pmtiles`;
    const { worker, statements, parameters } = workerWithRows([
      [],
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

  it("extracts new portable imagery packs from zoom 8", () => {
    expect(mapPackExtractionArguments(
      { masterArchive: "/map-data/arrabida-ortofotos-2025-v2.pmtiles", minimumZoom: 8 },
      "/packs/staging.part",
      { west: -9.1, south: 38.4, east: -8.9, north: 38.6, maximum_zoom: 17 },
    )).toEqual([
      "extract",
      "/map-data/arrabida-ortofotos-2025-v2.pmtiles",
      "/packs/staging.part",
      "--bbox=-9.1,38.4,-8.9,38.6",
      "--minzoom=8",
      "--maxzoom=17",
      "--overfetch=0",
    ]);
  });
});
