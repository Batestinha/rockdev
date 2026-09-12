import { createDatabasePool } from "../database.js";
import { MerginCe2025_7_3Adapter } from "./mergin-ce-2025-7-3-adapter.js";
import { MerginCe2025_7_3HttpTransport } from "./mergin-ce-2025-7-3-http-transport.js";
import { loadMerginIntakeWorkerConfig } from "./mergin-intake-worker-config.js";
import { MerginPollerService } from "./mergin-poller-service.js";
import { MerginReconciliationService } from "./mergin-reconciliation-service.js";
import { createRockdevFieldGeoPackageExtractor } from "./mergin-rockdev-field-extractor.js";
import { loadMerginCommandWorkerAuthority } from "./mergin-command-worker-config.js";
import { assertMerginCommandDatabase } from "./mergin-place-command-record.js";
import { MerginPlaceCommandRecoveryService, type PlaceCommandRecoveryResult } from "./mergin-place-command-recovery.js";
import { rm, writeFile } from "node:fs/promises";

const READINESS_PATH = "/tmp/rockdev-mergin-intake-ready";

const config = await loadMerginIntakeWorkerConfig();
const commandAuthority = await loadMerginCommandWorkerAuthority("RECONCILIATION");
const pool = createDatabasePool(config.databaseUrl);
const extractor = createRockdevFieldGeoPackageExtractor({
  maxFeatureRows: config.maxFeatureRows,
  temporaryDirectory: config.temporaryDirectory,
});
const transport = new MerginCe2025_7_3HttpTransport({
  baseUrl: config.merginOrigin,
  providerNamespace: config.providerNamespace,
  readCredential: config.readCredential,
  extractGeoPackage: extractor,
  requestTimeoutMs: config.requestTimeoutMs,
  metadataMaxBytes: config.metadataMaxBytes,
  geoPackageMaxBytes: config.geoPackageMaxBytes,
  nativeChangesetMaxBytes: config.nativeChangesetMaxBytes,
});
const commandRecovery = commandAuthority === null ? null : new MerginPlaceCommandRecoveryService(pool, transport);
const poller = new MerginPollerService(
  pool,
  new MerginReconciliationService(pool, new MerginCe2025_7_3Adapter(transport),
    commandAuthority === null ? undefined : { proofReader: transport, authority: commandAuthority }),
  {
    providerNamespace: config.providerNamespace,
    workerInstanceId: config.workerInstanceId,
    maxProjectsPerCycle: config.maxProjectsPerCycle,
    maxVersionsPerProject: config.maxVersionsPerProject,
    failureBackoffBaseMs: config.failureBackoffBaseMs,
    failureBackoffMaxMs: config.failureBackoffMaxMs,
  },
);

let stopping = false;
let wake: (() => void) | undefined;
const requestStop = (): void => {
  stopping = true;
  wake?.();
};
process.once("SIGINT", requestStop);
process.once("SIGTERM", requestStop);

try {
  if (commandAuthority !== null) await assertMerginCommandDatabase(pool);
  while (!stopping) {
    try {
      let recovery: PlaceCommandRecoveryResult | undefined;
      try {
        recovery = await commandRecovery?.recoverNext(config.providerNamespace);
      } catch (error) {
        process.stderr.write(`${JSON.stringify({
          event: "topomare.rockdev.place_command_recovery.failed",
          errorKind: error instanceof Error ? error.constructor.name : "UnexpectedError",
        })}\n`);
      }
      const result = await poller.runCycle();
      await writeFile(READINESS_PATH, `${Date.now()}\n`, { mode: 0o600 });
      const statuses = Object.fromEntries(
        [...new Set(result.projectResults.map((project) => project.status))]
          .sort()
          .map((status) => [
            status,
            result.projectResults.filter((project) => project.status === status).length,
          ]),
      );
      process.stdout.write(
        `${JSON.stringify({
          event: "topomare.mergin.poll_cycle.completed",
          cycleId: result.cycleId,
          selectedProjects: result.selectedProjects,
          statuses,
          ...(recovery === undefined ? {} : { commandRecovery: recovery }),
        })}\n`,
      );
    } catch (error) {
      process.stderr.write(
        `${JSON.stringify({
          event: "topomare.mergin.poll_cycle.failed",
          errorKind: error instanceof Error ? error.constructor.name : "UnexpectedError",
        })}\n`,
      );
    }
    if (stopping) break;
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, config.pollIntervalMs);
      wake = () => {
        clearTimeout(timeout);
        resolve();
      };
    });
    wake = undefined;
  }
} finally {
  await rm(READINESS_PATH, { force: true }).catch(() => undefined);
  await pool.end();
}
