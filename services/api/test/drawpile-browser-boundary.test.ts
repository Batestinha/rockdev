import { describe, expect, it, vi } from "vitest";
import { PlatformRockdevAuthorizationError } from "../src/platform-rockdev-authorization-provider.js";
import { createServer } from "../src/server.js";

const actorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
const targetId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";

function serverWith(access: object, drawpileExternalAuth: object) {
  return createServer({
    pool: { query: vi.fn() } as never,
    access: access as never,
    catalogProposals: { submit: vi.fn() } as never,
    catalogEvidenceToken: "catalog-evidence-service-token-000001",
    drawpileExternalAuth: drawpileExternalAuth as never,
  });
}

describe("Drawpile browser-session boundary", () => {
  it("automatically provisions and returns only the signed-in drawer's opaque alias", async () => {
    const access = { runAuthorized: vi.fn(async (_request, operation) => operation({
      topomareUserId: actorId, permissionKey: "rockdev.topo.draw",
    })) };
    const alias = "tm_0000000000000000001";
    const drawpileExternalAuth = {
      publicContract: vi.fn().mockReturnValue({}),
      identity: vi.fn().mockResolvedValue({ username: alias }),
      authenticate: vi.fn(),
    };
    const server = serverWith(access, drawpileExternalAuth);
    try {
      const response = await server.inject({
        method: "GET", url: "/v1/drawpile/identity",
        headers: { cookie: "platform_session=opaque", origin: "https://rockdev.topomare.de" },
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ username: alias });
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(drawpileExternalAuth.identity).toHaveBeenCalledWith(actorId);
      expect(access.runAuthorized.mock.calls.at(-1)?.[0]).toMatchObject({ permissionKey: "rockdev.topo.draw" });

      const obsoleteProvision = await server.inject({ method: "POST", url: "/v1/drawpile/identity",
        headers: { cookie: "platform_session=opaque" }, payload: {} });
      expect(obsoleteProvision.statusCode).toBe(404);
    } finally { await server.close(); }
  });

  it("serves the unified RockDB origin through the same two operations", async () => {
    const seen: unknown[] = [];
    const access = { runAuthorized: vi.fn(async (request, operation) => {
      seen.push(request.credential);
      return operation({ topomareUserId: actorId, permissionKey: "rockdev.topo.draw" });
    }) };
    const alias = "tm_0000000000000000001";
    const drawpileExternalAuth = {
      publicContract: vi.fn().mockReturnValue({}),
      identity: vi.fn().mockResolvedValue({ username: alias }),
      authenticate: vi.fn().mockResolvedValue({ status: "auth", token: "signed" }),
    };
    const server = serverWith(access, drawpileExternalAuth);
    const headers = { cookie: "platform_session=opaque", origin: "https://rockdb.topomare.de", host: "rockdb.topomare.de" };
    try {
      const identity = await server.inject({ method: "GET", url: "/v1/rockdev/drawpile/identity", headers });
      expect(identity.statusCode).toBe(200);
      expect(identity.json()).toEqual({ username: alias });
      expect(identity.headers["cache-control"]).toBe("no-store");
      const body = { username: alias, nonce: "a1", group: "rockdev-drawers", launchId: targetId, session: "s" };
      const auth = await server.inject({ method: "POST", url: "/v1/rockdev/drawpile/auth",
        headers: { ...headers, "x-topomare-csrf": "csrf" }, payload: body });
      expect(auth.statusCode).toBe(200);
      expect(drawpileExternalAuth.authenticate).toHaveBeenCalledWith(actorId, body);
      // The Platform still judges the browser session against the host and origin the request really came from.
      expect(seen).toEqual([
        expect.objectContaining({ kind: "BROWSER_SESSION", host: "rockdb.topomare.de", origin: "https://rockdb.topomare.de" }),
        expect.objectContaining({ kind: "BROWSER_SESSION", host: "rockdb.topomare.de", csrf: "csrf" }),
      ]);
      expect(access.runAuthorized.mock.calls.every(call => call[0].permissionKey === "rockdev.topo.draw")).toBe(true);

      const bearer = await server.inject({ method: "GET", url: "/v1/rockdev/drawpile/identity",
        headers: { authorization: "Bearer opaque-platform-token" } });
      expect(bearer.statusCode).toBe(403);
      expect(bearer.json()).toEqual({ error: "browser_session_required" });
      // Nothing else under the prefix exists, and a lookalike is not an alias.
      for (const url of ["/v1/rockdev/drawpile/auth/contract", "/v1/rockdev/drawpile/identity/", "/v1/rockdev/drawpile"]) {
        const response = await server.inject({ method: "GET", url, headers });
        expect(response.statusCode).toBe(404);
      }
    } finally { await server.close(); }
  });

  it("rejects bearer identity lookup and exposes no identity-admin endpoints", async () => {
    const access = { runAuthorized: vi.fn(async (_request, operation) => operation({
      topomareUserId: actorId, permissionKey: "rockdev.topo.draw",
    })) };
    const drawpileExternalAuth = {
      publicContract: vi.fn().mockReturnValue({}), identity: vi.fn(), authenticate: vi.fn(),
      provisionIdentity: vi.fn(), listIdentities: vi.fn(),
    };
    const server = serverWith(access, drawpileExternalAuth);
    try {
      const bearerIdentity = await server.inject({ method: "GET", url: "/v1/drawpile/identity",
        headers: { authorization: "Bearer opaque-platform-token" } });
      expect(bearerIdentity.statusCode).toBe(403);
      expect(bearerIdentity.json()).toEqual({ error: "browser_session_required" });
      expect(drawpileExternalAuth.identity).not.toHaveBeenCalled();

      for (const request of [
        { method: "GET" as const, url: "/v1/rockdev/drawpile-identities" },
        { method: "POST" as const, url: `/v1/rockdev/drawpile-identities/${targetId}`, payload: {} },
      ]) {
        const response = await server.inject({ ...request, headers: { cookie: "platform_session=opaque" } });
        expect(response.statusCode).toBe(404);
      }
      expect(drawpileExternalAuth.listIdentities).not.toHaveBeenCalled();
      expect(drawpileExternalAuth.provisionIdentity).not.toHaveBeenCalled();
    } finally { await server.close(); }
  });

  it("passes the exact browser origin to Platform and preserves a hostile-origin denial", async () => {
    const access = { runAuthorized: vi.fn(async (request) => {
      expect(request.credential).toMatchObject({ kind: "BROWSER_SESSION", origin: "https://hostile.example" });
      throw new PlatformRockdevAuthorizationError("denied", "origin rejected", "ORIGIN_MISMATCH");
    }) };
    const drawpileExternalAuth = {
      publicContract: vi.fn().mockReturnValue({}), identity: vi.fn(), authenticate: vi.fn(),
    };
    const server = serverWith(access, drawpileExternalAuth);
    try {
      const response = await server.inject({ method: "GET", url: "/v1/drawpile/identity",
        headers: { cookie: "platform_session=opaque", origin: "https://hostile.example" } });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toEqual({ error: "permission_denied", reason: "ORIGIN_MISMATCH" });
      expect(drawpileExternalAuth.identity).not.toHaveBeenCalled();
    } finally { await server.close(); }
  });
});
