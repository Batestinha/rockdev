import { describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";

const actorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
const resourceId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d31";
const authorization = { authorization: "Bearer opaque-platform-access-token" };

describe("spatial-epoch migration-phase boundary", () => {
  it("rejects every v2 spatial read and mutation before it reaches the database", async () => {
    const query = vi.fn(() => {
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
        detectorGeneration: false,
        lnegExperiment: false,
      },
    });

    const requests = [
      { method: "POST", url: "/v2/rockdev/map-packs", payload: {} },
      { method: "GET", url: `/v2/rockdev/map-packs/${resourceId}` },
      { method: "GET", url: `/v2/rockdev/map-packs/${resourceId}/file` },
      { method: "GET", url: "/v2/rockdev/places" },
      { method: "GET", url: "/v2/rockdev/places/viewport" },
      { method: "GET", url: "/v2/rockdev/places/parent-candidates" },
      { method: "GET", url: `/v2/rockdev/places/${resourceId}` },
      { method: "GET", url: `/v2/rockdev/places/${resourceId}/mergin-commands` },
      { method: "GET", url: `/v2/rockdev/places/${resourceId}/mergin-commands/${resourceId}` },
      { method: "POST", url: "/v2/rockdev/places/regions", payload: {} },
      { method: "POST", url: "/v2/rockdev/places/marker-proposals", payload: {} },
      { method: "POST", url: "/v2/rockdev/places/point-proposals", payload: {} },
      { method: "POST", url: "/v2/rockdev/place-geometry-previews", payload: {} },
      {
        method: "POST",
        url: `/v2/rockdev/place-geometry-previews/${resourceId}/confirmations`,
        payload: {},
      },
      { method: "POST", url: `/v2/rockdev/places/${resourceId}/boulders`, payload: {} },
      { method: "POST", url: `/v2/rockdev/places/${resourceId}/position`, payload: {} },
      { method: "PATCH", url: `/v2/rockdev/places/${resourceId}/geometry`, payload: {} },
      { method: "POST", url: `/v2/rockdev/places/${resourceId}/transitions`, payload: {} },
      { method: "PATCH", url: `/v2/rockdev/places/${resourceId}/name`, payload: {} },
      { method: "DELETE", url: `/v2/rockdev/places/${resourceId}`, payload: {} },
      { method: "GET", url: `/v2/rockdev/places/${resourceId}/media` },
      { method: "GET", url: `/v2/rockdev/places/${resourceId}/field-projections` },
      {
        method: "POST",
        url: `/v2/rockdev/places/${resourceId}/field-projections/retries`,
        payload: {},
      },
      { method: "POST", url: "/v2/rockdev/place-promotion-snapshots", payload: {} },
      { method: "GET", url: `/v2/rockdev/place-promotion-snapshots/${resourceId}` },
      {
        method: "POST",
        url: `/v2/rockdev/place-promotion-snapshots/${resourceId}/catalog-submission`,
        payload: {},
      },
      { method: "GET", url: `/v3/rockdev/offline/workspace?projectId=${resourceId}` },
      { method: "POST", url: "/v3/rockdev/offline/batches", payload: {} },
      { method: "GET", url: `/v3/rockdev/offline/batches/${resourceId}` },
      { method: "GET", url: "/v3/rockdev/offline/field-project" },
      { method: "POST", url: "/v2/rockdev/place-field-assignments", payload: {} },
      {
        method: "POST",
        url: `/v2/rockdev/place-field-assignments/${resourceId}/revoke`,
        payload: {},
      },
    ] as const;

    try {
      for (const request of requests) {
        const response = await server.inject({ ...request, headers: authorization });
        expect(response.statusCode, `${request.method} ${request.url}`).toBe(503);
        expect(response.json()).toEqual({ error: "spatial_epoch_disabled" });
      }

      const uploadResponse = await server.inject({
        method: "PUT",
        url: `/v3/rockdev/offline/batches/${resourceId}/objects/${resourceId}`,
        headers: { ...authorization, "content-type": "application/octet-stream" },
        payload: Buffer.from("disabled"),
      });
      expect(uploadResponse.statusCode).toBe(503);
      expect(uploadResponse.json()).toEqual({ error: "spatial_epoch_disabled" });
      const bootstrap = await server.inject({ method: "GET", url: "/v3/rockdev/workspace-bootstrap", headers: authorization });
      expect(bootstrap.statusCode).toBe(200);
      expect(bootstrap.headers["cache-control"]).toBe("no-store");
      expect(bootstrap.json()).toMatchObject({ schemaVersion: 3,
        formats: { workspace: 6, sync: 3, mapCatalog: 3, mapPack: 2 },
        capabilities: { canCreate: false, canTransition: false, canCurate: false } });
      expect((await server.inject({ method: "GET", url: "/v1/rockdev/map-catalog", headers: authorization })).statusCode).toBe(404);
      for (const [method, suffix] of [["POST", ""], ["GET", `/${resourceId}`], ["GET", `/${resourceId}/file`]] as const) {
        expect((await server.inject({ method, url: `/v1/rockdev/map-packs${suffix}`, headers: authorization })).statusCode).toBe(404);
      }
      for (const version of [1, 2]) {
        for (const [method, suffix] of [["GET", "workspace"], ["POST", "batches"],
          ["GET", `batches/${resourceId}`], ["PUT", `batches/${resourceId}/objects/${resourceId}`]] as const) {
          const retired = await server.inject({ method, url: `/v${version}/rockdev/offline/${suffix}`,
            headers: authorization });
          expect(retired.statusCode).toBe(404);
        }
      }
      expect(query).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
  });
});
