import { describe, expect, it, vi } from "vitest";
import { RockdevPlaceService } from "../src/rockdev/place-service.js";

const actorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
const mutationId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";
const placeId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d03";
const footprint = '{"type":"Polygon","coordinates":[[[-9.102,38.439],[-9.1,38.439],[-9.1,38.441],[-9.102,38.441],[-9.102,38.439]]]}';
const labelPoint = '{"type":"Point","coordinates":[-9.101,38.44]}';

function row(revision = "1") {
  return {
    id: placeId,
    kind: "SEARCH_AREA",
    parent_id: null,
    depth: 0,
    name: "Look here",
    lifecycle: "POTENTIAL_UNVISITED",
    label_point: labelPoint,
    footprint,
    footprint_mode: "PROVISIONAL",
    aggregate_revision: revision,
    geometry_revision: revision,
    source_kind: "DIRECT",
    created_by: actorId,
    created_at: new Date("2026-10-21T10:00:00.000Z"),
    updated_at: new Date("2026-10-21T10:00:00.000Z"),
    tombstoned_at: null,
    characteristics: [],
    has_children: false,
    has_promotion_work: false,
    has_catalog_submission: false,
  };
}

function access() {
  return {
    check: vi.fn(async ({ permissionKey }: { permissionKey: string }) => ({
      allowed: permissionKey === "rockdev.location.create",
    })),
  };
}

describe("search area radius", () => {
  it("buffers a new search area at 25 metres unless the request chooses another radius", async () => {
    const radii: unknown[] = [];
    const client = {
      query: vi.fn(async (statement: string, parameters?: unknown[]) => {
        if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) return { rows: [] };
        if (statement.includes("set_config") || statement.includes("pg_advisory_xact_lock")) return { rows: [] };
        if (statement.includes("FROM rockdev.place_actions")) return { rows: [] };
        if (statement.includes("INSERT INTO rockdev.development_place_containers")) {
          radii.push(parameters?.[4]);
          expect(parameters?.[7]).toBe("SEARCH_AREA");
          expect(statement).toContain("ST_Buffer");
          return { rows: [{ ...row(), id: parameters?.[0] }] };
        }
        if (statement.includes("INSERT INTO rockdev.place_geometry_revisions")) {
          expect(JSON.parse(String(parameters?.[2])).footprintRadiusMetres).toBe(parameters?.[4] === undefined ? radii.at(-1) : radii.at(-1));
          expect(JSON.parse(String(parameters?.[2])).footprintRadiusMetres).toBe(radii.at(-1));
          return { rows: [] };
        }
        if (statement.includes("INSERT INTO rockdev.place_actions")) return { rows: [] };
        throw new Error(`unexpected query: ${statement}`);
      }),
      release: vi.fn(),
    };
    const service = new RockdevPlaceService({ connect: vi.fn(async () => client) } as never, access() as never);
    const location = { type: "Point" as const, coordinates: [-9.101, 38.44] as [number, number] };
    await service.createPointProposal(actorId, { kind: "SEARCH_AREA", mutationId, name: "Look here", location });
    await service.createPointProposal(actorId, {
      kind: "SEARCH_AREA", mutationId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d04", name: "Wider look", location, radiusMetres: 80,
    });
    expect(radii).toEqual([25, 80]);
    await expect(service.createPointProposal(actorId, {
      kind: "SEARCH_AREA", mutationId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d05", name: "Too small", location, radiusMetres: 4,
    })).rejects.toThrow();
    expect(radii).toEqual([25, 80]);
  });

  it("replaces a circular search area and refuses a mapped outline", async () => {
    const updates: unknown[][] = [];
    const client = {
      query: vi.fn(async (statement: string, parameters?: unknown[]) => {
        if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) return { rows: [] };
        if (statement.includes("set_config") || statement.includes("pg_advisory_xact_lock")) return { rows: [] };
        if (statement.includes("FROM rockdev.place_actions")) return { rows: [] };
        if (statement.includes("collaboration_field_leases")) return { rows: [], rowCount: 0 };
        if (statement.includes("FOR UPDATE")) return { rows: [row()] };
        if (statement.includes("ST_NumInteriorRings")) return { rows: [{ holes: 0, points: 33, min_m: 24.8, max_m: 25.2, area_m: 1960 }] };
        if (statement.includes("UPDATE rockdev.development_place_containers")) {
          updates.push(parameters ?? []);
          return { rows: [] };
        }
        if (statement.includes("INSERT INTO rockdev.place_geometry_revisions")) {
          expect(JSON.parse(String(parameters?.[2]))).toMatchObject({ kind: "SEARCH_AREA_RADIUS", radiusMetres: 40 });
          return { rows: [] };
        }
        if (statement.includes("WHERE place.id")) return { rows: [row("2")] };
        if (statement.includes("INSERT INTO rockdev.place_actions")) return { rows: [] };
        throw new Error(`unexpected query: ${statement}`);
      }),
      release: vi.fn(),
    };
    const service = new RockdevPlaceService({ connect: vi.fn(async () => client) } as never, access() as never);
    const saved = await service.updateSearchAreaRadius(actorId, placeId, {
      mutationId, expectedAggregateRevision: 1, expectedGeometryRevision: 1, radiusMetres: 40,
    });
    expect(updates).toEqual([[placeId, 40]]);
    expect(saved.place.kind).toBe("SEARCH_AREA");
    expect(saved.replayed).toBe(false);

    client.query.mockImplementation(async (statement: string) => {
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) return { rows: [] };
      if (statement.includes("set_config") || statement.includes("pg_advisory_xact_lock")) return { rows: [] };
      if (statement.includes("FROM rockdev.place_actions")) return { rows: [] };
      if (statement.includes("collaboration_field_leases")) return { rows: [], rowCount: 0 };
      if (statement.includes("FOR UPDATE")) return { rows: [row()] };
      if (statement.includes("ST_NumInteriorRings")) return { rows: [{ holes: 1, points: 40, min_m: 20, max_m: 22, area_m: 1400 }] };
      if (statement.includes("UPDATE")) throw new Error("mapped outline must not be replaced");
      return { rows: [] };
    });
    await expect(service.updateSearchAreaRadius(actorId, placeId, {
      mutationId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d06",
      expectedAggregateRevision: 1, expectedGeometryRevision: 1, radiusMetres: 40,
    })).rejects.toMatchObject({ code: "invalid_geometry" });
  });
});
