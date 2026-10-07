import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";
import { Google3DLoadService } from "../src/rockdev/google-3d-load-service.js";

afterEach(() => vi.restoreAllMocks());
describe("Google 3D load boundary", () => {
  it('offers authenticated no-store usage hints without leasing a key or breaking old clients',async()=>{
    const status=vi.spyOn(Google3DLoadService.prototype,'status').mockResolvedValue({allowed:false,period:'DAY',resetsAt:'2030-01-01T00:00:00.000Z'});
    const reserve=vi.spyOn(Google3DLoadService.prototype,'reserve');
    const actor={topomareUserId:'05dfbe71-f768-49fa-bb7a-acfa39d8e420'};
    const access={runAuthorized:vi.fn(async(_input,operation)=>operation(actor))};
    const providerAccounts={list:vi.fn(async()=>({selectionRevision:7,preferredAccountId:null,accounts:[]})),lease:vi.fn(),observe:vi.fn()};
    const server=createServer({pool:{} as never,access:access as never,providerAccounts:providerAccounts as never,
      catalogProposals:{} as never,catalogEvidenceToken:'test-catalog-token'});
    const url='/v1/rockdev/maps/google-3d/configuration',headers={host:'rockdev.topomare.de',cookie:'platform_session=test'};
    try{
      expect((await server.inject({method:'GET',url:url+'?version=2'})).statusCode).toBe(401);
      expect(status).not.toHaveBeenCalled();
      expect((await server.inject({method:'GET',url,headers})).json()).toEqual({selectionRevision:7,available:false});
      expect(status).not.toHaveBeenCalled();
      const result=await server.inject({method:'GET',url:url+'?version=2',headers});
      expect(result.statusCode).toBe(200);expect(result.headers['cache-control']).toContain('no-store');
      expect(result.json()).toEqual({selectionRevision:7,available:false,allowance:{allowed:false,period:'DAY',resetsAt:'2030-01-01T00:00:00.000Z'}});
      expect((await server.inject({method:'GET',url:url+'?version=999',headers})).statusCode).toBe(400);
      status.mockRejectedValue(new Error('database unavailable'));
      expect((await server.inject({method:'GET',url:url+'?version=2',headers})).statusCode).toBe(503);
      expect(reserve).not.toHaveBeenCalled();expect(providerAccounts.lease).not.toHaveBeenCalled();
    }finally{await server.close();}
  });

  it("requires authentication, browser CSRF evidence and an exact empty request", async () => {
    const reserve = vi.spyOn(Google3DLoadService.prototype, "reserve").mockResolvedValue({ allowed: true });
    const actor = { topomareUserId: "05dfbe71-f768-49fa-b77a-acfa39d8e420" };
    const access = { runAuthorized: vi.fn(async (_input, operation) => operation(actor)) };
    const server = createServer({ pool: {} as never, access: access as never,
      catalogProposals: {} as never, catalogEvidenceToken: "test-catalog-token" });
    const url = "/v1/rockdev/maps/google-3d/loads";
    const headers = { host: "rockdev.topomare.de", cookie: "platform_session=test" };
    try {
      expect((await server.inject({ method: "POST", url, payload: {} })).statusCode).toBe(401);
      expect((await server.inject({ method: "POST", url, headers, payload: {} })).statusCode).toBe(403);
      const authenticated = { ...headers, origin: "https://rockdev.topomare.de", "x-topomare-csrf": "test" };
      expect((await server.inject({ method: "POST", url, headers: authenticated, payload: { limit: 99999 } })).statusCode).toBe(400);
      expect(reserve).not.toHaveBeenCalled();
      const result = await server.inject({ method: "POST", url, headers: authenticated, payload: {} });
      expect(result.statusCode).toBe(201); expect(result.json()).toEqual({ allowed: true });
      expect(result.headers["cache-control"]).toBe("no-store");
      expect(reserve).toHaveBeenCalledWith(actor.topomareUserId);
      expect(access.runAuthorized.mock.calls.at(-1)?.[0]).toMatchObject({ permissionKey: "rockdev.view", method: "POST", path: url });
      reserve.mockResolvedValue({ allowed: false, period: "DAY", resetsAt: "2030-01-01T00:00:00.000Z" });
      expect((await server.inject({ method: "POST", url, headers: authenticated, payload: {} })).statusCode).toBe(429);
      reserve.mockRejectedValue(new Error("test database unavailable"));
      expect((await server.inject({ method: "POST", url, headers: authenticated, payload: {} })).statusCode).toBe(503);
    } finally { await server.close(); }
  });
});
