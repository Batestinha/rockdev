#!/usr/bin/env node

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, normalize } from "node:path";
import { pathToFileURL } from "node:url";

export const COORDINATED_EPOCH_COMPONENTS_V2 = Object.freeze([
  "rockdev-postgres",
  "protected-media",
  "catalog-source-media",
  "mergin-postgres",
  "mergin-redis",
  "mergin-projects",
  "drawpile-recordings-and-configuration",
  "drawpile-command-receipts",
  "drawpile-export-artifacts",
  "terrain-detector-state",
]);
export const COORDINATED_EPOCH_COMPONENTS = Object.freeze([
  ...COORDINATED_EPOCH_COMPONENTS_V2,
  "dgt-acquisition-originals-and-receipts",
]);
export const COORDINATED_EPOCH_EVIDENCE = Object.freeze([
  "isolated-daemon-inspection",
  "empty-volume-inspection",
  "restored-live-validation",
  "closed-ingress-acceptance",
]);

const SHA256 = /^[a-f0-9]{64}$/u;
const GIT_OBJECT = /^[a-f0-9]{40}$/u;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u;

function exactKeys(value, keys) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
}

async function stablePrivateBytes(path, maximumBytes, label) {
  let handle;
  try {
    if (!isAbsolute(path) || normalize(path) !== path || path === "/") throw new Error("path");
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size < 1n || before.size > BigInt(maximumBytes) ||
        Number(before.mode & 0o7777n) !== 0o600 || before.uid !== BigInt(process.getuid())) {
      throw new Error("metadata");
    }
    const bytes = await handle.readFile();
    const after = await handle.stat({ bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) {
      throw new Error("changed");
    }
    return bytes;
  } catch {
    throw new Error(`${label} is not a stable owner-private file`);
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

async function writePrivateReport(path, report) {
  if (!isAbsolute(path) || normalize(path) !== path || path === "/") {
    throw new Error("report path is invalid");
  }
  let handle;
  try {
    handle = await open(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
      0o600,
    );
    await handle.writeFile(`${JSON.stringify(report)}\n`, "utf8");
    await handle.sync();
  } catch {
    throw new Error("report could not be created as a new owner-private file");
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export function validateCoordinatedEpochManifest(manifest) {
  const blockers = [];
  if (!exactKeys(manifest, [
    "schemaVersion", "epochId", "status", "source", "quiescedAt", "components",
    "rehearsal", "evidence", "restore",
  ])) return ["coordinated epoch shape is not exact"];
  const isV2 = manifest.schemaVersion === "rockdev.coordinated-epoch.v2";
  const isV3 = manifest.schemaVersion === "rockdev.coordinated-epoch.v3";
  if ((!isV2 && !isV3) ||
      typeof manifest.epochId !== "string" || !/^[a-z0-9][a-z0-9._-]{7,127}$/u.test(manifest.epochId)) {
    blockers.push("coordinated epoch identity is invalid");
  }
  if (manifest.status !== "RESTORED") blockers.push("coordinated epoch is not restored");
  if (!exactKeys(manifest.source, ["commit", "tree"]) ||
      !GIT_OBJECT.test(manifest.source?.commit ?? "") ||
      !GIT_OBJECT.test(manifest.source?.tree ?? "")) blockers.push("source identity is invalid");
  if (!ISO_DATE.test(manifest.quiescedAt ?? "") || !Number.isFinite(Date.parse(manifest.quiescedAt))) {
    blockers.push("quiescence timestamp is invalid");
  }
  const expectedComponents = isV2 ? COORDINATED_EPOCH_COMPONENTS_V2 : COORDINATED_EPOCH_COMPONENTS;
  if (!Array.isArray(manifest.components) ||
      manifest.components.map((entry) => entry?.name).join("\0") !==
        expectedComponents.join("\0")) {
    blockers.push("epoch components are missing, extra, or out of order");
  } else {
    for (const entry of manifest.components) {
      if (!exactKeys(entry, ["name", "artifactPath", "sha256", "sizeBytes"]) ||
          !isAbsolute(entry.artifactPath ?? "") || normalize(entry.artifactPath) !== entry.artifactPath ||
          !SHA256.test(entry.sha256 ?? "") || !Number.isSafeInteger(entry.sizeBytes) ||
          entry.sizeBytes < 1) blockers.push(`${entry.name} backup artifact is invalid`);
    }
  }
  if (!exactKeys(manifest.rehearsal, [
    "targetKind", "projectName", "sourceDaemonId", "targetDaemonId",
    "targetStartedAt", "networkNamespaceIsolated", "productionPortsUnbound",
    "productionSecretsReadOnly",
  ]) || manifest.rehearsal?.targetKind !== "disposable-docker-daemon" ||
      manifest.rehearsal?.projectName !== "rockdev-restore-rehearsal" ||
      typeof manifest.rehearsal?.sourceDaemonId !== "string" ||
      !/^[A-Za-z0-9:._-]{16,128}$/u.test(manifest.rehearsal.sourceDaemonId) ||
      typeof manifest.rehearsal?.targetDaemonId !== "string" ||
      !/^[A-Za-z0-9:._-]{16,128}$/u.test(manifest.rehearsal.targetDaemonId) ||
      manifest.rehearsal.sourceDaemonId === manifest.rehearsal.targetDaemonId ||
      !ISO_DATE.test(manifest.rehearsal?.targetStartedAt ?? "") ||
      manifest.rehearsal.networkNamespaceIsolated !== true ||
      manifest.rehearsal.productionPortsUnbound !== true ||
      manifest.rehearsal.productionSecretsReadOnly !== true) {
    blockers.push("isolated rehearsal identity is invalid");
  }
  if (!Array.isArray(manifest.evidence) ||
      manifest.evidence.map((entry) => entry?.name).join("\0") !==
        COORDINATED_EPOCH_EVIDENCE.join("\0")) {
    blockers.push("restore evidence is missing, extra, or out of order");
  } else {
    for (const entry of manifest.evidence) {
      if (!exactKeys(entry, ["name", "artifactPath", "sha256", "sizeBytes"]) ||
          !isAbsolute(entry.artifactPath ?? "") || normalize(entry.artifactPath) !== entry.artifactPath ||
          !SHA256.test(entry.sha256 ?? "") || !Number.isSafeInteger(entry.sizeBytes) ||
          entry.sizeBytes < 1) blockers.push(`${entry.name} restore evidence is invalid`);
    }
  }
  const restoreKeys = [
    "completedAt", "replacementVolumesInitiallyEmpty", "wholeEpochOnly",
    "databasePrivilegesVerified", "workerFreshnessVerified", "merginIdentityVerified",
    "drawpileDurableSyncVerified", "sourceCasReconciled", "publicationBacklogEmpty",
    "recordingProviderBoundaryVerified", "contributionReplayVerified",
    "browserOfflineVerified",
    ...(isV3 ? ["dgtAcquisitionStateVerified"] : []),
  ];
  if (!exactKeys(manifest.restore, restoreKeys) ||
      !ISO_DATE.test(manifest.restore?.completedAt ?? "") ||
      Object.entries(manifest.restore ?? {}).some(([key, value]) =>
        key !== "completedAt" && value !== true)) {
    blockers.push("whole-epoch restore assertions are incomplete");
  }
  return blockers;
}

export async function validateCoordinatedEpochFiles(manifest) {
  const blockers = [];
  if (!Array.isArray(manifest?.components)) return ["epoch components are unavailable"];
  for (const component of [...manifest.components, ...(manifest.evidence ?? [])]) {
    let handle;
    try {
      if (!isAbsolute(component.artifactPath) ||
          normalize(component.artifactPath) !== component.artifactPath) throw new Error("path");
      handle = await open(component.artifactPath, constants.O_RDONLY | constants.O_NOFOLLOW);
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || before.size !== BigInt(component.sizeBytes) ||
          Number(before.mode & 0o7777n) !== 0o600 || before.uid !== BigInt(process.getuid())) {
        throw new Error("metadata");
      }
      const hash = createHash("sha256");
      for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
      const after = await handle.stat({ bigint: true });
      if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
          before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs ||
          hash.digest("hex") !== component.sha256) {
        blockers.push(`${component.name} artifact digest or size differs`);
      }
    } catch {
      blockers.push(`${component.name} artifact is not a stable owner-private file`);
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }
  return blockers;
}

async function main() {
  if (process.argv.length !== 3 &&
      !(process.argv.length === 5 && process.argv[3] === "--report")) {
    throw new Error(
      "usage: validate-coordinated-epoch.mjs /absolute/epoch.json [--report /absolute/new-report.json]",
    );
  }
  const manifestPath = process.argv[2];
  const reportPath = process.argv[4];
  const manifestBytes = await stablePrivateBytes(manifestPath, 1024 * 1024, "epoch manifest");
  const manifest = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(manifestBytes));
  const blockers = [
    ...validateCoordinatedEpochManifest(manifest),
    ...await validateCoordinatedEpochFiles(manifest),
  ];
  if (blockers.length > 0) {
    for (const blocker of blockers) process.stderr.write(`BLOCKED: ${blocker}\n`);
    process.exitCode = 1;
  } else {
    const report = {
      schemaVersion: manifest.schemaVersion === "rockdev.coordinated-epoch.v3"
        ? "rockdev.coordinated-epoch-validation.v3"
        : "rockdev.coordinated-epoch-validation.v2",
      status: "accepted",
      epochId: manifest.epochId,
      manifestPath,
      manifestSha256: createHash("sha256").update(manifestBytes).digest("hex"),
      componentCount: manifest.components.length,
      evidenceCount: COORDINATED_EPOCH_EVIDENCE.length,
      checkedAt: new Date().toISOString(),
    };
    if (reportPath !== undefined) await writePrivateReport(reportPath, report);
    process.stdout.write(`${JSON.stringify(report)}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : "epoch validation failed"}\n`);
    process.exitCode = 1;
  });
}
