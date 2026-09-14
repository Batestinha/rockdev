import {
  canonicalJson, boundsIntersect, polygonBounds, createNationalMapPackPlan,
  NationalMapPackManifestSchema,
  type NationalMapPackManifest,
  type RockdevMapCatalogV4,
  RockdevMapPackManifestV2Schema,
  RockdevMapPackManifestV2BundleSchema,
  type RockdevMapCatalog,
  type RockdevCurrentMapCatalog,
  type RockdevMapPackManifestV2Bundle,
  type RockdevMapSource,
  type RockdevMapSourceV3,
} from "@topomare/rockdev-contracts";
import { clearPortableImagery, mountPortableImagery, replacePortableRouting } from "./portable-map-registry.js";
import { PMTiles, Protocol, TileType, type RangeResponse, type Source } from "pmtiles";
import { mapSourceCoversPoint } from "./map-catalog-api.js";

const RANGE_CACHE = "topomare-rockdev-pmtiles-ranges-v1";
const PACK_LEDGER_CACHE = "topomare-rockdev-map-pack-ledger-v2";
const MAXIMUM_RANGE_BYTES = 32 * 1024 * 1024;
const MAXIMUM_REGION_TILES = 20_000;
const MAXIMUM_REGION_BYTES = 1_073_741_824;
const MAXIMUM_WORKSPACE_REGION_BYTES = 3_221_225_472;
const USTAR_BLOCK_BYTES = 512;
const MAXIMUM_MANIFEST_BYTES = 1_048_576;
const MAXIMUM_PORTABLE_V2_BYTES = 17_179_869_184;
const MAXIMUM_PORTABLE_SOURCE_BYTES = 8_589_934_592;
const PORTABLE_V2_ENTRIES = [
  "manifest.json",
  "maps/imagery.pmtiles",
  "maps/geology.pmtiles",
] as const;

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

class PortableBundleSource implements Source {
  constructor(
    private readonly key: string,
    private readonly file: File,
    private readonly start: number,
    private readonly byteSize: number,
  ) {}

  getKey(): string { return this.key; }

  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) ||
        length < 1 || length > MAXIMUM_RANGE_BYTES || offset + length > this.byteSize) {
      throw new Error("Portable bundle PMTiles requested an invalid byte range");
    }
    const data = await this.file.slice(
      this.start + offset,
      this.start + offset + length,
    ).arrayBuffer();
    if (data.byteLength !== length) throw new Error("Portable bundle PMTiles range was truncated");
    return { data };
  }
}

const protocol = new Protocol({ metadata: true });
let installed = false;
const archives = new Map<string, PMTiles>();
const nationalArchiveKeys = new Set<string>();

export interface MountedPortableBundleSource {
  sourceId: string;
  sourceVersion: string;
  sha256: string;
  byteSize: number;
  bounds: { west: number; south: number; east: number; north: number };
  minimumZoom: number;
  maximumZoom: number;
}

export interface MountedPortableMapPackV2 {
  schemaVersion: 2;
  catalogVersion: string;
  outerSha256: string;
  byteSize: number;
  manifestSha256: string;
  imagery: MountedPortableBundleSource;
  geology?: MountedPortableBundleSource;
}

interface PortableEntryRange {
  name: typeof PORTABLE_V2_ENTRIES[number];
  dataOffset: number;
  byteSize: number;
}

function parsePortableOctal(bytes: Uint8Array): number {
  const decoded = new TextDecoder("ascii", { fatal: true }).decode(bytes);
  if (!/^[0-7 ]*[0-7]\0? ?$/u.test(decoded)) {
    throw new Error("Portable bundle contains a malformed USTAR number");
  }
  const digits = decoded.replaceAll("\0", "").trim();
  const value = digits.length === 0 ? 0 : Number.parseInt(digits, 8);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error("Portable bundle USTAR number exceeds browser integer safety");
  }
  return value;
}

