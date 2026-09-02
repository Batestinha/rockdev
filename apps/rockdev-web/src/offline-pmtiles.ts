import {
  RockdevMapPackManifestV2Schema,
  type RockdevMapCatalog,
  type RockdevMapSource,
} from "@topomare/rockdev-contracts";
import { PMTiles, Protocol, TileType, type RangeResponse, type Source } from "pmtiles";
import { mapSourceCoversPoint } from "./map-catalog-api.js";

const RANGE_CACHE = "topomare-rockdev-pmtiles-ranges-v1";
const PACK_LEDGER_CACHE = "topomare-rockdev-map-pack-ledger-v2";
const MAXIMUM_RANGE_BYTES = 32 * 1024 * 1024;
const MAXIMUM_REGION_TILES = 20_000;
const MAXIMUM_REGION_BYTES = 1_073_741_824;
const MAXIMUM_WORKSPACE_REGION_BYTES = 3_221_225_472;

interface TileCoordinate { z: number; x: number; y: number }

async function readExactRange(response: Response, expectedBytes: number): Promise<ArrayBuffer> {
  const declared = response.headers.get("content-length");
  if (declared !== null && Number(declared) !== expectedBytes) {
    throw new Error("PMTiles range content length differs");
  }
  if (!response.body) throw new Error("PMTiles range response has no body");
  const reader = response.body.getReader();
  const result = new Uint8Array(expectedBytes);
  let offset = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      if (offset + next.value.byteLength > expectedBytes) {
        throw new Error("PMTiles range response exceeded its bound");
      }
      result.set(next.value, offset);
      offset += next.value.byteLength;
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  if (offset !== expectedBytes) throw new Error("PMTiles range length differs");
  return result.buffer;
}

class PersistentRangeSource implements Source {
  constructor(
    private readonly url: string,
    private readonly sourceVersion: string,
  ) {}

  getKey(): string { return this.url; }

  async getBytes(
    offset: number,
    length: number,
    signal?: AbortSignal,
    etag?: string,
  ): Promise<RangeResponse> {
    if (!Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(length) || length < 1 || length > MAXIMUM_RANGE_BYTES) {
      throw new Error("PMTiles requested an invalid or oversized byte range");
    }
    const cache = await caches.open(RANGE_CACHE);
    const cacheRequest = new Request(this.cacheKey(offset, length));
    if (navigator.onLine) {
      try {
        const headers = new Headers({ range: `bytes=${offset}-${offset + length - 1}` });
        if (etag) headers.set("if-match", etag);
        const response = await fetch(this.url, {
          headers,
          redirect: "error",
          ...(signal ? { signal } : {}),
        });
        if (response.status !== 206) throw new Error(`PMTiles range returned ${response.status}`);
        const bytes = await readExactRange(response, length);
        const returnedEtag = response.headers.get("etag") ?? undefined;
        await cache.put(cacheRequest, new Response(bytes, {
          headers: {
            "content-type": "application/octet-stream",
            ...(returnedEtag ? { etag: returnedEtag } : {}),
          },
        }));
        return { data: bytes, ...(returnedEtag ? { etag: returnedEtag } : {}) };
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
    const cached = await cache.match(cacheRequest);
    if (!cached) throw new Error("This map tile is not in the saved offline region");
    return {
      data: await cached.arrayBuffer(),
      ...(cached.headers.get("etag") ? { etag: cached.headers.get("etag")! } : {}),
    };
  }

  private cacheKey(offset: number, length: number): string {
    const key = new URL(this.url);
    key.searchParams.set("rockdev-offline-source", this.sourceVersion);
    key.searchParams.set("rockdev-offline-range", `${offset}-${length}`);
    return key.href;
  }
}

class PortableFileSource implements Source {
  constructor(private readonly key: string, private readonly file: File) {}

  getKey(): string { return this.key; }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) ||
        length < 1 || length > MAXIMUM_RANGE_BYTES || offset + length > this.file.size) {
      throw new Error("Portable PMTiles requested an invalid byte range");
    }
    const data = await this.file.slice(offset, offset + length).arrayBuffer();
    if (data.byteLength !== length) throw new Error("Portable PMTiles range was truncated");
    return { data };
  }
}

