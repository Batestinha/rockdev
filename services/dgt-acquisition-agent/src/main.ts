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
    // A fresh agent's first tick only refreshes its catalog. In one-shot mode,
    // finish that preflight before the single queued-work cycle.
    if (runOnce && config.enabled) await agent.refreshCatalog();
    if (!stopping) worked = await agent.tick();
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
