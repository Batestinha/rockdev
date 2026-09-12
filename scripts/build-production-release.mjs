#!/usr/bin/env node

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  parseReleaseEnvironment,
  releaseBuildImageKeys,
  validateBuildEnvironment,
  validateDrawpileUpstreamSource,
  validateProductionRepository,
  validateToolchainBuildEnvironment,
} from "./release-build-contract.mjs";
import {
  sameSourceIdentity,
  worktreeSourceIdentity,
} from "./lib/worktree-source-identity.mjs";
import { isValidImageryOverviewTransition } from
  "./lib/imagery-overview-receipt-validation.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROCKDEV_TARGETS = Object.freeze([
  ["api", "ROCKDEV_API_IMAGE", "api", "ghcr.io/batestinha/rockdev-api"],
  ["recording-provider", "ROCKDEV_RECORDING_PROVIDER_IMAGE", "recording-provider", "ghcr.io/batestinha/rockdev-recording-provider"],
  ["rockdev-web", "ROCKDEV_WEB_IMAGE", "web", "ghcr.io/batestinha/rockdev-web"],
  ["map-acquisition", "ROCKDEV_MAP_ACQUISITION_IMAGE", "map-acquisition", "ghcr.io/batestinha/rockdev-map-acquisition", true],
  ["media-gateway", "ROCKDEV_MEDIA_GATEWAY_IMAGE", "media-gateway", "ghcr.io/batestinha/rockdev-media-gateway"],
  ["media-retention-worker", "ROCKDEV_MEDIA_RETENTION_IMAGE", "media-retention-worker", "ghcr.io/batestinha/rockdev-media-retention"],
  ["map-pack-worker", "ROCKDEV_MAP_PACK_WORKER_IMAGE", "map-pack-worker", "ghcr.io/batestinha/rockdev-map-pack-worker"],
  ["terrain-detector-worker", "ROCKDEV_TERRAIN_DETECTOR_WORKER_IMAGE", "terrain-detector-worker", "ghcr.io/batestinha/rockdev-terrain-detector-worker"],
  ["detector-tuning-worker", "ROCKDEV_DETECTOR_TUNING_WORKER_IMAGE", "detector-tuning-worker", "ghcr.io/batestinha/rockdev-detector-tuning-worker"],
  ["dgt-acquisition-agent", "ROCKDEV_DGT_ACQUISITION_AGENT_IMAGE", "dgt-acquisition-agent", "ghcr.io/batestinha/rockdev-dgt-acquisition-agent"],
  ["operator", "ROCKDEV_OPERATOR_IMAGE", "operator", "ghcr.io/batestinha/rockdev-operator"],
  ["mergin-server", "ROCKDEV_MERGIN_SERVER_IMAGE", "mergin-server", "ghcr.io/batestinha/rockdev-mergin-server"],
  ["mergin-web", "ROCKDEV_MERGIN_WEB_IMAGE", "mergin-web", "ghcr.io/batestinha/rockdev-mergin-web"],
  ["mergin-intake-worker", "ROCKDEV_MERGIN_INTAKE_IMAGE", "mergin-intake-worker", "ghcr.io/batestinha/rockdev-mergin-intake"],
  ["mergin-offline-publisher", "ROCKDEV_MERGIN_OFFLINE_PUBLISHER_IMAGE", "mergin-offline-publisher", "ghcr.io/batestinha/rockdev-mergin-offline-publisher"],
  ["mergin-attachment-worker", "ROCKDEV_MERGIN_ATTACHMENT_IMAGE", "mergin-attachment-worker", "ghcr.io/batestinha/rockdev-mergin-attachment"],
  ["drawpile-command-agent", "ROCKDEV_DRAWPILE_COMMAND_AGENT_IMAGE", "drawpile-command-agent", "ghcr.io/batestinha/rockdev-drawpile-command-agent"],
  ["drawpile-outbox-worker", "ROCKDEV_DRAWPILE_WORKER_IMAGE", "drawpile-outbox-worker", "ghcr.io/batestinha/rockdev-drawpile-worker"],
  ["drawpile-export-worker", "ROCKDEV_DRAWPILE_EXPORT_WORKER_IMAGE", "drawpile-export-worker", "ghcr.io/batestinha/rockdev-drawpile-export-worker"],
]);
const VENDORED_TARGETS = Object.freeze([
  ["drawpile-native", "ROCKDEV_DRAWPILE_NATIVE_IMAGE", "native", "ghcr.io/batestinha/rockdev-drawpile-native"],
  ["drawpile-server", "ROCKDEV_DRAWPILE_SERVER_IMAGE", "server", "ghcr.io/batestinha/rockdev-drawpile-server"],
  ["drawpile-web", "ROCKDEV_DRAWPILE_WEB_IMAGE", "web", "ghcr.io/batestinha/rockdev-drawpile-web"],
]);
const TOOLCHAIN_ARTIFACTS = Object.freeze([
  ["drawpile-build-toolchain", "ROCKDEV_DRAWPILE_BUILD_TOOLCHAIN_IMAGE"],
  ["drawpile-wasm-toolchain", "ROCKDEV_DRAWPILE_WASM_TOOLCHAIN_IMAGE"],
  ["drawpile-runtime", "ROCKDEV_DRAWPILE_RUNTIME_BASE_IMAGE"],
]);

