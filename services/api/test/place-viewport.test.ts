import { describe, expect, it, vi } from "vitest";
import { RockdevPlaceService } from "../src/rockdev/place-service.js";

describe("place hierarchy viewport", () => {
  it("binds fractional MapLibre zoom values as double precision", async () => {
    const zoom = 19.790310153201077;
    const query = vi.fn(async (statement: string, parameters?: unknown[]) => {
      if (statement.includes("WITH RECURSIVE included")) return { rows: [] };
      if (statement.includes("FROM rockdev.boulders boulder")) {
        expect(statement).toContain("$5::double precision >= 18");
        expect(parameters?.[4]).toBe(zoom);
        return { rows: [] };
      }
      throw new Error(`unexpected query: ${statement}`);
    });
    const client = { query, release: vi.fn() };
    const service = new RockdevPlaceService(
      { connect: vi.fn(async () => client) } as never,
      { check: vi.fn(async () => ({ allowed: true })) } as never,
    );

    await expect(service.viewport("018fd3dd-7f55-7c33-b2c7-66c6f7f14d01", {
      west: -9.101,
      south: 38.44,
      east: -9.09,
      north: 38.45,
      zoom,
      limit: 5_000,
    })).resolves.toMatchObject({ places: [], truncated: false });
    expect(client.release).toHaveBeenCalledOnce();
  });
});
