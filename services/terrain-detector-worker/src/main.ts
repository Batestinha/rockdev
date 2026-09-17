import { writeFile } from "node:fs/promises";
import { loadConfig } from "./config.js";
import { DiscoveryWorker } from "./worker.js";

const config = await loadConfig(process.env);
const worker = new DiscoveryWorker(config);
const retentionOnly=process.argv.slice(2).join(' ')==='--retention-only';
if(process.argv.length>2&&!retentionOnly)throw Error('Unsupported detector worker arguments');
const runOnceValue = process.env.ROCKDEV_HEAVY_RUN_ONCE ?? "false";
if (runOnceValue !== "true" && runOnceValue !== "false") {
  throw new Error("ROCKDEV_HEAVY_RUN_ONCE must be exactly true or false");
}
const runOnce = runOnceValue === "true";
let stopped = false;
const stop = () => { stopped = true; worker.requestStop(); };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

while (!stopped) {
  if(retentionOnly){const cleaned=await worker.cleanupScratch();process.stdout.write(JSON.stringify(cleaned)+'\n');if(!cleaned.jobs)break;continue;}
  const worked = await worker.runOnce();
  await writeFile("/tmp/rockdev-terrain-detector-ready", new Date().toISOString(), { mode: 0o600 });
  if (runOnce) break;
  if (!worked) await new Promise((resolve) => setTimeout(resolve, config.pollMilliseconds));
}