const protocol = new Protocol({ metadata: true });
let installed = false;
const archives = new Map<string, PMTiles>();

export interface MountedPortableImagery {
  sourceId: string;
  sha256: string;
  byteSize: number;
  bounds: { west: number; south: number; east: number; north: number };
  minimumZoom: number;
  maximumZoom: number;
}

export async function verifyAndMountPortableImagery(
  file: File,
  source: Extract<RockdevMapSource, { kind: "COMPOSITE_IMAGERY" }>,
  onProgress?: (completed: number, total: number) => void,
): Promise<MountedPortableImagery> {
  if (source.role !== "IMAGERY_BASEMAP") {
    throw new Error("Portable files can replace only the reviewed imagery basemap");
  }
  const match = /^rockdev-ortofotos2025-([a-f0-9]{64})\.pmtiles$/u.exec(file.name);
  if (!match) throw new Error("Portable imagery filename does not contain its full SHA-256 digest");
  const sha256 = await hashPortableFile(file, onProgress);
  if (sha256 !== match[1]) throw new Error("Portable imagery bytes do not match the filename digest");
  const archive = new PMTiles(new PortableFileSource(source.archiveUrl, file));
  const header = await archive.getHeader();
  const supportedMinimumZoom = header.minZoom === 8 || header.minZoom === 14;
  if (header.tileType !== TileType.Webp || !supportedMinimumZoom ||
      header.maxZoom > source.maximumZoom ||
      header.minZoom > header.maxZoom || header.minLon >= header.maxLon ||
      header.minLat >= header.maxLat) {
    throw new Error("Portable imagery PMTiles header is incompatible with Ortofotos 2025");
  }
  const corners: [number, number][] = [
    [header.minLon, header.minLat], [header.minLon, header.maxLat],
    [header.maxLon, header.minLat], [header.maxLon, header.maxLat],
  ];
  if (!corners.every((corner) => mapSourceCoversPoint(source, corner, "OFFLINE"))) {
    throw new Error("Portable imagery bounds exceed the reviewed Arrábida source coverage");
  }
  protocol.add(archive);
  archives.set(`${source.sourceVersion}\u0000${source.archiveUrl}`, archive);
  return {
    sourceId: source.sourceId,
    sha256,
    byteSize: file.size,
    bounds: { west: header.minLon, south: header.minLat, east: header.maxLon, north: header.maxLat },
    minimumZoom: header.minZoom,
    maximumZoom: header.maxZoom,
  };
}

export function portableImageryCoversViewport(
  mounted: MountedPortableImagery,
  viewport: { west: number; south: number; east: number; north: number; zoom: number },
): boolean {
  return viewport.zoom >= mounted.minimumZoom && viewport.zoom <= mounted.maximumZoom &&
    viewport.west >= mounted.bounds.west && viewport.south >= mounted.bounds.south &&
    viewport.east <= mounted.bounds.east && viewport.north <= mounted.bounds.north;
}

async function hashPortableFile(
  file: File,
  onProgress?: (completed: number, total: number) => void,
): Promise<string> {
  const worker = new Worker(new URL("./portable-pmtiles-worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<string>((resolvePromise, reject) => {
      worker.onmessage = (event: MessageEvent<{
        type: "PROGRESS" | "COMPLETE" | "ERROR";
        completed?: number;
        total?: number;
        sha256?: string;
        byteSize?: number;
        message?: string;
      }>) => {
        if (event.data.type === "PROGRESS") {
          onProgress?.(event.data.completed ?? 0, event.data.total ?? file.size);
        } else if (event.data.type === "COMPLETE" && event.data.byteSize === file.size &&
            /^[a-f0-9]{64}$/u.test(event.data.sha256 ?? "")) {
          resolvePromise(event.data.sha256!);
        } else if (event.data.type === "ERROR") {
          reject(new Error(event.data.message ?? "Portable file verification failed"));
        } else reject(new Error("Portable file verifier returned an invalid result"));
      };
      worker.onerror = () => reject(new Error("Portable file verifier failed"));
      worker.postMessage({ file });
    });
  } finally { worker.terminate(); }
}