export function parseNormalizedUstarHeader(bytes: Uint8Array): { name: string; byteSize: number } {
  if (bytes.byteLength !== USTAR_BLOCK_BYTES) {
    throw new Error("Portable bundle USTAR header is truncated");
  }
  const ascii = (start: number, end: number) =>
    new TextDecoder("ascii", { fatal: true }).decode(bytes.subarray(start, end));
  if (ascii(257, 263) !== "ustar\0" || ascii(263, 265) !== "00" || bytes[156] !== 0x30 ||
      bytes.subarray(345, 500).some((byte) => byte !== 0)) {
    throw new Error("Portable bundle is not a normalized USTAR file");
  }
  const declaredChecksum = parsePortableOctal(bytes.subarray(148, 156));
  let checksum = 0;
  for (let index = 0; index < bytes.byteLength; index += 1) {
    checksum += index >= 148 && index < 156 ? 0x20 : bytes[index]!;
  }
  if (checksum !== declaredChecksum) {
    throw new Error("Portable bundle USTAR header checksum is invalid");
  }
  if (parsePortableOctal(bytes.subarray(100, 108)) !== 0o644 ||
      parsePortableOctal(bytes.subarray(108, 116)) !== 0 ||
      parsePortableOctal(bytes.subarray(116, 124)) !== 0 ||
      parsePortableOctal(bytes.subarray(136, 148)) !== 0) {
    throw new Error("Portable bundle USTAR metadata is not deterministic");
  }
  const nameBytes = bytes.subarray(0, 100);
  const zero = nameBytes.indexOf(0);
  const name = ascii(0, zero < 0 ? 100 : zero);
  if (!/^[A-Za-z0-9./_-]+$/u.test(name) ||
      nameBytes.subarray(zero < 0 ? 100 : zero).some((byte) => byte !== 0)) {
    throw new Error("Portable bundle USTAR entry name is invalid");
  }
  return { name, byteSize: parsePortableOctal(bytes.subarray(124, 136)) };
}

function paddedUstarSize(byteSize: number): number {
  return Math.ceil(byteSize / USTAR_BLOCK_BYTES) * USTAR_BLOCK_BYTES;
}

async function parsePortableV2Layout(file: File): Promise<{
  manifest: RockdevMapPackManifestV2Bundle;
  entries: PortableEntryRange[];
}> {
  if (file.size < 4 * USTAR_BLOCK_BYTES || file.size > MAXIMUM_PORTABLE_V2_BYTES) {
    throw new Error("Portable bundle is outside its 16 GiB content bound");
  }
  const entries: PortableEntryRange[] = [];
  let position = 0;
  let manifest: RockdevMapPackManifestV2Bundle | undefined;
  for (const expectedName of PORTABLE_V2_ENTRIES) {
    if (manifest && !manifest.entries.some((name) => name === expectedName)) break;
    const headerBytes = new Uint8Array(await file.slice(position, position + USTAR_BLOCK_BYTES).arrayBuffer());
    const header = parseNormalizedUstarHeader(headerBytes);
    if (header.name !== expectedName) {
      throw new Error("Portable bundle must contain exactly its ordered contract entries");
    }
    const dataOffset = position + USTAR_BLOCK_BYTES;
    if (dataOffset + header.byteSize > file.size) {
      throw new Error("Portable bundle entry exceeds the outer file");
    }
    if (expectedName === "manifest.json") {
      if (header.byteSize < 2 || header.byteSize > MAXIMUM_MANIFEST_BYTES) {
        throw new Error("Portable bundle manifest is outside its 1 MiB bound");
      }
      const bytes = await file.slice(dataOffset, dataOffset + header.byteSize).arrayBuffer();
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      manifest = RockdevMapPackManifestV2BundleSchema.parse(JSON.parse(decoded));
      if (decoded !== canonicalJson(manifest)) {
        throw new Error("Portable bundle manifest is not canonical JSON");
      }
      const { manifestSha256, ...unsigned } = manifest;
      if (await sha256Text(canonicalJson(unsigned)) !== manifestSha256) {
        throw new Error("Portable bundle manifest digest does not bind its content");
      }
    } else {
      if (!manifest) throw new Error("Portable bundle manifest must be first");
      const binding = manifest.sources[expectedName === PORTABLE_V2_ENTRIES[1] ? 0 : 1];
      if (!binding || binding.path !== expectedName || binding.byteSize !== header.byteSize) {
        throw new Error("Portable bundle source size differs from its manifest");
      }
    }
    entries.push({ name: expectedName, dataOffset, byteSize: header.byteSize });
    position = dataOffset + paddedUstarSize(header.byteSize);
    const paddingStart = dataOffset + header.byteSize;
    if (position > paddingStart) {
      const padding = new Uint8Array(await file.slice(paddingStart, position).arrayBuffer());
      if (padding.some((byte) => byte !== 0)) throw new Error("Portable bundle USTAR padding is nonzero");
    }
  }
  const end = new Uint8Array(await file.slice(position, position + 2 * USTAR_BLOCK_BYTES).arrayBuffer());
  if (end.byteLength !== 2 * USTAR_BLOCK_BYTES || end.some((byte) => byte !== 0) ||
      position + end.byteLength !== file.size || !manifest || entries.length !== manifest.entries.length) {
    throw new Error("Portable bundle must end after exactly two zero blocks");
  }
  return {
    manifest,
    entries,
  };
}

