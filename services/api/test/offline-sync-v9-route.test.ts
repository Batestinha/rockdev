import {describe,expect,it,vi} from "vitest";
import {createServer} from "../src/server.js";
const endpoints=[{method:"POST" as const,url:"/v9/rockdev/offline/batches"},
  {method:"GET" as const,url:"/v9/rockdev/offline/batches/018fd3dd-7f55-7c33-b2c7-66c6f7f14d01"},
  {method:"GET" as const,url:"/v12/rockdev/offline/workspace"}];

describe("offline sync v9 rollout boundary",()=>{
  it.each(endpoints)("keeps $method $url closed until its release flag is enabled",async(endpoint)=>{
    const query=vi.fn(async()=>{throw new Error("disabled v9 route reached the database");});
    const server=createServer({logger:false,pool:{query} as never,
      access:{runAuthorized:vi.fn(async(_request,operation)=>operation({
        topomareUserId:"018fd3dd-7f55-7c33-b2c7-66c6f7f14d01",
        credentialKind:"BROWSER_SESSION"}))} as never,
      catalogProposals:{} as never,catalogEvidenceToken:"catalog-evidence-service-token-000001",
      featureFlags:{spatialEpoch:true,dgtAcquisition:false,discovery:false,offlineSyncV9:false}});
    try{
      const response=await server.inject({...endpoint,
        headers:{cookie:"session=fixture",origin:"https://rockdev.topomare.de",
          "x-topomare-csrf":"fixture-csrf","content-type":"application/json"},
        ...(endpoint.method==="POST"?{payload:{}}:{})});
      expect(response.statusCode).toBe(503);
      expect(response.json()).toEqual({error:"offline_sync_v9_disabled"});
      expect(query).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
  it.each(endpoints)("requires a live browser session for $method $url when enabled",async(endpoint)=>{
    const query=vi.fn(async()=>{throw new Error("bearer reached v9 database");});
    const server=createServer({logger:false,pool:{query} as never,
      access:{runAuthorized:vi.fn(async(_request,operation)=>operation({
        topomareUserId:"018fd3dd-7f55-7c33-b2c7-66c6f7f14d01",
        credentialKind:"BEARER"}))} as never,
      catalogProposals:{} as never,catalogEvidenceToken:"catalog-evidence-service-token-000001",
      featureFlags:{spatialEpoch:true,dgtAcquisition:false,discovery:false,offlineSyncV9:true}});
    try{
      const response=await server.inject({...endpoint,
        headers:{authorization:"Bearer fixture-token","content-type":"application/json"},
        ...(endpoint.method==="POST"?{payload:{}}:{})});
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({error:"browser_session_required"});
      expect(query).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
});
