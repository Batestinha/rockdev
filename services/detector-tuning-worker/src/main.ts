import { loadTuningConfig } from "./config.js";
import { DetectorTuningWorker } from "./worker.js";

const config = await loadTuningConfig(process.env), worker = new DetectorTuningWorker(config);
let stopped = false;
let wake: (() => void) | undefined;
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { stopped = true; worker.stop(); wake?.(); });
while (!stopped) {
  let worked = false;
  try { worked = await worker.runOnce(); }
  catch (error) { process.stderr.write(`${JSON.stringify({ event: "detector_tuning_failed", code: error instanceof Error ? error.message : "unknown_failure" })}\n`); }
  if (!worked && !stopped) await new Promise<void>(resolve => {
    const timer = setTimeout(() => { wake = undefined; resolve(); }, config.pollMilliseconds);
    wake = () => { clearTimeout(timer); resolve(); };
  });
}
