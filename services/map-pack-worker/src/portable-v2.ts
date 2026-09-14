import { createHash, type Hash } from "node:crypto";
import { constants } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import {
  canonicalJson,
  ROCKDEV_MAP_PACK_V2_CONTRACT,
  RockdevMapPackManifestV2BundleSchema,
  type RockdevMapPackManifestV2Bundle,
} from "@topomare/rockdev-contracts";

const BLOCK_BYTES = 512;
const COPY_BYTES = 1024 * 1024;
const PMTILES_HEADER_BYTES = 127;
const MAXIMUM_MANIFEST_BYTES = 1024 * 1024;
const MAXIMUM_BUNDLE_BYTES = 17_179_869_184;
const ENTRY_NAMES = [
  "manifest.json",
  "maps/imagery.pmtiles",
  "maps/geology.pmtiles",
] as const;

export interface PmtilesHeaderBinding {
  specVersion: 3;
  rootOffset: number;
  rootLength: number;
  tileDataOffset: number;
  tileDataLength: number;
  minimumZoom: number;
  maximumZoom: number;
}

export interface PortableV2SourceInput {
  sourceId: string;
  sourceVersion: string;
  role: "IMAGERY_BASEMAP" | "GEOLOGY_OVERLAY";
  path: "maps/imagery.pmtiles" | "maps/geology.pmtiles";
  filePath: string;
  attribution: { text: string; url: string };
  useRestrictions: "NON_COMMERCIAL"[];
}

export interface PortableV2BuildInput {
  maximumOutputBytes?: number;
  outputPath: string;
  catalogVersion: string;
  bounds: { west: number; south: number; east: number; north: number };
  createdAt: string;
  imagery: PortableV2SourceInput;
  geology?: PortableV2SourceInput | undefined;
}

export interface VerifiedPortableV2 {
  outerSha256: string;
  outerByteSize: number;
  manifest: RockdevMapPackManifestV2Bundle;
  manifestSha256: string;
}

export async function inspectPmtiles(path: string): Promise<{
  sha256: string;
  byteSize: number;
  header: PmtilesHeaderBinding;
}> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < PMTILES_HEADER_BYTES ||
        metadata.size > 8_589_934_592 || !Number.isSafeInteger(metadata.size)) {
      throw new Error("PMTiles source is outside its bounded regular-file contract");
    }
    const headerBytes = Buffer.alloc(PMTILES_HEADER_BYTES);
    await readFully(handle, headerBytes, 0);
    const header = parsePmtilesHeader(headerBytes, metadata.size);
    const digest = createHash("sha256");
    await hashRange(handle, 0, metadata.size, digest);
    return { sha256: digest.digest("hex"), byteSize: metadata.size, header };
  } finally {
    await handle.close();
  }
}

