import { describe, expect, it, vi } from "vitest";
import { dgtQuantumMilliseconds, runDgtQuantum } from "./quantum.js";

describe("DGT acquisition scheduler quantum", () => {
  it("verifies a cached source batch in one admission, then exits when idle", async () => {
    const receipts: number[] = [];
    const tick = vi.fn(async () => {
      if (receipts.length === 24) return false;
      receipts.push(receipts.length);
      return true;
    });
    const heartbeat = vi.fn(async () => undefined);
    expect(await runDgtQuantum({ tick }, {
      milliseconds: dgtQuantumMilliseconds("780"), stopped: () => false, afterStep: heartbeat,
    })).toBe(25);
    expect(receipts).toHaveLength(24);
    expect(heartbeat).toHaveBeenCalledTimes(25);
  });

  it("yields between ticks when the time allowance is used", async () => {
    let elapsed = 0;
    const tick = vi.fn(async () => { elapsed += 240000; return true; });
    expect(await runDgtQuantum({ tick }, {
      milliseconds: dgtQuantumMilliseconds("780"), now: () => elapsed,
      stopped: () => false, afterStep: async () => undefined,
    })).toBe(3);
    expect(elapsed).toBe(720000);
  });

  it("exposes the deadline inside a multi-file tick", async () => {
    let elapsed = 0;
    const files: number[] = [];
    const tick = async (shouldYield: () => boolean) => {
      for (let file = 0; file < 34; file++) {
        if (shouldYield()) return true;
        elapsed += 240000;
        files.push(file);
      }
      return true;
    };
    expect(await runDgtQuantum({ tick }, {
      milliseconds: 720000, now: () => elapsed,
      stopped: () => false, afterStep: async () => undefined,
    })).toBe(1);
    expect(files).toEqual([0, 1, 2]);
  });

  it("exits at a completed checkpoint after a stop signal or empty queue", async () => {
    let stopped = false;
    const tick = vi.fn(async () => { stopped = true; return true; });
    expect(await runDgtQuantum({ tick }, {
      milliseconds: 720000, stopped: () => stopped, afterStep: async () => undefined,
    })).toBe(1);
    const locked = vi.fn(async () => false);
    expect(await runDgtQuantum({ tick: locked }, {
      milliseconds: 720000, stopped: () => false, afterStep: async () => undefined,
    })).toBe(1);
    expect(locked).toHaveBeenCalledOnce();
  });

  it("bounds cheap steps and preserves single-step admissions without a scheduler allowance", async () => {
    const tick = vi.fn(async () => true);
    const options = { now: () => 0, stopped: () => false, afterStep: async () => undefined };
    expect(await runDgtQuantum({ tick }, { ...options, milliseconds: 720000 })).toBe(64);
    expect(await runDgtQuantum({ tick }, {
      ...options, milliseconds: dgtQuantumMilliseconds(undefined),
    })).toBe(1);
    expect(dgtQuantumMilliseconds("30")).toBe(0);
  });

  it("rejects malformed allowances and propagates file failures without acknowledging them", async () => {
    for (const value of ["", "NaN", "0", "1.5", "86401"]) {
      expect(() => dgtQuantumMilliseconds(value)).toThrow();
    }
    expect(dgtQuantumMilliseconds("3600")).toBe(720000);
    const heartbeat = vi.fn(async () => undefined);
    await expect(runDgtQuantum({ tick: async () => { throw new Error("file failure"); } }, {
      milliseconds: 720000, stopped: () => false, afterStep: heartbeat,
    })).rejects.toThrow("file failure");
    expect(heartbeat).not.toHaveBeenCalled();
  });
});
