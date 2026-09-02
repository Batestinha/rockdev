import { createHash } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  RockdevMapCatalogV2Schema,
  type RockdevMapCatalogV2,
} from "@topomare/rockdev-contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  publishGeospatialMapData,
  reusableArtifactSourceIds,
  RockdevGeospatialDeploymentManifestSchema,
  type RockdevGeospatialDeploymentManifest,
} from "../publish-geospatial-map-data.js";

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const coverage = {
  type: "Polygon" as const,
  coordinates: [[
    [-9.2, 38.3] as [number, number], [-8.7, 38.3] as [number, number],
    [-8.7, 38.7] as [number, number], [-9.2, 38.7] as [number, number],
    [-9.2, 38.3] as [number, number],
  ]],
};
const rights = {
  viewAllowed: true as const,
  offlineAllowed: true,
  analysisAllowed: true,
  redistributionAllowed: true,
  licenseUrl: "https://example.test/license",
  reviewedAt: "2026-09-02T12:00:00.000Z",
  basisSha256: "a".repeat(64),
};

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function fixture(): {
  current: RockdevMapCatalogV2;
  manifest: RockdevGeospatialDeploymentManifest;
  files: { vector: Buffer; imagery: Buffer; dem: Buffer };
} {
  const files = {
    vector: Buffer.from("reviewed-vector"),
    imagery: Buffer.from("derived-z8-19-imagery"),
    dem: Buffer.from("reviewed-base-dem"),
  };
  const vector = {
    sourceId: "portugal-vector",
    sourceVersion: "portugal-protomaps-2026-08-26",
    title: "Portugal vector",
    kind: "VECTOR_PMTILES" as const,
    role: "VECTOR_BASEMAP" as const,
    coverage,
    minimumZoom: 0,
    maximumZoom: 14,
    defaultPriority: 1,
    attribution: { text: "OSM", url: "https://example.test/osm" },
    rights,
    archiveUrl: "https://rockdev.topomare.de/maps/portugal.pmtiles",
    archiveSha256: digest(files.vector),
    archiveByteSize: files.vector.byteLength,
    vectorSchema: "PROTOMAPS" as const,
  };
  const dem = {
    sourceId: "arrabida-base-dem",
    sourceVersion: "dgt-mdt10m2024-regional-v1",
    title: "Base DEM",
    kind: "RASTER_DEM_PMTILES" as const,
    role: "LIDAR_DEM" as const,
    regionId: "arrabida",
    coverage,
    minimumZoom: 8,
    maximumZoom: 14,
    defaultPriority: 10,
    attribution: { text: "DGT", url: "https://example.test/dgt" },
    rights,
    archiveUrl: "https://rockdev.topomare.de/maps/arrabida-base-dem-v1.pmtiles",
    archiveSha256: digest(files.dem),
    archiveByteSize: files.dem.byteLength,
    encoding: "terrarium" as const,
    tileSize: 256 as const,
    verticalDatum: "CASCAIS_HEIGHT" as const,
    resolutionClass: "BASE" as const,
    nativeResolutionMetres: 10,
  };
  const oldImageryBytes = Buffer.from("reviewed-z14-19-parent");
  const oldImagery = {
    sourceId: "arrabida-ortofotos-2025",
    sourceVersion: "dgt-ortofotos-2025-webp95-v1",
    title: "DGT Ortofotos 2025",
    kind: "COMPOSITE_IMAGERY" as const,
    role: "IMAGERY_BASEMAP" as const,
    regionId: "arrabida",
    coverage,
    minimumZoom: 14,
    maximumZoom: 19,
    defaultPriority: 100,
    attribution: { text: "DGT", url: "https://example.test/dgt" },
    rights,
    archiveUrl: "https://rockdev.topomare.de/maps/arrabida-ortofotos-2025-v1.pmtiles",
    archiveSha256: digest(oldImageryBytes),
    archiveByteSize: oldImageryBytes.byteLength,
    tileSize: 256 as const,
    format: "WEBP" as const,
    online: {
      kind: "WMS_RASTER" as const,
      coverage,
      minimumZoom: 14,
      maximumZoom: 19,
      baseUrl: "https://example.test/wms",
      version: "1.1.1" as const,
      spatialReference: "EPSG:3857" as const,
      layers: "ortos",
      styles: "",
      format: "image/jpeg" as const,
      tileSize: 256 as const,
    },
  };
  const current = RockdevMapCatalogV2Schema.parse({
    schemaVersion: 2,
    contract: "topomare.rockdev.map-catalog.v2",
    catalogVersion: "arrabida-dgt-ortofotos-lidar-trails-2026-08-30-v2",
    generatedAt: "2026-08-30T12:00:00.000Z",
    areas: { park: coverage, land: coverage, acquisition: coverage, terrainSupport: coverage },
    sources: [vector, oldImagery, dem],
  });
  const imagery = {
    ...oldImagery,
    sourceVersion: "dgt-ortofotos-2025-webp95-z8-19-v2",
    minimumZoom: 8,
    archiveUrl: "https://rockdev.topomare.de/maps/arrabida-ortofotos-2025-v2.pmtiles",
    archiveSha256: digest(files.imagery),
    archiveByteSize: files.imagery.byteLength,
  };
  const catalog = RockdevMapCatalogV2Schema.parse({
    ...current,
    catalogVersion: "arrabida-dgt-ortofotos-lidar-trails-2026-09-02-v3",
    generatedAt: "2026-09-02T12:00:00.000Z",
    sources: [vector, imagery, dem],
  });
  const artifacts = [
    [vector.sourceId, "portugal.pmtiles", files.vector],
    [imagery.sourceId, "arrabida-ortofotos-2025-v2.pmtiles", files.imagery],
    [dem.sourceId, "arrabida-base-dem-v1.pmtiles", files.dem],
  ].map(([sourceId, fileName, bytes]) => ({
    sourceId: String(sourceId),
    acquisitionUrl: `https://acquisition.example.test/${String(fileName)}`,
    fileName: String(fileName),
    sha256: digest(bytes as Buffer),
    byteSize: (bytes as Buffer).byteLength,
  }));
  const receipt = {
    schemaVersion: 1 as const,
    contract: "topomare.rockdev.imagery-overview-derivation.v1" as const,
    generatedAt: "2026-09-02T12:00:00.000Z",
    parent: {
      sourceReleaseId: "00000000-0000-4000-8000-000000000001",
      catalogVersion: current.catalogVersion,
      sourceId: oldImagery.sourceId,
      sourceVersion: oldImagery.sourceVersion,
      fileName: "arrabida-ortofotos-2025-v1.pmtiles",
      byteSize: oldImageryBytes.byteLength,
      sha256: digest(oldImageryBytes),
      minimumZoom: 14 as const,
      maximumZoom: 19 as const,
      bounds: [-9.2, 38.3, -8.7, 38.7] as [number, number, number, number],
    },
    output: {
      sourceId: imagery.sourceId,
      sourceVersion: imagery.sourceVersion,
      fileName: "arrabida-ortofotos-2025-v2.pmtiles" as const,
      byteSize: files.imagery.byteLength,
      sha256: digest(files.imagery),
      minimumZoom: 8 as const,
      maximumZoom: 19 as const,
      bounds: [-9.2, 38.3, -8.7, 38.7] as [number, number, number, number],
    },
    toolchain: {
      builderImage: `ghcr.io/batestinha/rockdev-geospatial@sha256:${"b".repeat(64)}`,
      node: "v22.23.2",
      gdaladdo: { sha256: "c".repeat(64), version: "GDAL 3.13.3" },
      pmtiles: { sha256: "d".repeat(64), version: "1.31.2" },
    },
    zoomInventory: Array.from({ length: 12 }, (_unused, index) => ({
      zoom: index + 8,
      tileCount: 1,
      tileBytes: 12,
    })),
    validation: {
      inputDigestAndHeaderVerified: true as const,
      boundsUnchanged: true as const,
      highZoomCoordinatesIdentical: true as const,
      highZoomPayloadsByteIdentical: true as const,
      populatedZooms: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19] as const,
      lowerZoomWebpSamples: 6,
    },
  };
  const manifest = RockdevGeospatialDeploymentManifestSchema.parse({
    schemaVersion: 2,
    contract: "topomare.rockdev.geospatial-deployment.v2",
    publicMapOrigin: "https://rockdev.topomare.de",
    previousCatalogVersion: current.catalogVersion,
    changedSourceIds: [imagery.sourceId],
    catalog,
    artifacts,
    imageryDerivationReceipt: {
      fileName: "arrabida-ortofotos-2025-v2.receipt.json",
      sha256: "e".repeat(64),
      byteSize: 1_024,
      receipt,
    },
  });
  return { current, manifest, files };
}