function catalogSourceForBinding(
  catalog: RockdevCurrentMapCatalog,
  binding: RockdevMapPackManifestV2Bundle["sources"][number],
): RockdevMapSourceV3 & { archiveUrl: string; archiveSha256: string; archiveByteSize: number } {
  const source = catalog.sources.find((candidate) => candidate.sourceId === binding.sourceId);
  if (!source || !("archiveUrl" in source) || !("archiveSha256" in source) ||
      !("archiveByteSize" in source) || source.sourceVersion !== binding.sourceVersion ||
      source.role !== binding.role || canonicalJson(source.attribution) !== canonicalJson(binding.attribution) ||
      canonicalJson(source.rights.useRestrictions) !== canonicalJson(binding.useRestrictions)) {
    throw new Error(`Portable bundle ${binding.role.toLowerCase()} source differs from the active catalog`);
  }
  return source;
}

function parsePortablePmtilesHeader(bytes: Uint8Array, fileSize: number) {
  if (bytes.byteLength !== 127 || new TextDecoder("ascii").decode(bytes.subarray(0, 7)) !== "PMTiles" ||
      bytes[7] !== 3) throw new Error("Portable source does not have an exact PMTiles v3 header");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const integer = (offset: number) => {
    const value = Number(view.getBigUint64(offset, true));
    if (!Number.isSafeInteger(value) || value < 0) throw new Error("Portable PMTiles offset is invalid");
    return value;
  };
  const header = {
    specVersion: 3 as const,
    rootOffset: integer(8), rootLength: integer(16),
    tileDataOffset: integer(56), tileDataLength: integer(64),
    minimumZoom: bytes[100]!, maximumZoom: bytes[101]!,
  };
  if (header.rootLength < 1 || header.minimumZoom > header.maximumZoom || header.maximumZoom > 19 ||
      header.rootOffset + header.rootLength > fileSize ||
      header.tileDataOffset + header.tileDataLength > fileSize) {
    throw new Error("Portable PMTiles header offsets or zoom range are invalid");
  }
  return header;
}

