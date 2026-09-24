import {describe,expect,it,vi} from "vitest";
import {createServer} from "../src/server.js";

describe("retired field mutation routes",()=>{
  it("closes old writes before they can reach authorization or storage",async()=>{
    const pool={query:vi.fn()},access={runAuthorized:vi.fn()};
    const server=createServer({pool:pool as never,access:access as never,
      catalogProposals:{submit:vi.fn()} as never,
      catalogEvidenceToken:"catalog-evidence-service-token-000001"});
    const id="11111111-1111-4111-8111-111111111111";
    try{
      for(const [method,url] of [
        ["PATCH",`/v4/rockdev/places/${id}/name`],
        ["PATCH",`/v5/rockdev/places/${id}/characteristics`],
        ["POST",`/v4/rockdev/places/${id}/field-projections/retries`],
        ["PATCH",`/v6/rockdev/topo-problems/${id}`],
        ["POST",`/v1/rockdev/topo-lines/${id}/metadata`],
        ["POST",`/v1/rockdev/photos/${id}/topo`],
        ["POST",`/v1/rockdev/drawing-documents/${id}/lines`],
        ["PATCH",`/v2/rockdev/topo-lines/${id}/characteristics`],
        ["POST","/v7/rockdev/offline/batches"],
        ["PUT",`/v7/rockdev/offline/batches/${id}/objects/${id}`],
        ["GET","/v5/rockdev/offline/field-project"],
        ["GET","/v6/rockdev/offline/field-project"],
        ["GET","/v7/rockdev/offline/workspace"],
        ["GET",`/v5/rockdev/offline/batches/${id}`],
        ["GET",`/v6/rockdev/offline/batches/${id}`],
        ["GET",`/v7/rockdev/offline/batches/${id}`],
      ] as const){
        const response=await server.inject({method,url,payload:{}});
        expect(response.statusCode,`${method} ${url}`).toBe(410);
        expect(response.json()).toMatchObject({error:"protocol_retired",
          minimumWorkspaceVersion:11,minimumSyncVersion:8});
      }
      expect(access.runAuthorized).not.toHaveBeenCalled();
      expect(pool.query).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
});
