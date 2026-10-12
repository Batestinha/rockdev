#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const RELEASE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const SOURCE_VERSION = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/u;
const MAXIMUM_BASEMAP_BYTES = 512 * 1024 * 1024 * 1024;

function invariant(condition, message) {
  if (!condition) throw new Error(`shared map asset preparation failed: ${message}`);
}

async function mustNotExist(filename) {
  try {
    await lstat(filename);
  } catch (error) {
    if (error?.code === "ENOENT") return;
    throw error;
  }
  throw new Error(`shared map asset preparation failed: output already exists: ${filename}`);
}

async function copyStableFile(source, destination, maximumBytes) {
  const input = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  let output;
  try {
    const before = await input.stat({ bigint: true });
    invariant(before.isFile() && before.nlink === 1n && before.size > 0n &&
      before.size <= BigInt(maximumBytes), `unsafe input file: ${source}`);
    output = await open(destination,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o444);
    const digest = createHash("sha256");
    const header = Buffer.alloc(8);
    let headerBytes = 0;
    let bytes = 0;
    for await (const chunk of input.createReadStream({ autoClose: false })) {
      if (headerBytes < header.byteLength) {
        headerBytes += chunk.copy(header, headerBytes, 0, header.byteLength - headerBytes);
      }
      bytes += chunk.byteLength;
      invariant(bytes <= maximumBytes, `input exceeds size limit: ${source}`);
      digest.update(chunk);
      let chunkOffset = 0;
      while (chunkOffset < chunk.byteLength) {
        const { bytesWritten } = await output.write(chunk, chunkOffset,
          chunk.byteLength - chunkOffset, null);
        invariant(bytesWritten > 0, `could not write output file: ${destination}`);
        chunkOffset += bytesWritten;
      }
    }
    await output.sync();
    const after = await input.stat({ bigint: true });
    invariant(before.dev === after.dev && before.ino === after.ino &&
      before.size === after.size && before.mtimeNs === after.mtimeNs &&
      before.ctimeNs === after.ctimeNs, `input changed while copying: ${source}`);
    return { bytes, sha256: digest.digest("hex"), header };
  } finally {
    await output?.close().catch(() => undefined);
    await input.close().catch(() => undefined);
  }
}

function finiteNumber(value, minimum, maximum, label, integer = false) {
  invariant(typeof value === "number" && Number.isFinite(value) && value >= minimum &&
    value <= maximum && (!integer || Number.isInteger(value)), `${label} is invalid`);
}

