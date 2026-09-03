import { loadConfig } from "./config.js";
import { DgtAcquisitionAgent, sanitizedFailureCode } from "./agent.js";
import { writeFile } from "node:fs/promises";

const config = await loadConfig();
const agent = new DgtAcquisitionAgent(config);
await agent.initialize();
const readinessPath = "/tmp/rockdev-dgt-acquisition-agent-ready";
await writeFile(readinessPath, "ready\n", { mode: 0o600 });

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { stopping = true; });
}

while (!stopping) {
  let worked = false;
  try { worked = await agent.tick(); }
  catch (error) {
    // Never log provider bodies, URLs, credentials, cookies, grants, leases, or filesystem paths.
    console.error(JSON.stringify({ event: "dgt_agent_tick_failed", code: sanitizedFailureCode(error) }));
  }
  await writeFile(readinessPath, "ready\n", { mode: 0o600 });
  if (!worked && !stopping) {
    await new Promise((resolve) => setTimeout(resolve, config.pollMilliseconds));
  }
}
