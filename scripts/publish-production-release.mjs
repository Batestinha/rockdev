#!/usr/bin/env node

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readFile, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  MAX_GEOSPATIAL_DEPLOYMENT_MANIFEST_BYTES,
  validateDigestPinnedImage,
  validateDrawpileUpstreamSource,
  validateToolchainBuildEnvironment,
} from "./release-build-contract.mjs";
import { worktreeSourceIdentity } from "./lib/worktree-source-identity.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const EXPECTED_ARTIFACTS = Object.freeze([
  ["api", "ROCKDEV_API_IMAGE", "ghcr.io/batestinha/rockdev-api"],
  ["recording-provider", "ROCKDEV_RECORDING_PROVIDER_IMAGE", "ghcr.io/batestinha/rockdev-recording-provider"],
  ["rockdev-web", "ROCKDEV_WEB_IMAGE", "ghcr.io/batestinha/rockdev-web"],
  ["map-acquisition", "ROCKDEV_MAP_ACQUISITION_IMAGE", "ghcr.io/batestinha/rockdev-map-acquisition"],
  ["media-gateway", "ROCKDEV_MEDIA_GATEWAY_IMAGE", "ghcr.io/batestinha/rockdev-media-gateway"],
  ["media-retention-worker", "ROCKDEV_MEDIA_RETENTION_IMAGE", "ghcr.io/batestinha/rockdev-media-retention"],
  ["map-pack-worker", "ROCKDEV_MAP_PACK_WORKER_IMAGE", "ghcr.io/batestinha/rockdev-map-pack-worker"],
  ["terrain-detector-worker", "ROCKDEV_TERRAIN_DETECTOR_WORKER_IMAGE", "ghcr.io/batestinha/rockdev-terrain-detector-worker"],
  ["detector-tuning-worker", "ROCKDEV_DETECTOR_TUNING_WORKER_IMAGE", "ghcr.io/batestinha/rockdev-detector-tuning-worker"],
  ["dgt-acquisition-agent", "ROCKDEV_DGT_ACQUISITION_AGENT_IMAGE", "ghcr.io/batestinha/rockdev-dgt-acquisition-agent"],
  ["operator", "ROCKDEV_OPERATOR_IMAGE", "ghcr.io/batestinha/rockdev-operator"],
  ["mergin-server", "ROCKDEV_MERGIN_SERVER_IMAGE", "ghcr.io/batestinha/rockdev-mergin-server"],
  ["mergin-web", "ROCKDEV_MERGIN_WEB_IMAGE", "ghcr.io/batestinha/rockdev-mergin-web"],
  ["mergin-intake-worker", "ROCKDEV_MERGIN_INTAKE_IMAGE", "ghcr.io/batestinha/rockdev-mergin-intake"],
  ["mergin-offline-publisher", "ROCKDEV_MERGIN_OFFLINE_PUBLISHER_IMAGE", "ghcr.io/batestinha/rockdev-mergin-offline-publisher"],
  ["mergin-attachment-worker", "ROCKDEV_MERGIN_ATTACHMENT_IMAGE", "ghcr.io/batestinha/rockdev-mergin-attachment"],
  ["drawpile-command-agent", "ROCKDEV_DRAWPILE_COMMAND_AGENT_IMAGE", "ghcr.io/batestinha/rockdev-drawpile-command-agent"],
  ["drawpile-outbox-worker", "ROCKDEV_DRAWPILE_WORKER_IMAGE", "ghcr.io/batestinha/rockdev-drawpile-worker"],
  ["drawpile-export-worker", "ROCKDEV_DRAWPILE_EXPORT_WORKER_IMAGE", "ghcr.io/batestinha/rockdev-drawpile-export-worker"],
  ["drawpile-native", "ROCKDEV_DRAWPILE_NATIVE_IMAGE", "ghcr.io/batestinha/rockdev-drawpile-native"],
  ["drawpile-server", "ROCKDEV_DRAWPILE_SERVER_IMAGE", "ghcr.io/batestinha/rockdev-drawpile-server"],
  ["drawpile-web", "ROCKDEV_DRAWPILE_WEB_IMAGE", "ghcr.io/batestinha/rockdev-drawpile-web"],
]);
const EXPECTED_TOOLCHAIN_ARTIFACTS = Object.freeze([
  [
    "drawpile-build-toolchain",
    "ROCKDEV_DRAWPILE_BUILD_TOOLCHAIN_IMAGE",
    "ghcr.io/batestinha/rockdev-drawpile-build-toolchain",
  ],
  [
    "drawpile-wasm-toolchain",
    "ROCKDEV_DRAWPILE_WASM_TOOLCHAIN_IMAGE",
    "ghcr.io/batestinha/rockdev-drawpile-wasm-toolchain",
  ],
  [
    "drawpile-runtime",
    "ROCKDEV_DRAWPILE_RUNTIME_BASE_IMAGE",
    "ghcr.io/batestinha/rockdev-drawpile-runtime",
  ],
]);
const EXPECTED_RELEASE_BUILD_IMAGES = Object.freeze([
  ["ROCKDEV_NODE_IMAGE", "node"],
  ["ROCKDEV_NGINX_IMAGE", ["nginx", "nginxinc/nginx-unprivileged"]],
  ["ROCKDEV_MERGIN_BACKEND_IMAGE", "lutraconsulting/merginmaps-backend"],
  ["ROCKDEV_MERGIN_FRONTEND_IMAGE", "lutraconsulting/merginmaps-frontend"],
  ["ROCKDEV_DRAWPILE_BUILD_TOOLCHAIN_IMAGE", "ghcr.io/batestinha/rockdev-drawpile-build-toolchain"],
  ["ROCKDEV_DRAWPILE_WASM_TOOLCHAIN_IMAGE", "ghcr.io/batestinha/rockdev-drawpile-wasm-toolchain"],
  ["ROCKDEV_DRAWPILE_RUNTIME_BASE_IMAGE", "ghcr.io/batestinha/rockdev-drawpile-runtime"],
  ["ROCKDEV_GEOSPATIAL_IMAGE", ["ghcr.io/batestinha/rockdev-geospatial", "ghcr.io/batestinha/rockdev-terrain-detector-worker"]],
]);
function fail(message) {
  throw new Error(`production release publication failed: ${message}`);
}