function fail(message) {
  throw new Error(`production release build failed: ${message}`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: options.capture ? ["ignore", "pipe", "pipe"] : "inherit",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    fail(`${command} failed${result.stderr ? `: ${result.stderr.trim()}` : ""}`);
  }
  return result.stdout?.trim() ?? "";
}

async function sha256File(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream()) digest.update(chunk);
    return digest.digest("hex");
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function parseArguments() {
  const args = process.argv.slice(2);
  if (args.length !== 10 || args[0] !== "--env" ||
      args[2] !== "--toolchain-inventory" || args[4] !== "--geospatial-manifest" ||
      args[6] !== "--geospatial-input" || args[8] !== "--output") {
    fail("usage: build-production-release.mjs --env /absolute/release-build.env --toolchain-inventory /absolute/toolchain-inventory.json --geospatial-manifest /absolute/deployment-manifest.json --geospatial-input /absolute/input-directory --output /absolute/new-directory");
  }
  const environmentPath = resolve(args[1]);
  const toolchainInventoryPath = resolve(args[3]);
  const geospatialManifestPath = resolve(args[5]);
  const geospatialInputPath = resolve(args[7]);
  const outputPath = resolve(args[9]);
  if (!isAbsolute(args[1]) || !isAbsolute(args[3]) || !isAbsolute(args[5]) ||
      !isAbsolute(args[7]) || !isAbsolute(args[9]) || outputPath === "/" ||
      geospatialInputPath === "/") {
    fail("environment, inventories, geospatial input, and output paths must be absolute normalized paths");
  }
  return {
    environmentPath,
    toolchainInventoryPath,
    geospatialManifestPath,
    geospatialInputPath,
    outputPath,
  };
}