export async function prepareSharedMapAssets({
  archivePath,
  glyphDirectory,
  outputDirectory,
  releaseId,
  sourceVersion,
  bounds,
  minimumZoom,
  maximumZoom,
  attribution,
  font = "Noto Sans Regular",
  italicGlyphDirectory=path.join(path.dirname(glyphDirectory),"Noto Sans Italic"),
}) {
  for (const [label, value] of [["archive", archivePath], ["glyph directory", glyphDirectory],
    ["output", outputDirectory]]) {
    invariant(typeof value === "string" && path.isAbsolute(value), `${label} path must be absolute`);
  }
  invariant(typeof releaseId === "string" && RELEASE_ID.test(releaseId), "release ID is invalid");
  invariant(typeof sourceVersion === "string" && SOURCE_VERSION.test(sourceVersion),
    "source version is invalid");
  invariant(typeof font === "string" && font.trim() === font && font.length >= 1 &&
    font.length <= 120 && !/[\\/\u0000-\u001f\u007f]/u.test(font), "font is invalid");
  finiteNumber(bounds?.west, -180, 180, "west bound");
  finiteNumber(bounds?.east, -180, 180, "east bound");
  finiteNumber(bounds?.south, -85.05112878, 85.05112878, "south bound");
  finiteNumber(bounds?.north, -85.05112878, 85.05112878, "north bound");
  invariant(bounds.west < bounds.east && bounds.south < bounds.north, "bounds are inverted");
  finiteNumber(minimumZoom, 0, 22, "minimum zoom", true);
  finiteNumber(maximumZoom, 0, 22, "maximum zoom", true);
  invariant(minimumZoom <= maximumZoom, "zoom range is invalid");
  invariant(typeof attribution === "string" && attribution.trim() === attribution &&
    attribution.length >= 1 && attribution.length <= 240 &&
    !/[<>\u0000-\u001f\u007f]/u.test(attribution), "attribution must be plain text");

  const glyphMetadata = await lstat(glyphDirectory);
  invariant(glyphMetadata.isDirectory() && !glyphMetadata.isSymbolicLink(),
    "glyph source is not a directory or is a symlink");
  const glyphEntries = await readdir(glyphDirectory, { withFileTypes: true });
  const expectedGlyphs = Array.from({ length: 256 }, (_, index) =>
    `${index * 256}-${index * 256 + 255}.pbf`).sort();
  invariant(JSON.stringify(glyphEntries.map(({ name }) => name).sort()) ===
    JSON.stringify(expectedGlyphs), "glyph source must contain the complete BMP range set");
  invariant(glyphEntries.every((entry) => entry.isFile() && !entry.isSymbolicLink()),
    "glyph source contains a non-file entry");

  const italicEntries=await readdir(italicGlyphDirectory,{withFileTypes:true});
  invariant(JSON.stringify(italicEntries.map(({name})=>name).sort())===JSON.stringify(expectedGlyphs)&&
    italicEntries.every(entry=>entry.isFile()&&!entry.isSymbolicLink()),"italic glyphs must contain the complete BMP range set");
  await mustNotExist(outputDirectory);
  const parent = path.dirname(outputDirectory);
  const temporary = path.join(parent, `.${path.basename(outputDirectory)}.partial-${randomUUID()}`);
  await mkdir(parent, { recursive: true, mode: 0o750 });
  try {
    const releaseDirectory = path.join(temporary, "releases", releaseId);
    const outputGlyphDirectory = path.join(releaseDirectory, "fonts", font);
    await mkdir(outputGlyphDirectory, { recursive: true, mode: 0o755 });
    const archiveName = path.basename(archivePath);
    invariant(/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}\.pmtiles$/u.test(archiveName),
      "archive filename is invalid");
    const archive = await copyStableFile(archivePath, path.join(releaseDirectory, archiveName),
      MAXIMUM_BASEMAP_BYTES);
    invariant(archive.header.subarray(0, 7).toString("ascii") === "PMTiles" &&
      archive.header[7] === 3, "archive is not PMTiles v3");
    for (const name of expectedGlyphs) {
      await copyStableFile(path.join(glyphDirectory, name),
        path.join(outputGlyphDirectory, name), 1024 * 1024);
    }
    const italicOutput=path.join(releaseDirectory,"fonts","Noto Sans Italic");
    await mkdir(italicOutput,{mode:0o755});
    for(const name of expectedGlyphs)await copyStableFile(path.join(italicGlyphDirectory,name),path.join(italicOutput,name),1024*1024);
    for(const name of ["NotoSans-Regular.ttf","NotoSans-Italic.ttf","NotoSans-OFL.txt","web-font-source-receipt.json","italic-source-receipt.json"])
      await copyStableFile(path.join(path.dirname(glyphDirectory),name),path.join(releaseDirectory,"fonts",name),8*1024*1024);
    const manifest = {
      schemaVersion: 1,
      contract: "topomare.map-assets.v1",
      releaseId,
      basemap: {
        url: `/map-assets/releases/${releaseId}/${archiveName}`,
        sha256: archive.sha256,
        byteSize: archive.bytes,
        sourceVersion,
        bounds,
        minimumZoom,
        maximumZoom,
        attribution,
      },
      glyphs: {
        template: `/map-assets/releases/${releaseId}/fonts/{fontstack}/{range}.pbf`,
        font,
      },
    };
    const manifestFile = await open(path.join(temporary, "catalog.json"),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o444);
    try {
      await manifestFile.writeFile(`${JSON.stringify(manifest)}\n`);
      await manifestFile.sync();
    } finally {
      await manifestFile.close();
    }
    await rename(temporary, outputDirectory);
    return Object.freeze({ manifest, outputDirectory });
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

async function main() {
  const [archivePath, glyphDirectory, outputDirectory, releaseId, sourceVersion,
    west, south, east, north, minimumZoom, maximumZoom, attribution] = process.argv.slice(2);
  invariant(process.argv.length === 14,
    "usage: prepare-shared-map-assets.mjs ARCHIVE GLYPHS OUTPUT RELEASE_ID SOURCE_VERSION WEST SOUTH EAST NORTH MIN_ZOOM MAX_ZOOM ATTRIBUTION");
  const result = await prepareSharedMapAssets({
    archivePath,
    glyphDirectory,
    outputDirectory,
    releaseId,
    sourceVersion,
    bounds: { west: Number(west), south: Number(south), east: Number(east), north: Number(north) },
    minimumZoom: Number(minimumZoom),
    maximumZoom: Number(maximumZoom),
    attribution,
  });
  process.stdout.write(`${JSON.stringify({ outputDirectory: result.outputDirectory,
    releaseId: result.manifest.releaseId, basemap: result.manifest.basemap })}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
