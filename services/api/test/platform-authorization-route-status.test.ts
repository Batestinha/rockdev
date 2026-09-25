import { describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";
import { PlatformRockdevAuthorizationError } from "../src/platform-rockdev-authorization-provider.js";

describe("Rockdev authorization failure responses", () => {
  it("checks current Platform grants for every collaboration write after revocation", async () => {
    const pool = { query: vi.fn() };
    const access = {
      runAuthorized: vi.fn(async (_request: { permissionKey: string }) => {
        throw new PlatformRockdevAuthorizationError("denied", "fixture grant revoked", "GRANT_REVOKED");
      }),
    };
    const server = createServer({ pool: pool as never, access: access as never,
      catalogProposals: {} as never });
    const id = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";
    const headers = { cookie: "platform_session=synthetic-operator",
      origin: "https://rockdev.topomare.de", "x-topomare-csrf": "synthetic-csrf" };
    try {
      for (const [method, url, permissionKey] of [
        ["POST", `/v11/rockdev/collaboration/PLACE/${id}/NAME/lease`, "rockdev.location.transition"],
        ["PATCH", `/v11/rockdev/collaboration/PLACE/${id}/NAME`, "rockdev.location.transition"],
        ["DELETE", `/v11/rockdev/collaboration/PLACE/${id}/NAME/lease/${id}`, "rockdev.location.transition"],
        ["POST", `/v11/rockdev/collaboration/PROBLEM/${id}/DESCRIPTION/lease`, "rockdev.topo.draw"],
        ["PATCH", `/v11/rockdev/collaboration/PROBLEM/${id}/DESCRIPTION`, "rockdev.topo.draw"],
      ] as const) {
        const response = await server.inject({ method, url, headers,
          ...(method === "DELETE" ? {} : { payload: {} }) });
        expect(response.statusCode, `${method} ${url}`).toBe(403);
        expect(response.json()).toEqual({ error: "permission_denied", reason: "GRANT_REVOKED" });
        expect(access.runAuthorized.mock.calls.at(-1)?.[0]).toMatchObject({ permissionKey });
      }
      expect(access.runAuthorized).toHaveBeenCalledTimes(5);
      expect(pool.query).not.toHaveBeenCalled();
    } finally { await server.close(); }
  });

  it.each([
    ["provider_invalid", 502],
    ["provider_stale", 502],
    ["provider_unavailable", 503],
  ] as const)("maps %s to HTTP %s on workspace, Browse and map catalog routes", async (code, status) => {
    const access = {
      runAuthorized: vi.fn(async () => {
        throw new PlatformRockdevAuthorizationError(code, "sanitized fixture");
      }),
    };
    const server = createServer({
      pool: {} as never,
      access: access as never,
      catalogProposals: {} as never,
    });
    try {
      for (const url of [
        "/v5/rockdev/workspace-bootstrap",
        "/v6/rockdev/browse/paths",
        "/v4/rockdev/map-catalog",
      ]) {
        const response = await server.inject({
          method: "GET",
          url,
          headers: { authorization: "Bearer synthetic-human" },
        });
        expect(response.statusCode, url).toBe(status);
        expect(response.json(), url).toEqual({ error: code });
        expect(response.headers["cache-control"], url).toBe("no-store");
      }
      expect(access.runAuthorized).toHaveBeenCalledTimes(3);
    } finally {
      await server.close();
    }
  });
});
