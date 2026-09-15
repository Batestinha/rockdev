import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  MAX_GEOSPATIAL_DEPLOYMENT_MANIFEST_BYTES,
  parseReleaseEnvironment,
  releaseBuildImageKeys,
  validateDigestPinnedImage,
  validateDrawpileUpstreamSource,
  validateProductionRepository,
} from "./release-build-contract.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("detailed terrestrial AOI manifests retain a bounded publication envelope", () => {
  assert.equal(MAX_GEOSPATIAL_DEPLOYMENT_MANIFEST_BYTES, 8 * 1024 * 1024);
});

test("build environments use strict single-line keys", () => {
  assert.deepEqual([...parseReleaseEnvironment("A=one\nB=two\n")], [["A", "one"], ["B", "two"]]);
  assert.deepEqual([...parseReleaseEnvironment("A=one\r\nB=two\r\n")], [["A", "one"], ["B", "two"]]);
  assert.throws(() => parseReleaseEnvironment("A=one\nA=two\n"), /duplicate key/u);
});

test("build image arguments are digest pinned", () => {
  const digest = "12".repeat(32);
  assert.equal(validateDigestPinnedImage("NODE", `node@sha256:${digest}`), "node");
  assert.throws(() => validateDigestPinnedImage("NODE", "node:22"), /not digest-pinned/u);
});

test("the recorded release build-image set includes the geospatial tool boundary", () => {
  assert.deepEqual(releaseBuildImageKeys, [
    "ROCKDEV_NODE_IMAGE",
    "ROCKDEV_NGINX_IMAGE",
    "ROCKDEV_MERGIN_BACKEND_IMAGE",
    "ROCKDEV_MERGIN_FRONTEND_IMAGE",
    "ROCKDEV_DRAWPILE_BUILD_TOOLCHAIN_IMAGE",
    "ROCKDEV_DRAWPILE_WASM_TOOLCHAIN_IMAGE",
    "ROCKDEV_DRAWPILE_RUNTIME_BASE_IMAGE",
    "ROCKDEV_GEOSPATIAL_IMAGE",
  ]);
});

test("production build input rejects Compose builds and source mounts", () => {
  const input = {
    composeText: "services:\n  api:\n    image: example@sha256:digest\n",
    dockerfileText: "FROM ${NODE_IMAGE}\n",
    drawpileContainerfileText: "FROM ${DRAWPILE_IMAGE}\n",
    drawpileToolchainContainerfileText: "FROM ${TOOLCHAIN_IMAGE}\n",
  };
  assert.doesNotThrow(() => validateProductionRepository(input));
  assert.throws(() => validateProductionRepository({ ...input,
    composeText: `${input.composeText}    build: .\n` }), /contains a build/u);
});

test("release construction binds the complete current geospatial inventory", async () => {
  const [dockerfile, compose, releaseBuilder] = await Promise.all([
    readFile(resolve(repositoryRoot, "ops/images/Dockerfile"), "utf8"),
    readFile(resolve(repositoryRoot, "ops/production/compose.yaml"), "utf8"),
    readFile(resolve(repositoryRoot, "scripts/build-production-release.mjs"), "utf8"),
  ]);
  assert.match(dockerfile, /AS map-acquisition-v4\n/u);
  assert.match(dockerfile, /COPY --from=geospatial[^\n]+ \/ \/usr\/share\/nginx\/html\//u);
  assert.doesNotMatch(dockerfile, /AS map-acquisition(?:-v3)?\n/u);
  assert.match(compose, /ROCKDEV_MAP_IMAGERY_FILE_NAME: \$\{ROCKDEV_MAP_IMAGERY_FILE_NAME:/u);
  assert.match(releaseBuilder, /geospatial-runtime\.env/u);
  assert.match(releaseBuilder, /new geospatial releases require deployment schema 4/u);
  assert.match(releaseBuilder, /ROCKDEV_DISCOVERY_ENABLED=false/u);
  assert.match(releaseBuilder, /ROCKDEV_MIGRATION_TARGET=103_map_pack_retention_permissions\.sql/u);
  assert.doesNotMatch(releaseBuilder, /ROCKDEV_MAP_PACK_(?:V2|EXPECTED_IMAGERY|MINIMUM_ZOOM)|ROCKDEV_DETECTOR_(?:GENERATION|TUNING)_ENABLED/u);
  assert.match(releaseBuilder,
    /:\(exclude\)vendor\/drawpile\/upstream\/test\/tmp\/\.gitkeep/u);
});

test("geospatial Node targets retain and resolve workspace runtime packages", async () => {
  const dockerfile = (await readFile(resolve(repositoryRoot, "ops/images/Dockerfile"), "utf8"))
    .replace(/\r\n?/gu, "\n");
  assert.doesNotMatch(dockerfile, /AS detector-tuning-worker\n/u);
  for (const target of ["map-pack-worker", "terrain-detector-worker", "dgt-acquisition-agent"]) {
    const start = dockerfile.indexOf(` AS ${target}\n`);
    assert.notEqual(start, -1, `missing ${target} image target`);
    const remainder = dockerfile.slice(start);
    const nextStage = remainder.indexOf("\nFROM ");
    const stage = nextStage === -1 ? remainder : remainder.slice(0, nextStage);
    assert.match(stage, /COPY --link --from=production-files \/src\/packages packages/u,
      `${target} omits workspace runtime packages`);
    assert.match(stage,
      /RUN node --input-type=module -e 'await import\("@topomare\/rockdev-contracts"\)'/u,
      `${target} omits the workspace import smoke test`);
  }
});

test("the vendored official Drawpile source and Rockdev overlay match their exact inventories",
  async () => {
    const identity = await validateDrawpileUpstreamSource(repositoryRoot);
    assert.equal(identity.upstreamTag, "2.3.0");
    assert.equal(identity.overlay.patchPath, "integration.patch");
  });
