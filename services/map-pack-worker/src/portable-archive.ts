import { type Hash } from "node:crypto";
import { constants } from "node:fs";
import {setTimeout as pause} from "node:timers/promises";
import { open, type FileHandle } from "node:fs/promises";

const BLOCK_BYTES = 512;
const COPY_BYTES = 1024 * 1024;
const PMTILES_HEADER_BYTES = 127;

export interface PmtilesHeaderBinding {
  specVersion: 3;
  rootOffset: number;
  rootLength: number;
  tileDataOffset: number;
  tileDataLength: number;
  minimumZoom: number;
  maximumZoom: number;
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

export function ustarHeader(name: string, size: number, allowed: readonly string[]): Buffer {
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
    throw new Error("portable archive is not a normalized USTAR file");
  }
  const declaredChecksum = parseOctal(header.subarray(148, 156));
  const copy = Buffer.from(header);
  copy.fill(0x20, 148, 156);
  if (copy.reduce((sum, byte) => sum + byte, 0) !== declaredChecksum) {
    throw new Error("portable USTAR header checksum is invalid");
  }
  if (parseOctal(header.subarray(100, 108)) !== 0o644 ||
      parseOctal(header.subarray(108, 116)) !== 0 ||
      parseOctal(header.subarray(116, 124)) !== 0 ||
      parseOctal(header.subarray(136, 148)) !== 0) {
    throw new Error("portable USTAR metadata is not deterministic");
  }
  const nameEnd = header.indexOf(0, 0);
  const name = header.subarray(0, nameEnd < 0 || nameEnd > 100 ? 100 : nameEnd).toString("ascii");
  const size = parseOctal(header.subarray(124, 136));
  if (!Number.isSafeInteger(size) || size < 0) throw new Error("portable entry size is invalid");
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
  maximumReadBytesPerSecond?: number,
): Promise<void> {
  if(maximumReadBytesPerSecond!==undefined&&(!Number.isFinite(maximumReadBytesPerSecond)||maximumReadBytesPerSecond<=0))
    throw new Error("Archive read rate must be positive");
  const started=performance.now();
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
    if(maximumReadBytesPerSecond!==undefined){
      const wait=offset/maximumReadBytesPerSecond*1000-(performance.now()-started);
      if(wait>0)await pause(wait);
    }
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
