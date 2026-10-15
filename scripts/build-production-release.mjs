#!/usr/bin/env node

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readFile, readdir, stat, writeFile, rm } from "node:fs/promises";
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
import { validateGeospatialDeploymentManifest } from "../ops/production/validate-deployment.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROCKDEV_TARGETS = Object.freeze([
  ["api", "ROCKDEV_API_IMAGE", "api", "ghcr.io/batestinha/rockdev-api"],
  ["recording-provider", "ROCKDEV_RECORDING_PROVIDER_IMAGE", "recording-provider", "ghcr.io/batestinha/rockdev-recording-provider"],
  ["rockdev-web", "ROCKDEV_WEB_IMAGE", "web", "ghcr.io/batestinha/rockdev-web"],
  ["map-acquisition", "ROCKDEV_MAP_ACQUISITION_IMAGE", "map-acquisition-v4", "ghcr.io/batestinha/rockdev-map-acquisition", true],
  ["media-gateway", "ROCKDEV_MEDIA_GATEWAY_IMAGE", "media-gateway", "ghcr.io/batestinha/rockdev-media-gateway"],
  ["media-retention-worker", "ROCKDEV_MEDIA_RETENTION_IMAGE", "media-retention-worker", "ghcr.io/batestinha/rockdev-media-retention"],
  ["map-pack-worker", "ROCKDEV_MAP_PACK_WORKER_IMAGE", "map-pack-worker", "ghcr.io/batestinha/rockdev-map-pack-worker"],
  ["terrain-detector-worker", "ROCKDEV_TERRAIN_DETECTOR_WORKER_IMAGE", "terrain-detector-worker", "ghcr.io/batestinha/rockdev-terrain-detector-worker"],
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
  if (![10,12].includes(args.length) || (args.length===12 && args[10]!=="--navigation-config") || args[0] !== "--env" ||
      args[2] !== "--toolchain-inventory" || args[4] !== "--geospatial-manifest" ||
      args[6] !== "--geospatial-input" || args[8] !== "--output") {
    fail("usage: build-production-release.mjs --env /absolute/release-build.env --toolchain-inventory /absolute/toolchain-inventory.json --geospatial-manifest /absolute/deployment-manifest.json --geospatial-input /absolute/input-directory --output /absolute/new-directory [--navigation-config /absolute/native-config.json]");
  }
  const environmentPath = resolve(args[1]);
  const toolchainInventoryPath = resolve(args[3]);
  const geospatialManifestPath = resolve(args[5]);
  const geospatialInputPath = resolve(args[7]);
  const outputPath = resolve(args[9]);
  const navigationConfigPath=args[11];
  if(navigationConfigPath && (!isAbsolute(navigationConfigPath)||resolve(navigationConfigPath)!==navigationConfigPath))fail("navigation config must be an absolute normalized path");
  if (!isAbsolute(args[1]) || !isAbsolute(args[3]) || !isAbsolute(args[5]) ||
      !isAbsolute(args[7]) || !isAbsolute(args[9]) || outputPath === "/" ||
      geospatialInputPath === "/") {
    fail("environment, inventories, geospatial input, and output paths must be absolute normalized paths");
  }
  return {
    environmentPath,
    navigationConfigPath,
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

export function geospatialRuntimeBindings(manifest) {
  const imagery=manifest.catalog.sources.find(s=>s.sourceId==="ortofotos");
  if(imagery?.kind!=="XYZ_RASTER"||imagery.mosaic!==true||manifest.catalog.sources.some(s=>s.sourceId.startsWith("arrabida-")||(s.role==="IMAGERY_BASEMAP"&&"archiveUrl" in s)))
    fail("national imagery must use the shared online mosaic without regional archives");
  const terrain=manifest.catalog.sources.find(s=>s.sourceId==="portugal-copernicus-dsm"),artifact=manifest.artifacts.find(a=>a.sourceId===terrain?.sourceId);
  const displayIds=['dgt-mainland-topographic-terrain','dgt-mainland-topographic-contours'];
  const display=manifest.catalog.sources.filter(source=>displayIds.includes(source.sourceId));
  if(display.length){
    const dem=display.find(source=>source.sourceId===displayIds[0]),contours=display.find(source=>source.sourceId===displayIds[1]);
    if(display.length!==2||dem?.kind!=='RASTER_DEM_PMTILES'||dem.terrainPurpose!=='VISUALIZATION'||dem.nativeResolutionMetres!==10||
      dem.derivation?.algorithm!=='DGT_MDT10_MAINLAND_DISPLAY_V1'||dem.minimumZoom!==0||dem.maximumZoom!==14||
      contours?.kind!=='VECTOR_PMTILES'||contours.role!=='LIDAR_CONTOURS'||contours.sourceLayer!=='contours'||
      display.some(source=>source.rights.analysisAllowed||!manifest.artifacts.some(item=>item.sourceId===source.sourceId&&
        source.archiveUrl===`${manifest.publicMapOrigin}/maps/${item.fileName}`&&source.archiveSha256===item.sha256&&source.archiveByteSize===item.byteSize)))
      fail('mainland display terrain and contour bindings differ');
  }
  if(!terrain){
    if(manifest.catalog.sources.some(s=>['LIDAR_DEM','LIDAR_SLOPE','LIDAR_CONTOURS'].includes(s.role)&&!displayIds.includes(s.sourceId))||
      manifest.artifacts.some(a=>a.sourceId==='portugal-copernicus-dsm'))
      fail("retired terrain runtime still has human map artifacts");
    return {imagery:{sourceId:"ortofotos",delivery:"ONLINE_WMS"},terrainRender:null};
  }
  if(!terrain||!artifact||terrain.archiveUrl!==`${manifest.publicMapOrigin}/maps/${artifact.fileName}`||terrain.archiveSha256!==artifact.sha256||terrain.archiveByteSize!==artifact.byteSize)
    fail("national terrain runtime binding differs from the manifest artifact");
  return {imagery:{sourceId:"ortofotos",delivery:"ONLINE_WMS"},terrainRender:{sourceId:terrain.sourceId,fileName:artifact.fileName}};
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
  if (![4,5,6,7].includes(manifest?.schemaVersion)) fail("new geospatial releases require deployment schema 4, 5, 6 or 7");
  validateGeospatialDeploymentManifest(manifest);
  const expectedFileNames = Array.isArray(manifest?.artifacts)
    ? manifest.artifacts.map((artifact) => artifact?.fileName).sort()
    : [];
  if (entries.some((entry) => !entry.isFile()) ||
      expectedFileNames.some((fileName) =>
        typeof fileName !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.(?:pmtiles|pbf|nav|zip)$/u.test(fileName)) ||
      JSON.stringify(entries.map((entry) => entry.name).sort()) !==
        JSON.stringify(expectedFileNames)) {
    fail("geospatial input contains missing, extra, or non-regular entries");
  }
  const artifacts = [];
  for (const artifact of manifest.artifacts) {
    await stableGeospatialArtifact(join(inputRoot, artifact.fileName), artifact.byteSize, artifact.sha256);
    artifacts.push({ sourceId: artifact.sourceId, fileName: artifact.fileName, sha256: artifact.sha256, byteSize: artifact.byteSize });
  }
  const sorted = [...artifacts].sort((a, b) => a.fileName < b.fileName ? -1 : a.fileName > b.fileName ? 1 : 0);
  const inventorySha256 = createHash("sha256").update(sorted.map(a => `${a.sha256}  ./${a.fileName}\n`).join("")).digest("hex");
  const runtimeBindings=geospatialRuntimeBindings(manifest);
  if(runtimeBindings.terrainRender!==null)fail("retire human terrain maps before building a new release");
  return {
    inventory: {
      schemaVersion: 5,
      manifestSha256: manifestRead.sha256,
      manifestSizeBytes: manifestRead.sizeBytes,
      catalogVersion: manifest.catalog.catalogVersion,
      artifacts, inventorySha256,
      ...runtimeBindings,
    },
    buildArgs: [["ROCKDEV_MAP_CATALOG_VERSION", manifest.catalog.catalogVersion], ["ROCKDEV_MAP_INVENTORY_SHA256", inventorySha256]],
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
  contextPath = ".",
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
  argumentsList.push(contextPath);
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
    navigationConfigPath,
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
  if(geospatialManifestRead.value.schemaVersion>=6&&!navigationConfigPath)fail("deployment v6 requires --navigation-config bound to its graph receipt");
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
      target,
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
  if(geospatialManifestRead.value.schemaVersion>=6){
    if(!navigationConfigPath)fail("deployment v6 requires --navigation-config bound to its graph receipt");
    const receipt=geospatialManifestRead.value.nationalDerivations.find(item=>item.kind==="VALHALLA_NAVIGATION")?.receipt;
    if(!receipt)fail("deployment v6 omits its graph receipt");
    const receiptPath=join(outputPath,"navigation-build-receipt.json"),contextPath=join(outputPath,"navigation-context");
    await writeFile(receiptPath,JSON.stringify(receipt)+"\n",{flag:"wx",mode:0o600});
    run("node",["--import","tsx","scripts/prepare-navigation-image.ts",receiptPath,navigationConfigPath,
      join(geospatialInputPath,"navigation-"+receipt.dataset.bundle.sha256+".nav"),contextPath]);
    try{artifacts.push(await buildTarget({role:"navigation",runtimeImageKey:"ROCKDEV_NAVIGATION_IMAGE",
      repository:"ghcr.io/batestinha/rockdev-navigation",target:"navigation",dockerfile:join(ROOT,"ops/images/Dockerfile.navigation"),
      outputPath,contextPath,buildArgs:[["ROCKDEV_SOURCE_COMMIT",commit],["ROCKDEV_SOURCE_TREE",tree]]}));
    }finally{await rm(contextPath,{recursive:true});}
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
  const runtimeImageEnvironment = [
    ...artifacts
    .map((artifact) => `${artifact.runtimeImageKey}=${artifact.reference}`)
    .sort(),
    `ROCKDEV_DGT_AGENT_IMAGE_DIGEST=${dgtAgentImage.imageDigest}`,
    `ROCKDEV_DISCOVERY_IMAGE_DIGEST=${terrainDetectorImage.imageDigest}`,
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
    "# Activation flags remain in the reviewed production runtime environment.",
    "ROCKDEV_MIGRATION_TARGET=278_map_pack_v12_navigation.sql",
    "",
  ].join("\n"), { mode: 0o600, flag: "wx" });
  process.stdout.write(`${outputPath}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "release build failed"}\n`);
    process.exitCode = 1;
  });
}
