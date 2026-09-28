import { afterEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { createNationalMapPack, loadNationalMapPack } from "../src/national-map-pack-api.js";
import { mountedRoutingResponse, replacePortableRouting, PORTABLE_ROUTING_CACHE } from "../src/portable-map-registry.js";

vi.mock("@topomare/rockdev-web-ui",()=>({apiRequest:vi.fn()}));
const id="00000000-0000-4000-8000-000000000001",other="00000000-0000-4000-8000-000000000002";
const input={schemaVersion:5 as const,requestId:id,catalogVersion:"national-test",bounds:{west:-8.63,south:41.14,east:-8.61,north:41.16},maximumZoom:14,sourceIds:["ortofotos"],includeRouting:false,layerIds:[]};
const status={schemaVersion:5 as const,packId:id,requestId:id,state:"QUEUED" as const,catalogVersion:input.catalogVersion,bounds:input.bounds,
  completedFiles:0,totalFiles:3,requestedAt:"2026-09-14T00:00:00.000Z",expiresAt:null,fileName:null,sha256:null,byteSize:0,failureCode:null};
afterEach(()=>{vi.unstubAllGlobals();vi.resetAllMocks();});

describe("national download transport and mounted routing",()=>{
  it("binds current receipts to the exact request and rejects crossed, stale and oversized responses",async()=>{
    const api=vi.mocked(apiRequest);
    api.mockResolvedValueOnce(new Response(JSON.stringify(status)));
    expect(await createNationalMapPack(input)).toEqual(status);
    expect(api).toHaveBeenCalledWith("/v5/rockdev/map-packs",expect.objectContaining({method:"POST"}));
    expect(JSON.parse(api.mock.calls[0]![1]!.body as string)).toEqual(input);
    for(const changed of [{...status,requestId:other},{...status,catalogVersion:"foreign"},{...status,bounds:{...status.bounds,east:-8.60}}]) {
      api.mockResolvedValueOnce(new Response(JSON.stringify(changed)));
      await expect(createNationalMapPack(input)).rejects.toThrow(/different request/);
    }
    api.mockResolvedValueOnce(new Response(JSON.stringify({...status,packId:other})));
    await expect(loadNationalMapPack(status)).rejects.toThrow(/different request/);
    api.mockResolvedValueOnce(new Response(JSON.stringify(status)));
    await expect(loadNationalMapPack({...status,completedFiles:1})).rejects.toThrow(/older progress/);
    api.mockResolvedValueOnce(new Response(" ".repeat(32_769)));
    await expect(loadNationalMapPack(status)).rejects.toThrow(/size limit/);
  });

  it("reports gateway errors without exposing HTML and rejects malformed success",async()=>{
    const api=vi.mocked(apiRequest);
    api.mockResolvedValueOnce(new Response("<!DOCTYPE html><h1>Bad gateway</h1>",{status:502}));
    await expect(createNationalMapPack({...input,schemaVersion:7,layerIds:["lneg-geological-sheets"]})).rejects.toThrow("HTTP 502");
    api.mockResolvedValueOnce(new Response("invalid success"));
    await expect(createNationalMapPack({...input,schemaVersion:7,layerIds:["lneg-geological-sheets"]})).rejects.toThrow("response is invalid");
    api.mockResolvedValueOnce(new Response(JSON.stringify({message:"The source is unavailable"}),{status:503}));
    await expect(createNationalMapPack({...input,schemaVersion:7,layerIds:["lneg-geological-sheets"]})).rejects.toThrow("The source is unavailable");
  });

  it("keeps the mounted routing set through an interrupted replacement and clears it when a pack has no routing",async()=>{
    const stores=new Map<string,Map<string,Response>>(); let fail=false;
    const storage={
      keys:async()=>[...stores.keys()],delete:async(name:string)=>stores.delete(name),
      open:async(name:string)=>{
        let store=stores.get(name);if(!store){store=new Map();stores.set(name,store);}
        return {match:async(url:string)=>store!.get(url)?.clone(),put:async(url:string,response:Response)=>{
          if(fail&&name.endsWith("b".repeat(64)))throw new Error("Storage full");store!.set(url,response.clone());
        }};
      },
    };
    vi.stubGlobal("caches",storage);
    const url="https://example.invalid/graph.pbf";
    await replacePortableRouting("a".repeat(64),[{url,body:new Blob(["first"])}]);
    expect(await (await mountedRoutingResponse(url))?.text()).toBe("first");
    fail=true;
    await expect(replacePortableRouting("b".repeat(64),[{url,body:new Blob(["second"])}])).rejects.toThrow(/Storage full/);
    expect(await (await mountedRoutingResponse(url))?.text()).toBe("first");
    fail=false;
    await replacePortableRouting("b".repeat(64),[{url,body:new Blob(["second"])}]);
    expect(await (await mountedRoutingResponse(url))?.text()).toBe("second");
    expect([...stores.keys()].filter(k=>k.startsWith(`${PORTABLE_ROUTING_CACHE}:`))).toHaveLength(1);
    await replacePortableRouting("c".repeat(64),[]);
    expect(await mountedRoutingResponse(url)).toBeUndefined();
  });
});
