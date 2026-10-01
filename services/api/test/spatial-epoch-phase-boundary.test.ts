import { describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";

const actorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
const resourceId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d31";
const authorization = { authorization: "Bearer opaque-platform-access-token" };

describe("spatial-epoch migration-phase boundary", () => {
  it("rejects every current spatial read and mutation before it reaches the database", async () => {
    const query = vi.fn(async (): Promise<{ rows: { hierarchy_epoch: number; client_epoch: number }[] }> => {
      throw new Error("disabled spatial-epoch route reached the database");
    });
    const access = {
      check: vi.fn(async () => ({ allowed: true })),
      runAuthorized: vi.fn(async (_request, operation) => operation({
        topomareUserId: actorId,
        permissionKey: "rockdev.admin",
      })),
    };
    const server = createServer({
      pool: { query } as never,
      access: access as never,
      catalogProposals: { submit: vi.fn() } as never,
      catalogEvidenceToken: "catalog-evidence-service-token-000001",
      featureFlags: {
        spatialEpoch: false,
        dgtAcquisition: false,
        discovery: false,
      },
    });

    const requests = [
      { method: "POST", url: "/v8/rockdev/map-packs", payload: {} },
      { method: "POST", url: "/v9/rockdev/map-packs", payload: {} },
      { method: "GET", url: "/v4/rockdev/places" },
      { method: "GET", url: "/v4/rockdev/places/viewport" },
      { method: "GET", url: "/v4/rockdev/places/search" },
      { method: "GET", url: "/v4/rockdev/places/children" },
      { method: "GET", url: "/v4/rockdev/places/parent-candidates" },
      { method: "GET", url: `/v4/rockdev/places/${resourceId}` },
      { method: "GET", url: `/v4/rockdev/places/${resourceId}/mergin-commands` },
      { method: "GET", url: `/v4/rockdev/places/${resourceId}/mergin-commands/${resourceId}` },
      { method: "POST", url: "/v4/rockdev/places/regions", payload: {} },
      { method: "POST", url: "/v4/rockdev/places/point-proposals", payload: {} },
      { method: "POST", url: "/v3/rockdev/place-geometry-previews", payload: {} },
      {
        method: "POST",
        url: `/v3/rockdev/place-geometry-previews/${resourceId}/confirmations`,
        payload: {},
      },
      { method: "POST", url: `/v4/rockdev/places/${resourceId}/boulders`, payload: {} },
      { method: "POST", url: `/v4/rockdev/places/${resourceId}/position`, payload: {} },
      { method: "PATCH", url: `/v4/rockdev/places/${resourceId}/geometry`, payload: {} },
      { method: "POST", url: `/v4/rockdev/places/${resourceId}/transitions`, payload: {} },
      { method: "PATCH", url: `/v4/rockdev/places/${resourceId}/name`, payload: {} },
      { method: "DELETE", url: `/v4/rockdev/places/${resourceId}`, payload: {} },
      { method: "GET", url: `/v4/rockdev/places/${resourceId}/media` },
      { method: "GET", url: `/v4/rockdev/places/${resourceId}/field-projections` },
      {
        method: "POST",
        url: `/v4/rockdev/places/${resourceId}/field-projections/retries`,
        payload: {},
      },
      { method: "POST", url: "/v3/rockdev/place-promotion-snapshots", payload: {} },
      { method: "GET", url: `/v3/rockdev/place-promotion-snapshots/${resourceId}` },
      {
        method: "POST",
        url: `/v3/rockdev/place-promotion-snapshots/${resourceId}/catalog-submission`,
        payload: {},
      },
      { method: "GET", url: `/v5/rockdev/offline/workspace?projectId=${resourceId}` },
      { method: "POST", url: "/v5/rockdev/offline/batches", payload: {} },
      { method: "GET", url: `/v5/rockdev/offline/batches/${resourceId}` },
      { method: "GET", url: "/v5/rockdev/offline/field-project" },
    ] as const;

    try {
      for (const request of requests) {
        const response = await server.inject({ ...request, headers: authorization });
        const retired=(request.method==="PATCH"&&request.url.endsWith("/name"))||
          (request.method==="POST"&&request.url.endsWith("/field-projections/retries"))||
          (request.method==="GET"&&request.url.startsWith("/v5/rockdev/offline/workspace"))||
          (request.method==="GET"&&request.url.startsWith("/v5/rockdev/offline/batches/"))||
          (request.method==="GET"&&request.url==="/v5/rockdev/offline/field-project")||
          (request.method==="POST"&&request.url==="/v5/rockdev/offline/batches");
        expect(response.statusCode, `${request.method} ${request.url}`).toBe(retired?410:503);
        expect(response.json()).toMatchObject({ error: retired?"protocol_retired":"spatial_epoch_disabled" });
      }

      for (const request of [
        { method: "GET", url: "/v2/rockdev/place-field-assignments" },
        { method: "POST", url: "/v2/rockdev/place-field-assignments", payload: {} },
        { method: "POST", url: `/v2/rockdev/place-field-assignments/${resourceId}/revoke`, payload: {} },
      ] as const) {
        const response = await server.inject({ ...request, headers: authorization });
        expect(response.statusCode, `${request.method} ${request.url}`).toBe(410);
        expect(response.json()).toEqual({
          error: "assignment_protocol_retired",
          minimumWorkspaceVersion: 11,
          minimumSyncVersion: 8,
          assignmentDataPurged: true,
        });
      }

      const uploadResponse = await server.inject({
        method: "PUT",
        url: `/v5/rockdev/offline/batches/${resourceId}/objects/${resourceId}`,
        headers: { ...authorization, "content-type": "application/octet-stream" },
        payload: Buffer.from("disabled"),
      });
      expect(uploadResponse.statusCode).toBe(410);
      expect(uploadResponse.json()).toMatchObject({ error: "protocol_retired" });
      expect(query).not.toHaveBeenCalled();
      query.mockResolvedValue({ rows: [{ hierarchy_epoch: 1, client_epoch: 1 }] });
      const bootstrap = await server.inject({ method: "GET", url: "/v4/rockdev/workspace-bootstrap", headers: authorization });
      expect(bootstrap.statusCode).toBe(200);
      expect(bootstrap.headers["cache-control"]).toBe("no-store");
      expect(bootstrap.json()).toMatchObject({ schemaVersion: 4,
        epochs: { hierarchy: 1, activeClients: 1 },
        formats: { workspace: 7, sync: 4, mapCatalog: 4, mapPack: 5 },
        capabilities: { canCreate: false, canTransition: false, canCurate: false } });
      for (const url of ["/v4/rockdev/places/marker-proposals", "/v1/rockdev/sites"]) {
        expect((await server.inject({ method: "POST", url, headers: authorization, payload: {} })).statusCode).toBe(404);
      }
      for (const [method,url] of [
        ["GET","/v1/rockdev/sites"], ["GET",`/v1/rockdev/sites/${resourceId}/media`],
        ["POST",`/v1/rockdev/sites/${resourceId}/transitions`], ["POST",`/v1/rockdev/sites/${resourceId}/boulders`],
        ["GET",`/v1/rockdev/sites/${resourceId}/promotion-readiness`], ["GET",`/v1/rockdev/sites/${resourceId}/promotion-status`],
        ["POST",`/v1/rockdev/sites/${resourceId}/promotion-snapshots`],
        ["GET",`/v1/rockdev/promotion-snapshots/${resourceId}`],
        ["POST",`/v1/rockdev/promotion-snapshots/${resourceId}/catalog-submission`],
      ] as const) {
        expect((await server.inject({ method,url,headers:authorization })).statusCode,`${method} ${url}`).toBe(404);
      }
      expect((await server.inject({ method: "GET", url: "/v1/rockdev/map-catalog", headers: authorization })).statusCode).toBe(404);
      for (const version of [1,2,3]) for (const [method, suffix] of [["POST", ""], ["GET", `/${resourceId}`], ["GET", `/${resourceId}/file`]] as const) {
        expect((await server.inject({ method, url: `/v${version}/rockdev/map-packs${suffix}`, headers: authorization })).statusCode).toBe(404);
      }
      for (const version of [5,6,7]) {
        expect((await server.inject({method:"POST",url:`/v${version}/rockdev/map-packs`,headers:authorization,payload:{}})).statusCode).toBe(404);
      }
      for (const version of [1, 2]) {
        for (const [method, suffix] of [["GET", "workspace"], ["POST", "batches"],
          ["GET", `batches/${resourceId}`], ["PUT", `batches/${resourceId}/objects/${resourceId}`]] as const) {
          const retired = await server.inject({ method, url: `/v${version}/rockdev/offline/${suffix}`,
            headers: authorization });
          expect(retired.statusCode).toBe(404);
        }
      }
      expect((await server.inject({ method: "GET", url: "/v3/rockdev/workspace-bootstrap", headers: authorization })).statusCode).toBe(404);
      expect(query).toHaveBeenCalledTimes(1);
    } finally {
      await server.close();
    }
  });

  it("reports recorded epochs and fresh actor-bound capabilities without a retired-schema fallback", async () => {
    let subject = actorId;
    const permissions = new Set(["rockdev.boulder.add", "rockdev.photo.add"]);
    const check = vi.fn(async ({ permissionKey }: { permissionKey: string }) => ({ allowed: permissions.has(permissionKey) }));
    const query = vi.fn(async () => ({ rows: [{ hierarchy_epoch: 2, client_epoch: 2 }] }));
    const server = createServer({ pool: { query } as never,
      access: { check, runAuthorized: vi.fn(async (_request, operation) => operation({ topomareUserId: subject, permissionKey: "rockdev.view" })) } as never,
      catalogProposals: { submit: vi.fn() } as never, catalogEvidenceToken: "catalog-evidence-service-token-000001",
      featureFlags: { spatialEpoch: true, dgtAcquisition: false, discovery: false },
    });
    const request = () => server.inject({ method: "GET", url: "/v4/rockdev/workspace-bootstrap", headers: authorization });
    try {
      const first = await request();
      expect(first.statusCode).toBe(200);
      expect(first.headers["cache-control"]).toBe("no-store");
      expect(first.json()).toEqual({ schemaVersion: 4, contract: "topomare.rockdev.bootstrap.v4",
        epochs: { hierarchy: 2, activeClients: 2 }, formats: { workspace: 7, sync: 4, mapCatalog: 4, mapPack: 5 },
        capabilities: { canCreate: false, canTransition: false, canCurate: false, canAdmin: false,
          canAddBoulder: true, canAddPhoto: true, canDeleteOwnUnfrozenPhoto: false, canDrawTopo: false },
      });
      expect(check).toHaveBeenCalledTimes(8);
      for (const [input] of check.mock.calls) expect(input).toMatchObject({ userId: actorId, applicationKey: "rockdev" });

      subject = resourceId; permissions.clear(); check.mockClear();
      const revoked = await request();
      expect(Object.values(revoked.json().capabilities)).toEqual(Array(8).fill(false));
      for (const [input] of check.mock.calls) expect(input).toMatchObject({ userId: resourceId });

      permissions.add("rockdev.boulder.add"); permissions.add("rockdev.admin");
      query.mockResolvedValueOnce({ rows: [{ hierarchy_epoch: 2, client_epoch: 1 }] });
      const preparing = await request();
      expect(preparing.json()).toMatchObject({ epochs: { hierarchy: 2, activeClients: 1 },
        capabilities: { canAddBoulder: false, canAdmin: true } });

      query.mockRejectedValueOnce(Object.assign(new Error("missing retirement ledger"), { code: "42P01" }));
      const unavailable = await request();
      expect(unavailable.statusCode).toBe(503);
      expect(unavailable.headers["cache-control"]).toBe("no-store");
      expect(unavailable.json()).toEqual({ error: "workspace_epochs_unavailable" });
      expect(query).toHaveBeenCalledTimes(4);
    } finally { await server.close(); }
  });
});
