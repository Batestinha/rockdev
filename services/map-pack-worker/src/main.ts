import pg from "pg";
import { writeFile } from "node:fs/promises";
import { loadConfig } from "./config.js";
import { MapPackWorker } from "./worker.js";

const config = await loadConfig(process.env);
const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 2 });
const worker = new MapPackWorker(pool, config);
let stopped = false;

const stop = () => { stopped = true; };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  while (!stopped) {
    const worked = await worker.runOnce();
    await writeFile("/tmp/rockdev-map-pack-ready", new Date().toISOString(), { mode: 0o600 });
    if (process.env.ROCKDEV_HEAVY_RUN_ONCE === "true") break;
    if (!worked) await new Promise((resolve) => setTimeout(resolve, config.pollMilliseconds));
  }
} finally {
  await pool.end();
}
