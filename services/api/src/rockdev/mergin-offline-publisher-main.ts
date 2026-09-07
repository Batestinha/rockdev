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

const READINESS_PATH = "/tmp/rockdev-mergin-offline-publisher-ready";
const config = await loadMerginOfflinePublisherConfig();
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
const publisher = new MerginOfflinePublisherService(
  pool,
  leases,
  transport,
  config.recoverySeconds,
);

let stopping = false;
let wake: (() => void) | undefined;
let preferProjection = true;
const stop = () => { stopping = true; wake?.(); };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  while (!stopping) {
    try {
      let source: "FIELD_PROJECTION" | "OFFLINE_BATCH";
      let result:
        | Awaited<ReturnType<typeof projectionPublisher.runOnce>>
        | Awaited<ReturnType<typeof publisher.runOnce>>;
      if (preferProjection) {
        const projectionResult = await projectionPublisher.runOnce();
        if (projectionResult.status === "IDLE") {
          source = "OFFLINE_BATCH";
          result = await publisher.runOnce();
        } else {
          source = "FIELD_PROJECTION";
          result = projectionResult;
        }
      } else {
        const offlineResult = await publisher.runOnce();
        if (offlineResult.status === "IDLE") {
          source = "FIELD_PROJECTION";
          result = await projectionPublisher.runOnce();
        } else {
          source = "OFFLINE_BATCH";
          result = offlineResult;
        }
      }
      await writeFile(READINESS_PATH, `${Date.now()}\n`, { mode: 0o600 });
      if (result.status !== "IDLE") {
        // Alternate successful claims so a sustained projection backfill cannot
        // starve accepted offline work (or vice versa). Both publishers still
        // serialize the actual Mergin write with the same per-project lock.
        preferProjection = source !== "FIELD_PROJECTION";
        process.stdout.write(`${JSON.stringify({
          event: source === "OFFLINE_BATCH"
            ? "topomare.rockdev.mergin_offline_publish.completed"
            : "topomare.rockdev.field_projection_publish.completed",
          ...result,
        })}\n`);
      }
      if (result.status !== "IDLE") continue;
    } catch (error) {
      process.stderr.write(`${JSON.stringify({
        event: "topomare.rockdev.mergin_offline_publish.cycle_failed",
        errorKind: error instanceof Error ? error.constructor.name : "UnexpectedError",
      })}\n`);
    }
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
