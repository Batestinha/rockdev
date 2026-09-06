import { describe, expect, it, vi } from "vitest";
import { RockdevOperationalDetectorService } from
  "../src/rockdev/operational-detector-service.js";

describe("legacy detector retirement", () => {
  it("excludes retired candidate epoch 1 from map results", async () => {
    const query = vi.fn(async (statement: string) => {
      expect(statement).toContain("rockdev.detector.legacy_epoch.retired");
      expect(statement).toContain("rockdev.detector_candidate_epoch");
      expect(statement).toContain("retirement.target_id = '1'");
      return { rows: [] };
    });
    const service = new RockdevOperationalDetectorService(
      { query } as never,
      "10000000-0000-4000-8000-000000000001",
      undefined,
      undefined,
      false,
      true,
    );

    await expect(service.candidates({
      west: -9.3,
      south: 38.3,
      east: -8.8,
      north: 38.7,
      limit: 100,
      offset: 0,
    })).resolves.toEqual({ candidates: [] });
    expect(query).toHaveBeenCalledOnce();
  });
});
