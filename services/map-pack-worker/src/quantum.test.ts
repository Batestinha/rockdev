import { describe, expect, it, vi } from "vitest";
import { mapPackQuantumMilliseconds, runMapPackQuantum } from "./quantum.js";

describe("map-pack scheduler quantum", () => {
  it("finishes a small pack and publication in one admission, then exits when idle", async () => {
    const receipts: number[] = [];
    const runOnce = vi.fn(async () => {
      if (receipts.length === 24) return false;
      receipts.push(receipts.length);
      return true;
    });
    const heartbeat = vi.fn(async () => undefined);
    expect(await runMapPackQuantum({ runOnce }, {
      milliseconds: mapPackQuantumMilliseconds("780"), stopped: () => false, afterStep: heartbeat,
    })).toBe(25);
    expect(receipts).toHaveLength(24);
    expect(heartbeat).toHaveBeenCalledTimes(25);
  });

  it("yields at a file checkpoint when the time allowance is used", async () => {
    let elapsed = 0;
    const runOnce = vi.fn(async () => { elapsed += 240000; return true; });
    expect(await runMapPackQuantum({ runOnce }, {
      milliseconds: mapPackQuantumMilliseconds("780"), now: () => elapsed,
      stopped: () => false, afterStep: async () => undefined,
    })).toBe(3);
    expect(elapsed).toBe(720000);
  });

  it("exits at a completed checkpoint after a stop signal or lock contention", async () => {
    let stopped = false;
    const runOnce = vi.fn(async () => { stopped = true; return true; });
    expect(await runMapPackQuantum({ runOnce }, {
      milliseconds: 720000, stopped: () => stopped, afterStep: async () => undefined,
    })).toBe(1);
    const locked = vi.fn(async () => false);
    expect(await runMapPackQuantum({ runOnce: locked }, {
      milliseconds: 720000, stopped: () => false, afterStep: async () => undefined,
    })).toBe(1);
    expect(locked).toHaveBeenCalledOnce();
  });

  it("bounds cheap steps and preserves single-step admissions without a scheduler allowance", async () => {
    const runOnce = vi.fn(async () => true);
    const options = { now: () => 0, stopped: () => false, afterStep: async () => undefined };
    expect(await runMapPackQuantum({ runOnce }, { ...options, milliseconds: 720000 })).toBe(64);
    expect(await runMapPackQuantum({ runOnce }, {
      ...options, milliseconds: mapPackQuantumMilliseconds(undefined),
    })).toBe(1);
    expect(mapPackQuantumMilliseconds("30")).toBe(0);
  });

  it("rejects malformed allowances and propagates file failures without acknowledging them", async () => {
    for (const value of ["", "NaN", "0", "1.5", "86401"]) {
      expect(() => mapPackQuantumMilliseconds(value)).toThrow();
    }
    expect(mapPackQuantumMilliseconds("3600")).toBe(720000);
    const heartbeat = vi.fn(async () => undefined);
    await expect(runMapPackQuantum({ runOnce: async () => { throw new Error("file failure"); } }, {
      milliseconds: 720000, stopped: () => false, afterStep: heartbeat,
    })).rejects.toThrow("file failure");
    expect(heartbeat).not.toHaveBeenCalled();
  });
});