export async function verifyAndMountPortableMapPackV2(
  file: File,
  catalog: RockdevCurrentMapCatalog,
  onProgress?: (phase: "OUTER" | "IMAGERY" | "GEOLOGY", completed: number, total: number) => void,
): Promise<MountedPortableMapPackV2> {
  const nameMatch = /^rockdev-arrabida-([a-f0-9]{64})\.rockdev-map-pack$/u.exec(file.name);
  if (!nameMatch) throw new Error("Portable bundle filename does not contain its full outer SHA-256 digest");
  const outerSha256 = await hashPortableBlob(file, MAXIMUM_PORTABLE_V2_BYTES,
    (completed, total) => onProgress?.("OUTER", completed, total));
  if (outerSha256 !== nameMatch[1]) throw new Error("Portable bundle bytes do not match the filename digest");
  const { manifest, entries } = await parsePortableV2Layout(file);
  if (manifest.catalogVersion !== catalog.catalogVersion) {
    throw new Error("Portable bundle does not bind the active map catalog version");
  }
  const imagerySource = catalogSourceForBinding(catalog, manifest.sources[0]);
  const geologySource = manifest.sources[1] ? catalogSourceForBinding(catalog, manifest.sources[1]) : undefined;
  if (imagerySource.kind !== "COMPOSITE_IMAGERY" ||
      (geologySource && geologySource.kind !== "GEOLOGY_RASTER_PMTILES")) {
    throw new Error("Portable bundle source kinds are incompatible with imagery and geology mounting");
  }
  const coverageCorners: [number, number][] = [
    [manifest.bounds.west, manifest.bounds.south],
    [manifest.bounds.west, manifest.bounds.north],
    [manifest.bounds.east, manifest.bounds.south],
    [manifest.bounds.east, manifest.bounds.north],
  ];
  const catalogSources = [imagerySource, ...(geologySource ? [geologySource] : [])];
  if (!catalogSources.every((source) => coverageCorners.every((corner) =>
    mapSourceCoversPoint(source, corner, "OFFLINE")))) {
    throw new Error("Portable bundle bounds exceed the active catalog source coverage");
  }
  const sourceEntries = entries.slice(1);
  for (let index = 0; index < sourceEntries.length; index += 1) {
    const entry = sourceEntries[index]!;
    const binding = manifest.sources[index]!;
    const phase = index === 0 ? "IMAGERY" as const : "GEOLOGY" as const;
    const headerBytes = new Uint8Array(await file.slice(entry.dataOffset, entry.dataOffset + 127).arrayBuffer());
    const header = parsePortablePmtilesHeader(headerBytes, entry.byteSize);
    if (canonicalJson(header) !== canonicalJson(binding.header)) {
      throw new Error(`Portable bundle ${phase.toLowerCase()} PMTiles header differs from its manifest`);
    }
    const catalogSource = catalogSources[index]!;
    const expectedTileType = index === 0 ? TileType.Webp : TileType.Png;
    if (headerBytes[99] !== expectedTileType ||
        header.minimumZoom < catalogSource.minimumZoom ||
        header.maximumZoom > catalogSource.maximumZoom) {
      throw new Error(`Portable bundle ${phase.toLowerCase()} PMTiles format or zoom range is incompatible`);
    }
    const sha256 = await hashPortableBlob(
      file.slice(entry.dataOffset, entry.dataOffset + entry.byteSize),
      MAXIMUM_PORTABLE_SOURCE_BYTES,
      (completed, total) => onProgress?.(phase, completed, total),
    );
    if (sha256 !== binding.sha256) {
      throw new Error(`Portable bundle ${phase.toLowerCase()} bytes differ from its manifest`);
    }
  }
  for (const [index, source] of catalogSources.entries()) {
    const entry = sourceEntries[index]!;
    const archive = new PMTiles(new PortableBundleSource(source.archiveUrl, file, entry.dataOffset, entry.byteSize));
    protocol.add(archive);
    archives.set(`${source.sourceVersion}\u0000${source.archiveUrl}`, archive);
  }
  const bounds = manifest.bounds;
  const mounted = (index: 0 | 1): MountedPortableBundleSource => ({
    sourceId: manifest.sources[index]!.sourceId,
    sourceVersion: manifest.sources[index]!.sourceVersion,
    sha256: manifest.sources[index]!.sha256,
    byteSize: manifest.sources[index]!.byteSize,
    bounds,
    minimumZoom: manifest.sources[index]!.header.minimumZoom,
    maximumZoom: manifest.sources[index]!.header.maximumZoom,
  });
  return {
    schemaVersion: 2,
    catalogVersion: manifest.catalogVersion,
    outerSha256,
    byteSize: file.size,
    manifestSha256: manifest.manifestSha256,
    imagery: mounted(0),
    ...(geologySource ? { geology: mounted(1) } : {}),
  };
}

