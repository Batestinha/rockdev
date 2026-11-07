import {rm,writeFile} from "node:fs/promises";
import {readPlatformClientSecret} from "../config.js";
import {createDatabasePool} from "../database.js";
import {HttpPlatformMerginServiceWriterProvider} from "../platform-mergin-service-writer-provider.js";
import {PlatformClientCredentialsTokenProvider} from "../platform-service-token-provider.js";
import {loadMerginOfflinePublisherConfig} from "./mergin-offline-publisher-config.js";
import {MerginCeOfflinePublisherTransport} from "./mergin-offline-publisher.js";
import {MerginServiceProjectionPublisher} from "./mergin-service-projection-publisher.js";

const readiness="/tmp/rockdev-mergin-service-projection-ready";
const config=await loadMerginOfflinePublisherConfig();
const pool=createDatabasePool(config.databaseUrl);
const token=new PlatformClientCredentialsTokenProvider({issuer:config.platformIssuer,
  clientId:config.platformClientId,readClientSecret:()=>readPlatformClientSecret(config.platformClientSecretFile),
  timeoutMs:config.requestTimeoutMs});
const leases=new HttpPlatformMerginServiceWriterProvider(config.platformOrigin,()=>token.token(),
  config.requestTimeoutMs);
const publisher=new MerginServiceProjectionPublisher(pool,leases,
  new MerginCeOfflinePublisherTransport(config.merginOrigin,config.requestTimeoutMs),
  config.workerInstanceId,config.recoverySeconds);
let stopping=false,wake:(()=>void)|undefined,cycleStartedAt=Date.now();
const stop=()=>{stopping=true;wake?.();};
process.once("SIGINT",stop);process.once("SIGTERM",stop);
// Readiness says the loop is alive. A cycle legitimately blocks for minutes while it
// waits out the recovery lease of a publication a restart interrupted, so the marker is
// refreshed on a heartbeat during a cycle, and only a cycle stuck beyond the recovery
// window plus a publication lets it go stale (2026-11-07).
const CYCLE_STALL_MS=(config.recoverySeconds+300)*1000;
const beat=async()=>{if(stopping||Date.now()-cycleStartedAt>CYCLE_STALL_MS)return;
  await writeFile(readiness,`${Date.now()}\n`,{mode:0o600}).catch(()=>undefined);};
const heartbeat=setInterval(()=>{void beat();},15_000);heartbeat.unref();
try{
  while(!stopping){
    // Every Mergin version costs the server and its worker a CPU burst, so a
    // backlog drains at the publish cadence instead of back to back (2026-11-07).
    let delayMs=config.pollIntervalMs;
    try{
      cycleStartedAt=Date.now();
      await beat();
      const result=await publisher.runOnce();
      await writeFile(readiness,`${Date.now()}\n`,{mode:0o600});
      if(result.status!=="IDLE")process.stdout.write(`${JSON.stringify({event:"rockdev.service_projection.v6",...result})}\n`);
      if(result.status==="VERIFIED"||result.status==="ECHO_VERIFIED")delayMs=config.publishIntervalMs;
    }catch(error){process.stderr.write(`${JSON.stringify({event:"rockdev.service_projection.cycle_failed",
      errorKind:error instanceof Error?error.constructor.name:"UnexpectedError"})}\n`);}
    if(stopping)break;
    await new Promise<void>(resolve=>{const timer=setTimeout(resolve,delayMs);
      wake=()=>{clearTimeout(timer);resolve();};});wake=undefined;
  }
}finally{await rm(readiness,{force:true}).catch(()=>undefined);await pool.end();}
