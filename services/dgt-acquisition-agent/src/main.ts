import { loadConfig } from "./config.js";
import { DgtAcquisitionAgent, sanitizedFailureCode } from "./agent.js";
import { writeFile } from "node:fs/promises";

const config = await loadConfig();
const agent = new DgtAcquisitionAgent(config);
const runOnceValue = process.env.ROCKDEV_HEAVY_RUN_ONCE ?? "false";
if (runOnceValue !== "true" && runOnceValue !== "false") {
  throw new Error("ROCKDEV_HEAVY_RUN_ONCE must be exactly true or false");
}
const runOnce = runOnceValue === "true";
const workJob = process.env.TOPOMARE_WORK_JOB;
if (workJob !== undefined &&
    !["rockdev-acquisition", "rockdev-source-refresh"].includes(workJob)) {
  throw new Error("TOPOMARE_WORK_JOB is not an allowed DGT agent job");
}
if (runOnce && workJob === undefined) {
  throw new Error("bounded DGT work requires TOPOMARE_WORK_JOB");
}
await agent.initialize();
const readinessPath = "/tmp/rockdev-dgt-acquisition-agent-ready";
await writeFile(readinessPath, "ready\n", { mode: 0o600 });

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { stopping = true; });
}

while (!stopping) {
  let worked = false;
  try {
    // Acquisition work always starts from current provider metadata. The
    // catalog-only light job exits after recording its immutable observation.
    if (runOnce && config.enabled) await agent.refreshCatalog();
    if (!stopping && workJob !== "rockdev-source-refresh") worked = await agent.tick();
  }
  catch (error) {
    // Never log provider bodies, URLs, credentials, cookies, grants, leases, or filesystem paths.
    console.error(JSON.stringify({ event: "dgt_agent_tick_failed", code: sanitizedFailureCode(error) }));
    if (runOnce) throw error;
  }
  await writeFile(readinessPath, "ready\n", { mode: 0o600 });
  if (runOnce) break;
  if (!worked && !stopping) {
    await new Promise((resolve) => setTimeout(resolve, config.pollMilliseconds));
  }
}
