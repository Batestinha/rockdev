import {rm,writeFile} from "node:fs/promises";
import {readPlatformClientSecret} from "../config.js";
import {createDatabasePool} from "../database.js";
import {HttpPlatformMerginServiceWriterProvider} from "../platform-mergin-service-writer-provider.js";
import {PlatformClientCredentialsTokenProvider} from "../platform-service-token-provider.js";
import {loadMerginOfflinePublisherConfig} from "./mergin-offline-publisher-config.js";
import {MerginCeOfflinePublisherTransport} from "./mergin-offline-publisher.js";
import {MerginServiceProjectionPublisher} from "./mergin-service-projection-publisher.js";
import {echoAllowed,readInteractiveState} from "./interactive-pace.js";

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
// Echo verification only reads Mergin, so a backlog of echoes drains at the poll cadence on its
// own track. Publications keep their cadence, and an echo that cannot be verified backs off
// (1 min doubling to 1 h) instead of failing every cycle; neither track ever holds the other
// back (2026-11-09: one unverifiable version stopped every echo for six weeks).
// A backlog of echoes downloads one field package per version, which costs the Mergin server
// and its database a steady CPU load; it drains at full speed only while nobody uses the apps
// and at one version per interactiveEchoIntervalMs while someone does (2026-11-09).
let lastPublicationAt=0,echoNotBefore=0,echoBackoffMs=0,lastEchoAt=0;
const log=(event:string,detail:Record<string,unknown>)=>process.stdout.write(`${JSON.stringify({event,...detail})}\n`);
try{
  while(!stopping){
    let delayMs=config.pollIntervalMs;
    try{
      cycleStartedAt=Date.now();
      await beat();
      let echoed=false;
      const interactive=await readInteractiveState(config.interactiveStateFile);
      if(Date.now()>=echoNotBefore&&echoAllowed(interactive,lastEchoAt,config.interactiveEchoIntervalMs)){
        try{
          const echo=await publisher.verifyNextEcho();
          echoBackoffMs=0;
          if(echo){echoed=true;lastEchoAt=Date.now();log("rockdev.service_projection.v6",echo);}
        }catch(error){
          echoBackoffMs=Math.min(Math.max(echoBackoffMs*2,60_000),3_600_000);
          echoNotBefore=Date.now()+echoBackoffMs;
          process.stderr.write(`${JSON.stringify({event:"rockdev.service_projection.echo_failed",
            errorKind:error instanceof Error?error.constructor.name:"UnexpectedError",
            message:error instanceof Error?error.message.slice(0,200):undefined,retryInMs:echoBackoffMs})}\n`);
        }
      }
      // Every Mergin version costs the server and its worker a CPU burst, so a
      // backlog drains at the publish cadence instead of back to back (2026-11-07).
      const publishDueInMs=lastPublicationAt+config.publishIntervalMs-Date.now();
      if(publishDueInMs<=0){
        const result=await publisher.publishNext();
        if(result.status!=="IDLE")log("rockdev.service_projection.v6",result);
        if(result.status==="VERIFIED")lastPublicationAt=Date.now();
      }else if(!echoed)delayMs=Math.min(Math.max(publishDueInMs,config.pollIntervalMs),config.publishIntervalMs);
      await writeFile(readiness,`${Date.now()}\n`,{mode:0o600});
    }catch(error){process.stderr.write(`${JSON.stringify({event:"rockdev.service_projection.cycle_failed",
      errorKind:error instanceof Error?error.constructor.name:"UnexpectedError"})}\n`);}
    if(stopping)break;
    await new Promise<void>(resolve=>{const timer=setTimeout(resolve,delayMs);
      wake=()=>{clearTimeout(timer);resolve();};});wake=undefined;
  }
}finally{await rm(readiness,{force:true}).catch(()=>undefined);await pool.end();}
