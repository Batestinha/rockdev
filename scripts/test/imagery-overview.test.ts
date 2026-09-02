import { createHash } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Compression, TileType, zxyToTileId, type Header, type PMTiles } from "pmtiles";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import {
  decodeWebpTile,
  overviewFactors,
  overviewStagingBounds,
  overviewStagingTileRange,
  requireImmutablePathAbsent,
  restoreRawHighZoomTiles,
  streamParentTilesToMbtiles,
  validateParentDigest,
  validateParentHeader,
} from "../derive-imagery-overviews.js";
import type { OpenLocalPmtiles } from "../lib/local-pmtiles.js";
import {
  RockdevImageryOverviewRequestSchema,
  type RockdevImageryOverviewRequest,
} from "../lib/imagery-overview-derivation.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function request(root: string): RockdevImageryOverviewRequest {
  return RockdevImageryOverviewRequestSchema.parse({
    schemaVersion: 1,
    contract: "topomare.rockdev.imagery-overview-request.v1",
    protectedBuilder: true,
    generatedAt: "2026-09-02T12:00:00.000Z",
    stagingRoot: root,
    inputPath: join(root, "arrabida-ortofotos-2025-v1.pmtiles"),
    outputPath: join(root, "arrabida-ortofotos-2025-v2.pmtiles"),
    receiptPath: join(root, "arrabida-ortofotos-2025-v2.receipt.json"),
    parent: {
      sourceReleaseId: "00000000-0000-4000-8000-000000000001",
      catalogVersion: "arrabida-dgt-ortofotos-lidar-trails-2026-08-30-v2",
      sourceId: "arrabida-ortofotos-2025",
      sourceVersion: "dgt-ortofotos-2025-webp95-v1",
      fileName: "arrabida-ortofotos-2025-v1.pmtiles",
      byteSize: 1_024,
      sha256: "a".repeat(64),
      minimumZoom: 14,
      maximumZoom: 19,
      bounds: [-9.2, 38.3, -8.7, 38.7],
    },
    output: {
      sourceVersion: "dgt-ortofotos-2025-webp95-z8-19-v2",
      fileName: "arrabida-ortofotos-2025-v2.pmtiles",
      minimumZoom: 8,
      maximumZoom: 19,
    },
    builderImage: `ghcr.io/batestinha/rockdev-geospatial@sha256:${"b".repeat(64)}`,
    tools: {
      gdaladdo: { path: join(root, "gdaladdo"), sha256: "c".repeat(64), version: "3.13.3" },
      pmtiles: { path: join(root, "pmtiles"), sha256: "d".repeat(64), version: "1.31.2" },
    },
    limits: {
      maximumInputBytes: 64 * 1_073_741_824,
      maximumStagingBytes: 128 * 1_073_741_824,
      maximumAddressedTiles: 2_000_000,
      lowerZoomWebpSamples: 6,
      transactionTiles: 512,
      transactionBytes: 1_048_576,
    },
  });
}

function header(): Header {
  return {
    specVersion: 3,
    rootDirectoryOffset: 127,
    rootDirectoryLength: 64,
    jsonMetadataOffset: 191,
    jsonMetadataLength: 2,
    leafDirectoryOffset: 193,
    leafDirectoryLength: 0,
    tileDataOffset: 193,
    tileDataLength: 1_000,
    numAddressedTiles: 6,
    numTileEntries: 6,
    numTileContents: 6,
    clustered: true,
    internalCompression: Compression.None,
    tileCompression: Compression.None,
    tileType: TileType.Webp,
    minZoom: 14,
    maxZoom: 19,
    minLon: -9.2,
    minLat: 38.3,
    maxLon: -8.7,
    maxLat: 38.7,
    centerZoom: 14,
    centerLon: -8.95,
    centerLat: 38.5,
  };
}

async function syntheticArchive(webp: Buffer): Promise<{ opened: OpenLocalPmtiles; maximumReads: () => number }> {
  const coordinates = [14, 15, 16, 17, 18, 19].map((z) => ({ z, x: 1, y: 1 }));
  let activeReads = 0;
  let maximumReads = 0;
  const archive = {
    source: {},
    cache: {
      getDirectory: async () => coordinates.map((coordinate) => ({
        tileId: zxyToTileId(coordinate.z, coordinate.x, coordinate.y),
        offset: 0,
        length: webp.byteLength,
        runLength: 1,
      })),
    },
    getZxy: async () => {
      activeReads += 1;
      maximumReads = Math.max(maximumReads, activeReads);
      await Promise.resolve();
      activeReads -= 1;
      return { data: webp.buffer.slice(webp.byteOffset, webp.byteOffset + webp.byteLength) };
    },
  } as unknown as PMTiles;
  return {
    opened: { archive, header: header(), close: async () => undefined },
    maximumReads: () => maximumReads,
  };
}

