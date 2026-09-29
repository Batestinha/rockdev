import { describe, expect, it, vi } from "vitest";
import { DrawpileSessionCapacitySchema, ensureDrawpileSessionCapacity } from "../src/session-capacity.js";

const config = { adminOrigin: "http://drawpile-server:27780", adminAuthorization: "Basic test", timeoutMs: 2_500 };
describe("retained Drawpile session capacity", () => {
  it("changes only capacity and verifies persistence without touching sessions", async () => {
    let capacity = 25;
    const fetcher = vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
      expect(url).toBe("http://drawpile-server:27780/api/server");
      if (options?.method === "PUT") {
        expect(JSON.parse(String(options.body))).toEqual({ sessionCountLimit: 128 });
        capacity = 128;
      }
      return Response.json({ sessionCountLimit: capacity, allowGuests: false, persistence: true });
    });
    expect(await ensureDrawpileSessionCapacity(config, 128, fetcher)).toEqual({ previous: 25, current: 128, changed: true });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("preserves a larger existing limit", async () => {
    const fetcher = vi.fn(async () => Response.json({ sessionCountLimit: 256 }));
    expect(await ensureDrawpileSessionCapacity(config, 128, fetcher)).toEqual({ previous: 256, current: 256, changed: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("refuses a setting that was acknowledged but did not persist", async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ sessionCountLimit: 25 }))
      .mockResolvedValueOnce(Response.json({ sessionCountLimit: 128 }))
      .mockResolvedValueOnce(Response.json({ sessionCountLimit: 25 }));
    await expect(ensureDrawpileSessionCapacity(config, 128, fetcher)).rejects.toThrow("did not persist");
  });
  it("bounds both configuration and service responses", async () => {
    for (const limit of [0, 24, 257, Infinity]) expect(() => DrawpileSessionCapacitySchema.parse(limit)).toThrow();
    expect(DrawpileSessionCapacitySchema.parse(undefined)).toBe(128);
    await expect(ensureDrawpileSessionCapacity(config, 128, async () => new Response("x".repeat(65_537))))
      .rejects.toThrow("exceeds its limit");
  });
});