async function hashPortableBlob(
  blob: Blob,
  maximumBytes: number,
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
          onProgress?.(event.data.completed ?? 0, event.data.total ?? blob.size);
        } else if (event.data.type === "COMPLETE" && event.data.byteSize === blob.size &&
            /^[a-f0-9]{64}$/u.test(event.data.sha256 ?? "")) {
          resolvePromise(event.data.sha256!);
        } else if (event.data.type === "ERROR") {
          reject(new Error(event.data.message ?? "Portable file verification failed"));
        } else reject(new Error("Portable file verifier returned an invalid result"));
      };
      worker.onerror = () => reject(new Error("Portable file verifier failed"));
      worker.postMessage({ blob, maximumBytes });
    });
  } finally { worker.terminate(); }
}

async function sha256Text(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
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

export function openPersistentPmtiles(url: string, sourceVersion: string): PMTiles {
  const key = `${sourceVersion}\u0000${url}`;
  let archive = archives.get(key);
  if (!archive) {
    archive = new PMTiles(new PersistentRangeSource(url, sourceVersion));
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


export interface MountedNationalMapPack {
  schemaVersion: 3; catalogVersion: string; outerSha256: string; byteSize: number;
  manifest: NationalMapPackManifest;
}
export async function verifyAndMountNationalMapPack(
  file: File, catalog: RockdevMapCatalogV4,
  onProgress?: (completed: number, total: number) => void,
): Promise<MountedNationalMapPack> {
  const match=/^rockdev-portugal-([a-f0-9]{64})\.rockdev-map-pack$/u.exec(file.name);
  if(!match||file.size<1536||file.size>17_179_869_184)throw new Error("This is not a bounded national map bundle");
  const outerSha256=await hashPortableBlob(file,17_179_869_184,onProgress);
  if(outerSha256!==match[1])throw new Error("Map bundle bytes differ from the filename digest");
  let offset=0,manifest:NationalMapPackManifest|undefined;
  const entries:{offset:number;size:number}[]=[];
  for(let index=-1;index<(manifest?.files.length??0);index++) {
    const entry=parseNormalizedUstarHeader(new Uint8Array(await file.slice(offset,offset+512).arrayBuffer()));offset+=512;
    const expected=index===-1?"manifest.json":manifest!.files[index]!.path;
    if(entry.name!==expected||offset+entry.byteSize>file.size)throw new Error("Map bundle entries differ from their frozen manifest");
    if(index===-1) {
      if(entry.byteSize<2||entry.byteSize>8*1024**2)throw new Error("Map manifest exceeds its size bound");
      const text=new TextDecoder("utf-8",{fatal:true}).decode(await file.slice(offset,offset+entry.byteSize).arrayBuffer());
      manifest=NationalMapPackManifestSchema.parse(JSON.parse(text));
      const digest=async(value:unknown)=>{
        const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalJson(value)));
        return [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,"0")).join("");
      };
      const {manifestSha256,...unsigned}=manifest;
      if(text!==canonicalJson(manifest)||await digest(unsigned)!==manifestSha256||await digest(manifest.plan)!==manifest.planSha256)
        throw new Error("Map bundle manifest digest differs");
      if(canonicalJson(manifest.plan.catalog)!==canonicalJson(catalog))
        throw new Error("Use the saved map catalog that belongs to this bundle before mounting it");
      const b=manifest.plan.request.bounds;
      const coverage=catalog.coverage.filter(s=>s.product==="ORTHOPHOTO" &&
        polygonBounds(s.coverage).some(p=>boundsIntersect(p,[b.west,b.south,b.east,b.north])));
      const coverageSha=await digest(coverage);
      const expected=createNationalMapPackPlan(catalog,manifest.plan.request,manifest.plan.packId,manifest.plan.createdAt,()=>coverageSha);
      if(canonicalJson(expected)!==canonicalJson(manifest.plan))throw new Error("Offline plan differs from the approved map catalog and selection");
    } else {
      const binding=manifest!.files[index]!;
      if(binding.byteSize!==entry.byteSize)throw new Error("Map file size differs from its manifest");
      if(await hashPortableBlob(file.slice(offset,offset+entry.byteSize),8_589_934_592)!==binding.sha256)
        throw new Error("Map file digest differs from its manifest");
      if(binding.kind==="ROUTING") {
        if(binding.sha256!==binding.sourceSha256||binding.byteSize!==binding.sourceByteSize)throw new Error("Offline routing differs from its frozen graph");
      } else {
        const header=parsePortablePmtilesHeader(new Uint8Array(await file.slice(offset,offset+127).arrayBuffer()),entry.byteSize);
        if(header.minimumZoom<binding.minimumZoom!||header.maximumZoom>binding.maximumZoom!)throw new Error("Offline tile zoom differs from its plan");
      }
      entries.push({offset,size:entry.byteSize});
    }
    offset+=entry.byteSize;const padding=paddedUstarSize(entry.byteSize)-entry.byteSize;
    if(new Uint8Array(await file.slice(offset,offset+padding).arrayBuffer()).some(b=>b!==0))throw new Error("Offline bundle padding is invalid");
    offset+=padding;
  }
  if(!manifest||offset+1024!==file.size||new Uint8Array(await file.slice(offset).arrayBuffer()).some(b=>b!==0))
    throw new Error("Offline bundle has trailing or missing bytes");
  // Validate all bytes before publishing any source into the map protocol.
  const graph=catalog.trailRoutingGraph;
  const routingBindings=graph?.contract==="topomare.rockdev.trail-routing-graph.v2"?graph.shards:graph?[{...graph,shardId:"arrabida-trail-routing"}]:[];
  const routing=manifest.files.flatMap((binding,index)=>{
    if(binding.kind!=="ROUTING")return [];
    const source=routingBindings.find(s=>s.shardId===binding.sourceId);
    if(!source||source.archiveSha256!==binding.sourceSha256||source.archiveByteSize!==binding.sourceByteSize)throw new Error("Offline routing source differs from the catalog");
    return [{source,entry:entries[index]!}];
  });
  const mapBindings=manifest.files.flatMap((binding,index)=>{
    if(binding.kind==="ROUTING")return [];
    const source=catalog.sources.find(s=>s.sourceId===binding.sourceId),entry=entries[index]!;
    if(!source||source.sourceVersion!==binding.sourceVersion)throw new Error("Offline map source differs from the catalog");
    const url=binding.kind==="ORTHOPHOTO_MOSAIC"?`https://rockdev.invalid/portable/${outerSha256}/${index}.pmtiles`
      :"archiveUrl" in source?source.archiveUrl:undefined;
    if(!url)throw new Error("Offline source has no archive binding");
    return [{binding,source,url,archive:new PMTiles(new PortableBundleSource(url,file,entry.offset,entry.size))}];
  });
  await replacePortableRouting(outerSha256,routing.map(({source,entry})=>({
    url:source.archiveUrl,body:file.slice(entry.offset,entry.offset+entry.size),
  })));
  // All validation and fallible storage work is complete. Publish synchronously.
  for(const key of nationalArchiveKeys) {
    const url=key.slice(key.indexOf("\u0000")+1);
    archives.delete(key);protocol.tiles.delete(url);
  }
  nationalArchiveKeys.clear();clearPortableImagery();
  for(const {binding,source,url,archive} of mapBindings) {
    const key=`${source.sourceVersion}\u0000${url}`;
    protocol.add(archive);archives.set(key,archive);nationalArchiveKeys.add(key);
    if(binding.kind==="ORTHOPHOTO_MOSAIC")mountPortableImagery(source.sourceId,source.sourceVersion,
      {url,minimumZoom:binding.minimumZoom!,maximumZoom:binding.maximumZoom!});
  }
  return {schemaVersion:3,catalogVersion:catalog.catalogVersion,outerSha256,byteSize:file.size,manifest};
}