describe("immutable Ortofotos overview derivation", () => {
  it("streams the reviewed pyramid into private MBTiles and restores raw z14-19 rows", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-overview-test-"));
    roots.push(root);
    await chmod(root, 0o700);
    const webp = await sharp({
      create: { width: 256, height: 256, channels: 3, background: "#315c3a" },
    }).webp({ quality: 95 }).toBuffer();
    const fixture = await syntheticArchive(webp);
    await expect(decodeWebpTile(webp)).resolves.toBeUndefined();
    const undecodable = Buffer.alloc(12);
    undecodable.write("RIFF", 0, "ascii");
    undecodable.writeUInt32LE(4, 4);
    undecodable.write("WEBP", 8, "ascii");
    await expect(decodeWebpTile(undecodable)).rejects.toThrow();
    const stagingPath = join(root, "overview.mbtiles");
    const parsed = request(root);
    const parentInventory = await streamParentTilesToMbtiles({
      opened: fixture.opened,
      request: parsed,
      stagingPath,
    });
    expect(parentInventory.map((item) => item.zoom)).toEqual([14, 15, 16, 17, 18, 19]);
    expect(fixture.maximumReads()).toBe(1);

    const database = new DatabaseSync(stagingPath);
    expect(database.prepare(
      "SELECT DISTINCT zoom_level AS zoom FROM tiles ORDER BY zoom_level",
    ).all()).toEqual([{ zoom: 14 }]);
    expect(database.prepare(
      "SELECT COUNT(*) AS count FROM tiles WHERE zoom_level = 14",
    ).get()).toEqual({ count: 4_097 });
    expect(database.prepare(
      "SELECT name, value FROM metadata WHERE name IN ('minzoom', 'maxzoom') ORDER BY name",
    ).all()).toEqual([
      { name: "maxzoom", value: "14" },
      { name: "minzoom", value: "14" },
    ]);
    expect(database.prepare(
      "SELECT value FROM metadata WHERE name = 'bounds'",
    ).get()).toEqual({ value: overviewStagingBounds(parsed.parent.bounds).join(",") });
    const insert = database.prepare(
      "INSERT INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, 0, 0, ?)",
    );
    for (let zoom = 8; zoom <= 13; zoom += 1) insert.run(zoom, webp);
    database.prepare("UPDATE tiles SET tile_data = ? WHERE zoom_level = 14")
      .run(Buffer.from("corrupt"));
    database.close();

    const inventory = restoreRawHighZoomTiles(stagingPath, parsed.parent.bounds);
    expect(inventory.map((item) => item.zoom)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    const verified = new DatabaseSync(stagingPath, { readOnly: true });
    const high = verified.prepare("SELECT tile_data FROM tiles WHERE zoom_level = 14").get() as {
      tile_data: Uint8Array;
    };
    expect(createHash("sha256").update(high.tile_data).digest("hex"))
      .toBe(createHash("sha256").update(webp).digest("hex"));
    expect(verified.prepare(
      "SELECT COUNT(*) AS count FROM sqlite_schema WHERE name = 'rockdev_raw_tiles'",
    ).get()).toEqual({ count: 0 });
    expect(verified.prepare(
      "SELECT value FROM metadata WHERE name = 'bounds'",
    ).get()).toEqual({ value: parsed.parent.bounds.join(",") });
    verified.close();
  });

  it("uses only the power-of-two z8-13 overview factors", () => {
    expect(overviewFactors()).toEqual([2, 4, 8, 16, 32, 64]);
    const bounds = request("/tmp/rockdev-overview-bounds").parent.bounds;
    expect(overviewStagingTileRange(bounds)).toEqual({
      west: 121,
      east: 121,
      north: 98,
      south: 98,
    });
    expect(overviewStagingBounds(bounds)).toEqual([
      -9.84375,
      37.718590325588146,
      -8.4375,
      38.8225909761771,
    ]);
  });

  it("rejects a tampered digest or parent header before derivation", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-overview-binding-"));
    roots.push(root);
    const parsed = request(root);
    expect(() => validateParentDigest(parsed, { sha256: "e".repeat(64), byteSize: 1_024 }))
      .toThrow(/digest or byte size/u);
    expect(() => validateParentHeader({ ...header(), minZoom: 13 }, parsed))
      .toThrow(/header differs/u);
  });

  it("refuses to replace an immutable output path", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-overview-immutable-"));
    roots.push(root);
    const output = join(root, "arrabida-ortofotos-2025-v2.pmtiles");
    await writeFile(output, "already published");
    await expect(requireImmutablePathAbsent(output, "immutable derivation output"))
      .rejects.toThrow(/replacement is forbidden/u);
  });
});
