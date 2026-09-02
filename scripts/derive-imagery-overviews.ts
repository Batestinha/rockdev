import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  open,
  rm,
  stat,
  unlink,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { Compression, TileType, type Header } from "pmtiles";
import sharp from "sharp";
import {
  iterateArchiveTiles,
  openLocalPmtiles,
  type OpenLocalPmtiles,
  type TileCoordinate,
} from "./lib/local-pmtiles.js";
import {
  RockdevImageryDerivationReceiptSchema,
  RockdevImageryOverviewRequestSchema,
  type RockdevImageryDerivationReceipt,
  type RockdevImageryOverviewRequest,
} from "./lib/imagery-overview-derivation.js";

const MAXIMUM_TILE_BYTES = 4 * 1_048_576;
const MAXIMUM_REQUEST_BYTES = 64 * 1_024;
const MAXIMUM_STAGING_BASE_TILES = 16_384;
const MAXIMUM_TOOL_OUTPUT_BYTES = 4 * 1_048_576;
const WEB_MERCATOR_MAX_LATITUDE = 85.0511287798066;
const POPULATED_ZOOMS = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19] as const;

interface StableFileIdentity {
  dev: bigint;
  ino: bigint;
  size: number;
  mtimeNs: bigint;
  ctimeNs: bigint;
}

interface FileDigest {
  sha256: string;
  byteSize: number;
  identity: StableFileIdentity;
}

export interface ZoomInventoryItem {
  zoom: number;
  tileCount: number;
  tileBytes: number;
}

function sameIdentity(left: StableFileIdentity, right: StableFileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino && left.size === right.size &&
    left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
}

async function digestStableFile(path: string, maximumBytes: number): Promise<FileDigest> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size < 1n || before.size > BigInt(maximumBytes) ||
        before.size > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error(`${path} is not one bounded regular file`);
    }
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    const after = await handle.stat({ bigint: true });
    const beforeIdentity: StableFileIdentity = {
      dev: before.dev,
      ino: before.ino,
      size: Number(before.size),
      mtimeNs: before.mtimeNs,
      ctimeNs: before.ctimeNs,
    };
    const afterIdentity: StableFileIdentity = {
      dev: after.dev,
      ino: after.ino,
      size: Number(after.size),
      mtimeNs: after.mtimeNs,
      ctimeNs: after.ctimeNs,
    };
    if (!sameIdentity(beforeIdentity, afterIdentity)) {
      throw new Error(`${path} changed while it was hashed`);
    }
    return {
      sha256: digest.digest("hex"),
      byteSize: Number(after.size),
      identity: afterIdentity,
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function readRequest(path: string): Promise<RockdevImageryOverviewRequest> {
  if (!isAbsolute(path) || resolve(path) !== path) {
    throw new Error("imagery overview request path must be absolute and normalized");
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > MAXIMUM_REQUEST_BYTES ||
        (metadata.mode & 0o077) !== 0) {
      throw new Error("imagery overview request must be one bounded owner-private file");
    }
    return RockdevImageryOverviewRequestSchema.parse(JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile()),
    ));
  } finally {
    await handle.close();
  }
}

async function requireOwnerPrivateDirectory(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isDirectory() || (metadata.mode & 0o077) !== 0) {
      throw new Error(`${path} must be one owner-private directory`);
    }
  } finally { await handle.close(); }
}

