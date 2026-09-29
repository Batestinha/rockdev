/** Only EXIF GPS is read. Pixel orientation never changes geographic coordinates. */
export function exifGps(bytes: Uint8Array): [number, number] | undefined {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = bytes[0] === 73 && bytes[1] === 73;
  if (!little && !(bytes[0] === 77 && bytes[1] === 77)) throw Error('Invalid EXIF byte order');
  const check = (at: number, length: number) => {
    if (!Number.isSafeInteger(at) || at < 0 || at + length > bytes.length) throw Error('Truncated EXIF metadata');
  };
  const u16 = (at: number) => { check(at, 2); return v.getUint16(at, little); };
  const u32 = (at: number) => { check(at, 4); return v.getUint32(at, little); };
  if (u16(2) !== 42) throw Error('Invalid EXIF header');
  const entries = (offset: number) => {
    const count = u16(offset);
    if (count > 256) throw Error('EXIF directory exceeds its bound');
    check(offset + 2, count * 12 + 4);
    return Array.from({ length: count }, (_, i) => offset + 2 + i * 12);
  };
  const pointer = entries(u32(4)).find(at => u16(at) === 0x8825);
  if (pointer === undefined) return undefined;
  if (u16(pointer + 2) !== 4 || u32(pointer + 4) !== 1) throw Error('Invalid GPS directory');
  const gps = entries(u32(pointer + 8));
  const field = (tag: number) => gps.find(at => u16(at) === tag);
  const reference = (tag: number, allowed: string) => {
    const at = field(tag);
    if (at === undefined || u16(at + 2) !== 2 || u32(at + 4) !== 2 || bytes[at + 9] !== 0) throw Error('Missing GPS hemisphere');
    const ref = String.fromCharCode(bytes[at + 8]!);
    if (!allowed.includes(ref)) throw Error('Invalid GPS hemisphere');
    return ref;
  };
  const angle = (tag: number, maximum: number) => {
    const at = field(tag);
    if (at === undefined || u16(at + 2) !== 5 || u32(at + 4) !== 3) throw Error('Invalid GPS angle');
    const offset = u32(at + 8); check(offset, 24);
    const parts = [0, 8, 16].map(n => {
      const denominator = u32(offset + n + 4);
      if (!denominator) throw Error('Invalid GPS denominator');
      return u32(offset + n) / denominator;
    });
    if (parts[1]! >= 60 || parts[2]! >= 60) throw Error('Invalid GPS minutes or seconds');
    const result = parts[0]! + parts[1]! / 60 + parts[2]! / 3600;
    if (!Number.isFinite(result) || result > maximum) throw Error('GPS coordinate is outside its range');
    return result;
  };
  const latRef = reference(1, 'NS'), lonRef = reference(3, 'EW');
  const lat = angle(2, 90), lon = angle(4, 180);
  return [lonRef === 'W' ? -lon : lon, latRef === 'S' ? -lat : lat];
}

const MAX_METADATA = 1024 * 1024;
const ascii = (bytes: Uint8Array) => String.fromCharCode(...bytes);
/** Seek past pixel chunks rather than reading the entire photograph into memory. */
export async function readPhotoGps(file: Blob): Promise<[number, number] | undefined> {
  if (!file.size || file.size > 64 * 1024 ** 2) throw Error('Choose a nonempty photo no larger than 64 MiB');
  const read = async (at: number, length: number) => {
    if (length > MAX_METADATA || at < 0 || at + length > file.size) throw Error('Truncated photo metadata');
    return new Uint8Array(await file.slice(at, at + length).arrayBuffer());
  };
  const header = await read(0, Math.min(12, file.size));
  const tiff = (bytes: Uint8Array) => exifGps(ascii(bytes.subarray(0, 6)) === 'Exif\0\0' ? bytes.subarray(6) : bytes);
  if (header[0] === 255 && header[1] === 216) {
    let offset = 2;
    for (let chunks = 0; chunks < 256 && offset < file.size; chunks++) {
      const marker = await read(offset, 2); offset += 2;
      if (marker[0] !== 255) throw Error('Invalid JPEG metadata');
      if (marker[1] === 255) { offset--; continue; }
      if (marker[1] === 0xda || marker[1] === 0xd9) return undefined;
      if (marker[1] === 0x01 || marker[1]! >= 0xd0 && marker[1]! <= 0xd7) continue;
      const lengthBytes = await read(offset, 2), length = lengthBytes[0]! * 256 + lengthBytes[1]!;
      if (length < 2 || offset + length > file.size) throw Error('Invalid JPEG segment');
      if (marker[1] === 0xe1 && length >= 8) {
        const bytes = await read(offset + 2, length - 2);
        if (ascii(bytes.subarray(0, 6)) === 'Exif\0\0') { const gps = tiff(bytes); if (gps) return gps; }
      }
      offset += length;
    }
  } else if (ascii(header.subarray(0, 8)) === '\x89PNG\r\n\x1a\n') {
    let offset = 8;
    for (let chunks = 0; chunks < 256 && offset < file.size; chunks++) {
      const chunk = await read(offset, 8), length = new DataView(chunk.buffer).getUint32(0), kind = ascii(chunk.subarray(4));
      if (offset + length + 12 > file.size) throw Error('Invalid PNG chunk');
      if (kind === 'eXIf') return tiff(await read(offset + 8, length));
      if (kind === 'IEND') return undefined;
      offset += length + 12;
    }
  } else if (ascii(header.subarray(0, 4)) === 'RIFF' && ascii(header.subarray(8, 12)) === 'WEBP') {
    let offset = 12;
    for (let chunks = 0; chunks < 256 && offset < file.size; chunks++) {
      const chunk = await read(offset, 8), length = new DataView(chunk.buffer).getUint32(4, true), kind = ascii(chunk.subarray(0, 4));
      if (offset + length + 8 > file.size) throw Error('Invalid WebP chunk');
      if (kind === 'EXIF') return tiff(await read(offset + 8, length));
      offset += 8 + length + length % 2;
    }
    if (offset === file.size) return undefined;
  } else throw Error('Choose a JPEG, PNG, or WebP photo');
  throw Error('Photo metadata exceeds its directory bound');
}

export function photoPositionSource(gps: readonly number[] | undefined, longitude: number, latitude: number): 'GPS' | 'MANUAL' {
  return gps && longitude === Number(gps[0]!.toFixed(6)) && latitude === Number(gps[1]!.toFixed(6)) ? 'GPS' : 'MANUAL';
}
