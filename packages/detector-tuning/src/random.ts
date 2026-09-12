import { createHash } from "node:crypto";
import { canonicalJson, Sha256Schema } from "@topomare/rockdev-contracts";

export function tuningDigest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

/** Reproducible xorshift128 sampling; this is not a credential generator. */
export function tuningRandom(seed: string): () => number {
  Sha256Schema.parse(seed);
  const bytes = createHash("sha256").update(seed).digest();
  let a = bytes.readUInt32LE(0), b = bytes.readUInt32LE(4);
  let c = bytes.readUInt32LE(8), d = bytes.readUInt32LE(12);
  if ((a | b | c | d) === 0) d = 0x9e3779b9;
  return () => {
    const t = a ^ (a << 11);
    a = b; b = c; c = d;
    d = (d ^ (d >>> 19) ^ t ^ (t >>> 8)) >>> 0;
    return d / 0x1_0000_0000;
  };
}
