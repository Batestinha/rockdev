import { describe, expect, it, vi } from "vitest";
import { RockdevPlaceService } from "../src/rockdev/place-service.js";

const actorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
const regionId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d11";
const areaId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d12";
const sectorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d13";

function candidate(
  id: string,
  kind: "REGION" | "AREA" | "SECTOR",
  name: string,
  depth: number,
  covers: boolean,
  distance: number,
) {
  return {
    id,
    kind,
    name,
    depth,
    aggregate_revision: String(depth + 2),
    covers,
    distance_metres: distance,
    breadcrumbs: [{ placeId: id, kind, name, aggregateRevision: depth + 2 }],
  };
}

function serviceWithRows(rows: ReturnType<typeof candidate>[], allowed = true) {
    const query = vi.fn(async (statement: string, parameters?: unknown[]) => {
      expect(statement).toContain("covers DESC");
      expect(statement).toContain("candidate.depth END DESC");
      expect(statement).toContain("candidate.depth < 32");
      expect(statement).toContain("candidate.name");
    expect(parameters?.[4]).toBe(100);
    return { rows };
  });
  const client = { query, release: vi.fn() };
  const access = { check: vi.fn(async () => ({ allowed })) };
  return {
    query,
    access,
    service: new RockdevPlaceService(
      { connect: vi.fn(async () => client) } as never,
      access as never,
    ),
  };
}

describe("point-place parent candidates", () => {
  it.each([
    ["AREA", ["REGION", "AREA"], "rockdev.location.create"],
    ["SECTOR", ["AREA", "SECTOR"], "rockdev.location.create"],
    ["BOULDER", ["SECTOR"], "rockdev.boulder.add"],
  ] as const)("binds only valid active parent kinds for %s", async (
    kind,
    validKinds,
    permission,
  ) => {
    const id = kind === "AREA" ? regionId : kind === "SECTOR" ? areaId : sectorId;
    const parentKind = kind === "AREA" ? "REGION" : kind === "SECTOR" ? "AREA" : "SECTOR";
    const fixture = serviceWithRows([candidate(id, parentKind, "Parent", 1, true, 0)]);
    const result = await fixture.service.parentCandidates(actorId, {
      kind,
      longitude: -9.101,
      latitude: 38.44,
      limit: 100,
    });

    expect(fixture.query.mock.calls[0]?.[1]?.[2]).toEqual(validKinds);
    expect(fixture.access.check).toHaveBeenCalledWith(expect.objectContaining({
      permissionKey: permission,
    }));
    expect(result.recommendation).toMatchObject({
      parentPlaceId: id,
      basis: "DEEPEST_COVERING",
      outsideFootprint: false,
    });
  });

  it("keeps a selected contextual parent even outside its footprint", async () => {
    const fixture = serviceWithRows([
      candidate(areaId, "AREA", "Covering area", 2, true, 0),
      candidate(sectorId, "SECTOR", "Selected sector", 3, false, 18),
    ]);
    const result = await fixture.service.parentCandidates(actorId, {
      kind: "SECTOR",
      longitude: -9.101,
      latitude: 38.44,
      selectedParentPlaceId: sectorId,
      limit: 100,
    });

    expect(result.recommendation).toEqual({
      parentPlaceId: sectorId,
      basis: "SELECTED_CONTEXT",
      outsideFootprint: true,
    });
  });

  it("falls back to the nearest deterministic candidate and keeps Regions parentless", async () => {
    const fixture = serviceWithRows([
      candidate(areaId, "AREA", "Nearest", 2, false, 7),
      candidate(sectorId, "SECTOR", "Farther", 3, false, 12),
    ]);
    await expect(fixture.service.parentCandidates(actorId, {
      kind: "SECTOR", longitude: -9.101, latitude: 38.44, limit: 100,
    })).resolves.toMatchObject({
      recommendation: { parentPlaceId: areaId, basis: "NEAREST", outsideFootprint: true },
    });

    const parentless = serviceWithRows([]);
    await expect(parentless.service.parentCandidates(actorId, {
      kind: "REGION", longitude: -9.101, latitude: 38.44, limit: 100,
    })).resolves.toMatchObject({ candidates: [] });
    expect(parentless.query).not.toHaveBeenCalled();
  });

  it("fails before reading hierarchy state when permission is denied", async () => {
    const fixture = serviceWithRows([], false);
    await expect(fixture.service.parentCandidates(actorId, {
      kind: "BOULDER", longitude: -9.101, latitude: 38.44, limit: 100,
    })).rejects.toMatchObject({ code: "permission_denied" });
    expect(fixture.query).not.toHaveBeenCalled();
  });
});
