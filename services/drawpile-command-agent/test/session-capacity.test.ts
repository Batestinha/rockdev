import { describe, expect, it, vi } from "vitest";
import { DrawpileSessionCapacitySchema, ensureDrawpileSessionCapacity,
  waitForDrawpileSessionCapacity } from "../src/session-capacity.js";

const config = { adminOrigin: "http://drawpile-server:27780", adminAuthorization: "Basic test", timeoutMs: 2_500 };
describe("retained Drawpile session capacity", () => {
  it("changes only capacity and verifies persistence without touching sessions", async () => {
    let capacity = 512;
    const fetcher = vi.fn(async (url: string | URL | Request, options?: RequestInit) => {
      expect(url).toBe("http://drawpile-server:27780/api/server");
      if (options?.method === "PUT") {
        expect(JSON.parse(String(options.body))).toEqual({ sessionCountLimit: 1_024 });
        capacity = 1_024;
      }
      return Response.json({ sessionCountLimit: capacity, allowGuests: false, persistence: true });
    });
    expect(await ensureDrawpileSessionCapacity(config, DrawpileSessionCapacitySchema.parse(undefined), fetcher))
      .toEqual({ previous: 512, current: 1_024, changed: true });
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
    for (const limit of [0, 24, 4_097, Infinity]) expect(() => DrawpileSessionCapacitySchema.parse(limit)).toThrow();
    expect(DrawpileSessionCapacitySchema.parse(undefined)).toBe(1_024);
    await expect(ensureDrawpileSessionCapacity(config, 128, async () => new Response("x".repeat(65_537))))
      .rejects.toThrow("exceeds its limit");
  });
  it("retries connection refusal and an unready response before succeeding", async () => {
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ sessionCountLimit: 128 }));
    const pause = vi.fn(async () => undefined);
    await expect(waitForDrawpileSessionCapacity(config, 128, fetcher, {
      pause, now: () => 0,
    })).resolves.toEqual({ previous: 128, current: 128, changed: false });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(pause.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([250, 500]);
  });
  it("stops at the retry deadline", async () => {
    let clock = 0;
    const fetcher = vi.fn(async () => { throw new TypeError("fetch failed"); });
    const pause = vi.fn(async (milliseconds: number) => { clock += milliseconds; });
    await expect(waitForDrawpileSessionCapacity(config, 128, fetcher, {
      timeoutMs: 1_000, initialDelayMs: 250, maximumDelayMs: 500,
      now: () => clock, pause,
    })).rejects.toThrow("unavailable after the bounded startup wait");
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(pause.mock.calls.map(([milliseconds]) => milliseconds)).toEqual([250, 500, 250]);
  });
  it("fails immediately on a non-transient response", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 401 }));
    const pause = vi.fn(async () => undefined);
    await expect(waitForDrawpileSessionCapacity(config, 128, fetcher, { pause }))
      .rejects.toThrow("rejected (401)");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();
  });
  it("can be interrupted during startup backoff", async () => {
    const controller = new AbortController();
    const stopped = new Error("operator stopped startup");
    const fetcher = vi.fn(async () => { throw new TypeError("fetch failed"); });
    const pause = vi.fn(async (_milliseconds: number, signal?: AbortSignal) => {
      controller.abort(stopped);
      if (signal?.aborted) throw signal.reason;
    });
    await expect(waitForDrawpileSessionCapacity(config, 128, fetcher, {
      signal: controller.signal, pause,
    })).rejects.toBe(stopped);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