function run(command, args, { allowFailure = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (!allowFailure && (result.error || result.status !== 0)) {
    fail(`${command} failed${result.stderr ? `: ${result.stderr.trim()}` : ""}`);
  }
  return result;
}

export function parsePublicationArguments(args) {
  if (![4, 6].includes(args.length) || args[0] !== "--inventory" || args[2] !== "--receipts" ||
      (args.length === 6 && args[4] !== "--source-root")) {
    fail("usage: publish-production-release.mjs --inventory /absolute/inventory.json --receipts /absolute/new-directory [--source-root /absolute/reviewed-checkout]");
  }
  if (!isAbsolute(args[1]) || !isAbsolute(args[3]) || (args[5] && !isAbsolute(args[5]))) fail("paths must be absolute");
  return { inventoryPath: resolve(args[1]), receiptRoot: resolve(args[3]), sourceRoot: args[5] ? resolve(args[5]) : ROOT };
}

export function artifactSourceIdentity(inventory, artifact) {
  const source = artifact.source ?? inventory.source;
  requireExactObjectKeys(source, ["commit", "tree"], "artifact source");
  if (!/^[a-f0-9]{40}$/u.test(source.commit ?? "") || !/^[a-f0-9]{40}$/u.test(source.tree ?? "")) {
    fail("artifact source identity is invalid");
  }
  return source;
}

async function stableJson(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size < 2 || before.size > 8 * 1024 * 1024 ||
        (before.mode & 0o077) !== 0) {
      fail("inventory is not one bounded owner-private file");
    }
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino ||
        before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
      fail("inventory changed while it was read");
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function stableArchiveSha256(path, expectedSize) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (
      !before.isFile() || before.size !== expectedSize || before.size < 1 ||
      before.size > 80 * 1024 * 1024 * 1024
    ) {
      fail("OCI archive size differs from its inventory");
    }
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    const after = await handle.stat();
    if (
      before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
      before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs
    ) {
      fail("OCI archive changed while it was read");
    }
    return digest.digest("hex");
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function readStableHashedJson(path, expectedSize, expectedSha256, label) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size !== expectedSize || before.size < 2 ||
        before.size > 65_536) {
      fail(`${label} size differs from its inventory`);
    }
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      fail(`${label} changed while it was read`);
    }
    if (createHash("sha256").update(bytes).digest("hex") !== expectedSha256) {
      fail(`${label} digest differs from its inventory`);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function validateReleaseRuntimeIntegrity(inventory, inventoryPath) {
  const integrity = inventory.runtimeIntegrity;
  const expectedFiles = [
    ["native-verifier-cli", "native-verifier-cli.js"],
    ["dprectool", "dprectool"],
    ["drawpile-cmd", "drawpile-cmd"],
  ];
  if (integrity?.schemaVersion !== "rockdev.drawpile-export-runtime-integrity.v1" ||
      integrity.manifestPath !==
        "drawpile-export-runtime-integrity/runtime-integrity-v1.json" ||
      integrity.protocolPath !==
        "drawpile-export-runtime-integrity/export-protocol-v1.json" ||
      !Number.isSafeInteger(integrity.manifestSizeBytes) ||
      !Number.isSafeInteger(integrity.protocolSizeBytes) ||
      !/^[a-f0-9]{64}$/u.test(integrity.manifestSha256 ?? "") ||
      !/^[a-f0-9]{64}$/u.test(integrity.protocolSha256 ?? "") ||
      !Array.isArray(integrity.files) || integrity.files.length !== expectedFiles.length) {
    fail("release runtime integrity inventory is invalid");
  }
  const inventoryRoot = dirname(inventoryPath);
  const manifest = await readStableHashedJson(
    resolve(inventoryRoot, integrity.manifestPath),
    integrity.manifestSizeBytes,
    integrity.manifestSha256,
    "Drawpile runtime integrity manifest",
  );
  const protocol = await readStableHashedJson(
    resolve(inventoryRoot, integrity.protocolPath),
    integrity.protocolSizeBytes,
    integrity.protocolSha256,
    "Drawpile export protocol identity",
  );
  if (manifest?.schemaVersion !== integrity.schemaVersion ||
      manifest.protocolSha256 !== integrity.protocolSha256 ||
      protocol?.schemaVersion !== "rockdev.drawpile-export-protocol.v1" ||
      protocol.operation !== "verify-export" || protocol.drawpileProtocolVersion !== "25.1" ||
      protocol.nativePayloadBinding !== "TOPOMARE_DRAWPILE_EXPORT_NATIVE_PAYLOAD_V1" ||
      !Array.isArray(manifest.files) || manifest.files.length !== expectedFiles.length) {
    fail("Drawpile runtime or protocol identity is invalid");
  }
  for (let index = 0; index < expectedFiles.length; index += 1) {
    const [name, fileName] = expectedFiles[index];
    const file = integrity.files[index];
    if (file?.name !== name || file.fileName !== fileName ||
        !Number.isSafeInteger(file.byteSize) || file.byteSize < 1 ||
        !/^[a-f0-9]{64}$/u.test(file.sha256 ?? "") ||
        manifest.files[index]?.name !== name || manifest.files[index]?.sha256 !== file.sha256) {
      fail(`Drawpile runtime integrity entry ${name} is invalid`);
    }
    const actual = await stableArchiveSha256(
      resolve(inventoryRoot, "drawpile-export-runtime-integrity", fileName),
      file.byteSize,
    );
    if (actual !== file.sha256) fail(`Drawpile runtime file ${name} differs from its inventory`);
  }
}

export function validateGeospatialAcquisitionInventory(inventory) {
  const geospatial = inventory.geospatialAcquisition;
  const legacyExpected = [
    ["portugal-vector", "portugal.pmtiles"],
    ["arrabida-ortofotos-2025", undefined],
    ["arrabida-trails", "arrabida-trails-v1.pmtiles"],
    ["arrabida-trail-routing", "arrabida-trail-routing-v1.pbf"],
    ["arrabida-base-dem", "arrabida-base-dem-v1.pmtiles"],
    ["arrabida-lidar-dem", "arrabida-lidar-dem-v2.pmtiles"],
    ["arrabida-lidar-slope", "arrabida-lidar-slope-v2.pmtiles"],
    ["arrabida-lidar-contours", "arrabida-lidar-contours-v2.pmtiles"],
  ];
  const v3Expected = [
    ["portugal-vector", "portugal.pmtiles"],
    ["arrabida-ortofotos-2025", "arrabida-ortofotos-2025-v2.pmtiles"],
    ["arrabida-lneg-cgp50k-38b", "arrabida-lneg-cgp50k-38b-v1.pmtiles"],
    ["arrabida-trails", "arrabida-trails-v1.pmtiles"],
    ["arrabida-trail-routing", "arrabida-trail-routing-v1.pbf"],
    ["arrabida-base-dem", "arrabida-base-dem-v1.pmtiles"],
    ["arrabida-lidar-dem", "arrabida-lidar-dem-v2.pmtiles"],
    ["arrabida-terrain-render", "arrabida-terrain-render-v1.pmtiles"],
    ["arrabida-lidar-slope", "arrabida-lidar-slope-v2.pmtiles"],
    ["arrabida-lidar-contours", "arrabida-lidar-contours-v2.pmtiles"],
  ];
  const isVersioned = geospatial?.schemaVersion !== undefined;
  const isV3 = geospatial?.schemaVersion === 3;
  const isV4 = geospatial?.schemaVersion === 4;
  const hasGeology = geospatial?.geology !== undefined || geospatial?.artifacts?.some(
    artifact => artifact?.sourceId === "arrabida-lneg-cgp50k-38b");
  const expected = isV4 && Array.isArray(geospatial.artifacts) ? geospatial.artifacts.map(a=>[a.sourceId,a.fileName]) :
    isV3 ? v3Expected.filter(([id]) => hasGeology || id !== "arrabida-lneg-cgp50k-38b") : legacyExpected;
  const baseKeys = ["manifestSha256", "manifestSizeBytes", "catalogVersion", "artifacts"];
  requireExactObjectKeys(
    geospatial,
    isVersioned
      ? [...baseKeys, "schemaVersion", "imagery", ...((isV3||isV4) ? [...(hasGeology ? ["geology"] : []), "terrainRender"] : []),...(isV4?["inventorySha256"]:[])]
      : geospatial?.imagery === undefined ? baseKeys : [...baseKeys, "imagery"],
    "geospatial acquisition inventory",
  );
  if ((isVersioned && ![1, 2, 3, 4].includes(geospatial.schemaVersion)) ||
      !/^[a-f0-9]{64}$/u.test(geospatial.manifestSha256 ?? "") ||
      !Number.isSafeInteger(geospatial.manifestSizeBytes) ||
      geospatial.manifestSizeBytes < 2 ||
      geospatial.manifestSizeBytes > MAX_GEOSPATIAL_DEPLOYMENT_MANIFEST_BYTES ||
      typeof geospatial.catalogVersion !== "string" || geospatial.catalogVersion.length < 1 ||
      !Array.isArray(geospatial.artifacts) || geospatial.artifacts.length !== expected.length) {
    fail("geospatial acquisition inventory is invalid");
  }
  if(isV4) {
    if(expected.length<1||expected.length>8192||new Set(geospatial.artifacts.map(a=>a.sourceId)).size!==expected.length||
      new Set(geospatial.artifacts.map(a=>a.fileName)).size!==expected.length)fail("national artifact inventory is not bounded and unique");
    const sorted=[...geospatial.artifacts].sort((a,b)=>a.fileName<b.fileName?-1:a.fileName>b.fileName?1:0);
    if(createHash("sha256").update(sorted.map(a=>`${a.sha256}  ./${a.fileName}\n`).join("")).digest("hex")!==geospatial.inventorySha256)fail("national artifact inventory digest differs");
  }
  for (let index = 0; index < expected.length; index += 1) {
    const artifact = geospatial.artifacts[index];
    const [sourceId, expectedFileName] = expected[index];
    requireExactObjectKeys(
      artifact,
      ["sourceId", "fileName", "sha256", "byteSize"],
      `geospatial acquisition artifact ${sourceId}`,
    );
    if (artifact.sourceId !== sourceId ||
        (expectedFileName !== undefined && artifact.fileName !== expectedFileName) ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.(?:pmtiles|pbf)$/u.test(artifact.fileName ?? "") ||
        !/^[a-f0-9]{64}$/u.test(artifact.sha256 ?? "") ||
        !Number.isSafeInteger(artifact.byteSize) || artifact.byteSize < 1 ||
        artifact.byteSize > 64 * 1024 * 1024 * 1024) {
      fail(`geospatial acquisition artifact ${sourceId} is invalid`);
    }
  }
  if (geospatial.imagery !== undefined) {
    requireExactObjectKeys(
      geospatial.imagery,
      ["sourceId", "sourceVersion", "minimumZoom", "fileName"],
      "geospatial imagery runtime",
    );
    const artifact = geospatial.artifacts.find((candidate) =>
      candidate.sourceId === geospatial.imagery.sourceId);
    const legacy = geospatial.imagery.sourceVersion === "dgt-ortofotos-2025-webp95-v1" &&
      geospatial.imagery.minimumZoom === 14 &&
      geospatial.imagery.fileName === "arrabida-ortofotos-2025-v1.pmtiles";
    const overview =
      geospatial.imagery.sourceVersion === "dgt-ortofotos-2025-webp95-z8-19-v2" &&
      geospatial.imagery.minimumZoom === 8 &&
      geospatial.imagery.fileName === "arrabida-ortofotos-2025-v2.pmtiles";
    if (geospatial.imagery.sourceId !== "arrabida-ortofotos-2025" ||
        (geospatial.schemaVersion === 1 ? !legacy
          : [2, 3, 4].includes(geospatial.schemaVersion) ? !overview
            : !legacy && !overview) ||
        geospatial.imagery.fileName !== artifact?.fileName) {
      fail("geospatial imagery runtime binding is invalid");
    }
  }
  if (isV3||isV4) {
    for (const [key, sourceId, fileName, label] of [
      ["geology", "arrabida-lneg-cgp50k-38b", "arrabida-lneg-cgp50k-38b-v1.pmtiles", "geology"],
      ["terrainRender", "arrabida-terrain-render", "arrabida-terrain-render-v1.pmtiles", "terrain render"],
    ]) {
      if (key === "geology" && !hasGeology) continue;
      const binding = geospatial[key];
      requireExactObjectKeys(binding, ["sourceId", "fileName"], `geospatial ${label} runtime`);
      const artifact = geospatial.artifacts.find((candidate) => candidate.sourceId === sourceId);
      if (binding.sourceId !== sourceId || binding.fileName !== fileName ||
          artifact?.fileName !== fileName) {
        fail(`geospatial ${label} runtime binding is invalid`);
      }
    }
  }
}

function requireExactObjectKeys(value, expectedKeys, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      JSON.stringify(Object.keys(value).sort()) !== JSON.stringify([...expectedKeys].sort())) {
    fail(`${label} keys are missing, extra, or invalid`);
  }
}

