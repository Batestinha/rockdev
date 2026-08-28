import { randomUUID } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import pg from "pg";
import { loadMediaRetentionWorkerConfig } from "./config.js";
import { MediaRetentionDatabase } from "./database.js";
import { MediaRetentionGatewayClient } from "./gateway.js";
import { MediaRetentionWorker } from "./worker.js";

const { Pool } = pg;
const READINESS_PATH = "/tmp/rockdev-media-retention-ready";
const config = await loadMediaRetentionWorkerConfig();
const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 1,
  connectionTimeoutMillis: 5_000,
  idleTimeoutMillis: 30_000,
  application_name: "topomare-media-retention-worker",
});
const database = new MediaRetentionDatabase(pool);
const worker = new MediaRetentionWorker(
  database,
  new MediaRetentionGatewayClient(
    config.gatewayControlOrigin,
    config.gatewayToken,
    config.gatewayTimeoutMilliseconds,
  ),
  {
    workerInstanceId: randomUUID(),
    leaseSeconds: config.leaseSeconds,
  },
);

let stopping = false;
process.once("SIGINT", () => { stopping = true; });
process.once("SIGTERM", () => { stopping = true; });

try {
  await database.assertAccessBoundary();
  await writeFile(READINESS_PATH, `${Date.now()}\n`, { mode: 0o600 });
  while (!stopping) {
    const handled = await worker.runOnce();
    await writeFile(READINESS_PATH, `${Date.now()}\n`, { mode: 0o600 });
    if (!handled) {
      await new Promise<void>((resolve) => setTimeout(resolve, config.pollMilliseconds));
    }
  }
} finally {
  await rm(READINESS_PATH, { force: true }).catch(() => undefined);
  await pool.end();
}