export async function requireImmutablePathAbsent(path: string, label: string): Promise<void> {
  try {
    await lstat(path);
    throw new Error(`${label} already exists; immutable output replacement is forbidden`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function headerBounds(header: Header): [number, number, number, number] {
  return [header.minLon, header.minLat, header.maxLon, header.maxLat];
}

export function validateParentHeader(
  header: Header,
  request: RockdevImageryOverviewRequest,
): void {
  if (header.specVersion !== 3 || header.tileType !== TileType.Webp ||
      header.tileCompression !== Compression.None ||
      header.minZoom !== request.parent.minimumZoom ||
      header.maxZoom !== request.parent.maximumZoom ||
      JSON.stringify(headerBounds(header)) !== JSON.stringify(request.parent.bounds)) {
    throw new Error("reviewed parent PMTiles header differs from the derivation request");
  }
}

export function validateParentDigest(
  request: RockdevImageryOverviewRequest,
  actual: { sha256: string; byteSize: number },
): void {
  if (actual.sha256 !== request.parent.sha256 || actual.byteSize !== request.parent.byteSize) {
    throw new Error("reviewed parent digest or byte size differs from the derivation request");
  }
}

export function validateWebpTileFrame(bytes: Uint8Array): void {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.byteLength < 12 || view.byteLength > MAXIMUM_TILE_BYTES ||
      view.subarray(0, 4).toString("ascii") !== "RIFF" ||
      view.subarray(8, 12).toString("ascii") !== "WEBP" ||
      view.readUInt32LE(4) + 8 !== view.byteLength) {
    throw new Error("imagery archive contains an invalid or oversized WebP tile frame");
  }
}

function toTmsRow(coordinate: TileCoordinate): number {
  return 2 ** coordinate.z - 1 - coordinate.y;
}

function clampTile(value: number, scale: number): number {
  return Math.max(0, Math.min(scale - 1, value));
}

export function overviewStagingTileRange(
  bounds: RockdevImageryOverviewRequest["parent"]["bounds"],
): { west: number; east: number; north: number; south: number } {
  const zoom = 8;
  const scale = 2 ** zoom;
  const longitudePosition = (longitude: number) => (longitude + 180) / 360 * scale;
  const latitudePosition = (latitude: number) => {
    const bounded = Math.max(
      -WEB_MERCATOR_MAX_LATITUDE,
      Math.min(WEB_MERCATOR_MAX_LATITUDE, latitude),
    );
    const radians = bounded * Math.PI / 180;
    return (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 * scale;
  };
  const west = clampTile(Math.floor(longitudePosition(bounds[0])), scale);
  const east = clampTile(Math.ceil(longitudePosition(bounds[2])) - 1, scale);
  const north = clampTile(Math.floor(latitudePosition(bounds[3])), scale);
  const south = clampTile(Math.ceil(latitudePosition(bounds[1])) - 1, scale);
  return { west, east, north, south };
}

export function overviewStagingBounds(
  bounds: RockdevImageryOverviewRequest["parent"]["bounds"],
): [number, number, number, number] {
  const zoom = 8;
  const scale = 2 ** zoom;
  const { west, east, north, south } = overviewStagingTileRange(bounds);
  const longitude = (tile: number) => tile / scale * 360 - 180;
  const latitude = (tile: number) => {
    const mercator = Math.PI * (1 - 2 * tile / scale);
    return Math.atan(Math.sinh(mercator)) * 180 / Math.PI;
  };
  return [longitude(west), latitude(south + 1), longitude(east + 1), latitude(north)];
}

function metadataRows(
  request: RockdevImageryOverviewRequest,
): Array<[string, string]> {
  const stagingBounds = overviewStagingBounds(request.parent.bounds);
  return [
    ["name", request.output.fileName],
    ["description", "Average-resampled z8-13 overviews with byte-identical reviewed z14-19 tiles"],
    ["type", "baselayer"],
    ["version", "1.0"],
    ["format", "webp"],
    // The reviewed footprint is smaller than one z8 tile. GDAL otherwise stops
    // once an overview is below its 256 px MBTiles block size and omits z8-9.
    // Missing pixels in this tile-aligned staging extent remain transparent;
    // the exact reviewed bounds are restored before PMTiles conversion.
    ["bounds", stagingBounds.join(",")],
    ["minzoom", "14"],
    // GDAL builds MBTiles overviews down from the dataset's maximum zoom. Expose
    // only reviewed z14 in the working tiles table and declare it as the base;
    // z15-19 remain protected in rockdev_raw_tiles until restoration.
    ["maxzoom", "14"],
  ];
}

async function enforceStagingBound(path: string, maximumBytes: number): Promise<void> {
  const metadata = await lstat(path);
  let allocated = metadata.size;
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    try {
      const sidecar = await lstat(`${path}${suffix}`);
      if (!sidecar.isFile() || sidecar.isSymbolicLink() || (sidecar.mode & 0o077) !== 0) {
        throw new Error("imagery MBTiles staging has an unsafe SQLite sidecar");
      }
      allocated += sidecar.size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (!metadata.isFile() || metadata.isSymbolicLink() || (metadata.mode & 0o077) !== 0 ||
      allocated > maximumBytes) {
    throw new Error("imagery MBTiles staging exceeded its bounded regular-file allocation");
  }
}

export async function streamParentTilesToMbtiles(input: {
  opened: OpenLocalPmtiles;
  request: RockdevImageryOverviewRequest;
  stagingPath: string;
}): Promise<ZoomInventoryItem[]> {
  const transparentTile = await sharp({
    create: {
      width: 256,
      height: 256,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  }).webp({ lossless: true }).toBuffer();
  validateWebpTileFrame(transparentTile);
  const exclusive = await open(
    input.stagingPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  await exclusive.close();
  await chmod(input.stagingPath, 0o600);
  const database = new DatabaseSync(input.stagingPath, {
    enableForeignKeyConstraints: true,
    enableDoubleQuotedStringLiterals: false,
    allowExtension: false,
    timeout: 30_000,
  });
  const counts = new Map<number, { tileCount: number; tileBytes: number }>();
  let transactionOpen = false;
  try {
    database.exec("PRAGMA page_size=4096; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA temp_store=FILE; PRAGMA trusted_schema=OFF;");
    database.exec(`
      CREATE TABLE metadata (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE tiles (
        zoom_level INTEGER NOT NULL,
        tile_column INTEGER NOT NULL,
        tile_row INTEGER NOT NULL,
        tile_data BLOB NOT NULL,
        PRIMARY KEY (zoom_level, tile_column, tile_row)
      ) WITHOUT ROWID;
      CREATE TABLE rockdev_raw_tiles (
        zoom_level INTEGER NOT NULL,
        tile_column INTEGER NOT NULL,
        tile_row INTEGER NOT NULL,
        tile_data BLOB NOT NULL,
        PRIMARY KEY (zoom_level, tile_column, tile_row)
      ) WITHOUT ROWID;
    `);
    const insertMetadata = database.prepare("INSERT INTO metadata (name, value) VALUES (?, ?)");
    for (const [name, value] of metadataRows(input.request)) insertMetadata.run(name, value);
    const insertTile = database.prepare(`
      INSERT INTO tiles (zoom_level, tile_column, tile_row, tile_data) VALUES (?, ?, ?, ?)
    `);
    const insertRaw = database.prepare(`
      INSERT INTO rockdev_raw_tiles (zoom_level, tile_column, tile_row, tile_data)
      VALUES (?, ?, ?, ?)
    `);
    let batchTiles = 0;
    let batchBytes = 0;
    database.exec("BEGIN IMMEDIATE");
    transactionOpen = true;
    for await (const coordinate of iterateArchiveTiles(
      input.opened,
      input.request.limits.maximumAddressedTiles,
    )) {
      if (coordinate.z < 14 || coordinate.z > 19) {
        throw new Error("reviewed parent contains a tile outside zooms 14 through 19");
      }
      const tile = await input.opened.archive.getZxy(coordinate.z, coordinate.x, coordinate.y);
      if (!tile) throw new Error("reviewed parent directory points to a missing tile");
      const bytes = Buffer.from(tile.data);
      validateWebpTileFrame(bytes);
      const row = toTmsRow(coordinate);
      if (coordinate.z === 14) {
        insertTile.run(coordinate.z, coordinate.x, row, bytes);
      }
      insertRaw.run(coordinate.z, coordinate.x, row, bytes);
      const current = counts.get(coordinate.z) ?? { tileCount: 0, tileBytes: 0 };
      current.tileCount += 1;
      current.tileBytes += bytes.byteLength;
      counts.set(coordinate.z, current);
      batchTiles += 1;
      batchBytes += bytes.byteLength * (coordinate.z === 14 ? 2 : 1);
      if (batchTiles >= input.request.limits.transactionTiles ||
          batchBytes >= input.request.limits.transactionBytes) {
        database.exec("COMMIT");
        transactionOpen = false;
        await enforceStagingBound(
          input.stagingPath,
          input.request.limits.maximumStagingBytes,
        );
        database.exec("BEGIN IMMEDIATE");
        transactionOpen = true;
        batchTiles = 0;
        batchBytes = 0;
      }
    }
    database.exec("COMMIT");
    transactionOpen = false;
    await enforceStagingBound(input.stagingPath, input.request.limits.maximumStagingBytes);

    // The reviewed AOI occupies only part of its enclosing z8 tile. Populate
    // absent z14 cells with transparent WebP so GDAL does not emit thousands of
    // missing-tile diagnostics while producing its complete z8-13 pyramid.
    const stagingRange = overviewStagingTileRange(input.request.parent.bounds);
    const factor = 2 ** (14 - 8);
    const minimumX = stagingRange.west * factor;
    const maximumX = (stagingRange.east + 1) * factor - 1;
    const minimumY = stagingRange.north * factor;
    const maximumY = (stagingRange.south + 1) * factor - 1;
    const stagingBaseTiles = (maximumX - minimumX + 1) * (maximumY - minimumY + 1);
    if (!Number.isSafeInteger(stagingBaseTiles) || stagingBaseTiles < 1 ||
        stagingBaseTiles > MAXIMUM_STAGING_BASE_TILES) {
      throw new Error("tile-aligned imagery staging extent exceeds its z14 tile bound");
    }
    const insertPadding = database.prepare(`
      INSERT OR IGNORE INTO tiles (zoom_level, tile_column, tile_row, tile_data)
      VALUES (14, ?, ?, ?)
    `);
    let paddingBatchTiles = 0;
    let paddingBatchBytes = 0;
    database.exec("BEGIN IMMEDIATE");
    transactionOpen = true;
    for (let x = minimumX; x <= maximumX; x += 1) {
      for (let y = minimumY; y <= maximumY; y += 1) {
        insertPadding.run(x, 2 ** 14 - 1 - y, transparentTile);
        paddingBatchTiles += 1;
        paddingBatchBytes += transparentTile.byteLength;
        if (paddingBatchTiles >= input.request.limits.transactionTiles ||
            paddingBatchBytes >= input.request.limits.transactionBytes) {
          database.exec("COMMIT");
          transactionOpen = false;
          await enforceStagingBound(
            input.stagingPath,
            input.request.limits.maximumStagingBytes,
          );
          database.exec("BEGIN IMMEDIATE");
          transactionOpen = true;
          paddingBatchTiles = 0;
          paddingBatchBytes = 0;
        }
      }
    }
    database.exec("COMMIT");
    transactionOpen = false;
    database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    await enforceStagingBound(input.stagingPath, input.request.limits.maximumStagingBytes);
    const inventory = Array.from({ length: 6 }, (_unused, index) => {
      const zoom = index + 14;
      const item = counts.get(zoom);
      if (!item || item.tileCount < 1 || item.tileBytes < 1) {
        throw new Error(`reviewed parent contains no imagery at zoom ${zoom}`);
      }
      return { zoom, ...item };
    });
    return inventory;
  } catch (error) {
    if (transactionOpen) database.exec("ROLLBACK");
    throw error;
  } finally {
    database.close();
  }
}

export function overviewFactors(): number[] {
  return [13, 12, 11, 10, 9, 8].map((zoom) => 2 ** (14 - zoom));
}

async function runTool(
  command: string,
  arguments_: string[],
  boundedOutput?: { path: string; maximumBytes: number },
): Promise<string> {
  return new Promise<string>((resolvePromise, reject) => {
    const child = spawn(command, arguments_, {
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, GDAL_NUM_THREADS: "1", GDAL_CACHEMAX: "128" },
    });
    const chunks: Buffer[] = [];
    let outputBytes = 0;
    let toolOutputExceeded = false;
    let boundedFileExceeded = false;
    const collect = (chunk: Buffer) => {
      outputBytes += chunk.byteLength;
      if (outputBytes > MAXIMUM_TOOL_OUTPUT_BYTES) {
        toolOutputExceeded = true;
        child.kill("SIGKILL");
      } else chunks.push(chunk);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const monitor = boundedOutput ? setInterval(() => {
      void lstat(boundedOutput.path).then((metadata) => {
        if (!metadata.isFile() || metadata.size > boundedOutput.maximumBytes) {
          boundedFileExceeded = true;
          child.kill("SIGKILL");
        }
      }).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") child.kill("SIGKILL");
      });
    }, 250) : undefined;
    const finish = () => { if (monitor) clearInterval(monitor); };
    child.once("error", (error) => { finish(); reject(error); });
    child.once("exit", (status, signal) => {
      finish();
      const output = Buffer.concat(chunks).toString("utf8").trim();
      if (toolOutputExceeded) {
        reject(new Error(
          `derivation tool diagnostics exceeded the configured 4 MiB bound: ${
            output.slice(-4_096)
          }`,
        ));
      } else if (boundedFileExceeded) {
        reject(new Error("derivation tool artifact exceeded its configured byte bound"));
      } else if (status === 0) resolvePromise(output);
      else reject(new Error(`${command} failed (${status ?? signal ?? "unknown"}): ${output}`));
    });
  });
}

async function verifyTool(
  name: "gdaladdo" | "pmtiles",
  identity: RockdevImageryOverviewRequest["tools"]["gdaladdo"],
): Promise<{ sha256: string; version: string }> {
  const digest = await digestStableFile(identity.path, 1_073_741_824);
  const metadata = await stat(identity.path);
  if ((metadata.mode & 0o111) === 0 || digest.sha256 !== identity.sha256) {
    throw new Error(`${name} executable differs from its pinned identity`);
  }
  const actual = await runTool(identity.path, name === "gdaladdo" ? ["--version"] : ["version"]);
  if (!actual.includes(identity.version)) {
    throw new Error(`${name} version differs from its pinned identity`);
  }
  return { sha256: digest.sha256, version: identity.version };
}

export function restoreRawHighZoomTiles(
  stagingPath: string,
  parentBounds: RockdevImageryOverviewRequest["parent"]["bounds"],
): ZoomInventoryItem[] {
  const database = new DatabaseSync(stagingPath, {
    enableForeignKeyConstraints: true,
    enableDoubleQuotedStringLiterals: false,
    allowExtension: false,
    timeout: 30_000,
  });
  try {
    database.exec("PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE");
    try {
      database.exec(`
        DELETE FROM tiles WHERE zoom_level BETWEEN 14 AND 19;
        INSERT INTO tiles (zoom_level, tile_column, tile_row, tile_data)
          SELECT zoom_level, tile_column, tile_row, tile_data FROM rockdev_raw_tiles;
        DROP TABLE rockdev_raw_tiles;
      `);
      const updateMetadata = database.prepare("UPDATE metadata SET value = ? WHERE name = ?");
      updateMetadata.run(parentBounds.join(","), "bounds");
      updateMetadata.run("8", "minzoom");
      updateMetadata.run("19", "maxzoom");
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    const tables = database.prepare(`
      SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name
    `).all() as Array<{ name: string }>;
    if (JSON.stringify(tables.map((row) => row.name)) !== JSON.stringify(["metadata", "tiles"])) {
      throw new Error("overview MBTiles contains an unexpected table inventory");
    }
    const check = database.prepare("PRAGMA quick_check").get() as Record<string, unknown> | undefined;
    if (!check || Object.values(check)[0] !== "ok") {
      throw new Error("overview MBTiles failed SQLite quick_check");
    }
    const malformed = database.prepare(`
      SELECT COUNT(*) AS count FROM tiles
      WHERE zoom_level NOT BETWEEN 8 AND 19 OR tile_column < 0 OR tile_row < 0 OR
            tile_column >= (1 << zoom_level) OR tile_row >= (1 << zoom_level) OR
            length(tile_data) < 12 OR length(tile_data) > ?
    `).get(MAXIMUM_TILE_BYTES) as { count: number };
    if (malformed.count !== 0) throw new Error("overview MBTiles contains a malformed tile row");
    const rows = database.prepare(`
      SELECT zoom_level AS zoom, COUNT(*) AS tileCount, SUM(length(tile_data)) AS tileBytes
      FROM tiles GROUP BY zoom_level ORDER BY zoom_level
    `).all() as unknown as ZoomInventoryItem[];
    if (rows.length !== POPULATED_ZOOMS.length || rows.some((row, index) =>
      row.zoom !== POPULATED_ZOOMS[index] || row.tileCount < 1 || row.tileBytes < 1)) {
      throw new Error(
        `overview MBTiles must populate every zoom from 8 through 19; found ${
          rows.map((row) => row.zoom).join(",")
        }`,
      );
    }
    const metadata = database.prepare(`
      SELECT name, value FROM metadata WHERE name IN ('bounds', 'minzoom', 'maxzoom') ORDER BY name
    `).all() as Array<{ name: string; value: string }>;
    if (JSON.stringify(metadata) !== JSON.stringify([
      { name: "bounds", value: parentBounds.join(",") },
      { name: "maxzoom", value: "19" },
      { name: "minzoom", value: "8" },
    ])) {
      throw new Error("overview MBTiles did not restore the reviewed bounds and zoom metadata");
    }
    return rows;
  } finally { database.close(); }
}

export async function decodeWebpTile(bytes: Uint8Array): Promise<void> {
  validateWebpTileFrame(bytes);
  const decoded = await sharp(Buffer.from(bytes), {
    failOn: "warning",
    limitInputPixels: 256 * 256,
    sequentialRead: true,
  }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (decoded.info.width !== 256 || decoded.info.height !== 256 ||
      decoded.info.channels !== 4 || decoded.data.byteLength !== 256 * 256 * 4) {
    throw new Error("lower-zoom overview did not decode to one 256 px WebP tile");
  }
}

async function validateDerivedArchive(input: {
  parent: OpenLocalPmtiles;
  derivedPath: string;
  request: RockdevImageryOverviewRequest;
  parentInventory: ZoomInventoryItem[];
}): Promise<{ inventory: ZoomInventoryItem[]; decodedSamples: number }> {
  const derived = await openLocalPmtiles(input.derivedPath, 64 * 1_073_741_824);
  try {
    const header = derived.header;
    if (header.specVersion !== 3 || header.tileType !== TileType.Webp ||
        header.tileCompression !== Compression.None || header.minZoom !== 8 ||
        header.maxZoom !== 19 ||
        JSON.stringify(headerBounds(header)) !== JSON.stringify(input.request.parent.bounds)) {
      throw new Error("derived PMTiles header or bounds differ from the required z8-19 archive");
    }
    const counts = new Map<number, { tileCount: number; tileBytes: number }>();
    const sampledZooms = new Set<number>();
    let decodedSamples = 0;
    let additionalSamples = input.request.limits.lowerZoomWebpSamples - 6;
    for await (const coordinate of iterateArchiveTiles(
      derived,
      input.request.limits.maximumAddressedTiles,
    )) {
      if (coordinate.z < 8 || coordinate.z > 19) {
        throw new Error("derived PMTiles contains a coordinate outside zooms 8 through 19");
      }
      const tile = await derived.archive.getZxy(coordinate.z, coordinate.x, coordinate.y);
      if (!tile) throw new Error("derived PMTiles directory points to a missing tile");
      const bytes = Buffer.from(tile.data);
      validateWebpTileFrame(bytes);
      const current = counts.get(coordinate.z) ?? { tileCount: 0, tileBytes: 0 };
      current.tileCount += 1;
      current.tileBytes += bytes.byteLength;
      counts.set(coordinate.z, current);
      if (coordinate.z <= 13) {
        if (!sampledZooms.has(coordinate.z)) {
          await decodeWebpTile(bytes);
          sampledZooms.add(coordinate.z);
          decodedSamples += 1;
        } else if (additionalSamples > 0) {
          await decodeWebpTile(bytes);
          additionalSamples -= 1;
          decodedSamples += 1;
        }
      } else {
        const parent = await input.parent.archive.getZxy(coordinate.z, coordinate.x, coordinate.y);
        if (!parent) {
          throw new Error("derived high-zoom coordinate is absent from the reviewed parent");
        }
        const parentBytes = Buffer.from(parent.data);
        if (!bytes.equals(parentBytes)) {
          throw new Error("derived high-zoom tile payload differs from the reviewed parent");
        }
      }
    }
    const inventory = POPULATED_ZOOMS.map((zoom) => {
      const item = counts.get(zoom);
      if (!item || item.tileCount < 1 || item.tileBytes < 1) {
        throw new Error(`derived PMTiles contains no imagery at zoom ${zoom}`);
      }
      return { zoom, ...item };
    });
    for (const parentItem of input.parentInventory) {
      const derivedItem = inventory.find((item) => item.zoom === parentItem.zoom);
      if (!derivedItem || derivedItem.tileCount !== parentItem.tileCount ||
          derivedItem.tileBytes !== parentItem.tileBytes) {
        throw new Error(`derived zoom ${parentItem.zoom} inventory differs from the reviewed parent`);
      }
    }
    if (sampledZooms.size !== 6 || decodedSamples !== input.request.limits.lowerZoomWebpSamples) {
      throw new Error("derived PMTiles did not provide the requested lower-zoom WebP samples");
    }
    return { inventory, decodedSamples };
  } finally { await derived.close(); }
}

async function copyImmutable(source: string, destination: string, maximumBytes: number): Promise<void> {
  await requireImmutablePathAbsent(destination, "immutable derivation output");
  await copyFile(source, destination, constants.COPYFILE_EXCL);
  await chmod(destination, 0o400);
  const metadata = await lstat(destination);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size < 1 ||
      metadata.size > maximumBytes || (metadata.mode & 0o777) !== 0o400) {
    throw new Error("immutable derivation output has unsafe filesystem metadata");
  }
}

async function writeReceipt(
  path: string,
  receipt: RockdevImageryDerivationReceipt,
): Promise<void> {
  const handle = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o400,
  );
  try {
    await handle.writeFile(`${JSON.stringify(receipt, null, 2)}\n`);
    await handle.sync();
  } finally { await handle.close(); }
  await chmod(path, 0o400);
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size < 2 ||
      metadata.size > 1_048_576 || (metadata.mode & 0o777) !== 0o400) {
    throw new Error("immutable imagery derivation receipt has unsafe filesystem metadata");
  }
}

export async function deriveImageryOverviews(
  request: RockdevImageryOverviewRequest,
): Promise<RockdevImageryDerivationReceipt> {
  await Promise.all([
    requireOwnerPrivateDirectory(request.stagingRoot),
    requireOwnerPrivateDirectory(dirname(request.inputPath)),
    requireOwnerPrivateDirectory(dirname(request.outputPath)),
    requireOwnerPrivateDirectory(dirname(request.receiptPath)),
    requireImmutablePathAbsent(request.outputPath, "immutable derivation output"),
    requireImmutablePathAbsent(request.receiptPath, "immutable derivation receipt"),
  ]);
  const [gdaladdo, pmtiles, parentDigest] = await Promise.all([
    verifyTool("gdaladdo", request.tools.gdaladdo),
    verifyTool("pmtiles", request.tools.pmtiles),
    digestStableFile(request.inputPath, request.limits.maximumInputBytes),
  ]);
  validateParentDigest(request, parentDigest);
  const identifier = randomUUID();
  const stagingPath = join(request.stagingRoot, `imagery-overviews-${identifier}.mbtiles`);
  const convertedPath = join(request.stagingRoot, `imagery-overviews-${identifier}.partial.pmtiles`);
  await Promise.all([
    requireImmutablePathAbsent(stagingPath, "MBTiles staging file"),
    requireImmutablePathAbsent(convertedPath, "PMTiles staging file"),
  ]);
  const parent = await openLocalPmtiles(request.inputPath, request.limits.maximumInputBytes);
  try {
    validateParentHeader(parent.header, request);
    const highZoomInventory = await streamParentTilesToMbtiles({
      opened: parent,
      request,
      stagingPath,
    });
    await runTool(request.tools.gdaladdo.path, [
      "--config", "GDAL_NUM_THREADS", "1",
      "--config", "GDAL_CACHEMAX", "128",
      "-r", "average",
      stagingPath,
      ...overviewFactors().map(String),
    ], { path: stagingPath, maximumBytes: request.limits.maximumStagingBytes });
    await enforceStagingBound(stagingPath, request.limits.maximumStagingBytes);
    const mbtilesInventory = restoreRawHighZoomTiles(stagingPath, request.parent.bounds);
    for (const parentItem of highZoomInventory) {
      const restored = mbtilesInventory.find((item) => item.zoom === parentItem.zoom);
      if (!restored || restored.tileCount !== parentItem.tileCount ||
          restored.tileBytes !== parentItem.tileBytes) {
        throw new Error(`restored z${parentItem.zoom} MBTiles rows differ from the parent inventory`);
      }
    }
    await runTool(request.tools.pmtiles.path, ["convert", stagingPath, convertedPath], {
      path: convertedPath,
      maximumBytes: 64 * 1_073_741_824,
    });
    await runTool(request.tools.pmtiles.path, ["verify", convertedPath]);
    const validation = await validateDerivedArchive({
      parent,
      derivedPath: convertedPath,
      request,
      parentInventory: highZoomInventory,
    });
    const outputDigest = await digestStableFile(convertedPath, 64 * 1_073_741_824);
    const currentMetadata = await stat(request.inputPath, { bigint: true });
    const currentParent: StableFileIdentity = {
      dev: currentMetadata.dev,
      ino: currentMetadata.ino,
      size: Number(currentMetadata.size),
      mtimeNs: currentMetadata.mtimeNs,
      ctimeNs: currentMetadata.ctimeNs,
    };
    if (!sameIdentity(parentDigest.identity, currentParent)) {
      throw new Error("reviewed parent changed during imagery overview derivation");
    }
    const receipt = RockdevImageryDerivationReceiptSchema.parse({
      schemaVersion: 1,
      contract: "topomare.rockdev.imagery-overview-derivation.v1",
      generatedAt: request.generatedAt,
      parent: request.parent,
      output: {
        sourceId: request.parent.sourceId,
        sourceVersion: request.output.sourceVersion,
        fileName: request.output.fileName,
        byteSize: outputDigest.byteSize,
        sha256: outputDigest.sha256,
        minimumZoom: request.output.minimumZoom,
        maximumZoom: request.output.maximumZoom,
        bounds: request.parent.bounds,
      },
      toolchain: {
        builderImage: request.builderImage,
        node: process.version,
        gdaladdo,
        pmtiles,
      },
      zoomInventory: validation.inventory,
      validation: {
        inputDigestAndHeaderVerified: true,
        boundsUnchanged: true,
        highZoomCoordinatesIdentical: true,
        highZoomPayloadsByteIdentical: true,
        populatedZooms: POPULATED_ZOOMS,
        lowerZoomWebpSamples: validation.decodedSamples,
      },
    });
    await copyImmutable(convertedPath, request.outputPath, 64 * 1_073_741_824);
    const published = await digestStableFile(request.outputPath, 64 * 1_073_741_824);
    if (published.sha256 !== receipt.output.sha256 || published.byteSize !== receipt.output.byteSize) {
      throw new Error("published immutable imagery differs from its validated staging artifact");
    }
    await writeReceipt(request.receiptPath, receipt);
    return receipt;
  } finally {
    await parent.close();
    await unlink(convertedPath).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    });
    await rm(stagingPath, { force: true });
  }
}

async function main(): Promise<void> {
  const arguments_ = process.argv.slice(2);
  if (arguments_.length !== 3 || arguments_[0] !== "--request" || arguments_[2] !== "--apply") {
    throw new Error(
      "usage: derive-imagery-overviews.ts --request /absolute/owner-private-request.json --apply",
    );
  }
  const request = await readRequest(arguments_[1]!);
  const receipt = await deriveImageryOverviews(request);
  process.stdout.write(`${JSON.stringify({
    output: receipt.output.fileName,
    sha256: receipt.output.sha256,
    receipt: request.receiptPath,
  })}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
