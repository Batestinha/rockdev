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
const pipeline=process.env.ROCKDEV_PIPELINE_MEMBER==='true';
const quantum=Number(process.env.TOPOMARE_WORK_QUANTUM_SECONDS??780);
if(!Number.isInteger(quantum)||quantum<60||quantum>86400)throw Error('Invalid worker quantum');
const deadline=performance.now()+Math.min(780,quantum)*1000-60000;
const ready=()=>writeFile('/tmp/rockdev-terrain-detector-ready',new Date().toISOString(),{mode:0o600});
await ready();
const heartbeat=setInterval(()=>{void ready().catch(()=>undefined);},30000);heartbeat.unref();
let progressed=false;
let stopped = false;
let idle = 0;
// A pipeline member with nothing to scan backs off (5 s doubling to 60 s): each idle
// poll runs the API's scan planning queries. Work found resets the wait.
const idleWait=(ticks:number)=>Math.min(60_000,5_000*2**Math.max(0,ticks-1));
const stop = () => { stopped = true; worker.requestStop(); };
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

while (!stopped&&(!runOnce||performance.now()<deadline)) {
  if(retentionOnly){const cleaned=await worker.cleanupScratch();process.stdout.write(JSON.stringify(cleaned)+'\n');if(!cleaned.jobs)break;continue;}
  const worked = await worker.runOnce();
  progressed=progressed||worked;await ready();
  if(runOnce&&!pipeline)break;
  idle=worked?0:idle+1;
  if(!worked||worker.waitingForResources){
    const until=performance.now()+(!pipeline?config.pollMilliseconds:worker.waitingForResources?5000:idleWait(idle));
    while(!stopped&&performance.now()<until&&(!runOnce||performance.now()<deadline))
      await new Promise(resolve=>setTimeout(resolve,Math.min(1000,until-performance.now())));
  }
}

clearInterval(heartbeat);
if(runOnce)console.log(JSON.stringify({schemaVersion:'topomare.worker-result.v1',outcome:worker.waitingForResources?'deferred':progressed?'progressed':'idle',
 reason:worker.waitingForResources?'io_pressure':progressed?'scan_progress':'no_ready_input',retryAt:worker.waitingForResources?new Date(Date.now()+30000).toISOString():null}));
