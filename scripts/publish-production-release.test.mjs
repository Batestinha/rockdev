import assert from "node:assert/strict";
import test from "node:test";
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
const LEGACY_ARTIFACTS = [
  ["portugal-vector", "portugal.pmtiles"],
  ["arrabida-ortofotos-2025", "arrabida-ortofotos-2025-v2.pmtiles"],
  ["arrabida-trails", "arrabida-trails-v1.pmtiles"],
  ["arrabida-trail-routing", "arrabida-trail-routing-v1.pbf"],
  ["arrabida-base-dem", "arrabida-base-dem-v1.pmtiles"],
  ["arrabida-lidar-dem", "arrabida-lidar-dem-v2.pmtiles"],
  ["arrabida-lidar-slope", "arrabida-lidar-slope-v2.pmtiles"],
  ["arrabida-lidar-contours", "arrabida-lidar-contours-v2.pmtiles"],
];
const V3_ARTIFACTS = [
  ...LEGACY_ARTIFACTS.slice(0, 2),
  ["arrabida-lneg-cgp50k-38b", "arrabida-lneg-cgp50k-38b-v1.pmtiles"],
  ...LEGACY_ARTIFACTS.slice(2, 6),
  ["arrabida-terrain-render", "arrabida-terrain-render-v1.pmtiles"],
  ...LEGACY_ARTIFACTS.slice(6),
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

function inventory(schemaVersion, entries = LEGACY_ARTIFACTS) {
  return {
    geospatialAcquisition: {
      schemaVersion,
      manifestSha256: HASH,
      manifestSizeBytes: 1024,
      catalogVersion: `catalog-v${schemaVersion}`,
      artifacts: artifactInventory(entries),
      imagery: imagery(),
      ...(schemaVersion === 3 ? {
        geology: {
          sourceId: "arrabida-lneg-cgp50k-38b",
          fileName: "arrabida-lneg-cgp50k-38b-v1.pmtiles",
        },
        terrainRender: {
          sourceId: "arrabida-terrain-render",
          fileName: "arrabida-terrain-render-v1.pmtiles",
        },
      } : {}),
    },
  };
}

test("production publication role contract includes the tuning and DGT workers", () => {
  assert.equal(EXPECTED_ARTIFACTS.length, 22);
  assert.deepEqual(
    EXPECTED_ARTIFACTS.slice(7, 11).map(([role]) => role),
    ["terrain-detector-worker", "detector-tuning-worker", "dgt-acquisition-agent", "operator"],
  );
});

test("publisher accepts the builder's versioned v2 geospatial inventory", () => {
  assert.doesNotThrow(() => validateGeospatialAcquisitionInventory(inventory(2)));
});

test("publisher accepts strict v3 geology and terrain runtime bindings", () => {
  assert.doesNotThrow(() => validateGeospatialAcquisitionInventory(inventory(3, V3_ARTIFACTS)));
  const withoutGeology = inventory(3, V3_ARTIFACTS.filter(([id]) => id !== "arrabida-lneg-cgp50k-38b"));
  delete withoutGeology.geospatialAcquisition.geology;
  assert.doesNotThrow(() => validateGeospatialAcquisitionInventory(withoutGeology));
});

test("publisher rejects missing or mismatched v3 runtime bindings", () => {
  const missing = inventory(3, V3_ARTIFACTS);
  delete missing.geospatialAcquisition.geology;
  assert.throws(
    () => validateGeospatialAcquisitionInventory(missing),
    /geospatial acquisition inventory keys/u,
  );

  const mismatched = inventory(3, V3_ARTIFACTS);
  mismatched.geospatialAcquisition.terrainRender.fileName = "wrong.pmtiles";
  assert.throws(
    () => validateGeospatialAcquisitionInventory(mismatched),
    /terrain render runtime binding/u,
  );
});

test("publisher preserves unversioned legacy inventory compatibility", () => {
  const legacy = inventory(2);
  delete legacy.geospatialAcquisition.schemaVersion;
  assert.doesNotThrow(() => validateGeospatialAcquisitionInventory(legacy));
});
