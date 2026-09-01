import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeCanonicalImage } from "@topomare/rockdev-pixel-decoder";
import { TileType } from "pmtiles";
import sharp from "sharp";
import {
  enumerateArchiveTiles,
  openLocalPmtiles,
  tileWebMercatorBounds,
  type TileCoordinate,
} from "./lib/local-pmtiles.js";

function argumentMap(arguments_: string[]): Record<string, string> {
  if (arguments_.length % 2 !== 0) throw new Error("imagery validator arguments require pairs");
  const result: Record<string, string> = {};
  for (let index = 0; index < arguments_.length; index += 2) {
    const key = arguments_[index]!;
    if (!key.startsWith("--") || result[key]) throw new Error("invalid imagery validator flag");
    result[key] = arguments_[index + 1]!;
  }
  const expected = [
    "--source", "--archive", "--gdal-translate", "--samples", "--mean-ssim", "--minimum-ssim",
  ];
  if (Object.keys(result).length !== expected.length || expected.some((key) => !result[key])) {
    throw new Error("imagery validator requires source/archive/tool/sample/SSIM arguments");
  }
  return result;
}

async function requireRegularFile(path: string, maximumBytes: number): Promise<void> {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("imagery paths must be absolute");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 1 || metadata.size > maximumBytes) {
      throw new Error("imagery input is not one bounded regular file");
    }
  } finally { await handle.close(); }
}

async function run(command: string, arguments_: string[]): Promise<void> {
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(command, arguments_, { shell: false, stdio: ["ignore", "ignore", "inherit"] });
    child.once("error", reject);
    child.once("exit", (status, signal) => status === 0
      ? resolvePromise()
      : reject(new Error(`${basename(command)} failed (${status ?? signal ?? "unknown"})`)));
  });
}

function ssim(reference: Buffer, candidate: Buffer): number {
  if (reference.byteLength !== candidate.byteLength || reference.byteLength !== 256 * 256 * 4) {
    throw new Error("imagery SSIM inputs have different pixel shapes");
  }
  const pixels = 256 * 256;
  let referenceMean = 0;
  let candidateMean = 0;
  const luminance = (bytes: Buffer, offset: number) =>
    0.2126 * bytes[offset]! + 0.7152 * bytes[offset + 1]! + 0.0722 * bytes[offset + 2]!;
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    referenceMean += luminance(reference, pixel * 4);
    candidateMean += luminance(candidate, pixel * 4);
  }
  referenceMean /= pixels;
  candidateMean /= pixels;
  let referenceVariance = 0;
  let candidateVariance = 0;
  let covariance = 0;
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const left = luminance(reference, pixel * 4) - referenceMean;
    const right = luminance(candidate, pixel * 4) - candidateMean;
    referenceVariance += left * left;
    candidateVariance += right * right;
    covariance += left * right;
  }
  referenceVariance /= pixels - 1;
  candidateVariance /= pixels - 1;
  covariance /= pixels - 1;
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  return ((2 * referenceMean * candidateMean + c1) * (2 * covariance + c2)) /
    ((referenceMean ** 2 + candidateMean ** 2 + c1) *
      (referenceVariance + candidateVariance + c2));
}

async function decodeWebpTile(input: Buffer): Promise<{ pixels: Buffer; opaque: boolean }> {
  if (input.byteLength < 12 || input.byteLength > 4 * 1_048_576 ||
      input.subarray(0, 4).toString("ascii") !== "RIFF" ||
      input.subarray(8, 12).toString("ascii") !== "WEBP" ||
      input.readUInt32LE(4) + 8 !== input.byteLength) {
    throw new Error("imagery archive contains an invalid WebP tile frame");
  }
  const decoder = sharp(input, {
    failOn: "warning", limitInputPixels: 256 * 256, sequentialRead: true,
  });
  const metadata = await decoder.metadata();
  if (metadata.format !== "webp" || (metadata.pages ?? 1) !== 1 ||
      metadata.width !== 256 || metadata.height !== 256) {
    throw new Error("imagery archive contains a non-256 px WebP tile");
  }
  const decoded = await sharp(input, {
    failOn: "warning", limitInputPixels: 256 * 256, sequentialRead: true,
  }).toColourspace("srgb").ensureAlpha(1).raw({ depth: "uchar" })
    .toBuffer({ resolveWithObject: true });
  if (decoded.info.width !== 256 || decoded.info.height !== 256 || decoded.info.channels !== 4 ||
      decoded.data.byteLength !== 256 * 256 * 4) {
    throw new Error("imagery archive tile decoded to an invalid pixel shape");
  }
  let opaque = true;
  for (let offset = 3; offset < decoded.data.byteLength; offset += 4) {
    if (decoded.data[offset] !== 0xff) { opaque = false; break; }
  }
  return { pixels: decoded.data, opaque };
}

