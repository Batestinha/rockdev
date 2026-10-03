import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { prepareSharedMapAssets } from "./prepare-shared-map-assets.mjs";

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "rockdev-shared-map-assets-"));
  const archivePath = path.join(root, "portugal.pmtiles");
  const glyphDirectory = path.join(root, "glyphs");
  const outputDirectory = path.join(root, "output");
  const archive = Buffer.alloc(127, 0);
  archive.write("PMTiles", 0, "ascii");
  archive[7] = 3;
  await writeFile(archivePath, archive);
  await mkdir(glyphDirectory);
  for (let index = 0; index < 256; index += 1) {
    await writeFile(path.join(glyphDirectory, `${index * 256}-${index * 256 + 255}.pbf`),
      Buffer.from([index, 1]));
  }
  return { root, archivePath, glyphDirectory, outputDirectory, archive };
}

function input(value) {
  return {
    archivePath: value.archivePath,
    glyphDirectory: value.glyphDirectory,
    outputDirectory: value.outputDirectory,
    releaseId: "portugal-2026-08-26",
    sourceVersion: "protomaps:2026-08-26",
    bounds: { west: -9.6, south: 36.9, east: -6.1, north: 42.2 },
    minimumZoom: 0,
    maximumZoom: 15,
    attribution: "© OpenStreetMap contributors",
  };
}

test("stages the verified Rockdev basemap and glyphs for Platform delivery", async () => {
  const value = await fixture();
  try {
    const result = await prepareSharedMapAssets(input(value));
    assert.equal(result.manifest.basemap.sha256,
      createHash("sha256").update(value.archive).digest("hex"));
    assert.equal(result.manifest.basemap.byteSize, value.archive.byteLength);
    assert.deepEqual(JSON.parse(await readFile(path.join(value.outputDirectory, "catalog.json"),
      "utf8")), result.manifest);
    assert.equal((await readFile(path.join(value.outputDirectory, "releases",
      result.manifest.releaseId, "portugal.pmtiles"))).equals(value.archive), true);
  } finally {
    await rm(value.root, { recursive: true, force: true });
  }
});

test("rejects an incomplete glyph set without publishing a partial output", async () => {
  const value = await fixture();
  try {
    await unlink(path.join(value.glyphDirectory, "0-255.pbf"));
    await assert.rejects(() => prepareSharedMapAssets(input(value)), /complete BMP range set/u);
    await assert.rejects(() => readFile(path.join(value.outputDirectory, "catalog.json")),
      { code: "ENOENT" });
  } finally {
    await rm(value.root, { recursive: true, force: true });
  }
});

test("rejects executable attribution without publishing a partial output", async () => {
  const value = await fixture();
  try {
    await assert.rejects(() => prepareSharedMapAssets({ ...input(value),
      attribution: "<img src=x onerror=alert(1)>" }), /plain text/u);
    await assert.rejects(() => readFile(path.join(value.outputDirectory, "catalog.json")),
      { code: "ENOENT" });
  } finally {
    await rm(value.root, { recursive: true, force: true });
  }
});