async function readStablePrivateJson(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size < 2 || before.size > 8 * 1024 * 1024 ||
        (before.mode & 0o077) !== 0) {
      fail("toolchain inventory must be one bounded owner-private file");
    }
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      fail("toolchain inventory changed while it was read");
    }
    return {
      value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      sizeBytes: bytes.byteLength,
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

const LEGACY_GEOSPATIAL_ARTIFACTS = Object.freeze([
  ["portugal-vector", "portugal.pmtiles", "ROCKDEV_MAP_PORTUGAL"],
  ["arrabida-ortofotos-2025", undefined, "ROCKDEV_MAP_IMAGERY"],
  ["arrabida-trails", "arrabida-trails-v1.pmtiles", "ROCKDEV_MAP_TRAILS"],
  ["arrabida-trail-routing", "arrabida-trail-routing-v1.pbf", "ROCKDEV_MAP_TRAIL_ROUTING"],
  ["arrabida-base-dem", "arrabida-base-dem-v1.pmtiles", "ROCKDEV_MAP_BASE_DEM"],
  ["arrabida-lidar-dem", "arrabida-lidar-dem-v2.pmtiles", "ROCKDEV_MAP_LIDAR_DEM"],
  ["arrabida-lidar-slope", "arrabida-lidar-slope-v2.pmtiles", "ROCKDEV_MAP_LIDAR_SLOPE"],
  ["arrabida-lidar-contours", "arrabida-lidar-contours-v2.pmtiles", "ROCKDEV_MAP_LIDAR_CONTOURS"],
]);
const GEOSPATIAL_ARTIFACTS_V3 = Object.freeze([
  ["portugal-vector", "portugal.pmtiles", "ROCKDEV_MAP_PORTUGAL"],
  ["arrabida-ortofotos-2025", "arrabida-ortofotos-2025-v2.pmtiles", "ROCKDEV_MAP_IMAGERY"],
  ["arrabida-lneg-cgp50k-38b", "arrabida-lneg-cgp50k-38b-v1.pmtiles", "ROCKDEV_MAP_GEOLOGY"],
  ["arrabida-trails", "arrabida-trails-v1.pmtiles", "ROCKDEV_MAP_TRAILS"],
  ["arrabida-trail-routing", "arrabida-trail-routing-v1.pbf", "ROCKDEV_MAP_TRAIL_ROUTING"],
  ["arrabida-base-dem", "arrabida-base-dem-v1.pmtiles", "ROCKDEV_MAP_BASE_DEM"],
  ["arrabida-lidar-dem", "arrabida-lidar-dem-v2.pmtiles", "ROCKDEV_MAP_LIDAR_DEM"],
  ["arrabida-terrain-render", "arrabida-terrain-render-v1.pmtiles", "ROCKDEV_MAP_TERRAIN_RENDER"],
  ["arrabida-lidar-slope", "arrabida-lidar-slope-v2.pmtiles", "ROCKDEV_MAP_LIDAR_SLOPE"],
  ["arrabida-lidar-contours", "arrabida-lidar-contours-v2.pmtiles", "ROCKDEV_MAP_LIDAR_CONTOURS"],
]);

async function stableGeospatialArtifact(path, expectedSize, expectedSha256) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size !== expectedSize || before.size < 1 ||
        before.size > 64 * 1024 * 1024 * 1024) {
      fail("geospatial artifact size differs from its deployment manifest");
    }
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      fail("geospatial artifact changed while it was read");
    }
    if (digest.digest("hex") !== expectedSha256) {
      fail("geospatial artifact digest differs from its deployment manifest");
    }
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function validateGeospatialBuildInput(manifestRead, inputRoot) {
  const root = await open(inputRoot, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const metadata = await root.stat();
    if (!metadata.isDirectory() || (metadata.mode & 0o077) !== 0) {
      fail("geospatial input must be one owner-private directory");
    }
  } finally {
    await root.close().catch(() => undefined);
  }
  const entries = await readdir(inputRoot, { withFileTypes: true });
  const manifest = manifestRead.value;
  const isV3 = manifest?.schemaVersion === 3 &&
    manifest.contract === "topomare.rockdev.geospatial-deployment.v3";
  const geospatialArtifacts = isV3 ? GEOSPATIAL_ARTIFACTS_V3 : LEGACY_GEOSPATIAL_ARTIFACTS;
  const expectedFileNames = Array.isArray(manifest?.artifacts)
    ? manifest.artifacts.map((artifact) => artifact?.fileName).sort()
    : [];
  if (entries.some((entry) => !entry.isFile()) ||
      expectedFileNames.some((fileName) =>
        typeof fileName !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.(?:pmtiles|pbf)$/u.test(fileName)) ||
      JSON.stringify(entries.map((entry) => entry.name).sort()) !==
        JSON.stringify(expectedFileNames)) {
    fail("geospatial input contains missing, extra, or non-regular entries");
  }
  const validManifestVersion = (manifest?.schemaVersion === 1 &&
      manifest.contract === "topomare.rockdev.geospatial-deployment.v1") ||
    (manifest?.schemaVersion === 2 &&
      manifest.contract === "topomare.rockdev.geospatial-deployment.v2") || isV3;
  if (!validManifestVersion ||
      manifest.publicMapOrigin !== "https://rockdev.topomare.de" ||
      manifest.catalog?.contract !== (isV3
        ? "topomare.rockdev.map-catalog.v3"
        : "topomare.rockdev.map-catalog.v2") ||
      typeof manifest.catalog.catalogVersion !== "string" ||
      manifest.catalog.catalogVersion.length < 1 ||
      !Array.isArray(manifest.catalog.sources) ||
      manifest.catalog.sources.length !== (isV3 ? 9 : 7) ||
      !Array.isArray(manifest.artifacts) ||
      manifest.artifacts.length !== geospatialArtifacts.length) {
    fail("geospatial deployment manifest is not the production acquisition contract");
  }
  const sources = new Map(manifest.catalog.sources.map((source) => [source?.sourceId, source]));
  if (sources.size !== manifest.catalog.sources.length ||
      sources.get("arrabida-ortofotos-2025")?.kind !== "COMPOSITE_IMAGERY" ||
      sources.get("arrabida-ortofotos-2025")?.role !== "IMAGERY_BASEMAP" ||
      sources.get("arrabida-trails")?.kind !== "VECTOR_TRAILS_PMTILES" ||
      sources.get("arrabida-base-dem")?.resolutionClass !== "BASE" ||
      sources.get("arrabida-lidar-dem")?.resolutionClass !== "DETAIL") {
    fail("geospatial source catalog is missing required imagery, trails, or dual terrain sources");
  }
  const imagery = sources.get("arrabida-ortofotos-2025");
  const imageryArtifact = manifest.artifacts.find((artifact) =>
    artifact?.sourceId === "arrabida-ortofotos-2025");
  const legacyImagery = imagery?.sourceVersion === "dgt-ortofotos-2025-webp95-v1" &&
    imagery?.minimumZoom === 14 && imagery?.maximumZoom === 19 &&
    imageryArtifact?.fileName === "arrabida-ortofotos-2025-v1.pmtiles";
  if (manifest.schemaVersion === 1 && !legacyImagery) {
    fail("legacy geospatial deployment manifests may reference only the reviewed v1 imagery");
  }
  if (manifest.schemaVersion === 2 && !isValidImageryOverviewTransition(manifest)) {
    fail("geospatial deployment transition is not bound to the reviewed imagery derivation");
  }
  if (isV3 && (manifest.environment !== "PRODUCTION" || manifest.usageClass !== "NON_COMMERCIAL" ||
      sources.get("arrabida-lneg-cgp50k-38b")?.kind !== "GEOLOGY_RASTER_PMTILES" ||
      !sources.get("arrabida-lneg-cgp50k-38b")?.rights?.useRestrictions?.includes("NON_COMMERCIAL") ||
      sources.get("arrabida-terrain-render")?.resolutionClass !== "RENDER" ||
      sources.get("arrabida-terrain-render")?.terrainPurpose !== "VISUALIZATION" ||
      sources.get("arrabida-terrain-render")?.derivation?.algorithm !==
        "GAUSSIAN_SIGMA2_RADIUS6_TERRARIUM_V1" ||
      !Array.isArray(manifest.derivationReceipts) ||
      !["IMAGERY_OVERVIEW", "GEOLOGY_RASTER", "TERRAIN_RENDER"].every((kind) =>
        manifest.derivationReceipts.some((receipt) => receipt?.kind === kind)) ||
      !manifest.changedCatalogIds?.includes("arrabida-lneg-cgp50k-38b") ||
      !manifest.changedArtifactIds?.includes("arrabida-terrain-render"))) {
    fail("v3 geospatial deployment lacks its non-commercial geology or visualization derivations");
  }
  const buildArgs = [["ROCKDEV_MAP_CATALOG_VERSION", manifest.catalog.catalogVersion]];
  const artifacts = [];
  for (let index = 0; index < geospatialArtifacts.length; index += 1) {
    const [sourceId, expectedFileName, buildPrefix] = geospatialArtifacts[index];
    const artifact = manifest.artifacts[index];
    const fileName = artifact?.fileName;
    const source = sourceId === "arrabida-trail-routing"
      ? manifest.catalog.trailRoutingGraph
      : sources.get(sourceId);
    if (artifact?.sourceId !== sourceId || artifact.fileName !== fileName ||
        (expectedFileName !== undefined && fileName !== expectedFileName) ||
        artifact.acquisitionUrl !== `${manifest.publicMapOrigin}/acquisition/${fileName}` ||
        !/^[a-f0-9]{64}$/u.test(artifact.sha256 ?? "") ||
        !Number.isSafeInteger(artifact.byteSize) || artifact.byteSize < 1 ||
        source?.archiveUrl !== `${manifest.publicMapOrigin}/maps/${fileName}` ||
        source.archiveSha256 !== artifact.sha256 || source.archiveByteSize !== artifact.byteSize) {
      fail(`geospatial artifact binding for ${sourceId} is invalid`);
    }
    await stableGeospatialArtifact(join(inputRoot, fileName), artifact.byteSize, artifact.sha256);
    if (sourceId === "arrabida-ortofotos-2025") {
      buildArgs.push([`${buildPrefix}_FILE_NAME`, fileName]);
    }
    buildArgs.push([`${buildPrefix}_SHA256`, artifact.sha256]);
    buildArgs.push([`${buildPrefix}_BYTE_SIZE`, String(artifact.byteSize)]);
    artifacts.push({ sourceId, fileName, sha256: artifact.sha256, byteSize: artifact.byteSize });
  }
  return {
    inventory: {
      schemaVersion: manifest.schemaVersion,
      manifestSha256: manifestRead.sha256,
      manifestSizeBytes: manifestRead.sizeBytes,
      catalogVersion: manifest.catalog.catalogVersion,
      artifacts,
      imagery: {
        sourceId: imagery.sourceId,
        sourceVersion: imagery.sourceVersion,
        minimumZoom: imagery.minimumZoom,
        fileName: imageryArtifact.fileName,
      },
      ...(isV3 ? {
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
    buildArgs,
  };
}

function validateToolchainInventory(inventory, environment, source) {
  if (inventory?.schemaVersion !== "rockdev.drawpile-toolchain-inventory.v1" ||
      !/^[a-f0-9]{40}$/u.test(inventory.source?.commit ?? "") ||
      !/^[a-f0-9]{40}$/u.test(inventory.source?.tree ?? "") ||
      !Array.isArray(inventory.artifacts) || inventory.artifacts.length !== TOOLCHAIN_ARTIFACTS.length) {
    fail("toolchain inventory contract or recorded source identity is invalid");
  }
  // A reviewed inventory can be built from an uncommitted worktree snapshot. Its
  // tree hash is intentionally content-addressed even though that temporary tree
  // object is not installed in the repository object database. Prove the commit
  // exists, then compare the functional toolchain inputs below instead of
  // incorrectly requiring the recorded snapshot tree to equal the commit tree.
  // The pinned zero-byte tmp placeholder is required by the exact source inventory
  // but is not a functional toolchain input.
  run("git", ["rev-parse", "--verify", `${inventory.source.commit}^{commit}`], { capture: true });
  run("git", [
    "diff", "--quiet", inventory.source.commit, "--",
    "vendor/drawpile/toolchains/Containerfile",
    "vendor/drawpile/upstream",
    ":(exclude)vendor/drawpile/upstream/test/tmp/.gitkeep",
  ]);
  for (const key of ["upstreamTag", "upstreamTagObject", "upstreamCommit", "upstreamTree"]) {
    if (inventory.drawpileSource?.[key] !== source[key]) {
      fail(`toolchain inventory Drawpile ${key} differs from the official source identity`);
    }
  }
  const toolchainBaseEnvironment = new Map([
    ...Object.entries(inventory.baseImages ?? {}),
    ["ROCKDEV_SOURCE_COMMIT", inventory.source.commit],
    ["ROCKDEV_SOURCE_TREE", inventory.source.tree],
  ]);
  validateToolchainBuildEnvironment(toolchainBaseEnvironment);
  for (let index = 0; index < TOOLCHAIN_ARTIFACTS.length; index += 1) {
    const artifact = inventory.artifacts[index];
    const [role, runtimeImageKey] = TOOLCHAIN_ARTIFACTS[index];
    if (artifact?.role !== role || artifact.runtimeImageKey !== runtimeImageKey ||
        artifact.reference !== environment.get(runtimeImageKey) ||
        artifact.imageDigest !== artifact.reference?.split("@")[1] ||
        !/^sha256:[a-f0-9]{64}$/u.test(artifact.imageDigest ?? "") ||
        artifact.archive !== `${role}.oci.tar` ||
        artifact.metadata !== `${role}.metadata.json` ||
        !Number.isSafeInteger(artifact.archiveSizeBytes) || artifact.archiveSizeBytes < 1 ||
        !/^[a-f0-9]{64}$/u.test(artifact.archiveSha256 ?? "") ||
        !Number.isSafeInteger(artifact.metadataSizeBytes) || artifact.metadataSizeBytes < 2 ||
        !/^[a-f0-9]{64}$/u.test(artifact.metadataSha256 ?? "")) {
      fail(`toolchain inventory ${role} artifact is invalid or differs from release-build.env`);
    }
  }
}

async function buildTarget({
  role,
  runtimeImageKey,
  repository,
  target,
  dockerfile,
  outputPath,
  buildArgs,
  buildContexts = [],
}) {
  const archivePath = join(outputPath, `${role}.oci.tar`);
  const metadataPath = join(outputPath, `${role}.metadata.json`);
  const argumentsList = [
    "buildx", "build", "--file", dockerfile, "--target", target,
    "--platform", "linux/amd64", "--provenance=mode=max", "--sbom=true",
    "--metadata-file", metadataPath,
    "--output", `type=oci,dest=${archivePath}`,
  ];
  for (const [name, path] of buildContexts) {
    argumentsList.push("--build-context", `${name}=${path}`);
  }
  for (const [key, value] of buildArgs) argumentsList.push("--build-arg", `${key}=${value}`);
  argumentsList.push(".");
  run("docker", argumentsList);
  const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
  const digest = metadata["containerimage.digest"];
  if (!/^sha256:[a-f0-9]{64}$/u.test(digest ?? "")) {
    fail(`${role} produced no immutable image digest`);
  }
  const archiveStat = await stat(archivePath);
  if (!archiveStat.isFile() || archiveStat.size < 1) fail(`${role} OCI archive is empty`);
  const metadataStat = await stat(metadataPath);
  if (!metadataStat.isFile() || metadataStat.size < 2 || metadataStat.size > 64 * 1024 * 1024) {
    fail(`${role} BuildKit metadata is invalid`);
  }
  return {
    role,
    runtimeImageKey,
    reference: `${repository}@${digest}`,
    imageDigest: digest,
    archive: `${role}.oci.tar`,
    archiveSizeBytes: archiveStat.size,
    archiveSha256: await sha256File(archivePath),
    metadata: `${role}.metadata.json`,
    metadataSizeBytes: metadataStat.size,
    metadataSha256: await sha256File(metadataPath),
  };
}

async function buildDrawpileExportRuntimeIntegrity(outputPath, buildArgs) {
  const integrityRoot = join(outputPath, "drawpile-export-runtime-integrity");
  const args = [
    "buildx", "build",
    "--file", "ops/images/Dockerfile",
    "--target", "drawpile-export-integrity",
    "--platform", "linux/amd64",
    "--output", `type=local,dest=${integrityRoot}`,
  ];
  for (const [key, value] of buildArgs) args.push("--build-arg", `${key}=${value}`);
  args.push(".");
  run("docker", args);
  const expectedFiles = [
    ["native-verifier-cli", "native-verifier-cli.js"],
    ["dprectool", "dprectool"],
    ["drawpile-cmd", "drawpile-cmd"],
  ];
  const manifestPath = join(integrityRoot, "runtime-integrity-v1.json");
  const protocolPath = join(integrityRoot, "export-protocol-v1.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const manifestStat = await stat(manifestPath);
  const protocolStat = await stat(protocolPath);
  const manifestSha256 = await sha256File(manifestPath);
  const protocolSha256 = await sha256File(protocolPath);
  if (!manifestStat.isFile() || manifestStat.size < 2 || manifestStat.size > 65_536 ||
      !protocolStat.isFile() || protocolStat.size < 2 || protocolStat.size > 65_536 ||
      manifest?.schemaVersion !== "rockdev.drawpile-export-runtime-integrity.v1" ||
      manifest.protocolSha256 !== protocolSha256 || !Array.isArray(manifest.files) ||
      manifest.files.length !== expectedFiles.length) {
    fail("Drawpile export runtime integrity manifest is invalid");
  }
  const files = [];
  for (let index = 0; index < expectedFiles.length; index += 1) {
    const [name, fileName] = expectedFiles[index];
    const path = join(integrityRoot, fileName);
    const fileStat = await stat(path);
    const sha256 = await sha256File(path);
    if (!fileStat.isFile() || fileStat.size < 1 || fileStat.size > 536_870_912 ||
        manifest.files[index]?.name !== name || manifest.files[index]?.sha256 !== sha256) {
      fail(`Drawpile export runtime integrity binding for ${name} is invalid`);
    }
    files.push({ name, fileName, byteSize: fileStat.size, sha256 });
  }
  return {
    schemaVersion: manifest.schemaVersion,
    manifestPath: "drawpile-export-runtime-integrity/runtime-integrity-v1.json",
    manifestSizeBytes: manifestStat.size,
    manifestSha256,
    protocolPath: "drawpile-export-runtime-integrity/export-protocol-v1.json",
    protocolSizeBytes: protocolStat.size,
    protocolSha256,
    files,
  };
}

async function main() {
  const {
    environmentPath,
    toolchainInventoryPath,
    geospatialManifestPath,
    geospatialInputPath,
    outputPath,
  } = parseArguments();
  run("docker", ["buildx", "version"], { capture: true });
  const [
    environmentText,
    composeText,
    dockerfileText,
    drawpileContainerfileText,
    drawpileToolchainContainerfileText,
  ] = await Promise.all([
    readFile(environmentPath, "utf8"),
    readFile(join(ROOT, "ops/production/compose.yaml"), "utf8"),
    readFile(join(ROOT, "ops/images/Dockerfile"), "utf8"),
    readFile(join(ROOT, "vendor/drawpile/release/Containerfile"), "utf8"),
    readFile(join(ROOT, "vendor/drawpile/toolchains/Containerfile"), "utf8"),
  ]);
  const environment = parseReleaseEnvironment(environmentText);
  validateProductionRepository({
    composeText,
    dockerfileText,
    drawpileContainerfileText,
    drawpileToolchainContainerfileText,
  });
  validateBuildEnvironment(environment);
  const drawpileIdentity = await validateDrawpileUpstreamSource(ROOT);
  const { commit, tree } = await worktreeSourceIdentity(ROOT);
  if (environment.get("ROCKDEV_SOURCE_COMMIT") !== commit ||
      environment.get("ROCKDEV_SOURCE_TREE") !== tree) {
    fail("release environment is not bound to the current source snapshot");
  }
  const toolchainInventoryRead = await readStablePrivateJson(toolchainInventoryPath);
  const geospatialManifestRead = await readStablePrivateJson(geospatialManifestPath);
  const geospatial = await validateGeospatialBuildInput(
    geospatialManifestRead,
    geospatialInputPath,
  );
  validateToolchainInventory(
    toolchainInventoryRead.value,
    environment,
    drawpileIdentity,
  );
  const vendorContainerfile = join(ROOT, "vendor/drawpile/release/Containerfile");
  await open(vendorContainerfile, constants.O_RDONLY | constants.O_NOFOLLOW)
    .then((handle) => handle.close())
    .catch(() => fail("vendored upstream Drawpile release Containerfile is absent"));
  await mkdir(outputPath, { mode: 0o700 });

  const buildArgs = [...environment.entries()];
  const runtimeIntegrity = await buildDrawpileExportRuntimeIntegrity(outputPath, buildArgs);
  const artifacts = [];
  for (const [role, key, target, repository, usesGeospatialContext = false] of ROCKDEV_TARGETS) {
    artifacts.push(await buildTarget({
      role,
      runtimeImageKey: key,
      repository,
      target: role === "map-acquisition" && geospatial.inventory.schemaVersion === 3
        ? "map-acquisition-v3"
        : target,
      dockerfile: "ops/images/Dockerfile",
      outputPath,
      buildArgs: usesGeospatialContext ? [...buildArgs, ...geospatial.buildArgs] : buildArgs,
      buildContexts: usesGeospatialContext ? [["geospatial", geospatialInputPath]] : [],
    }));
  }
  for (const [role, key, target, repository] of VENDORED_TARGETS) {
    artifacts.push(await buildTarget({
      role,
      runtimeImageKey: key,
      repository,
      target,
      dockerfile: vendorContainerfile,
      outputPath,
      buildArgs,
    }));
  }
  if (!sameSourceIdentity({ commit, tree }, await worktreeSourceIdentity(ROOT))) {
    fail("source changed while the release images were built");
  }
  const inventory = {
    schemaVersion: "rockdev.oci-release-inventory.v1",
    createdAt: new Date().toISOString(),
    source: { commit, tree },
    drawpileSource: {
      upstreamTag: drawpileIdentity.upstreamTag,
      upstreamTagObject: drawpileIdentity.upstreamTagObject,
      upstreamCommit: drawpileIdentity.upstreamCommit,
      upstreamTree: drawpileIdentity.upstreamTree,
      integrationOverlaySha256: drawpileIdentity.overlay.patchSha256,
    },
    toolchainInventorySha256: toolchainInventoryRead.sha256,
    runtimeIntegrity,
    geospatialAcquisition: geospatial.inventory,
    buildImages: Object.fromEntries(
      [...environment.entries()].filter(([key]) => releaseBuildImageKeys.includes(key)),
    ),
    artifacts,
  };
  await writeFile(join(outputPath, "inventory.json"), `${JSON.stringify(inventory, null, 2)}\n`, {
    mode: 0o600,
    flag: "wx",
  });
  const dgtAgentImage = artifacts.find((artifact) => artifact.role === "dgt-acquisition-agent");
  if (!dgtAgentImage) fail("DGT acquisition agent image is absent from the release inventory");
  const terrainDetectorImage = artifacts.find((artifact) => artifact.role === "terrain-detector-worker");
  if (!terrainDetectorImage) fail("terrain detector image is absent from the release inventory");
  const tuningImage = artifacts.find((artifact) => artifact.role === "detector-tuning-worker");
  if (!tuningImage) fail("detector tuning image is absent from the release inventory");
  const runtimeImageEnvironment = [
    ...artifacts
    .map((artifact) => `${artifact.runtimeImageKey}=${artifact.reference}`)
    .sort(),
    `ROCKDEV_DGT_AGENT_IMAGE_DIGEST=${dgtAgentImage.imageDigest}`,
    `ROCKDEV_TERRAIN_DETECTOR_EXTRACTOR_IMAGE_DIGEST=${terrainDetectorImage.imageDigest}`,
    `ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST=${tuningImage.imageDigest}`,
  ]
    .join("\n");
  await writeFile(join(outputPath, "runtime-images.env"), `${runtimeImageEnvironment}\n`, {
    mode: 0o600,
    flag: "wx",
  });
  await writeFile(join(outputPath, "runtime-integrity.env"), [
    `ROCKDEV_DRAWPILE_EXPORT_NATIVE_SHA256=${runtimeIntegrity.manifestSha256}`,
    `ROCKDEV_DRAWPILE_EXPORT_PROTOCOL_SHA256=${runtimeIntegrity.protocolSha256}`,
    "",
  ].join("\n"), { mode: 0o600, flag: "wx" });
  await writeFile(join(outputPath, "geospatial-runtime.env"), [
    `ROCKDEV_MAP_IMAGERY_FILE_NAME=${geospatial.inventory.imagery.fileName}`,
    `ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_ID=${geospatial.inventory.imagery.sourceId}`,
    `ROCKDEV_MAP_PACK_EXPECTED_IMAGERY_SOURCE_VERSION=${geospatial.inventory.imagery.sourceVersion}`,
    `ROCKDEV_MAP_PACK_MINIMUM_ZOOM=${String(geospatial.inventory.imagery.minimumZoom)}`,
    ...(geospatial.inventory.geology ? [
      `ROCKDEV_MAP_GEOLOGY_FILE_NAME=${geospatial.inventory.geology.fileName}`,
      `ROCKDEV_MAP_PACK_V2_GEOLOGY_ARCHIVE=/map-data/${geospatial.inventory.geology.fileName}`,
      `ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME=${geospatial.inventory.terrainRender.fileName}`,
    ] : []),
    "ROCKDEV_DGT_ACQUISITION_ENABLED=false",
    "ROCKDEV_SPATIAL_EPOCH_ENABLED=false",
    "ROCKDEV_DETECTOR_GENERATION_ENABLED=false",
    "ROCKDEV_DETECTOR_TUNING_ENABLED=false",
    "ROCKDEV_LNEG_EXPERIMENT_ENABLED=false",
    "ROCKDEV_MIGRATION_TARGET=037_dgt_acquisition.sql",
    "",
  ].join("\n"), { mode: 0o600, flag: "wx" });
  process.stdout.write(`${outputPath}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : "release build failed"}\n`);
  process.exitCode = 1;
});
