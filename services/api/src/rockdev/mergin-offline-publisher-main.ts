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
const publisher = new MerginOfflinePublisherService(
  pool,
  leases,
  new MerginCeOfflinePublisherTransport(config.merginOrigin, config.requestTimeoutMs),
  config.recoverySeconds,
);

let stopping = false;
let wake: (() => void) | undefined;
const stop = () => { stopping = true; wake?.(); };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  while (!stopping) {
    try {
      const result = await publisher.runOnce();
      await writeFile(READINESS_PATH, `${Date.now()}\n`, { mode: 0o600 });
      if (result.status !== "IDLE") {
        process.stdout.write(`${JSON.stringify({
          event: "topomare.rockdev.mergin_offline_publish.completed",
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
