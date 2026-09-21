import { rm, writeFile } from "node:fs/promises";
import { readPlatformClientSecret } from "../config.js";
import { createDatabasePool } from "../database.js";
import { HttpPlatformMerginCredentialLeaseProvider } from "../platform-mergin-credential-lease-provider.js";
import { PlatformClientCredentialsTokenProvider } from "../platform-service-token-provider.js";
import { loadMerginOfflinePublisherConfig } from "./mergin-offline-publisher-config.js";
import {
  MerginCeOfflinePublisherTransport,
  MerginOfflinePublisherService,
} from "./mergin-offline-publisher.js";
import { MerginFieldProjectionPublisherService } from "./mergin-field-projection-publisher.js";
import { MerginSubjectProjectionPublisherService } from "./mergin-subject-projection-publisher.js";
import { loadMerginCommandWorkerAuthority } from "./mergin-command-worker-config.js";
import { assertMerginCommandDatabase } from "./mergin-place-command-record.js";
import { MerginPlaceCommandPublisherService } from "./mergin-place-command-publisher.js";
import { MerginCePlaceCommandTransport } from "./mergin-place-command-transport.js";
import { MerginPublicationCycle } from "./mergin-publication-cycle.js";

const READINESS_PATH = "/tmp/rockdev-mergin-offline-publisher-ready";
const config = await loadMerginOfflinePublisherConfig();
const commandAuthority = await loadMerginCommandWorkerAuthority("PUBLICATION");
const pool = createDatabasePool(config.databaseUrl);
const platformToken = new PlatformClientCredentialsTokenProvider({
  issuer: config.platformIssuer,
  clientId: config.platformClientId,
  readClientSecret: () => readPlatformClientSecret(config.platformClientSecretFile),
  timeoutMs: config.requestTimeoutMs,
});
const leases = new HttpPlatformMerginCredentialLeaseProvider(
  config.platformOrigin,
  () => platformToken.token(),
  config.requestTimeoutMs,
);
const transport = new MerginCeOfflinePublisherTransport(
  config.merginOrigin,
  config.requestTimeoutMs,
);
const projectionPublisher = new MerginFieldProjectionPublisherService(
  pool,
  leases,
  transport,
  {
    workerInstanceId: config.workerInstanceId,
    recoverySeconds: config.recoverySeconds,
  },
);
const subjectProjectionPublisher = new MerginSubjectProjectionPublisherService(pool,leases,transport,{
  workerInstanceId:config.workerInstanceId,recoverySeconds:config.recoverySeconds,
});
const publisher = new MerginOfflinePublisherService(
  pool,
  leases,
  transport,
  config.recoverySeconds,
);
const commandPublisher = commandAuthority === null ? null : new MerginPlaceCommandPublisherService(
  pool,
  commandAuthority,
  new MerginCePlaceCommandTransport(config.merginOrigin, config.requestTimeoutMs),
  { workerInstanceId: config.workerInstanceId, recoverySeconds: Math.min(config.recoverySeconds, 300) },
);
const publications = new MerginPublicationCycle([
  { source: "FIELD_PROJECTION", runOnce: async () => {
    const current=await subjectProjectionPublisher.runOnce();
    return current.status==="IDLE"?projectionPublisher.runOnce():current;
  } },
  { source: "OFFLINE_BATCH", runOnce: () => publisher.runOnce() },
  ...(commandPublisher === null ? [] : [{ source: "PLACE_COMMAND" as const, runOnce: () => commandPublisher.runOnce() }]),
]);

let stopping = false;
let wake: (() => void) | undefined;
const stop = () => { stopping = true; wake?.(); };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  if (commandAuthority !== null) await assertMerginCommandDatabase(pool);
  while (!stopping) {
    try {
      const work = await publications.runOnce();
      await writeFile(READINESS_PATH, `${Date.now()}\n`, { mode: 0o600 });
      if (work !== null) {
        process.stdout.write(`${JSON.stringify({
          event: work.source === "OFFLINE_BATCH"
            ? "topomare.rockdev.mergin_offline_publish.completed"
            : work.source === "FIELD_PROJECTION"
              ? "topomare.rockdev.field_projection_publish.completed"
              : "topomare.rockdev.place_command_publish.completed",
          ...work.result,
        })}\n`);
      }
      if (work !== null && work.result.status !== "RETRY") continue;
    } catch (error) {
      process.stderr.write(`${JSON.stringify({
        event: "topomare.rockdev.mergin_offline_publish.cycle_failed",
        errorKind: error instanceof Error ? error.constructor.name : "UnexpectedError",
      })}\n`);
    }
    if (stopping) break;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, config.pollIntervalMs);
      wake = () => { clearTimeout(timer); resolve(); };
    });
    wake = undefined;
  }
} finally {
  await rm(READINESS_PATH, { force: true }).catch(() => undefined);
  await pool.end();
}
