import { describe, expect, it } from "vitest";
import { parseNormalizedUstarHeader } from "./offline-pmtiles.js";

function writeOctal(bytes: Uint8Array, offset: number, width: number, value: number): void {
  const encoded = value.toString(8).padStart(width - 1, "0");
  bytes.set(new TextEncoder().encode(encoded), offset);
  bytes[offset + width - 1] = 0;
}

function normalizedHeader(name: string, byteSize: number): Uint8Array {
  const bytes = new Uint8Array(512);
  bytes.set(new TextEncoder().encode(name), 0);
  writeOctal(bytes, 100, 8, 0o644);
  writeOctal(bytes, 108, 8, 0);
  writeOctal(bytes, 116, 8, 0);
  writeOctal(bytes, 124, 12, byteSize);
  writeOctal(bytes, 136, 12, 0);
  bytes.fill(0x20, 148, 156);
  bytes[156] = 0x30;
  bytes.set(new TextEncoder().encode("ustar\0"), 257);
  bytes.set(new TextEncoder().encode("00"), 263);
  const checksum = bytes.reduce((sum, byte) => sum + byte, 0);
  const encoded = checksum.toString(8).padStart(6, "0");
  bytes.set(new TextEncoder().encode(encoded), 148);
  bytes[154] = 0;
  bytes[155] = 0x20;
  return bytes;
}

describe("portable v2 normalized USTAR parsing", () => {
  it("accepts the deterministic three-entry header shape", () => {
    expect(parseNormalizedUstarHeader(normalizedHeader("manifest.json", 731))).toEqual({
      name: "manifest.json",
      byteSize: 731,
    });
  });

  it("rejects metadata drift and checksum changes", () => {
    const bytes = normalizedHeader("maps/imagery.pmtiles", 12_345);
    bytes[136] = 0x31;
    expect(() => parseNormalizedUstarHeader(bytes)).toThrow(/checksum/u);
  });

  it("rejects entries outside the exact portable contract", () => {
    const parsed = parseNormalizedUstarHeader(normalizedHeader("unexpected.pmtiles", 127));
    expect(parsed.name).toBe("unexpected.pmtiles");
    const bytes = normalizedHeader("manifest.json", 2);
    bytes[156] = 0x35;
    expect(() => parseNormalizedUstarHeader(bytes)).toThrow(/normalized USTAR/u);
  });
});
