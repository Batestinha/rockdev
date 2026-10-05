import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { DRAWPILE_MODAL_BUILD_KEY, requireProductionDrawpileModal } from "./production-drawpile-policy.mjs";

const toolchainKeys = [
  "ROCKDEV_DRAWPILE_TOOLCHAIN_NODE_IMAGE",
  "ROCKDEV_DRAWPILE_TOOLCHAIN_WASM_NODE_IMAGE",
  "ROCKDEV_DRAWPILE_TOOLCHAIN_EMSDK_IMAGE",
  "ROCKDEV_SOURCE_COMMIT",
  "ROCKDEV_SOURCE_TREE",
];
const buildKeys = [
  "ROCKDEV_NODE_IMAGE",
  "ROCKDEV_NGINX_IMAGE",
  "ROCKDEV_MERGIN_BACKEND_IMAGE",
  "ROCKDEV_MERGIN_FRONTEND_IMAGE",
  "ROCKDEV_DRAWPILE_BUILD_TOOLCHAIN_IMAGE",
  "ROCKDEV_DRAWPILE_WASM_TOOLCHAIN_IMAGE",
  "ROCKDEV_DRAWPILE_RUNTIME_BASE_IMAGE",
  "ROCKDEV_GEOSPATIAL_IMAGE",
  "ROCKDEV_SOURCE_COMMIT",
  "ROCKDEV_SOURCE_TREE",
  "VITE_DRAWPILE_EXTAUTH_GROUP",
  "VITE_ROCKDEV_MERGIN_URL",
  "VITE_ROCKDEV_DRAWPILE_CLIENT_URL",
  "VITE_ROCKDEV_OFFLINE_FIELD_ENABLED",
  "VITE_ROCKDEV_SHARED_APPROACHES_ENABLED",
  "VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED",
  "VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE",
  "VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE",
  "VITE_ROCKDEV_MAP_TILE_ATTRIBUTION",
  "VITE_ROCKDEV_MAP_PMTILES_URL",
  "VITE_ROCKDEV_MAP_SOURCE_VERSION",
];
export const releaseBuildImageKeys = Object.freeze(
  buildKeys.filter((key) => key.endsWith("_IMAGE")),
);
export const MAX_GEOSPATIAL_DEPLOYMENT_MANIFEST_BYTES = 8 * 1024 * 1024;
const expectedDrawpileSource = {
  upstreamTag: "2.3.0",
  upstreamTagObject: "b0bc6761514f2d18f532f607898706ed51639a7e",
  upstreamCommit: "ff243e30e25f5ee08b6d5e750a00b33e114ef8b9",
  upstreamTree: "25669092bb5794e5226ab13fabdb6a0c48396a28",
  protocolVersion: "25.1",
};

function invariant(condition, message) {
  if (!condition) throw new Error(`release build contract failed: ${message}`);
}

export function parseReleaseEnvironment(text) {
  const environment = new Map();
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (line === "" || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    invariant(separator > 0, `line ${index + 1} is not KEY=value`);
    const key = line.slice(0, separator);
    const value = line.slice(separator + 1);
    invariant(/^[A-Z][A-Z0-9_]*$/u.test(key), `line ${index + 1} has an invalid key`);
    invariant(!environment.has(key), `duplicate key ${key}`);
    invariant(value.length > 0 && value === value.trim(), `${key} has an invalid value`);
    environment.set(key, value);
  }
  return environment;
}

export function validateDigestPinnedImage(key, value) {
  const match = /^([^\s@]+)@sha256:([a-f0-9]{64})$/u.exec(value ?? "");
  invariant(match !== null && !match[1].includes(":"), `${key} is not digest-pinned`);
  return match[1];
}

function validateExactKeys(environment, expected, label) {
  invariant(environment instanceof Map, `${label} is not a parsed environment`);
  invariant(environment.size === expected.length, `${label} contains missing or extra keys`);
  for (const key of expected) invariant(environment.has(key), `${label} is missing ${key}`);
}

function validateSourceIdentity(environment) {
  for (const key of ["ROCKDEV_SOURCE_COMMIT", "ROCKDEV_SOURCE_TREE"]) {
    invariant(/^[a-f0-9]{40}$/u.test(environment.get(key) ?? ""), `${key} is invalid`);
  }
}

export function validateToolchainBuildEnvironment(environment) {
  validateExactKeys(environment, toolchainKeys, "toolchain environment");
  for (const key of toolchainKeys.filter((key) => key.endsWith("_IMAGE"))) {
    validateDigestPinnedImage(key, environment.get(key));
  }
  validateSourceIdentity(environment);
}