export async function buildPortableV2(input: PortableV2BuildInput): Promise<{
  manifest: RockdevMapPackManifestV2Bundle;
  manifestBytes: Buffer;
}> {
  const [imagery, geology] = await Promise.all([
    inspectPmtiles(input.imagery.filePath),
    input.geology ? inspectPmtiles(input.geology.filePath) : undefined,
  ]);
  const unsignedManifest = {
    schemaVersion: 2 as const,
    contract: ROCKDEV_MAP_PACK_V2_CONTRACT,
    catalogVersion: input.catalogVersion,
    bounds: input.bounds,
    entries: input.geology ? ENTRY_NAMES : ENTRY_NAMES.slice(0, 2),
    sources: [{
      sourceId: input.imagery.sourceId,
      sourceVersion: input.imagery.sourceVersion,
      role: input.imagery.role,
      path: input.imagery.path,
      sha256: imagery.sha256,
      byteSize: imagery.byteSize,
      header: imagery.header,
      attribution: input.imagery.attribution,
      useRestrictions: input.imagery.useRestrictions,
    }, ...(input.geology && geology ? [{
      sourceId: input.geology.sourceId,
      sourceVersion: input.geology.sourceVersion,
      role: input.geology.role,
      path: input.geology.path,
      sha256: geology.sha256,
      byteSize: geology.byteSize,
      header: geology.header,
      attribution: input.geology.attribution,
      useRestrictions: input.geology.useRestrictions,
    }] : [])],
    usageClass: [input.imagery, ...(input.geology ? [input.geology] : [])]
      .some((source) => source.useRestrictions.includes("NON_COMMERCIAL"))
      ? "NON_COMMERCIAL" : "COMMERCIAL",
    createdAt: input.createdAt,
  };
  const manifestSha256 = createHash("sha256")
    .update(canonicalJson(unsignedManifest)).digest("hex");
  const manifest = RockdevMapPackManifestV2BundleSchema.parse({
    ...unsignedManifest,
    manifestSha256,
  });
  const manifestBytes = Buffer.from(canonicalJson(manifest), "utf8");
  if (manifestBytes.byteLength > MAXIMUM_MANIFEST_BYTES) {
    throw new Error("portable v2 manifest exceeded its byte bound");
  }
  const entries = [
    { name: ENTRY_NAMES[0], bytes: manifestBytes },
    { name: ENTRY_NAMES[1], path: input.imagery.filePath, size: imagery.byteSize },
    ...(input.geology && geology
      ? [{ name: ENTRY_NAMES[2], path: input.geology.filePath, size: geology.byteSize }] : []),
  ] as const;
  const expectedSize = entries.reduce(
    (total, entry) => total + BLOCK_BYTES + padded("bytes" in entry ? entry.bytes.byteLength : entry.size),
    2 * BLOCK_BYTES,
  );
  if (expectedSize > MAXIMUM_BUNDLE_BYTES) {
    throw new Error("portable v2 bundle exceeded its 16 GiB content bound");
  }
  const maximumOutputBytes = input.maximumOutputBytes ?? MAXIMUM_BUNDLE_BYTES;
  if (!Number.isSafeInteger(maximumOutputBytes) || maximumOutputBytes < 1 || expectedSize > maximumOutputBytes) {
    throw new Error("portable v2 bundle exceeds available store capacity");
  }
  const output = await open(
    input.outputPath,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    for (const entry of entries) {
      const size = "bytes" in entry ? entry.bytes.byteLength : entry.size;
      await writeFully(output, ustarHeader(entry.name, size));
      if ("bytes" in entry) await writeFully(output, entry.bytes);
      else await copyRegularFile(entry.path, output, entry.size);
      const padding = padded(size) - size;
      if (padding > 0) await writeFully(output, Buffer.alloc(padding));
    }
    await writeFully(output, Buffer.alloc(2 * BLOCK_BYTES));
    await output.sync();
    const metadata = await output.stat();
    if (metadata.size !== expectedSize) throw new Error("portable v2 USTAR size drifted while writing");
  } finally {
    await output.close();
  }
  return { manifest, manifestBytes };
}

