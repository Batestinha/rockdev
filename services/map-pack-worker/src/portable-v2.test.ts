import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Pool } from "pg";
import { MapPackWorker } from "./worker.js";
import { buildPortableV2, verifyPortableV2 } from "./portable-v2.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "rockdev-portable-v2-"));
  roots.push(root);
  const imagery = join(root, "imagery.pmtiles");
  const geology = join(root, "geology.pmtiles");
  await writeFile(imagery, pmtiles(8, 19, 0x31));
  await writeFile(geology, pmtiles(14, 17, 0x42));
  return { root, imagery, geology };
}

function pmtiles(minimumZoom: number, maximumZoom: number, value: number): Buffer {
  const bytes = Buffer.alloc(256, value);
  bytes.write("PMTiles", 0, 7, "ascii");
  bytes[7] = 3;
  bytes.writeBigUInt64LE(127n, 8);
  bytes.writeBigUInt64LE(1n, 16);
  bytes.writeBigUInt64LE(128n, 56);
  bytes.writeBigUInt64LE(128n, 64);
  bytes[100] = minimumZoom;
  bytes[101] = maximumZoom;
  return bytes;
}

async function build(root: string, imagery: string, geology: string | undefined, name: string, maximumOutputBytes?: number) {
  const outputPath = join(root, name);
  await buildPortableV2({
    outputPath,
    ...(maximumOutputBytes !== undefined ? { maximumOutputBytes } : {}),
    catalogVersion: "arrabida-map-v3",
    bounds: { west: -9.1, south: 38.4, east: -8.8, north: 38.7 },
    createdAt: "2026-09-03T00:00:00.000Z",
    imagery: {
      sourceId: "arrabida-ortofotos-2025",
      sourceVersion: "dgt-ortofotos-2025-webp95-z8-19-v2",
      role: "IMAGERY_BASEMAP",
      path: "maps/imagery.pmtiles",
      filePath: imagery,
      attribution: { text: "DGT", url: "https://www.dgterritorio.gov.pt/" },
      useRestrictions: [],
    },
    geology: geology ? {
      sourceId: "arrabida-lneg-cgp50k-38b",
      sourceVersion: "lneg-cgp50k-38b-v1",
      role: "GEOLOGY_OVERLAY",
      path: "maps/geology.pmtiles",
      filePath: geology,
      attribution: { text: "LNEG 38-B", url: "https://geoportal.lneg.pt/" },
      useRestrictions: ["NON_COMMERCIAL"],
    } : undefined,
  });
  return outputPath;
}

describe("portable map-pack v2", () => {
  it("writes a deterministic exact three-entry USTAR and verifies both PMTiles", async () => {
    const { root, imagery, geology } = await fixture();
    const first = await build(root, imagery, geology, `${randomUUID()}.part`);
    const second = await build(root, imagery, geology, `${randomUUID()}.part`);
    expect(await readFile(first)).toEqual(await readFile(second));
    const verified = await verifyPortableV2(first);
    expect(verified.manifest.entries).toEqual([
      "manifest.json", "maps/imagery.pmtiles", "maps/geology.pmtiles",
    ]);
    expect(verified.manifest.sources.map((source) => source.header.maximumZoom))
      .toEqual([19, 17]);
  });

  it("rejects an archive whose inner PMTiles bytes were changed", async () => {
    const { root, imagery, geology } = await fixture();
    const output = await build(root, imagery, geology, `${randomUUID()}.part`);
    const bytes = await readFile(output);
    const imageryHeaderOffset = bytes.lastIndexOf(Buffer.from("maps/imagery.pmtiles", "ascii"));
    expect(imageryHeaderOffset).toBeGreaterThan(0);
    const imageryDataOffset = imageryHeaderOffset + 512;
    bytes[imageryDataOffset + 200] ^= 0xff;
    await writeFile(output, bytes);
    await expect(verifyPortableV2(output)).rejects.toThrow(/digest differs/u);
  });
});

// Reuse the same bounded bundle and PMTiles fixture for publication recovery.
it("recovers an immutable v2 publication and retains the verified file", async () => {
  const { root, imagery, geology } = await fixture();
  const output = await build(root, imagery, geology, "retained.part");
  const verified = await verifyPortableV2(output);
  const fileName = `rockdev-arrabida-${verified.outerSha256}.rockdev-map-pack`;
  const finalPath = join(root, fileName);
  await rename(output, finalPath);
  const statements: string[] = [];
  const rows: unknown[][] = [[{ locked: true }], [], [{ id: "00000000-0000-4000-8000-000000000001" }],
    [{ locked: true }], [{ state: "BUILDING", stale: true }], [{ file_name: fileName,
      outer_sha256: verified.outerSha256, outer_byte_size: String(verified.outerByteSize),
      manifest_sha256: verified.manifestSha256 }]];
  const client = { query: async (statement: string) => {
    statements.push(statement); return { rows: rows.shift() ?? [] };
  }, release: () => undefined };
  const worker = new MapPackWorker({ connect: async () => client } as unknown as Pool, {
    databaseUrl: "postgresql://unused", pmtilesExecutable: "/unused/pmtiles",
    masterArchive: imagery, geologyArchive: geology, dataRoot: root,
    expectedImagerySourceId: "arrabida-ortofotos-2025",
    expectedImagerySourceVersion: "dgt-ortofotos-2025-webp95-z8-19-v2", minimumZoom: 8,
    pollMilliseconds: 5_000,
  });
  await expect(worker.runOnce()).resolves.toBe(true);
  expect(statements.some((statement) => statement.includes("map_pack_status_events_v2") &&
    statement.includes("VALUES ($1,'READY'"))).toBe(true);
  expect((await verifyPortableV2(finalPath)).outerSha256).toBe(verified.outerSha256);
});

it("refuses a v2 bundle before writing when the shared store budget is insufficient", async () => {
  const { root, imagery, geology } = await fixture();
  await expect(build(root, imagery, geology, "too-large.part", 1024)).rejects.toThrow(/available store capacity/);
  await expect(readFile(join(root, "too-large.part"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("builds and verifies imagery-only bundles and rejects undeclared trailing entries", async () => {
  const { root, imagery } = await fixture();
  const output = await build(root, imagery, undefined, "imagery-only.part");
  const verified = await verifyPortableV2(output);
  expect(verified.manifest.entries).toEqual(["manifest.json", "maps/imagery.pmtiles"]);
  expect(verified.manifest.sources).toHaveLength(1);
  expect(verified.manifest.usageClass).toBe("COMMERCIAL");
  await writeFile(output, Buffer.concat([await readFile(output), Buffer.alloc(512)]));
  await expect(verifyPortableV2(output)).rejects.toThrow(/exactly two zero blocks/);
});