export function validateBuildEnvironment(environment) {
  requireProductionDrawpileModal(environment.get(DRAWPILE_MODAL_BUILD_KEY));
  const optionalGoogleKeys = ["VITE_ROCKDEV_GOOGLE_MAPS_API_KEY", "VITE_ROCKDEV_GOOGLE_MAPS_QUOTA_VERIFIED", "VITE_ROCKDEV_GOOGLE_MAPS_USAGE_CONTROL"];
  validateExactKeys(environment, [...buildKeys, ...optionalGoogleKeys.filter(key => environment.has(key))], "runtime build environment");
  const googleKey = environment.get("VITE_ROCKDEV_GOOGLE_MAPS_API_KEY");
  const quotaVerified = environment.get("VITE_ROCKDEV_GOOGLE_MAPS_QUOTA_VERIFIED");
  const usageControl = environment.get("VITE_ROCKDEV_GOOGLE_MAPS_USAGE_CONTROL");
  invariant(usageControl === undefined || usageControl === "ROCKDEV_LIMIT", "Invalid Google usage control");
  invariant(usageControl === undefined || !!googleKey, "Google usage control requires a browser API key");
  invariant(quotaVerified === undefined || ["true", "false"].includes(quotaVerified), "Google quota verification must be true or false");
  invariant(quotaVerified !== "true" || !!googleKey, "Google quota verification requires a browser API key");
  invariant(googleKey === undefined || /^AIza[\w-]{35}$/u.test(googleKey), "Google browser API key is invalid");
  for (const key of releaseBuildImageKeys) {
    validateDigestPinnedImage(key, environment.get(key));
  }
  validateSourceIdentity(environment);
  invariant(environment.get("VITE_DRAWPILE_EXTAUTH_GROUP") === "rockdev-drawers",
    "Drawpile external-auth group is invalid");
  invariant(["rockdev", "rockdev-field-v2", "rockdev-field-v3", "rockdev-field-v4", "rockdev-field-v5"].some((project) =>
    environment.get("VITE_ROCKDEV_MERGIN_URL") ===
      `https://rockdevmap.topomare.de/projects/topomare/${project}`), "Mergin URL is invalid");
  invariant(environment.get("VITE_ROCKDEV_DRAWPILE_CLIENT_URL") ===
    "https://rockdevdraw.topomare.de", "Drawpile URL is invalid");
  for (const key of ["VITE_ROCKDEV_OFFLINE_FIELD_ENABLED",
    "VITE_ROCKDEV_SHARED_APPROACHES_ENABLED",
    "VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED"]) {
    invariant(["true", "false"].includes(environment.get(key)), `${key} must be true or false`);
  }
  invariant(environment.get("VITE_ROCKDEV_CATALOG_REVIEW_URL_TEMPLATE")?.includes("{proposalId}"),
    "Catalog review URL template is invalid");
  const tile = environment.get("VITE_ROCKDEV_MAP_TILE_URL_TEMPLATE") ?? "";
  invariant(["{z}", "{x}", "{y}"].every((marker) => tile.includes(marker)),
    "map tile URL template is invalid");
  invariant((environment.get("VITE_ROCKDEV_MAP_TILE_ATTRIBUTION") ?? "").length > 0,
    "map attribution is missing");
  invariant(environment.get("VITE_ROCKDEV_MAP_PMTILES_URL") ===
    "https://rockdev.topomare.de/maps/portugal.pmtiles", "offline PMTiles URL is invalid");
  invariant(environment.get("VITE_ROCKDEV_MAP_SOURCE_VERSION") ===
    "portugal-protomaps-2026-08-26",
    "offline map source version is invalid");
}

export function validateProductionRepository({
  composeText,
  dockerfileText,
  drawpileContainerfileText,
  drawpileToolchainContainerfileText,
}) {
  invariant(!/^\s*build:/mu.test(composeText), "production Compose contains a build");
  invariant(!composeText.includes("docker.sock"), "production Compose mounts the Docker socket");
  invariant(!/^\s+-\s+\.\.?\//mu.test(composeText), "production Compose mounts repository source");
  for (const [label, text] of [["Rockdev", dockerfileText],
    ["Drawpile runtime", drawpileContainerfileText],
    ["Drawpile toolchain", drawpileToolchainContainerfileText]]) {
    invariant(typeof text === "string" && text.includes("FROM "), `${label} Containerfile is missing`);
  }
}

async function boundedJson(path, maximumBytes) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    invariant(metadata.isFile() && metadata.size > 1 && metadata.size <= maximumBytes,
      `${path} is not a bounded regular file`);
    return JSON.parse(await handle.readFile("utf8"));
  } finally { await handle.close().catch(() => undefined); }
}