export function validateReleaseBuildImages(buildImages) {
  requireExactObjectKeys(buildImages, EXPECTED_RELEASE_BUILD_IMAGES.map(([key]) => key), "release build image");
  for (const [key, allowed] of EXPECTED_RELEASE_BUILD_IMAGES) {
    const repository = validateDigestPinnedImage(key, buildImages[key]);
    if (![allowed].flat().includes(repository)) fail(`${key} differs from its approved build repositories`);
  }
}

async function validateInventoryProvenance(inventory, sourceRoot) {
  const officialSource = await validateDrawpileUpstreamSource(sourceRoot);
  const expectedDrawpileKeys = inventory.schemaVersion === "rockdev.oci-release-inventory.v1"
    ? ["upstreamTag", "upstreamTagObject", "upstreamCommit", "upstreamTree", "integrationOverlaySha256"]
    : ["upstreamTag", "upstreamTagObject", "upstreamCommit", "upstreamTree"];
  requireExactObjectKeys(inventory.drawpileSource, expectedDrawpileKeys, "Drawpile source identity");
  for (const key of ["upstreamTag", "upstreamTagObject", "upstreamCommit", "upstreamTree"]) {
    if (inventory.drawpileSource[key] !== officialSource[key]) {
      fail(`Drawpile source identity ${key} differs from the reviewed tree`);
    }
  }
  if (inventory.schemaVersion === "rockdev.oci-release-inventory.v1") {
    if (inventory.drawpileSource.integrationOverlaySha256 !== officialSource.overlay.patchSha256) {
      fail("Drawpile integration overlay differs from the reviewed tree");
    }
    validateReleaseBuildImages(inventory.buildImages);
    return;
  }
  const baseEnvironment = new Map([
    ...Object.entries(inventory.baseImages ?? {}),
    ["ROCKDEV_SOURCE_COMMIT", inventory.source.commit],
    ["ROCKDEV_SOURCE_TREE", inventory.source.tree],
  ]);
  validateToolchainBuildEnvironment(baseEnvironment);
}

