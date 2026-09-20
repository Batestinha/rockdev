import { describe, expect, it, vi } from "vitest";
import { PlatformRockdevAuthorizationError } from "../src/platform-rockdev-authorization-provider.js";
import { createServer } from "../src/server.js";

const actorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
const targetId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";

describe("Drawpile browser-session boundary", () => {
  it("automatically provisions the signed-in drawer's own alias and reuses it", async () => {
    const access = { runAuthorized: vi.fn(async (_request, operation) => operation({
      topomareUserId: actorId, permissionKey: "rockdev.topo.draw",
    })) };
    const alias = "tm_0000000000000000001";
    const drawpileExternalAuth = {
      publicContract: vi.fn().mockReturnValue({}),
      provisionIdentity: vi.fn().mockResolvedValue({ userId: actorId, alias, replayed: false }),
    };
    const server = createServer({
      pool: { query: vi.fn() } as never, access: access as never,
      catalogProposals: { submit: vi.fn() } as never,
      catalogEvidenceToken: "catalog-evidence-service-token-000001",
      drawpileExternalAuth: drawpileExternalAuth as never,
    });
    const request = {
      method: "POST" as const, url: "/v1/drawpile/identity",
      headers: { cookie: "platform_session=opaque", host: "rockdev.localhost",
        origin: "https://rockdev.topomare.de", "x-topomare-csrf": "opaque-csrf-evidence" },
      payload: {},
    };
    try {
      const created = await server.inject(request);
      expect(created.statusCode).toBe(201);
      expect(created.json()).toEqual({ username: alias });
      expect(created.headers["cache-control"]).toBe("no-store");
      expect(access.runAuthorized.mock.calls.at(-1)?.[0]).toMatchObject({ permissionKey: "rockdev.topo.draw" });
      expect(drawpileExternalAuth.provisionIdentity).toHaveBeenCalledWith(actorId, actorId);
      drawpileExternalAuth.provisionIdentity.mockResolvedValue({ userId: actorId, alias, replayed: true });
      const reopened = await server.inject(request);
      expect(reopened.statusCode).toBe(200);
      expect(reopened.json()).toEqual({ username: alias });

      drawpileExternalAuth.provisionIdentity.mockClear();
      const otherUser = await server.inject({ ...request, payload: { userId: targetId } });
      expect(otherUser.statusCode).toBe(400);
      expect(drawpileExternalAuth.provisionIdentity).not.toHaveBeenCalled();
      const noCsrf = await server.inject({ ...request, headers: { cookie: "platform_session=opaque" } });
      expect(noCsrf.statusCode).toBe(403);
      const bearer = await server.inject({ ...request, headers: { authorization: "Bearer opaque-token" } });
      expect(bearer.statusCode).toBe(403);
      expect(drawpileExternalAuth.provisionIdentity).not.toHaveBeenCalled();

      access.runAuthorized.mockImplementationOnce(async () => {
        throw new PlatformRockdevAuthorizationError("denied", "drawing denied", "PERMISSION_REQUIRED");
      });
      const denied = await server.inject(request);
      expect(denied.statusCode).toBe(403);
      expect(drawpileExternalAuth.provisionIdentity).not.toHaveBeenCalled();
    } finally { await server.close(); }
  });

  it("rejects bearer credentials and requires browser CSRF evidence for provisioning", async () => {
    const access = {
      runAuthorized: vi.fn(async (_request, operation) => operation({
        topomareUserId: actorId,
        permissionKey: "rockdev.admin",
      })),
    };
    const drawpileExternalAuth = {
      publicContract: vi.fn().mockReturnValue({}),
      identity: vi.fn().mockResolvedValue({ username: "rd-opaque" }),
      authenticate: vi.fn(),
      provisionIdentity: vi.fn().mockResolvedValue({
        userId: targetId,
        alias: "rd-opaque",
        replayed: false,
      }),
      listIdentities: vi.fn().mockResolvedValue({ identities: [], nextUserId: null }),
    };
    const server = createServer({
      pool: { query: vi.fn() } as never,
      access: access as never,
      catalogProposals: { submit: vi.fn() } as never,
      catalogEvidenceToken: "catalog-evidence-service-token-000001",
      drawpileExternalAuth: drawpileExternalAuth as never,
    });

    const bearerIdentity = await server.inject({
      method: "GET",
      url: "/v1/drawpile/identity",
      headers: { authorization: "Bearer opaque-platform-token" },
    });
    expect(bearerIdentity.statusCode).toBe(403);
    expect(bearerIdentity.json()).toEqual({ error: "browser_session_required" });
    expect(drawpileExternalAuth.identity).not.toHaveBeenCalled();
    const bearerList = await server.inject({ method: "GET", url: "/v1/rockdev/drawpile-identities",
      headers: { authorization: "Bearer opaque-platform-token" } });
    expect(bearerList.statusCode).toBe(403);
    expect(drawpileExternalAuth.listIdentities).not.toHaveBeenCalled();
    const browserList = await server.inject({ method: "GET", url: "/v1/rockdev/drawpile-identities?q=tm_",
      headers: { cookie: "platform_session=opaque" } });
    expect(browserList.statusCode).toBe(200);
    expect(browserList.headers["cache-control"]).toBe("no-store");
    expect(drawpileExternalAuth.listIdentities).toHaveBeenCalledWith({ q: "tm_", limit: 50 });
    expect(access.runAuthorized.mock.calls.at(-1)?.[0]).toMatchObject({ permissionKey: "rockdev.admin" });

    const missingCsrf = await server.inject({
      method: "POST",
      url: `/v1/rockdev/drawpile-identities/${targetId}`,
      headers: { cookie: "platform_session=opaque", host: "rockdev.localhost" },
      payload: {},
    });
    expect(missingCsrf.statusCode).toBe(403);
    expect(missingCsrf.json()).toEqual({ error: "csrf_evidence_required" });

    const bearerProvision = await server.inject({
      method: "POST",
      url: `/v1/rockdev/drawpile-identities/${targetId}`,
      headers: { authorization: "Bearer opaque-platform-token" },
      payload: {},
    });
    expect(bearerProvision.statusCode).toBe(403);
    expect(bearerProvision.json()).toEqual({ error: "browser_session_required" });

    const accepted = await server.inject({
      method: "POST",
      url: `/v1/rockdev/drawpile-identities/${targetId}`,
      headers: {
        cookie: "platform_session=opaque",
        host: "rockdev.localhost",
        origin: "https://rockdev.topomare.de",
        "x-topomare-csrf": "opaque-csrf-evidence",
      },
      payload: {},
    });
    expect(accepted.statusCode).toBe(201);
    expect(accepted.json()).toEqual({ userId: targetId, alias: "rd-opaque", replayed: false });
    expect(drawpileExternalAuth.provisionIdentity).toHaveBeenCalledWith(targetId, actorId);
    await server.close();
  });

  it("passes the exact browser origin to Platform and preserves a hostile-origin denial", async () => {
    const access = {
      runAuthorized: vi.fn(async (request) => {
        expect(request.credential).toMatchObject({
          kind: "BROWSER_SESSION",
          origin: "https://hostile.example",
          csrf: "opaque-csrf-evidence",
        });
        throw new PlatformRockdevAuthorizationError("denied", "origin rejected", "ORIGIN_MISMATCH");
      }),
    };
    const drawpileExternalAuth = {
      publicContract: vi.fn().mockReturnValue({}),
      identity: vi.fn(),
      authenticate: vi.fn(),
      provisionIdentity: vi.fn(),
    };
    const server = createServer({
      pool: { query: vi.fn() } as never,
      access: access as never,
      catalogProposals: { submit: vi.fn() } as never,
      catalogEvidenceToken: "catalog-evidence-service-token-000001",
      drawpileExternalAuth: drawpileExternalAuth as never,
    });

    const response = await server.inject({
      method: "POST",
      url: `/v1/rockdev/drawpile-identities/${targetId}`,
      headers: {
        cookie: "platform_session=opaque",
        host: "rockdev.localhost",
        origin: "https://hostile.example",
        "x-topomare-csrf": "opaque-csrf-evidence",
      },
      payload: {},
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({
      error: "permission_denied",
      reason: "ORIGIN_MISMATCH",
    });
    expect(drawpileExternalAuth.provisionIdentity).not.toHaveBeenCalled();
    await server.close();
  });
});