async function sha256File(path, maximumBytes = 512 * 1024 * 1024) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    invariant(metadata.isFile() && metadata.size <= maximumBytes, `${path} is not a bounded file`);
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    return digest.digest("hex");
  } finally { await handle.close().catch(() => undefined); }
}

export async function validateDrawpileUpstreamSource(repositoryRoot) {
  const identity = await boundedJson(resolve(repositoryRoot, "vendor/drawpile/source-identity.json"),
    16 * 1024 * 1024);
  invariant(identity.schemaVersion === "rockdev.drawpile-upstream-source.v1",
    "Drawpile source identity schema is invalid");
  for (const [key, value] of Object.entries(expectedDrawpileSource)) {
    invariant(identity[key] === value, `Drawpile ${key} differs`);
  }
  invariant(Array.isArray(identity.files) && identity.files.length > 0,
    "Drawpile source inventory is empty");
  const inventoried = new Set();
  for (const entry of identity.files) {
    invariant(typeof entry?.path === "string" && !entry.path.split("/").some((part) =>
      part === "" || part === "." || part === ".."), "Drawpile inventory path is invalid");
    invariant(!inventoried.has(entry.path) && Number.isSafeInteger(entry.sizeBytes) &&
      entry.sizeBytes >= 0 && /^[a-f0-9]{64}$/u.test(entry.sha256),
    `Drawpile inventory entry is invalid: ${entry.path ?? "unknown"}`);
    inventoried.add(entry.path);
    const path = resolve(repositoryRoot, "vendor/drawpile/upstream", entry.path);
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const metadata = await handle.stat();
      invariant(metadata.isFile() && metadata.size === entry.sizeBytes,
        `Drawpile source metadata differs: ${entry.path}`);
    } finally { await handle.close().catch(() => undefined); }
    invariant(await sha256File(path) === entry.sha256, `Drawpile source digest differs: ${entry.path}`);
  }
  const actual = [];
  async function walk(directory, prefix = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      invariant(!entry.isSymbolicLink(), `Drawpile source symlink: ${relative}`);
      if (entry.isDirectory()) await walk(resolve(directory, entry.name), relative);
      else if (entry.isFile()) actual.push(relative);
      else invariant(false, `Drawpile source special file: ${relative}`);
    }
  }
  await walk(resolve(repositoryRoot, "vendor/drawpile/upstream"));
  invariant(actual.length === inventoried.size && actual.every((path) => inventoried.has(path)),
    "Drawpile source file set differs from inventory");

  const overlay = await boundedJson(
    resolve(repositoryRoot, "vendor/drawpile/rockdev-overlay/identity.json"), 65536);
  invariant(overlay.schemaVersion === "rockdev.drawpile-integration-overlay.v1" &&
    overlay.baseUpstreamCommit === expectedDrawpileSource.upstreamCommit &&
    overlay.baseUpstreamTree === expectedDrawpileSource.upstreamTree &&
    overlay.patchPath === "integration.patch" && /^[a-f0-9]{64}$/u.test(overlay.patchSha256 ?? ""),
  "Drawpile overlay identity is invalid");
  invariant(await sha256File(resolve(repositoryRoot,
    "vendor/drawpile/rockdev-overlay/integration.patch"), 16 * 1024 * 1024) === overlay.patchSha256,
  "Drawpile overlay digest differs");
  const expectedOverlayPatches = [
    "integration.patch",
    "contribution-replay.patch",
    "revision-checkpoint.patch",
    "scoped-editor.patch",
    "scoped-layer-selection.patch",
    "scoped-gestures.patch",
    "scoped-style-move.patch",
    "automatic-route-presentation.patch",
    "offline-contribution-presentation.patch",
    "contribution-acl-replay.patch",
    "cached-photo-presentation.patch",
    "retained-modal-workflow.patch",
    "workflow-language.patch",
    "tiled-route-presentation.patch",
  ];
  invariant(Array.isArray(overlay.patches) &&
    overlay.patches.length === expectedOverlayPatches.length,
  "Drawpile overlay patch set is invalid");
  for (let index = 0; index < expectedOverlayPatches.length; index += 1) {
    const patch = overlay.patches[index];
    invariant(patch?.path === expectedOverlayPatches[index] &&
      /^[a-f0-9]{64}$/u.test(patch?.sha256 ?? ""),
    "Drawpile overlay patch identity is invalid");
    invariant(await sha256File(resolve(repositoryRoot,
      "vendor/drawpile/rockdev-overlay", patch.path), 16 * 1024 * 1024) === patch.sha256,
    `Drawpile overlay digest differs: ${patch.path}`);
  }
  return { ...identity, overlay };
}