async function stableMetadataSha256(path, expectedSize) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size !== expectedSize || before.size < 2 ||
        before.size > 64 * 1024 * 1024) {
      fail("BuildKit metadata size differs from its inventory");
    }
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      fail("BuildKit metadata changed while it was read");
    }
    const metadata = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!/^sha256:[a-f0-9]{64}$/u.test(metadata?.["containerimage.digest"] ?? "")) {
      fail("BuildKit metadata has no immutable output digest");
    }
    return {
      sha256: createHash("sha256").update(bytes).digest("hex"),
      imageDigest: metadata["containerimage.digest"],
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function main() {
  const { inventoryPath, receiptRoot, sourceRoot } = parsePublicationArguments(process.argv.slice(2));
  const inventory = await stableJson(inventoryPath);
  const expectedArtifacts = inventory?.schemaVersion === "rockdev.oci-release-inventory.v1"
    ? EXPECTED_ARTIFACTS
    : inventory?.schemaVersion === "rockdev.drawpile-toolchain-inventory.v1"
      ? EXPECTED_TOOLCHAIN_ARTIFACTS
      : undefined;
  if (expectedArtifacts) {
    requireExactObjectKeys(
      inventory,
      inventory.schemaVersion === "rockdev.oci-release-inventory.v1"
        ? ["schemaVersion", "createdAt", "source", "drawpileSource", "toolchainInventorySha256", "runtimeIntegrity", "geospatialAcquisition", "buildImages", "artifacts"]
        : ["schemaVersion", "createdAt", "source", "drawpileSource", "baseImages", "artifacts"],
      "inventory",
    );
    requireExactObjectKeys(inventory.source, ["commit", "tree"], "inventory source");
  }
  if (!expectedArtifacts ||
      !Array.isArray(inventory.artifacts) ||
      !/^[a-f0-9]{40}$/u.test(inventory.source?.commit ?? "") ||
      !/^[a-f0-9]{40}$/u.test(inventory.source?.tree ?? "") ||
      typeof inventory.createdAt !== "string" ||
      !Number.isFinite(Date.parse(inventory.createdAt)) ||
      new Date(inventory.createdAt).toISOString() !== inventory.createdAt) {
    fail("inventory contract is invalid");
  }
  if (inventory.schemaVersion === "rockdev.oci-release-inventory.v1" &&
      !/^[a-f0-9]{64}$/u.test(inventory.toolchainInventorySha256 ?? "")) {
    fail("release inventory is not bound to its Drawpile toolchain inventory");
  }
  if (inventory.schemaVersion === "rockdev.oci-release-inventory.v1") {
    await validateReleaseRuntimeIntegrity(inventory, inventoryPath);
    validateGeospatialAcquisitionInventory(inventory);
  }
  await validateInventoryProvenance(inventory, sourceRoot);
  const actualRoles = inventory.artifacts.map((artifact) => artifact?.role);
  const expectedRoles = expectedArtifacts.map(([role]) => role);
  if (JSON.stringify(actualRoles) !== JSON.stringify(expectedRoles)) {
    fail("inventory artifact roles are missing, extra, duplicated, or out of order");
  }
  const sourceIdentity = await worktreeSourceIdentity(sourceRoot);
  if (sourceIdentity.commit !== inventory.source.commit ||
      sourceIdentity.tree !== inventory.source.tree) {
    fail("inventory is not bound to the reviewed source snapshot");
  }
  run("skopeo", ["--version"]);
  await mkdir(receiptRoot, { mode: 0o700 });
  const receipts = [];
  for (let index = 0; index < inventory.artifacts.length; index += 1) {
    const artifact = inventory.artifacts[index];
    const [expectedRole, expectedRuntimeKey, expectedRepository] = expectedArtifacts[index];
    const artifactSource = artifactSourceIdentity(inventory, artifact);
    const sourceTree = run("git", ["-C", sourceRoot, "rev-parse", `${artifactSource.commit}^{tree}`]).stdout.trim();
    if (sourceTree !== artifactSource.tree) fail("artifact source tree differs from the retained Git snapshot");
    // Shared Drawpile provenance remains exact when one packaging image is repaired.
    if (artifact.source) run("git", ["-C", sourceRoot, "diff", "--quiet",
      inventory.source.commit, artifactSource.commit, "--", "vendor/drawpile/upstream", "vendor/drawpile/rockdev-overlay"]);
    if (
      artifact?.role !== expectedRole ||
      artifact.runtimeImageKey !== expectedRuntimeKey ||
      !artifact.reference?.startsWith(`${expectedRepository}@sha256:`) ||
      artifact.imageDigest !== artifact.reference.slice(artifact.reference.indexOf("@") + 1) ||
      !/^sha256:[a-f0-9]{64}$/u.test(artifact.imageDigest ?? "") ||
      artifact.archive !== `${expectedRole}.oci.tar` ||
      artifact.metadata !== `${expectedRole}.metadata.json` ||
      !Number.isSafeInteger(artifact.archiveSizeBytes) || artifact.archiveSizeBytes < 1 ||
      !/^[a-f0-9]{64}$/u.test(artifact.archiveSha256 ?? "") ||
      !Number.isSafeInteger(artifact.metadataSizeBytes) || artifact.metadataSizeBytes < 2 ||
      !/^[a-f0-9]{64}$/u.test(artifact.metadataSha256 ?? "")
    ) {
      fail("inventory contains an invalid publication artifact");
    }
    const repository = artifact.reference.slice(0, artifact.reference.indexOf("@"));
    const immutableTag = `rockdev-${artifactSource.commit}-${artifactSource.tree}`;
    const taggedReference = `${repository}:${immutableTag}`;
    const preflight = run("skopeo", ["inspect", `docker://${taggedReference}`], {
      allowFailure: true,
    });
    if (preflight.status === 0) fail(`${taggedReference} already exists; refusing overwrite`);
    if (!/manifest unknown|not found|name unknown/iu.test(preflight.stderr ?? "")) {
      fail(`could not prove ${taggedReference} is absent`);
    }
    const archivePath = resolve(dirname(inventoryPath), artifact.archive);
    const archiveSha256 = await stableArchiveSha256(archivePath, artifact.archiveSizeBytes);
    if (archiveSha256 !== artifact.archiveSha256) {
      fail(`${artifact.role} OCI archive digest differs from its inventory`);
    }
    const metadataPath = resolve(dirname(inventoryPath), artifact.metadata);
    const metadata = await stableMetadataSha256(metadataPath, artifact.metadataSizeBytes);
    if (metadata.sha256 !== artifact.metadataSha256 ||
        metadata.imageDigest !== artifact.imageDigest) {
      fail(`${artifact.role} BuildKit metadata differs from its inventory`);
    }
    run("skopeo", [
      "copy", "--all", "--preserve-digests",
      `oci-archive:${archivePath}`, `docker://${taggedReference}`,
    ]);
    const published = run("skopeo", [
      "inspect", "--format", "{{.Digest}}", `docker://${taggedReference}`,
    ]).stdout.trim();
    if (published !== artifact.imageDigest) {
      fail(`${artifact.role} registry digest differs after publication`);
    }
    const receipt = {
      schemaVersion: "rockdev.oci-publication-receipt.v1",
      publishedAt: new Date().toISOString(),
      role: artifact.role,
      runtimeImageKey: artifact.runtimeImageKey,
      sourceCommit: artifactSource.commit,
      sourceTree: artifactSource.tree,
      immutableTag: taggedReference,
      immutableReference: artifact.reference,
      imageDigest: published,
      archiveSha256: artifact.archiveSha256,
      metadataSha256: artifact.metadataSha256,
      ...(inventory.toolchainInventorySha256
        ? { toolchainInventorySha256: inventory.toolchainInventorySha256 }
        : {}),
    };
    const receiptName = `${artifact.role}.publication.json`;
    await writeFile(join(receiptRoot, receiptName), `${JSON.stringify(receipt, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    receipts.push(receiptName);
  }
  const finalSourceIdentity = await worktreeSourceIdentity(sourceRoot);
  if (finalSourceIdentity.commit !== inventory.source.commit || finalSourceIdentity.tree !== inventory.source.tree) {
    fail("reviewed source changed during publication");
  }
  await writeFile(join(receiptRoot, "publication-index.json"), `${JSON.stringify({
    schemaVersion: "rockdev.oci-publication-index.v1",
    inventorySchemaVersion: inventory.schemaVersion,
    source: inventory.source,
    receipts,
  }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  process.stdout.write(`${receiptRoot}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "release publication failed"}\n`);
    process.exitCode = 1;
  });
}