export function installPersistentPmtilesProtocol(
  addProtocol: (scheme: string, handler: Protocol["tile"]) => void,
  url: string,
  sourceVersion: string,
): PMTiles {
  if (!installed) {
    addProtocol("pmtiles", protocol.tile);
    installed = true;
  }
  const key = `${sourceVersion}\u0000${url}`;
  let archive = archives.get(key);
  if (!archive) {
    archive = new PMTiles(new PersistentRangeSource(url, sourceVersion));
    protocol.add(archive);
    archives.set(key, archive);
  }
  return archive;
}

export async function savePmtilesRegion(input: {
  url: string;
  sourceVersion: string;
  bounds: { west: number; south: number; east: number; north: number };
  minimumZoom?: number;
  maximumZoom: number;
  maximumBytes?: number;
  onProgress?: (completed: number, total: number) => void;
}): Promise<{ tiles: number; downloadedBytes: number }> {
  const maximumZoom = Math.min(19, Math.max(0, Math.floor(input.maximumZoom)));
  const minimumZoom = Math.min(maximumZoom, Math.max(0, Math.floor(input.minimumZoom ?? 0)));
  const tiles = enumerateTiles(input.bounds, minimumZoom, maximumZoom);
  if (tiles.length > MAXIMUM_REGION_TILES) {
    throw new Error(`Visible region contains ${tiles.length} tiles; zoom in or choose a lower offline zoom`);
  }
  const archive = new PMTiles(new PersistentRangeSource(input.url, input.sourceVersion));
  let downloadedBytes = 0;
  for (let index = 0; index < tiles.length; index += 1) {
    const tile = tiles[index]!;
    const result = await archive.getZxy(tile.z, tile.x, tile.y);
    downloadedBytes += result?.data.byteLength ?? 0;
    if (downloadedBytes > (input.maximumBytes ?? MAXIMUM_REGION_BYTES)) {
      throw new Error("Offline region exceeded its remaining RockDev map storage limit");
    }
    input.onProgress?.(index + 1, tiles.length);
  }
  return { tiles: tiles.length, downloadedBytes };
}

export async function saveMapCatalogRegion(input: {
  catalog: RockdevMapCatalog;
  sourceIds: string[];
  bounds: { west: number; south: number; east: number; north: number };
  maximumZoom: number;
  onProgress?: (completed: number, total: number) => void;
}): Promise<{ packId: string; sources: number; tiles: number; downloadedBytes: number }> {
  const requested = new Set(input.sourceIds);
  const sources = input.catalog.sources
    .filter(isOfflineArchive)
    .filter((source) => requested.has(source.sourceId));
  if (sources.length === 0) {
    throw new Error("None of the active map layers permits an offline map pack");
  }
  const plans = sources.map((source) => {
    const maximumZoom = Math.min(19, input.maximumZoom, source.maximumZoom);
    const tiles = enumerateTiles(input.bounds, source.minimumZoom, maximumZoom);
    return { source, maximumZoom, tiles: tiles.length };
  });
  const totalTiles = plans.reduce((sum, plan) => sum + plan.tiles, 0);
  if (totalTiles > MAXIMUM_REGION_TILES) {
    throw new Error(
      `Active layers require ${totalTiles} tiles; zoom in, lower the offline zoom, or disable a layer`,
    );
  }
  let completed = 0;
  let downloadedBytes = 0;
  const ledger = await loadPackLedger();
  const workspaceBytes = ledger.reduce((sum, pack) => sum + pack.byteSize, 0);
  const workspaceRemaining = MAXIMUM_WORKSPACE_REGION_BYTES - workspaceBytes;
  if (workspaceRemaining <= 0) {
    throw new Error("Offline map packs reached the 3 GiB RockDev workspace limit");
  }
  for (const plan of plans) {
    const result = await savePmtilesRegion({
      url: plan.source.archiveUrl,
      sourceVersion: plan.source.sourceVersion,
      bounds: input.bounds,
      minimumZoom: plan.source.minimumZoom,
      maximumZoom: plan.maximumZoom,
      maximumBytes: Math.min(
        MAXIMUM_REGION_BYTES - downloadedBytes,
        workspaceRemaining - downloadedBytes,
      ),
      onProgress: (sourceCompleted) => input.onProgress?.(completed + sourceCompleted, totalTiles),
    });
    completed += result.tiles;
    downloadedBytes += result.downloadedBytes;
  }
  const packId = crypto.randomUUID();
  const pack = RockdevMapPackManifestV2Schema.parse({
    schemaVersion: 2,
    packId,
    catalogVersion: input.catalog.catalogVersion,
    sourceIds: plans.map((plan) => plan.source.sourceId),
    sourceVersions: Object.fromEntries(plans.map((plan) => [
      plan.source.sourceId,
      plan.source.sourceVersion,
    ])),
    bounds: input.bounds,
    maximumZoom: Math.min(19, Math.max(...plans.map((plan) => plan.maximumZoom))),
    byteSize: downloadedBytes,
    tileCount: totalTiles,
    createdAt: new Date().toISOString(),
  });
  const ledgerCache = await caches.open(PACK_LEDGER_CACHE);
  await ledgerCache.put(packLedgerRequest(packId), new Response(JSON.stringify(pack), {
    headers: { "content-type": "application/json" },
  }));
  return { packId, sources: plans.length, tiles: totalTiles, downloadedBytes };
}