describe("geospatial deployment v2 delta publication", () => {
  it("binds the previous catalog, changed imagery, and immutable derivation receipt", () => {
    const { manifest } = fixture();
    expect(manifest.schemaVersion).toBe(2);
    if (manifest.schemaVersion !== 2) throw new Error("expected deployment v2");
    expect(manifest.changedSourceIds).toEqual(["arrabida-ortofotos-2025"]);
    expect(() => RockdevGeospatialDeploymentManifestSchema.parse({
      ...manifest,
      changedSourceIds: ["portugal-vector"],
    })).toThrow(/derivation receipt/u);
  });

  it("reuses exact unchanged catalog artifacts and downloads only v2 imagery", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-geospatial-delta-"));
    roots.push(root);
    const { current, manifest, files } = fixture();
    await writeFile(join(root, "catalog.json"), `${JSON.stringify(current)}\n`);
    await writeFile(join(root, "portugal.pmtiles"), files.vector);
    await writeFile(join(root, "arrabida-base-dem-v1.pmtiles"), files.dem);
    const reusable = await reusableArtifactSourceIds(manifest, root);
    expect([...reusable]).toEqual(["portugal-vector", "arrabida-base-dem"]);

    const requests: string[] = [];
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      requests.push(String(url));
      const range = new Headers(init?.headers).get("range");
      const match = /^bytes=(\d+)-(\d+)$/u.exec(range ?? "");
      if (!match) throw new Error("missing range");
      const start = Number(match[1]);
      const end = Number(match[2]);
      const body = files.imagery.subarray(start, end + 1);
      return new Response(body, {
        status: 206,
        headers: {
          "content-length": String(body.byteLength),
          "content-range": `bytes ${start}-${end}/${files.imagery.byteLength}`,
        },
      });
    });
    await publishGeospatialMapData(manifest, root);
    expect(requests).toEqual(["https://acquisition.example.test/arrabida-ortofotos-2025-v2.pmtiles"]);
    expect(JSON.parse(await readFile(join(root, "catalog.json"), "utf8")).catalogVersion)
      .toBe("arrabida-dgt-ortofotos-lidar-trails-2026-09-02-v3");
  });

  it("falls back to full digest verification when safe metadata differs", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-geospatial-full-check-"));
    roots.push(root);
    const { current, manifest, files } = fixture();
    await writeFile(join(root, "catalog.json"), `${JSON.stringify(current)}\n`);
    await writeFile(join(root, "portugal.pmtiles"), Buffer.alloc(files.vector.byteLength, 0x78));
    await chmod(join(root, "portugal.pmtiles"), 0o666);
    await writeFile(join(root, "arrabida-base-dem-v1.pmtiles"), files.dem);
    expect(await reusableArtifactSourceIds(manifest, root)).toEqual(new Set());
    await expect(publishGeospatialMapData(manifest, root))
      .rejects.toThrow(/different immutable content/u);
  });
});
