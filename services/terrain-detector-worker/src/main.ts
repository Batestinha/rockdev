import { writeFile } from "node:fs/promises";
import { loadConfig } from "./config.js";
import { TerrainDetectorWorker } from "./worker.js";

const config = await loadConfig(process.env);
const worker = new TerrainDetectorWorker(config);
let stopped = false;
const stop = () => { stopped = true; };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

while (!stopped) {
  const worked = await worker.runOnce();
  await writeFile("/tmp/rockdev-terrain-detector-ready", new Date().toISOString(), { mode: 0o600 });
  if (!worked) await new Promise((resolve) => setTimeout(resolve, config.pollMilliseconds));
}
