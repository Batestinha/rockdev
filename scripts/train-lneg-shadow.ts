import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, open, unlink } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalJson, RockdevLnegPreparedInputSchema, type RockdevLnegPreparedInput } from "@topomare/rockdev-contracts";
import { buildCurrentLnegPublication, currentLnegImplementationDigest } from "../services/api/src/rockdev/lneg-current-publication.js";

// This command consumes only the sealed, current API training input. It never
// manufactures labels, source context or baseline model scores.
const MAXIMUM_INPUT_BYTES = 64 * 1_048_576;
export const buildLnegPublication = buildCurrentLnegPublication;

async function readInput(path: string): Promise<RockdevLnegPreparedInput> {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("LNEG training input path must be absolute and normalized");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > MAXIMUM_INPUT_BYTES) {
      throw new Error("LNEG training input is not one bounded regular file");
    }
    const bytes = Buffer.alloc(metadata.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = await handle.read(bytes,count,bytes.length-count,null);
      if (read.bytesRead === 0) break;
      count += read.bytesRead;
    }
    if (count !== metadata.size) throw new Error("LNEG training input changed size while being read");
    return RockdevLnegPreparedInputSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0,count))));
  } finally { await handle.close(); }
}

async function writeExclusive(path: string, value: unknown): Promise<void> {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("LNEG training output path must be absolute and normalized");
  const temporary = `${path}.${randomUUID()}.partial`;
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await handle.writeFile(`${canonicalJson(value)}\n`); await handle.sync(); } finally { await handle.close(); }
  try { await link(temporary, path); } finally { await unlink(temporary).catch(() => undefined); }
}

async function main(): Promise<void> {
  if (process.argv.length !== 6 || process.argv[2] !== "--input" || process.argv[4] !== "--output") {
    throw new Error("usage: train-lneg-shadow --input ABSOLUTE_JSON --output ABSOLUTE_JSON");
  }
  const request = await readInput(process.argv[3]!);
  const implementationDigest = currentLnegImplementationDigest();
  const publication = buildLnegPublication(request, implementationDigest);
  await writeExclusive(process.argv[5]!, publication);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
