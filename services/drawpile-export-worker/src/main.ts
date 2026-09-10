import pg from "pg";
import { loadDrawpileExportWorkerConfig } from "./config.js";
import { DrawpileExportCommandClient } from "./command-agent.js";
import { DrawpileExportDatabase } from "./database.js";
import { DrawpileExportPublisher } from "./publisher.js";
import { NativeDrawpileExportVerifier } from "./verifier.js";
import { DrawpileExportWorker } from "./worker.js";
import { rm, writeFile } from "node:fs/promises";

const READINESS_PATH = "/tmp/rockdev-drawpile-export-ready";
const runOnceValue = process.env.ROCKDEV_HEAVY_RUN_ONCE ?? "false";
if (runOnceValue !== "true" && runOnceValue !== "false") {
  throw new Error("ROCKDEV_HEAVY_RUN_ONCE must be exactly true or false");
}
const runOnce = runOnceValue === "true";

const { Pool } = pg;
const config = await loadDrawpileExportWorkerConfig();
const pool = new Pool({
  connectionString: config.databaseUrl,
  max: 4,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});
const database = new DrawpileExportDatabase(
  pool,
  config.workerInstanceId,
  config.leaseSeconds,
);
const commands = new DrawpileExportCommandClient(
  config.commandAgentOrigin,
  config.commandAgentToken,
  config.requestTimeoutMs,
);
const verifier = new NativeDrawpileExportVerifier(config);
const publisher = new DrawpileExportPublisher(
  config.producerOrigin,
  config.producerToken,
  config.artifactRoot,
  config.maximumArtifactBytes,
  config.requestTimeoutMs,
);
const worker = new DrawpileExportWorker(database, commands, verifier, publisher);

await Promise.all([
  database.assertAccessBoundary(),
  commands.assertContract(),
  verifier.assertRuntime(),
]);
await writeFile(READINESS_PATH, `${Date.now()}\n`, { mode: 0o600 });

let stopping = false;
let wake: (() => void) | undefined;
const stop = (): void => {
  stopping = true;
  wake?.();
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  while (!stopping) {
    try {
      const handled = await worker.runOnce();
      await writeFile(READINESS_PATH, `${Date.now()}\n`, { mode: 0o600 });
      if (runOnce) break;
      if (handled) continue;
    } catch (error) {
      process.stderr.write(`${JSON.stringify({
        event: "topomare.drawpile_export.cycle_failed",
        errorKind: error instanceof Error ? error.constructor.name : "UnexpectedError",
      })}\n`);
      if (runOnce) throw error;
    }
    if (stopping) break;
    await new Promise<void>((resolve) => {
      wake = resolve;
      const timer = setTimeout(resolve, config.pollMs);
      const previous = wake;
      wake = () => {
        clearTimeout(timer);
        previous();
      };
    });
    wake = undefined;
  }
} finally {
  await rm(READINESS_PATH, { force: true }).catch(() => undefined);
  config.signingKey.fill(0);
  await pool.end();
}