async function sourceTile(input: {
  gdalTranslate: string;
  source: string;
  coordinate: TileCoordinate;
  output: string;
}): Promise<Buffer> {
  const [left, bottom, right, top] = tileWebMercatorBounds(input.coordinate);
  await run(input.gdalTranslate, [
    "-strict", "-projwin_srs", "EPSG:3857", "-projwin", String(left), String(top),
    String(right), String(bottom), "-outsize", "256", "256", "-r", "nearest",
    "-b", "1", "-b", "2", "-b", "3", "-mask", "none", "-a_nodata", "none", "-of", "PNG",
    input.source, input.output,
  ]);
  return (await decodeCanonicalImage(await readFile(input.output), 256 * 256)).pixels;
}

export async function validateImageryPmtiles(input: {
  sourcePath: string;
  archivePath: string;
  gdalTranslatePath: string;
  samples: number;
  meanSsim: number;
  minimumSsim: number;
}): Promise<{ samples: number; meanSsim: number; minimumSsim: number }> {
  await Promise.all([
    requireRegularFile(input.sourcePath, 64 * 1_073_741_824),
    requireRegularFile(input.gdalTranslatePath, 1 * 1_073_741_824),
  ]);
  const opened = await openLocalPmtiles(input.archivePath);
  const temporary = await mkdtemp(join(tmpdir(), "rockdev-imagery-validation-"));
  try {
    if (opened.header.tileType !== TileType.Webp || opened.header.minZoom !== 14 ||
        opened.header.maxZoom !== 19) {
      throw new Error("imagery PMTiles must contain WebP tiles at zooms 14 through 19");
    }
    const candidates = (await enumerateArchiveTiles(opened)).filter((tile) => tile.z === 19);
    if (candidates.length < input.samples) throw new Error("imagery archive has too few validation tiles");
    const selected: Array<{ coordinate: TileCoordinate; pixels: Buffer }> = [];
    const inspected = new Set<number>();
    for (let sample = 0; sample < input.samples; sample += 1) {
      const start = Math.floor(sample * candidates.length / input.samples);
      const end = Math.floor((sample + 1) * candidates.length / input.samples);
      for (let index = start; index < end; index += 1) {
        inspected.add(index);
        const coordinate = candidates[index]!;
        const tile = await opened.archive.getZxy(coordinate.z, coordinate.x, coordinate.y);
        if (!tile) throw new Error("an indexed imagery validation tile is missing");
        const decoded = await decodeWebpTile(Buffer.from(tile.data));
        if (decoded.opaque) { selected.push({ coordinate, pixels: decoded.pixels }); break; }
      }
    }
    if (selected.length < input.samples) {
      for (let index = 0; index < candidates.length && selected.length < input.samples; index += 1) {
        if (inspected.has(index)) continue;
        const coordinate = candidates[index]!;
        const tile = await opened.archive.getZxy(coordinate.z, coordinate.x, coordinate.y);
        if (!tile) throw new Error("an indexed imagery validation tile is missing");
        const decoded = await decodeWebpTile(Buffer.from(tile.data));
        if (decoded.opaque) selected.push({ coordinate, pixels: decoded.pixels });
      }
    }
    if (selected.length < input.samples) {
      throw new Error("imagery archive has too few fully opaque validation tiles");
    }
    const scores: number[] = [];
    for (const [index, candidate] of selected.entries()) {
      const reference = await sourceTile({
        gdalTranslate: input.gdalTranslatePath,
        source: input.sourcePath,
        coordinate: candidate.coordinate,
        output: join(temporary, `reference-${index}.png`),
      });
      scores.push(ssim(reference, candidate.pixels));
    }
    const minimum = Math.min(...scores);
    const mean = scores.reduce((sum, value) => sum + value, 0) / scores.length;
    if (minimum < input.minimumSsim || mean < input.meanSsim) {
      throw new Error(`imagery quality gate failed (mean ${mean}, minimum ${minimum})`);
    }
    return { samples: scores.length, meanSsim: mean, minimumSsim: minimum };
  } finally {
    await opened.close();
    await rm(temporary, { recursive: true, force: false });
  }
}

async function main(): Promise<void> {
  const values = argumentMap(process.argv.slice(2));
  const result = await validateImageryPmtiles({
    sourcePath: values["--source"]!,
    archivePath: values["--archive"]!,
    gdalTranslatePath: values["--gdal-translate"]!,
    samples: Number(values["--samples"]),
    meanSsim: Number(values["--mean-ssim"]),
    minimumSsim: Number(values["--minimum-ssim"]),
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
