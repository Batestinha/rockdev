#!/usr/bin/env node

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  parseReleaseEnvironment,
  validateDrawpileUpstreamSource,
  validateToolchainBuildEnvironment,
} from "./release-build-contract.mjs";
import {
  sameSourceIdentity,
  worktreeSourceIdentity,
} from "./lib/worktree-source-identity.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TARGETS = Object.freeze([
  [
    "drawpile-build-toolchain",
    "ROCKDEV_DRAWPILE_BUILD_TOOLCHAIN_IMAGE",
    "native-build",
    "ghcr.io/batestinha/rockdev-drawpile-build-toolchain",
  ],
  [
    "drawpile-wasm-toolchain",
    "ROCKDEV_DRAWPILE_WASM_TOOLCHAIN_IMAGE",
    "wasm-build",
    "ghcr.io/batestinha/rockdev-drawpile-wasm-toolchain",
  ],
  [
    "drawpile-runtime",
    "ROCKDEV_DRAWPILE_RUNTIME_BASE_IMAGE",
    "runtime",
    "ghcr.io/batestinha/rockdev-drawpile-runtime",
  ],
]);

function fail(message) {
  throw new Error(`Drawpile toolchain build failed: ${message}`);
}

function run(command, args, capture = false) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    fail(`${command} failed${result.stderr ? `: ${result.stderr.trim()}` : ""}`);
  }
  return result.stdout?.trim() ?? "";
}

async function hashFile(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    return digest.digest("hex");
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function argumentsFromProcess() {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== "--env" || args[2] !== "--output") {
    fail("usage: build-drawpile-toolchains.mjs --env /absolute/toolchain-build.env --output /absolute/new-directory");
  }
  if (!isAbsolute(args[1]) || !isAbsolute(args[3]) || resolve(args[3]) === "/") {
    fail("environment and output paths must be absolute");
  }
  return { environmentPath: resolve(args[1]), outputPath: resolve(args[3]) };
}

async function buildTarget({ role, runtimeImageKey, target, repository, outputPath, buildArgs }) {
  const archivePath = join(outputPath, `${role}.oci.tar`);
  const metadataPath = join(outputPath, `${role}.metadata.json`);
  const args = [
    "buildx", "build",
    "--file", "vendor/drawpile/toolchains/Containerfile",
    "--target", target,
    "--platform", "linux/amd64",
    "--provenance=mode=max",
    "--sbom=true",
    "--metadata-file", metadataPath,
    "--output", `type=oci,dest=${archivePath}`,
  ];
  for (const [key, value] of buildArgs) args.push("--build-arg", `${key}=${value}`);
  args.push(".");
  run("docker", args);
  const metadata = JSON.parse(await readFile(metadataPath, "utf8"));
  const imageDigest = metadata["containerimage.digest"];
  if (!/^sha256:[a-f0-9]{64}$/u.test(imageDigest ?? "")) {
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
    reference: `${repository}@${imageDigest}`,
    imageDigest,
    archive: `${role}.oci.tar`,
    archiveSizeBytes: archiveStat.size,
    archiveSha256: await hashFile(archivePath),
    metadata: `${role}.metadata.json`,
    metadataSizeBytes: metadataStat.size,
    metadataSha256: await hashFile(metadataPath),
  };
}

async function main() {
  const { environmentPath, outputPath } = argumentsFromProcess();
  run("docker", ["buildx", "version"], true);
  const environment = parseReleaseEnvironment(await readFile(environmentPath, "utf8"));
  validateToolchainBuildEnvironment(environment);
  const source = await validateDrawpileUpstreamSource(ROOT);
  const { commit, tree } = await worktreeSourceIdentity(ROOT);
  if (environment.get("ROCKDEV_SOURCE_COMMIT") !== commit ||
      environment.get("ROCKDEV_SOURCE_TREE") !== tree) {
    fail("toolchain environment is not bound to the current source snapshot");
  }
  await mkdir(outputPath, { mode: 0o700 });
  const buildArgs = [...environment.entries()];
  const artifacts = [];
  for (const [role, runtimeImageKey, target, repository] of TARGETS) {
    artifacts.push(await buildTarget({
      role, runtimeImageKey, target, repository, outputPath, buildArgs,
    }));
  }
  if (!sameSourceIdentity({ commit, tree }, await worktreeSourceIdentity(ROOT))) {
    fail("source changed while the toolchain images were built");
  }
  const inventory = {
    schemaVersion: "rockdev.drawpile-toolchain-inventory.v1",
    createdAt: new Date().toISOString(),
    source: { commit, tree },
    drawpileSource: {
      upstreamTag: source.upstreamTag,
      upstreamTagObject: source.upstreamTagObject,
      upstreamCommit: source.upstreamCommit,
      upstreamTree: source.upstreamTree,
    },
    baseImages: Object.fromEntries(
      [...environment.entries()].filter(([key]) => key.includes("_TOOLCHAIN_") && key.endsWith("_IMAGE")),
    ),
    artifacts,
  };
  await writeFile(join(outputPath, "toolchain-inventory.json"),
    `${JSON.stringify(inventory, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  await writeFile(join(outputPath, "drawpile-toolchains.env"),
    `${artifacts.map((artifact) => `${artifact.runtimeImageKey}=${artifact.reference}`).sort().join("\n")}\n`,
    { mode: 0o600, flag: "wx" });
  process.stdout.write(`${outputPath}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : "toolchain build failed"}\n`);
  process.exitCode = 1;
});
