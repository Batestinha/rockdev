import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ROCKDEV_MAP_CATALOG_CONTRACT } from "@topomare/rockdev-contracts";
import {
  loadRockdevMapCatalog,
  MAXIMUM_MAP_CATALOG_BYTES,
} from "../src/rockdev/map-catalog-service.js";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, { recursive: true })));
});

function fixtureCatalog() {
  return {
    schemaVersion: 1,
    contract: ROCKDEV_MAP_CATALOG_CONTRACT,
    catalogVersion: "arrabida-2026-08",
    generatedAt: "2026-08-27T12:00:00.000Z",
    sources: [{
      kind: "VECTOR_PMTILES",
      sourceId: "portugal-vector",
      sourceVersion: "2026-08-26",
      title: "Portugal vector map",
      role: "VECTOR_BASEMAP",
      coverage: {
        type: "Polygon",
        coordinates: [[[-9, 38], [-8, 38], [-8, 39], [-9, 38]]],
      },
      minimumZoom: 0,
      maximumZoom: 16,
      defaultPriority: 1,
      attribution: {
        text: "OpenStreetMap contributors",
        url: "https://www.openstreetmap.org/copyright",
      },
      rights: {
        viewAllowed: true,
        offlineAllowed: true,
        analysisAllowed: true,
        redistributionAllowed: true,
        licenseUrl: "https://www.openstreetmap.org/copyright",
        reviewedAt: "2026-08-27T12:00:00.000Z",
        basisSha256: "a".repeat(64),
      },
      archiveUrl: "https://rockdev.example/maps/portugal.pmtiles",
      archiveSha256: "b".repeat(64),
      archiveByteSize: 1_024,
    }],
  };
}

describe("RockDev map catalog startup loader", () => {
  it("keeps the catalog bound large enough for reviewed v2 AOI geometry", () => {
    expect(MAXIMUM_MAP_CATALOG_BYTES).toBe(8 * 1024 * 1024);
  });

  it("loads one bounded, strict, regular JSON file", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-map-catalog-"));
    temporaryRoots.push(root);
    const path = join(root, "catalog.json");
    await writeFile(path, JSON.stringify(fixtureCatalog()));

    await expect(loadRockdevMapCatalog(path)).resolves.toMatchObject({
      catalogVersion: "arrabida-2026-08",
    });
  });

  it("loads a valid catalog larger than the former one MiB limit", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-map-catalog-"));
    temporaryRoots.push(root);
    const path = join(root, "catalog.json");
    const firstPosition: [number, number] = [-8.999_999_999_999, 38.000_000_000_001];
    const secondPosition: [number, number] = [-8.888_888_888_888, 38.111_111_111_111];
    const ring = [
      ...Array.from({ length: 3_000 }, (_, index) =>
        index % 2 === 0 ? firstPosition : secondPosition),
      firstPosition,
    ];
    const baseSource = fixtureCatalog().sources[0]!;
    const catalog = {
      ...fixtureCatalog(),
      sources: Array.from({ length: 20 }, (_, index) => ({
        ...baseSource,
        sourceId: `portugal-vector-${String(index)}`,
        archiveUrl: `https://rockdev.example/maps/portugal-${String(index)}.pmtiles`,
        coverage: { type: "Polygon" as const, coordinates: [ring] },
      })),
    };
    const serialized = JSON.stringify(catalog);
    expect(Buffer.byteLength(serialized)).toBeGreaterThan(1_048_576);
    expect(Buffer.byteLength(serialized)).toBeLessThan(MAXIMUM_MAP_CATALOG_BYTES);
    await writeFile(path, serialized);

    await expect(loadRockdevMapCatalog(path)).resolves.toMatchObject({
      catalogVersion: "arrabida-2026-08",
    });
  });

  it("rejects symbolic links and invalid catalogs", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-map-catalog-"));
    temporaryRoots.push(root);
    const target = join(root, "target.json");
    const link = join(root, "catalog.json");
    await writeFile(target, JSON.stringify(fixtureCatalog()));
    await symlink(target, link);
    await expect(loadRockdevMapCatalog(link)).rejects.toThrow(/could not be loaded/u);

    await writeFile(target, JSON.stringify({ ...fixtureCatalog(), sources: [] }));
    await expect(loadRockdevMapCatalog(target)).rejects.toThrow(/could not be loaded/u);
  });
});
