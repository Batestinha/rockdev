import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { geospatialRuntimeBindings } from "./build-production-release.mjs";
import {
  EXPECTED_ARTIFACTS,
  parsePublicationArguments,
  validateReleaseBuildImages,
  validateGeospatialAcquisitionInventory,
  artifactSourceIdentity,
} from "./publish-production-release.mjs";

const HASH = "a".repeat(64);

test("a repaired image keeps its own source instead of relabeling retained artifacts", () => {
  const original = { commit: "a".repeat(40), tree: "b".repeat(40) };
  const repaired = { commit: "c".repeat(40), tree: "d".repeat(40) };
  assert.deepEqual(artifactSourceIdentity({ source: original }, {}), original);
  assert.deepEqual(artifactSourceIdentity({ source: original }, { source: repaired }), repaired);
  assert.throws(() => artifactSourceIdentity({ source: original }, { source: { ...repaired, tree: "wrong" } }));
  assert.throws(() => artifactSourceIdentity({ source: original }, { source: { ...repaired, unchecked: true } }));
});

test("publication accepts the retained pinned runtime toolchain and rejects unrelated repositories", () => {
  const repositories = {
    ROCKDEV_NODE_IMAGE: "node", ROCKDEV_NGINX_IMAGE: "nginxinc/nginx-unprivileged",
    ROCKDEV_MERGIN_BACKEND_IMAGE: "lutraconsulting/merginmaps-backend",
    ROCKDEV_MERGIN_FRONTEND_IMAGE: "lutraconsulting/merginmaps-frontend",
    ROCKDEV_DRAWPILE_BUILD_TOOLCHAIN_IMAGE: "ghcr.io/batestinha/rockdev-drawpile-build-toolchain",
    ROCKDEV_DRAWPILE_WASM_TOOLCHAIN_IMAGE: "ghcr.io/batestinha/rockdev-drawpile-wasm-toolchain",
    ROCKDEV_DRAWPILE_RUNTIME_BASE_IMAGE: "ghcr.io/batestinha/rockdev-drawpile-runtime",
    ROCKDEV_GEOSPATIAL_IMAGE: "ghcr.io/batestinha/rockdev-terrain-detector-worker",
  };
  const images = Object.fromEntries(Object.entries(repositories).map(([key, value]) => [key, `${value}@sha256:${HASH}`]));
  validateReleaseBuildImages(images);
  assert.throws(() => validateReleaseBuildImages({ ...images, ROCKDEV_NGINX_IMAGE: `unreviewed/nginx@sha256:${HASH}` }), /approved build repositories/u);
  assert.throws(() => validateReleaseBuildImages({ ...images, ROCKDEV_GEOSPATIAL_IMAGE: "ghcr.io/batestinha/rockdev-terrain-detector-worker:latest" }), /digest/u);
});

test("publication can explicitly bind a retained absolute source checkout", () => {
  const base = process.platform === "win32" ? "C:/reviewed" : "/reviewed";
  const args = ["--inventory", `${base}/inventory.json`, "--receipts", `${base}/receipts`, "--source-root", base];
  assert.ok(parsePublicationArguments(args).sourceRoot.endsWith("reviewed"));
  assert.throws(() => parsePublicationArguments([...args.slice(0, 5), "relative"]), /absolute/u);
  assert.throws(() => parsePublicationArguments([...args, "--unchecked", "true"]), /usage/u);
});
const ARTIFACTS = [
  ["portugal-vector", "portugal.pmtiles"],
  ["arrabida-ortofotos-2025", "arrabida-ortofotos-2025-v2.pmtiles"],
  ["arrabida-lneg-cgp50k-38b", "arrabida-lneg-cgp50k-38b-v1.pmtiles"],
  ["arrabida-trails", "arrabida-trails-v1.pmtiles"],
  ["arrabida-trail-routing", "arrabida-trail-routing-v1.pbf"],
  ["arrabida-base-dem", "arrabida-base-dem-v1.pmtiles"],
  ["arrabida-lidar-dem", "arrabida-lidar-dem-v2.pmtiles"],
  ["arrabida-terrain-render", "arrabida-terrain-render-v2.pmtiles"],
  ["arrabida-lidar-slope", "arrabida-lidar-slope-v2.pmtiles"],
  ["arrabida-lidar-contours", "arrabida-lidar-contours-v2.pmtiles"],
  ["portugal-geographic-annotations", "portugal-geographic-annotations-v1.pmtiles"],
];

function artifactInventory(entries) {
  return entries.map(([sourceId, fileName], index) => ({
    sourceId,
    fileName,
    sha256: String((index % 9) + 1).repeat(64),
    byteSize: index + 1,
  }));
}

function imagery() {
  return {
    sourceId: "arrabida-ortofotos-2025",
    sourceVersion: "dgt-ortofotos-2025-webp95-z8-19-v2",
    minimumZoom: 8,
    fileName: "arrabida-ortofotos-2025-v2.pmtiles",
  };
}