export async function verifyPortableV2(path: string): Promise<VerifiedPortableV2> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const outer = createHash("sha256");
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 4 * BLOCK_BYTES ||
        metadata.size > MAXIMUM_BUNDLE_BYTES || !Number.isSafeInteger(metadata.size)) {
      throw new Error("portable v2 USTAR is outside its byte bound");
    }
    let position = 0;
    let manifest: RockdevMapPackManifestV2Bundle | undefined;
    for (const expectedName of ENTRY_NAMES) {
      if (manifest && !manifest.entries.some((name) => name === expectedName)) break;
      const headerBytes = Buffer.alloc(BLOCK_BYTES);
      await readFully(handle, headerBytes, position, outer);
      position += BLOCK_BYTES;
      const entry = parseUstarHeader(headerBytes);
      if (entry.name !== expectedName) throw new Error("portable v2 USTAR entry order is invalid");
      if (expectedName === "manifest.json") {
        if (entry.size < 2 || entry.size > MAXIMUM_MANIFEST_BYTES) {
          throw new Error("portable v2 manifest entry is outside its byte bound");
        }
        const bytes = Buffer.alloc(entry.size);
        await readFully(handle, bytes, position, outer);
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        manifest = RockdevMapPackManifestV2BundleSchema.parse(JSON.parse(decoded));
        if (decoded !== canonicalJson(manifest)) {
          throw new Error("portable v2 manifest is not canonical JSON");
        }
        const { manifestSha256, ...unsigned } = manifest;
        const calculated = createHash("sha256").update(canonicalJson(unsigned)).digest("hex");
        if (calculated !== manifestSha256) {
          throw new Error("portable v2 manifest digest does not bind its unsigned content");
        }
      } else {
        if (!manifest) throw new Error("portable v2 manifest must be the first entry");
        const source = manifest.sources[expectedName === "maps/imagery.pmtiles" ? 0 : 1];
        if (!source || entry.size !== source.byteSize || source.path !== expectedName) {
          throw new Error("portable v2 PMTiles entry size differs from its manifest");
        }
        const digest = createHash("sha256");
        const first = Buffer.alloc(Math.min(PMTILES_HEADER_BYTES, entry.size));
        await readFully(handle, first, position, undefined);
        await hashRange(handle, position, entry.size, digest, outer);
        if (digest.digest("hex") !== source.sha256) {
          throw new Error("portable v2 PMTiles entry digest differs from its manifest");
        }
        const parsedHeader = parsePmtilesHeader(first, entry.size);
        if (canonicalJson(parsedHeader) !== canonicalJson(source.header)) {
          throw new Error("portable v2 PMTiles header differs from its manifest");
        }
      }
      position += entry.size;
      const padding = padded(entry.size) - entry.size;
      if (padding > 0) {
        const paddingBytes = Buffer.alloc(padding);
        await readFully(handle, paddingBytes, position, outer);
        if (!allZero(paddingBytes)) throw new Error("portable v2 USTAR padding is nonzero");
        position += padding;
      }
    }
    const end = Buffer.alloc(2 * BLOCK_BYTES);
    await readFully(handle, end, position, outer);
    position += end.byteLength;
    if (!allZero(end) || position !== metadata.size) {
      throw new Error("portable v2 USTAR must end after exactly two zero blocks");
    }
    if (!manifest) throw new Error("portable v2 manifest is unavailable");
    return {
      outerSha256: outer.digest("hex"),
      outerByteSize: metadata.size,
      manifest,
      manifestSha256: manifest.manifestSha256,
    };
  } finally {
    await handle.close();
  }
}

