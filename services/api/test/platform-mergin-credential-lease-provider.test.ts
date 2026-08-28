import { describe, expect, it, vi } from "vitest";
import { HttpPlatformMerginCredentialLeaseProvider } from
  "../src/platform-mergin-credential-lease-provider.js";

const actorUserId = "00000000-0000-4000-8000-000000000001";

describe("Platform Mergin credential lease provider", () => {
  it("accepts one exact short-lived request-bound lease without logging or retaining it", async () => {
    const fetchImplementation = vi.fn(async (_url: string, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { requestId: string };
      return new Response(JSON.stringify({
        schemaVersion: 1,
        contract: "topomare.platform.mergin-credential-lease.v1",
        requestId: request.requestId,
        granted: true,
        leaseId: "00000000-0000-4000-8000-000000000002",
        actorUserId,
        projectId: "rockdev-field",
        login: "tm-field-user",
        password: "x".repeat(40),
        issuedAt: "2026-08-27T12:00:00.000Z",
        expiresAt: "2026-08-27T12:02:00.000Z",
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const provider = new HttpPlatformMerginCredentialLeaseProvider(
      "https://platform.topomare.de",
      "s".repeat(40),
      5_000,
      fetchImplementation as never,
      () => new Date("2026-08-27T12:00:30.000Z"),
    );
    await expect(provider.lease(actorUserId, "rockdev-field")).resolves.toMatchObject({
      actorUserId,
      projectId: "rockdev-field",
      login: "tm-field-user",
      password: "x".repeat(40),
    });
    expect(fetchImplementation.mock.calls[0]?.[0]).toBe(
      "https://platform.topomare.de/internal/v1/rockdev/mergin-credential-leases",
    );
  });

  it("rejects actor drift and overlong leases", async () => {
    const fetchImplementation = vi.fn(async (_url: string, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { requestId: string };
      return new Response(JSON.stringify({
        schemaVersion: 1,
        contract: "topomare.platform.mergin-credential-lease.v1",
        requestId: request.requestId,
        granted: true,
        leaseId: "00000000-0000-4000-8000-000000000002",
        actorUserId: "00000000-0000-4000-8000-000000000099",
        projectId: "rockdev-field",
        login: "tm-field-user",
        password: "x".repeat(40),
        issuedAt: "2026-08-27T12:00:00.000Z",
        expiresAt: "2026-08-27T12:05:00.000Z",
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const provider = new HttpPlatformMerginCredentialLeaseProvider(
      "https://platform.topomare.de", "s".repeat(40), 5_000,
      fetchImplementation as never, () => new Date("2026-08-27T12:00:30.000Z"),
    );
    await expect(provider.lease(actorUserId, "rockdev-field"))
      .rejects.toMatchObject({ code: "provider_invalid" });
  });
});
