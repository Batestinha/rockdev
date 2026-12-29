import {expect, it, vi} from "vitest";

const gate=vi.hoisted(()=>({open:true}));
const step=vi.hoisted(()=>vi.fn(async()=>{gate.open=false;return true;}));
vi.mock("@topomare/rockdev-contracts/pipeline-io",()=>({
  PipelineIoGate:class {allowed(){return gate.open;}},
}));
vi.mock("node:fs/promises",()=>({writeFile:async()=>{}}));
vi.mock("./config.js",()=>({loadConfig:async()=>({enabled:true})}));
vi.mock("./agent.js",()=>({DgtAcquisitionAgent:class {
  async initialize(){}
  tick=step;
  waitingForResources(){return false;}
}}));

it("returns the paired slot at a file boundary with no second claim",async()=>{
  vi.stubEnv("ROCKDEV_HEAVY_RUN_ONCE","true");
  vi.stubEnv("ROCKDEV_PIPELINE_MEMBER","true");
  vi.stubEnv("TOPOMARE_WORK_JOB","rockdev-acquisition");
  vi.stubEnv("TOPOMARE_WORK_QUANTUM_SECONDS","780");
  const log=vi.spyOn(console,"log").mockImplementation(()=>{});
  const once=vi.spyOn(process,"once");
  try{
    await import("./main.js");
    expect(step).toHaveBeenCalledOnce();
    expect(JSON.parse(log.mock.calls.at(-1)![0])).toMatchObject({outcome:"deferred",reason:"io_pressure"});
  }finally{
    for(const [name,fn] of once.mock.calls) if(name==="SIGTERM"||name==="SIGINT")process.off(name,fn);
    once.mockRestore();log.mockRestore();vi.unstubAllEnvs();
  }
});