async function loadPackLedger() {
  const cache = await caches.open(PACK_LEDGER_CACHE);
  const requests = await cache.keys();
  if (requests.length > 1_000) throw new Error("Offline map-pack ledger exceeded its bound");
  return Promise.all(requests.map(async (request) => {
    const response = await cache.match(request);
    if (!response) throw new Error("Offline map-pack ledger changed while it was read");
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength < 2 || bytes.byteLength > 32_768) {
      throw new Error("Offline map-pack ledger contains an invalid record");
    }
    return RockdevMapPackManifestV2Schema.parse(JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    ));
  }));
}

function packLedgerRequest(packId: string): Request {
  return new Request(`https://rockdev.invalid/offline-map-packs/${packId}`);
}

type OfflineArchiveSource = Extract<RockdevMapSource, {
  kind: "VECTOR_PMTILES" | "VECTOR_TRAILS_PMTILES" | "RASTER_PMTILES" |
    "RASTER_DEM_PMTILES";
}>;

function isOfflineArchive(source: RockdevMapSource): source is OfflineArchiveSource {
  return source.maximumZoom >= 8 && source.rights.offlineAllowed &&
    source.rights.redistributionAllowed && (
    source.kind === "VECTOR_PMTILES" ||
    source.kind === "VECTOR_TRAILS_PMTILES" ||
    source.kind === "RASTER_PMTILES" ||
    source.kind === "RASTER_DEM_PMTILES"
  );
}

function enumerateTiles(
  bounds: { west: number; south: number; east: number; north: number },
  minimumZoom: number,
  maximumZoom: number,
): TileCoordinate[] {
  const west = Math.max(-31.6, bounds.west);
  const east = Math.min(-5.9, bounds.east);
  const south = Math.max(29, bounds.south);
  const north = Math.min(42.4, bounds.north);
  if (west >= east || south >= north) throw new Error("Offline map region is outside Portugal");
  const result: TileCoordinate[] = [];
  for (let z = minimumZoom; z <= maximumZoom; z += 1) {
    const scale = 2 ** z;
    const left = longitudeTile(west, scale);
    const right = longitudeTile(east, scale);
    const top = latitudeTile(north, scale);
    const bottom = latitudeTile(south, scale);
    for (let x = left; x <= right; x += 1) {
      for (let y = top; y <= bottom; y += 1) result.push({ z, x, y });
    }
  }
  return result;
}

function longitudeTile(longitude: number, scale: number): number {
  return Math.max(0, Math.min(scale - 1, Math.floor(((longitude + 180) / 360) * scale)));
}

function latitudeTile(latitude: number, scale: number): number {
  const radians = Math.max(-85.05112878, Math.min(85.05112878, latitude)) * Math.PI / 180;
  return Math.max(0, Math.min(scale - 1, Math.floor(
    (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 * scale,
  )));
}
