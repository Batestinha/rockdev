import { createHash } from "node:crypto";
import {
  canonicalPlatformRockdevAuthorizationDecisionV1,
  PlatformRockdevAuthorizationRequestV1Schema,
  PlatformRockdevAuthorizationResponseV1Schema,
} from "@topomare/rockdev-contracts";
import { describe, expect, it, vi } from "vitest";
import {
  HttpPlatformRockdevAuthorizationProvider,
  PlatformRockdevAuthorizationError,
} from "../src/platform-rockdev-authorization-provider.js";

const authorizationInput = {
  credential: { kind: "BEARER", authorization: "Bearer user-token" } as const,
  method: "POST" as const,
  path: "/v1/rockdev/sites",
  permissionKey: "rockdev.location.create" as const,
};

describe("Platform Rockdev authorization provider", () => {
  it.each([400, 401, 403, 404, 422, 500, 503, 408, 429])("classifies HTTP %s without retaining credentials or upstream bodies", async status => {
    const provider = new HttpPlatformRockdevAuthorizationProvider("https://platform.test", "fixture".padEnd(32,"x"),
      5000,300000,async () => new Response("upstream-secret", {status,headers:{"content-type":"application/json"}}));
    let caught: unknown;
    try { await provider.authorize(authorizationInput); } catch(error) { caught=error; }
    expect(caught).toMatchObject({code:status>=500||[408,429].includes(status)?"provider_unavailable":"provider_invalid",
      upstream:{status,operation:"rockdev.unregistered",method:"POST",permissionKey:"rockdev.location.create"}});
    expect(JSON.stringify(caught)).not.toContain("upstream-secret");
    expect(JSON.stringify(caught)).not.toContain("user-token");
  });

  it("uses the dedicated route and accepts only request-bound decision evidence", async () => {
    const now = new Date("2026-08-20T12:00:00.000Z");
    const fetchImplementation = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      expect(String(url)).toBe("https://platform.topomare.test/internal/v1/rockdev/request-authorization");
      expect(new Headers(init?.headers).get("authorization"))
        .toBe(`Bearer ${"service-token-".padEnd(32, "x")}`);
      const request = PlatformRockdevAuthorizationRequestV1Schema.parse(
        JSON.parse(String(init?.body)) as unknown,
      );
      const provisional = PlatformRockdevAuthorizationResponseV1Schema.parse({
        schemaVersion: 1,
        contract: "topomare.platform.rockdev-request-authorization.v1",
        requestId: request.requestId,
        allowed: true,
        actor: {
          topomareUserId: "77777777-7777-4777-8777-777777777777",
          displayName: "Rock Developer",
          credentialKind: request.credential.kind,
        },
        evidence: {
          decisionId: "88888888-8888-4888-8888-888888888888",
          issuedAt: now.toISOString(),
          expiresAt: new Date(now.getTime() + 60_000).toISOString(),
          decisionSha256: "0".repeat(64),
        },
      });
      const decisionSha256 = createHash("sha256")
        .update(canonicalPlatformRockdevAuthorizationDecisionV1(request, provisional))
        .digest("hex");
      const response = JSON.stringify({
        ...provisional,
        evidence: { ...provisional.evidence, decisionSha256 },
      });
      return new Response(response, {
        status: 200,
        headers: { "content-type": "application/json", "content-length": String(response.length) },
      });
    });
    const provider = new HttpPlatformRockdevAuthorizationProvider(
      "https://platform.topomare.test",
      async () => "service-token-".padEnd(32, "x"),
      5_000,
      300_000,
      fetchImplementation as typeof fetch,
      () => now,
    );

    await expect(provider.authorize({
      credential: { kind: "BEARER", authorization: "Bearer user-token" },
      method: "POST",
      path: "/v1/rockdev/sites",
      permissionKey: "rockdev.location.create",
    })).resolves.toMatchObject({
      topomareUserId: "77777777-7777-4777-8777-777777777777",
      credentialKind: "BEARER",
    });
    const delegationToken = Buffer.alloc(32, 4).toString("base64url");
    await expect(provider.authorize({
      credential: {
        kind: "MACHINE_DELEGATION",
        authorization: `Bearer ${delegationToken}`,
      },
      method: "POST",
      path: "/v2/rockdev/detector-source-approvals",
      permissionKey: "rockdev.admin",
      sourceApproval: {
        sourceReleaseId: "66666666-6666-4666-8666-666666666666",
        manifestSha256: "6".repeat(64),
        reasonSha256: "7".repeat(64),
      },
    })).resolves.toMatchObject({
      topomareUserId: "77777777-7777-4777-8777-777777777777",
      credentialKind: "MACHINE_DELEGATION",
    });
    await expect(provider.authorize({
      credential: { kind: 'BROWSER_SESSION', cookie: 'session=test', host: 'rockdev.topomare.test' },
      method: 'HEAD', path: '/v1/rockdev/geography/archives/protomaps-world.pmtiles',
      permissionKey: 'rockdev.view',
    })).resolves.toMatchObject({ credentialKind: 'BROWSER_SESSION' });
    const filteredPath = '/v7/rockdev/browse?q=' + encodeURIComponent('岩'.repeat(250));
    expect(filteredPath.length).toBeGreaterThan(2048);
    await expect(provider.authorize({
      credential: { kind: 'BROWSER_SESSION', cookie: 'session=test', host: 'rockdev.topomare.test' },
      method: 'GET', path: filteredPath, permissionKey: 'rockdev.view',
    })).resolves.toMatchObject({ credentialKind: 'BROWSER_SESSION' });
    expect(JSON.parse(String(fetchImplementation.mock.calls.at(-1)?.[1]?.body)).path).toBe(filteredPath);
    expect(fetchImplementation).toHaveBeenCalledTimes(4);
  });

  it.each([
    {
      name: "service token provider",
      token: async () => new Promise<string>(() => undefined),
      fetch: vi.fn(async () => new Response()),
    },
    {
      name: "authorization fetch",
      token: async () => "service-token-".padEnd(32, "x"),
      fetch: vi.fn(async () => new Promise<Response>(() => undefined)),
    },
    {
      name: "authorization response body",
      token: async () => "service-token-".padEnd(32, "x"),
      fetch: vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ "content-type": "application/json" }),
        body: null,
        arrayBuffer: async () => new Promise<ArrayBuffer>(() => undefined),
      } as Response)),
    },
  ])("bounds a stalled $name with one whole-operation deadline", async ({ token, fetch }) => {
    const provider = new HttpPlatformRockdevAuthorizationProvider(
      "https://platform.topomare.test",
      token,
      250,
      300_000,
      fetch as unknown as typeof globalThis.fetch,
    );

    const error = await provider.authorize(authorizationInput).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PlatformRockdevAuthorizationError);
    expect(error).toMatchObject({ code: "provider_unavailable" });
  });

  it("keeps malformed bounded response bodies distinct from provider outages", async () => {
    const provider = new HttpPlatformRockdevAuthorizationProvider(
      "https://platform.topomare.test",
      async () => "service-token-".padEnd(32, "x"),
      250,
      300_000,
      (async () => new Response("not-json", {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as typeof fetch,
    );

    const error = await provider.authorize(authorizationInput).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PlatformRockdevAuthorizationError);
    expect(error).toMatchObject({ code: "provider_invalid" });
  });
});
