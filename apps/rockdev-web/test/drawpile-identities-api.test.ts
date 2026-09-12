import { beforeEach, describe, expect, it, vi } from "vitest";
import { listDrawpileIdentities, provisionDrawpileIdentity } from "../src/drawpile-identities-api.js";

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@topomare/rockdev-web-ui", () => ({ apiRequest: api }));
const user = "10000000-0000-4000-8000-000000000001", other = "10000000-0000-4000-8000-000000000002";
const alias = `tm_${"0".repeat(18)}1`;
const row = { userId: user, alias, provisionedByUserId: other, provisionedAt: "2026-09-12T00:00:00.000Z", provisioningAuditEventId: "9223372036854775807" };
const response = (body: unknown) => new Response(JSON.stringify(body));

describe("Drawpile identity administration transport", () => {
  beforeEach(() => api.mockReset());
  it("retries the reviewed user after response loss and rejects another user's acknowledgement", async () => {
    api.mockRejectedValueOnce(new TypeError("Response lost")).mockResolvedValueOnce(response({ userId: user, alias, replayed: true }));
    await expect(provisionDrawpileIdentity(user)).rejects.toThrow("Response lost");
    await expect(provisionDrawpileIdentity(user)).resolves.toMatchObject({ userId: user, replayed: true });
    expect(api.mock.calls[0]![0]).toBe(api.mock.calls[1]![0]);
    expect(api.mock.calls[0]![1]).toMatchObject({ method: "POST", body: "{}", cache: "no-store", redirect: "error" });
    api.mockResolvedValueOnce(response({ userId: other, alias, replayed: false }));
    await expect(provisionDrawpileIdentity(user)).rejects.toThrow(/another user/u);
  });
  it("keeps strict bounded history tied to the filter and excludes private server errors", async () => {
    const page = { identities: [row], nextUserId: null };
    api.mockResolvedValueOnce(response(page));
    expect(await listDrawpileIdentities({ q: alias.toUpperCase(), limit: 1 })).toEqual(page);
    expect(api.mock.calls[0]![0]).toContain(`q=${alias}`);
    for (const changed of [{ ...row, userId: other }, { ...row, credentialSecretRef: "secret://private" }]) {
      api.mockResolvedValueOnce(response({ ...page, identities: [changed] }));
      await expect(listDrawpileIdentities({ q: user })).rejects.toThrow();
    }
    api.mockResolvedValueOnce(new Response("x".repeat(262_145)));
    await expect(listDrawpileIdentities()).rejects.toThrow(/size limit/u);
    api.mockResolvedValueOnce(new Response("secret://private", { status: 503 }));
    await expect(listDrawpileIdentities()).rejects.toThrow("Drawpile identity request failed (503).");
    await expect(listDrawpileIdentities({ limit: 101 })).rejects.toThrow();
  });
});
