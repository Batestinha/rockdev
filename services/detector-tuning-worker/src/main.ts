import { writeFile, unlink } from "node:fs/promises";
import { loadTuningConfig } from "./config.js";
import { DetectorTuningWorker } from "./worker.js";

const config = await loadTuningConfig(process.env), worker = new DetectorTuningWorker(config);
let stopped = false;
let wake: (() => void) | undefined;
const stop = () => { stopped = true; worker.stop(); wake?.(); };
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, stop);
const readyPath = `${config.temporaryRoot}/ready`;
const refreshHealth = () => writeFile(readyPath, "ready\n", { mode: 0o600 });
await refreshHealth();
// A search can span many bounded native evaluations. Report event-loop liveness
// throughout it; claim leases and native deadlines independently govern progress.
const healthTimer = setInterval(() => { void refreshHealth().catch(() => { process.exitCode = 1; stop(); }); }, 30_000);
try {
  while (!stopped) {
    let worked = false;
    try { worked = await worker.runOnce(); }
    catch (error) {
      const message = error instanceof Error ? error.message : "unknown_failure";
      process.stderr.write(`${JSON.stringify({ event: "detector_tuning_failed",
        code: /^[a-z][a-z0-9_]{0,99}$/u.test(message) ? message : "tuning_worker_failure" })}\n`);
    }
    if (!worked && !stopped) await new Promise<void>(resolve => {
      const timer = setTimeout(() => { wake = undefined; resolve(); }, config.pollMilliseconds);
      wake = () => { clearTimeout(timer); resolve(); };
    });
  }
} finally {
  clearInterval(healthTimer);
  await unlink(readyPath).catch(() => undefined);
}
