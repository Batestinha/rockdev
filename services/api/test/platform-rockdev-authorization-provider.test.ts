import { createHash } from "node:crypto";
import {
  canonicalPlatformRockdevAuthorizationDecisionV1,
  PlatformRockdevAuthorizationRequestV1Schema,
  PlatformRockdevAuthorizationResponseV1Schema,
} from "@topomare/rockdev-contracts";
import { describe, expect, it, vi } from "vitest";
import { HttpPlatformRockdevAuthorizationProvider } from "../src/platform-rockdev-authorization-provider.js";

describe("Platform Rockdev authorization provider", () => {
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
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });
});