export function parsePmtilesHeader(bytes: Uint8Array, fileSize: number): PmtilesHeaderBinding {
  if (bytes.byteLength < PMTILES_HEADER_BYTES ||
      Buffer.from(bytes.subarray(0, 7)).toString("ascii") !== "PMTiles" || bytes[7] !== 3) {
    throw new Error("PMTiles archive does not have an exact v3 header");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const integer = (offset: number, label: string): number => {
    const value = Number(view.getBigUint64(offset, true));
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${label} is outside safe integer range`);
    return value;
  };
  const header: PmtilesHeaderBinding = {
    specVersion: 3,
    rootOffset: integer(8, "PMTiles root offset"),
    rootLength: integer(16, "PMTiles root length"),
    tileDataOffset: integer(56, "PMTiles tile-data offset"),
    tileDataLength: integer(64, "PMTiles tile-data length"),
    minimumZoom: bytes[100]!,
    maximumZoom: bytes[101]!,
  };
  if (header.rootLength < 1 || header.minimumZoom > 19 ||
      header.maximumZoom > 19 || header.minimumZoom > header.maximumZoom ||
      header.rootOffset + header.rootLength > fileSize ||
      header.tileDataOffset + header.tileDataLength > fileSize) {
    throw new Error("PMTiles v3 header offsets or zoom range are invalid");
  }
  return header;
}

export function ustarHeader(name: string, size: number, allowed: readonly string[] = ENTRY_NAMES): Buffer {
  if (!allowed.includes(name) ||
      !Number.isSafeInteger(size) || size < 0) throw new Error("invalid deterministic USTAR entry");
  const header = Buffer.alloc(BLOCK_BYTES);
  header.write(name, 0, 100, "ascii");
  writeOctal(header, 100, 8, 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = 0x30;
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  const encoded = checksum.toString(8).padStart(6, "0");
  header.write(encoded, 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

export function parseUstarHeader(header: Buffer): { name: string; size: number } {
  if (header.byteLength !== BLOCK_BYTES || header.subarray(257, 263).toString("ascii") !== "ustar\0" ||
      header.subarray(263, 265).toString("ascii") !== "00" || header[156] !== 0x30 ||
      header.subarray(345, 500).some((byte) => byte !== 0)) {
    throw new Error("portable v2 archive is not a normalized USTAR file");
  }
  const declaredChecksum = parseOctal(header.subarray(148, 156));
  const copy = Buffer.from(header);
  copy.fill(0x20, 148, 156);
  if (copy.reduce((sum, byte) => sum + byte, 0) !== declaredChecksum) {
    throw new Error("portable v2 USTAR header checksum is invalid");
  }
  if (parseOctal(header.subarray(100, 108)) !== 0o644 ||
      parseOctal(header.subarray(108, 116)) !== 0 ||
      parseOctal(header.subarray(116, 124)) !== 0 ||
      parseOctal(header.subarray(136, 148)) !== 0) {
    throw new Error("portable v2 USTAR metadata is not deterministic");
  }
  const nameEnd = header.indexOf(0, 0);
  const name = header.subarray(0, nameEnd < 0 || nameEnd > 100 ? 100 : nameEnd).toString("ascii");
  const size = parseOctal(header.subarray(124, 136));
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("portable v2 entry size is invalid");
  return { name, size };
}

function writeOctal(buffer: Buffer, offset: number, width: number, value: number): void {
  const encoded = value.toString(8);
  if (encoded.length > width - 1) throw new Error("USTAR numeric field overflowed");
  buffer.write(encoded.padStart(width - 1, "0"), offset, width - 1, "ascii");
  buffer[offset + width - 1] = 0;
}

function parseOctal(bytes: Uint8Array): number {
  const value = Buffer.from(bytes).toString("ascii").replace(/[\0 ]+$/u, "");
  if (!/^[0-7]+$/u.test(value)) throw new Error("USTAR numeric field is invalid");
  return Number.parseInt(value, 8);
}

export function padded(size: number): number {
  return Math.ceil(size / BLOCK_BYTES) * BLOCK_BYTES;
}

export function allZero(bytes: Uint8Array): boolean {
  return !bytes.some((byte) => byte !== 0);
}

export async function readFully(
  handle: FileHandle,
  buffer: Buffer,
  position: number,
  digest?: Hash,
): Promise<void> {
  let offset = 0;
  while (offset < buffer.byteLength) {
    const result = await handle.read(buffer, offset, buffer.byteLength - offset, position + offset);
    if (result.bytesRead < 1) throw new Error("bounded file ended unexpectedly");
    if (digest) digest.update(buffer.subarray(offset, offset + result.bytesRead));
    offset += result.bytesRead;
  }
}

export async function writeFully(handle: FileHandle, bytes: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const result = await handle.write(bytes, offset, bytes.byteLength - offset, null);
    if (result.bytesWritten < 1) throw new Error("bounded file write made no progress");
    offset += result.bytesWritten;
  }
}

export async function hashRange(
  handle: FileHandle,
  position: number,
  size: number,
  digest: Hash,
  secondDigest?: Hash,
): Promise<void> {
  const buffer = Buffer.alloc(Math.min(COPY_BYTES, Math.max(1, size)));
  let offset = 0;
  while (offset < size) {
    const length = Math.min(buffer.byteLength, size - offset);
    const result = await handle.read(buffer, 0, length, position + offset);
    if (result.bytesRead !== length) throw new Error("bounded file ended unexpectedly");
    const chunk = buffer.subarray(0, result.bytesRead);
    digest.update(chunk);
    secondDigest?.update(chunk);
    offset += result.bytesRead;
  }
}

export async function copyRegularFile(path: string, output: FileHandle, expectedSize: number): Promise<void> {
  const input = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await input.stat();
    if (!metadata.isFile() || metadata.size !== expectedSize) {
      throw new Error("PMTiles source changed during portable bundle assembly");
    }
    const buffer = Buffer.alloc(Math.min(COPY_BYTES, Math.max(1, expectedSize)));
    let position = 0;
    while (position < expectedSize) {
      const length = Math.min(buffer.byteLength, expectedSize - position);
      const result = await input.read(buffer, 0, length, position);
      if (result.bytesRead !== length) throw new Error("PMTiles source ended during bundle assembly");
      await writeFully(output, buffer.subarray(0, result.bytesRead));
      position += result.bytesRead;
    }
  } finally {
    await input.close();
  }
}
