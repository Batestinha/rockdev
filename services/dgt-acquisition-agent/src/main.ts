import {PipelineIoGate} from '@topomare/rockdev-contracts/pipeline-io';
import { loadConfig } from "./config.js";
import { DgtAcquisitionAgent, sanitizedFailureCode } from "./agent.js";
import { writeFile } from "node:fs/promises";
import { dgtQuantumMilliseconds, runDgtQuantum } from "./quantum.js";

const config = await loadConfig();
const agent = new DgtAcquisitionAgent(config);
const runOnceValue = process.env.ROCKDEV_HEAVY_RUN_ONCE ?? "false";
if (runOnceValue !== "true" && runOnceValue !== "false") {
  throw new Error("ROCKDEV_HEAVY_RUN_ONCE must be exactly true or false");
}
const runOnce = runOnceValue === "true";
const quantumMilliseconds = dgtQuantumMilliseconds(process.env.TOPOMARE_WORK_QUANTUM_SECONDS);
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
// Network-safe provider work can legitimately span many paced requests. Keep
// container health factual while the event loop is still making progress.
const readinessHeartbeat = setInterval(() => {
  void writeFile(readinessPath, "ready\n", { mode: 0o600 }).catch(() => undefined);
}, 30_000);
readinessHeartbeat.unref();

const ioGate=new PipelineIoGate();
const pipeline=runOnce&&process.env.ROCKDEV_PIPELINE_MEMBER==='true';
// A download-only throttle can recover in the same quantum. Once bulk
// admission closes too, release the pair at the next file boundary.
const yielding=()=>pipeline&&!ioGate.allowed('bulk');
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { stopping = true; });
}

while (!stopping) {
  let worked = false;
  try {
    const started = performance.now();
    // Catalog refresh has its own light admission. Frozen acquisition inventories
    // retain their reviewed metadata without refetching the catalog each quantum.
    if (runOnce && config.enabled && workJob === "rockdev-source-refresh") await agent.refreshCatalog();
    if (!stopping && workJob !== "rockdev-source-refresh") {
      if (runOnce) {
        const remaining = Math.max(0, quantumMilliseconds - (performance.now() - started));
        // An explicit admission exhausted by catalog work must not start a file.
        if (quantumMilliseconds === 0 || remaining > 0) await runDgtQuantum({tick:stop=>agent.tick(()=>stop()||!ioGate.allowed('download')),waitingForResources:()=>agent.waitingForResources()}, {
          milliseconds: remaining,
          stopped: () => stopping||yielding(),
          waitForWork:pipeline,
          afterStep: () => writeFile(readinessPath, "ready\n", { mode: 0o600 }),
        });
      } else worked = await agent.tick(() => stopping||!ioGate.allowed('download'));
    }
  }
  catch (error) {
    // Never log provider bodies, URLs, credentials, cookies, grants, leases, or filesystem paths.
    console.error(JSON.stringify({ event: "dgt_agent_tick_failed", code: sanitizedFailureCode(error) }));
    if (runOnce) {
      // The scheduler sees failure and applies bounded backoff. Do not dump
      // raw exception stacks (provider URLs or credentials may be in them).
      console.log(JSON.stringify({schemaVersion:'topomare.worker-result.v1',outcome:'failed',
        reason:sanitizedFailureCode(error),retryAt:null}));
      process.exitCode=1;
      break;
    }
  }
  await writeFile(readinessPath, "ready\n", { mode: 0o600 });
  if (runOnce) break;
  if (!worked && !stopping) {
    await new Promise((resolve) => setTimeout(resolve, config.pollMilliseconds));
  }
}

clearInterval(readinessHeartbeat);
const deferred=agent.waitingForResources()||yielding()||!ioGate.allowed('download');
if(runOnce&&!process.exitCode)console.log(JSON.stringify({schemaVersion:'topomare.worker-result.v1',
 outcome:deferred?'deferred':'progressed',
 reason:agent.waitingForResources()?'storage_or_io_wait':deferred?'io_pressure':'acquisition_progress',
 retryAt:deferred?new Date(Date.now()+30000).toISOString():null}));
