import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import {
  PMTiles,
  type Header,
  type RangeResponse,
  type Source,
  tileIdToZxy,
} from "pmtiles";

class LocalFileSource implements Source {
  constructor(
    private readonly path: string,
    private readonly handle: FileHandle,
    private readonly byteSize: number,
  ) {}

  getKey(): string { return this.path; }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) ||
        length < 1 || length > 64 * 1_048_576 || offset + length > this.byteSize) {
      throw new Error("PMTiles requested an invalid local byte range");
    }
    const bytes = Buffer.allocUnsafe(length);
    const result = await this.handle.read(bytes, 0, length, offset);
    if (result.bytesRead !== length) throw new Error("PMTiles local range was truncated");
    return { data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
  }
}

export interface OpenLocalPmtiles {
  archive: PMTiles;
  header: Header;
  close(): Promise<void>;
}

export async function openLocalPmtiles(
  path: string,
  maximumBytes = 64 * 1_073_741_824,
): Promise<OpenLocalPmtiles> {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("PMTiles path must be absolute");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 127 || metadata.size > maximumBytes) {
      throw new Error("PMTiles archive is not one bounded regular file");
    }
    const archive = new PMTiles(new LocalFileSource(path, handle, metadata.size));
    const header = await archive.getHeader();
    return { archive, header, close: () => handle.close() };
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

export interface TileCoordinate { z: number; x: number; y: number }

export async function* iterateArchiveTiles(
  opened: OpenLocalPmtiles,
  maximumTiles = 2_000_000,
): AsyncGenerator<TileCoordinate> {
  if (!Number.isSafeInteger(maximumTiles) || maximumTiles < 1 ||
      !Number.isSafeInteger(opened.header.numAddressedTiles) ||
      opened.header.numAddressedTiles < 1 || opened.header.numAddressedTiles > maximumTiles) {
    throw new Error("PMTiles addressed tile count exceeds its validation bound");
  }
  const visitedDirectories = new Set<string>();
  let count = 0;
  let previousTileId = -1;
  const walk = async function* (
    offset: number,
    length: number,
    depth: number,
  ): AsyncGenerator<TileCoordinate> {
    if (depth > 3) throw new Error("PMTiles directory depth exceeds the v3 bound");
    if (!Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(length) || length < 1) {
      throw new Error("PMTiles directory contains an invalid range");
    }
    const key = `${offset}:${length}`;
    if (visitedDirectories.has(key)) throw new Error("PMTiles directory graph contains a cycle");
    if (visitedDirectories.size >= maximumTiles) {
      throw new Error("PMTiles directory count exceeds its validation bound");
    }
    visitedDirectories.add(key);
    const directory = await opened.archive.cache.getDirectory(
      opened.archive.source,
      offset,
      length,
      opened.header,
    );
    for (const entry of directory) {
      if (!Number.isSafeInteger(entry.tileId) || entry.tileId < 0 ||
          !Number.isSafeInteger(entry.runLength) || entry.runLength < 0) {
        throw new Error("PMTiles directory contains an invalid entry");
      }
      if (entry.runLength === 0) {
        yield* walk(opened.header.leafDirectoryOffset + entry.offset, entry.length, depth + 1);
        continue;
      }
      if (count + entry.runLength > maximumTiles) {
        throw new Error("PMTiles expanded tile entries exceed their validation bound");
      }
      for (let run = 0; run < entry.runLength; run += 1) {
        const tileId = entry.tileId + run;
        if (tileId <= previousTileId) {
          throw new Error("PMTiles directory entries are duplicated or out of order");
        }
        previousTileId = tileId;
        count += 1;
        const [z, x, y] = tileIdToZxy(tileId);
        yield { z, x, y };
      }
    }
  };
  yield* walk(opened.header.rootDirectoryOffset, opened.header.rootDirectoryLength, 0);
  if (count !== opened.header.numAddressedTiles) {
    throw new Error("PMTiles directory entries do not match the header tile count");
  }
}

export async function enumerateArchiveTiles(
  opened: OpenLocalPmtiles,
  maximumTiles = 2_000_000,
): Promise<TileCoordinate[]> {
  const coordinates: TileCoordinate[] = [];
  for await (const coordinate of iterateArchiveTiles(opened, maximumTiles)) {
    coordinates.push(coordinate);
  }
  return coordinates;
}

export function enumerateHeaderTiles(header: Header): TileCoordinate[] {
  const result: TileCoordinate[] = [];
  for (let z = header.minZoom; z <= header.maxZoom; z += 1) {
    const scale = 2 ** z;
    const left = longitudeTile(header.minLon, scale);
    const right = longitudeTile(header.maxLon, scale);
    const top = latitudeTile(header.maxLat, scale);
    const bottom = latitudeTile(header.minLat, scale);
    for (let x = left; x <= right; x += 1) {
      for (let y = top; y <= bottom; y += 1) result.push({ z, x, y });
    }
  }
  return result;
}

function longitudeTile(longitude: number, scale: number): number {
  return Math.max(0, Math.min(scale - 1, Math.floor((longitude + 180) / 360 * scale)));
}

function latitudeTile(latitude: number, scale: number): number {
  const radians = Math.max(-85.05112878, Math.min(85.05112878, latitude)) * Math.PI / 180;
  return Math.max(0, Math.min(scale - 1, Math.floor(
    (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 * scale,
  )));
}

export function tilePixelLongitude(tile: TileCoordinate, pixelX: number): number {
  return (tile.x + pixelX / 256) / 2 ** tile.z * 360 - 180;
}

export function tilePixelLatitude(tile: TileCoordinate, pixelY: number): number {
  const mercator = Math.PI * (1 - 2 * (tile.y + pixelY / 256) / 2 ** tile.z);
  return Math.atan(Math.sinh(mercator)) * 180 / Math.PI;
}

export function tileWebMercatorBounds(tile: TileCoordinate): [number, number, number, number] {
  const half = 20_037_508.342789244;
  const span = half * 2 / 2 ** tile.z;
  const left = -half + tile.x * span;
  const right = left + span;
  const top = half - tile.y * span;
  const bottom = top - span;
  return [left, bottom, right, top];
}
