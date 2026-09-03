import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import {
  COORDINATED_EPOCH_COMPONENTS,
  COORDINATED_EPOCH_COMPONENTS_V2,
  COORDINATED_EPOCH_EVIDENCE,
  validateCoordinatedEpochManifest,
} from "./validate-coordinated-epoch.mjs";

test("accepted coordinated epoch emits a new owner-private validation report", async () => {
  const directory = await mkdtemp(join(tmpdir(), "rockdev-epoch-test-"));
  try {
    const components = [];
    for (const [index, name] of COORDINATED_EPOCH_COMPONENTS.entries()) {
      const artifactPath = join(directory, `${String(index)}.artifact`);
      const bytes = Buffer.from(`${name}\n`, "utf8");
      await writeFile(artifactPath, bytes, { mode: 0o600 });
      components.push({
        name,
        artifactPath,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        sizeBytes: bytes.byteLength,
      });
    }
    const evidence = [];
    for (const [index, name] of COORDINATED_EPOCH_EVIDENCE.entries()) {
      const artifactPath = join(directory, `evidence-${String(index)}.json`);
      const bytes = Buffer.from(`${JSON.stringify({ name, accepted: true })}\n`, "utf8");
      await writeFile(artifactPath, bytes, { mode: 0o600 });
      evidence.push({
        name,
        artifactPath,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        sizeBytes: bytes.byteLength,
      });
    }
    const manifestPath = join(directory, "epoch.json");
    const reportPath = join(directory, "report.json");
    const manifest = {
      schemaVersion: "rockdev.coordinated-epoch.v3",
      epochId: "epoch-test-0001",
      status: "RESTORED",
      source: { commit: "1".repeat(40), tree: "2".repeat(40) },
      quiescedAt: "2026-08-26T00:00:00.000Z",
      components,
      rehearsal: {
        targetKind: "disposable-docker-daemon",
        projectName: "rockdev-restore-rehearsal",
        sourceDaemonId: "source-daemon-00000001",
        targetDaemonId: "target-daemon-00000001",
        targetStartedAt: "2026-08-26T00:00:30.000Z",
        networkNamespaceIsolated: true,
        productionPortsUnbound: true,
        productionSecretsReadOnly: true,
      },
      evidence,
      restore: {
        completedAt: "2026-08-26T00:01:00.000Z",
        replacementVolumesInitiallyEmpty: true,
        wholeEpochOnly: true,
        databasePrivilegesVerified: true,
        workerFreshnessVerified: true,
        merginIdentityVerified: true,
        drawpileDurableSyncVerified: true,
        sourceCasReconciled: true,
        publicationBacklogEmpty: true,
        recordingProviderBoundaryVerified: true,
        contributionReplayVerified: true,
        browserOfflineVerified: true,
        dgtAcquisitionStateVerified: true,
      },
    };
    await writeFile(manifestPath, `${JSON.stringify(manifest)}\n`, { mode: 0o600 });
    const result = spawnSync(process.execPath, [
      new URL("./validate-coordinated-epoch.mjs", import.meta.url).pathname,
      manifestPath,
      "--report",
      reportPath,
    ], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(await readFile(reportPath, "utf8"));
    assert.equal(report.status, "accepted");
    assert.equal(report.epochId, manifest.epochId);
    assert.equal(report.componentCount, 11);
    assert.equal(report.evidenceCount, 4);
    assert.equal((await stat(reportPath)).mode & 0o7777, 0o600);

    const legacy = structuredClone(manifest);
    legacy.schemaVersion = "rockdev.coordinated-epoch.v2";
    legacy.components = legacy.components.slice(0, COORDINATED_EPOCH_COMPONENTS_V2.length);
    delete legacy.restore.dgtAcquisitionStateVerified;
    assert.deepEqual(validateCoordinatedEpochManifest(legacy), []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
