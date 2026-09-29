import pg from "pg";
import { writeFile } from "node:fs/promises";
import { loadConfig } from "./config.js";
import { MapPackWorker } from "./worker.js";
import { mapPackQuantumMilliseconds, runMapPackQuantum } from "./quantum.js";

const runOnceValue = process.env.ROCKDEV_HEAVY_RUN_ONCE ?? "false";
if (runOnceValue !== "true" && runOnceValue !== "false") throw new Error("Invalid map-pack run-once setting");
const quantumMilliseconds = mapPackQuantumMilliseconds(process.env.TOPOMARE_WORK_QUANTUM_SECONDS);
const config = await loadConfig(process.env);
const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 2 });
const worker = new MapPackWorker(pool, config);
let stopped = false;

const stop = () => { stopped = true; };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  const heartbeat = async () => {
    await writeFile("/tmp/rockdev-map-pack-ready", new Date().toISOString(), { mode: 0o600 });
  };
  if (runOnceValue === "true") {
    await runMapPackQuantum(worker, {
      milliseconds: quantumMilliseconds, stopped: () => stopped, afterStep: heartbeat,
    });
  } else {
    while (!stopped) {
      const worked = await worker.runOnce();
      await heartbeat();
      if (!worked) await new Promise((resolve) => setTimeout(resolve, config.pollMilliseconds));
    }
  }
} finally {
  await pool.end();
}