function inventory(entries = ARTIFACTS) {
  const artifacts = artifactInventory(entries);
  const sorted = [...artifacts].sort((a, b) => a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0);
  return {
    geospatialAcquisition: {
      schemaVersion: 4,
      manifestSha256: HASH,
      manifestSizeBytes: 1024,
      catalogVersion: "catalog-v4",
      artifacts,
      inventorySha256: createHash("sha256").update(sorted.map(artifact => `${artifact.sha256}  ./${artifact.fileName}\n`).join("")).digest("hex"),
      imagery: imagery(),
      ...(entries.some(([sourceId]) => sourceId === "arrabida-lneg-cgp50k-38b") ? {
        geology: {
          sourceId: "arrabida-lneg-cgp50k-38b",
          fileName: "arrabida-lneg-cgp50k-38b-v1.pmtiles",
        },
      } : {}),
      terrainRender: {
        sourceId: "arrabida-terrain-render",
        fileName: entries.find(([sourceId]) => sourceId === "arrabida-terrain-render")?.[1],
      },
    },
  };
}

test("production publication has one discovery worker and the DGT acquisition worker", () => {
  assert.equal(EXPECTED_ARTIFACTS.length, 21);
  assert.deepEqual(
    EXPECTED_ARTIFACTS.slice(7, 10).map(([role]) => role),
    ["terrain-detector-worker", "dgt-acquisition-agent", "operator"],
  );
  assert.ok(EXPECTED_ARTIFACTS.every(([role]) => role !== "detector-tuning-worker"));
});

test("publisher accepts current national artifacts and optional geology bindings", () => {
  assert.doesNotThrow(() => validateGeospatialAcquisitionInventory(inventory()));
  const withoutGeology = inventory(ARTIFACTS.filter(([id]) => id !== "arrabida-lneg-cgp50k-38b"));
  assert.doesNotThrow(() => validateGeospatialAcquisitionInventory(withoutGeology));
});

test("builder derives current runtime filenames from exact manifest artifact bindings", async () => {
  const manifest = JSON.parse(await readFile(new URL("./tests/discovery-geospatial-fixture.json", import.meta.url), "utf8"));
  const bindings = geospatialRuntimeBindings(manifest);
  assert.equal(bindings.terrainRender.fileName, "arrabida-terrain-render-v2.pmtiles");
  const terrain = manifest.artifacts.find(artifact => artifact.sourceId === "arrabida-terrain-render");
  terrain.fileName = "arrabida-terrain-render-future.pmtiles";
  assert.throws(() => geospatialRuntimeBindings(manifest), /runtime binding differs/u);
  manifest.catalog.sources.find(source => source.sourceId === terrain.sourceId).archiveUrl =
    `${manifest.publicMapOrigin}/maps/${terrain.fileName}`;
  const updated = geospatialRuntimeBindings(manifest);
  assert.equal(updated.terrainRender.fileName, terrain.fileName);
  const generated = inventory(ARTIFACTS.map(([id, fileName]) => [id, id === terrain.sourceId ? terrain.fileName : fileName]));
  generated.geospatialAcquisition.terrainRender = updated.terrainRender;
  assert.doesNotThrow(() => validateGeospatialAcquisitionInventory(generated));
});

test("publisher rejects missing or mismatched current runtime bindings", () => {
  const missing = inventory();
  delete missing.geospatialAcquisition.geology;
  assert.throws(
    () => validateGeospatialAcquisitionInventory(missing),
    /geospatial acquisition inventory keys/u,
  );

  const mismatched = inventory();
  mismatched.geospatialAcquisition.terrainRender.fileName = "wrong.pmtiles";
  assert.throws(
    () => validateGeospatialAcquisitionInventory(mismatched),
    /terrain render runtime binding/u,
  );
});

test("new publications reject retired geospatial inventories", () => {
  for (const schemaVersion of [undefined, 1, 2, 3]) {
    const retired = inventory();
    if (schemaVersion === undefined) delete retired.geospatialAcquisition.schemaVersion;
    else retired.geospatialAcquisition.schemaVersion = schemaVersion;
    assert.throws(() => validateGeospatialAcquisitionInventory(retired), /require inventory schema 4/u);
  }
});

test("national publication binds every artifact and rejects ambiguous source identities", () => {
  const changed = inventory();
  changed.geospatialAcquisition.artifacts[0].sha256 = "f".repeat(64);
  assert.throws(() => validateGeospatialAcquisitionInventory(changed), /inventory digest differs/u);
  assert.throws(() => validateGeospatialAcquisitionInventory(inventory([...ARTIFACTS, ARTIFACTS[0]])), /bounded and unique/u);
  const invalid = inventory();
  invalid.geospatialAcquisition.artifacts[0].sourceId = 17;
  assert.throws(() => validateGeospatialAcquisitionInventory(invalid), /artifact 17 is invalid/u);
});
