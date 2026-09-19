import { describe, expect, it, vi } from "vitest";
import { RockdevPlaceService } from "../src/rockdev/place-service.js";
import { createServer } from "../src/server.js";

const actorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
const mutationId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";

function markerClient(statements: string[]) {
  return {
    query: vi.fn(async (statement: string, parameters?: unknown[]) => {
      statements.push(statement);
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(statement)) return { rows: [] };
      if (statement.includes("set_config('rockdev.human_actor_id'")) {
        expect(parameters).toEqual([actorId]);
        return { rows: [] };
      }
      if (statement.includes("pg_advisory_xact_lock")) return { rows: [] };
      if (statement.includes("FROM rockdev.place_actions")) return { rows: [] };
      if (statement.includes("INSERT INTO rockdev.development_place_containers")) {
        expect(statement).toContain("ST_Buffer");
        expect(statement).toContain("'PROVISIONAL'");
        expect(parameters?.[7]).toBe("REGION");
        return {
          rows: [{
            id: parameters?.[0],
            kind: "REGION",
            parent_id: null,
            depth: 0,
            name: parameters?.[1],
            lifecycle: "DEVELOPMENT_STARTED",
            label_point: JSON.stringify({
              type: "Point",
              coordinates: [parameters?.[2], parameters?.[3]],
            }),
            footprint: '{"type":"Polygon","coordinates":[[[-9.102,38.439],[-9.1,38.439],[-9.1,38.441],[-9.102,38.441],[-9.102,38.439]]]}',
            footprint_mode: "PROVISIONAL",
            aggregate_revision: "1",
            geometry_revision: "1",
            source_kind: "DIRECT",
            created_by: actorId,
            created_at: new Date("2026-09-06T10:00:00.000Z"),
            updated_at: new Date("2026-09-06T10:00:00.000Z"),
            tombstoned_at: null,
          }],
        };
      }
      if (statement.includes("INSERT INTO rockdev.place_geometry_revisions") ||
          statement.includes("INSERT INTO rockdev.place_actions")) return { rows: [] };
      throw new Error(`unexpected query: ${statement}`);
    }),
    release: vi.fn(),
  };
}

function markerAccess() {
  return {
    runAuthorized: vi.fn(async (_input: unknown, operation: (actor: {
      topomareUserId: string;
      permissionKey: "rockdev.location.create";
    }) => Promise<unknown>) => operation({
      topomareUserId: actorId,
      permissionKey: "rockdev.location.create",
    })),
    check: vi.fn(async ({ permissionKey }: { permissionKey: string }) => ({
      allowed: permissionKey === "rockdev.location.create",
    })),
  };
}

describe("current point Region proposals", () => {
  it("keeps curated polygon Region creation behind the administrator permission", async () => {
    const connect = vi.fn(() => {
      throw new Error("permission check must happen before database access");
    });
    const check = vi.fn(async () => ({ allowed: false }));
    const service = new RockdevPlaceService({ connect } as never, { check } as never);

    await expect(service.createRegion(actorId, {
      mutationId,
      name: "Curated Praia boundary",
      labelPoint: { type: "Point", coordinates: [-9.101, 38.44] },
      footprint: {
        type: "Polygon",
        coordinates: [[
          [-9.102, 38.439], [-9.1, 38.439], [-9.1, 38.441],
          [-9.102, 38.441], [-9.102, 38.439],
        ]],
      },
    })).rejects.toMatchObject({ code: "permission_denied" });
    expect(check).toHaveBeenCalledWith({
      userId: actorId,
      applicationKey: "rockdev",
      permissionKey: "rockdev.admin",
    });
    expect(connect).not.toHaveBeenCalled();
  });

  it("persists a point as a provisional hierarchy root instead of a retired legacy site", async () => {
    const statements: string[] = [];
    const client = markerClient(statements);
    const access = markerAccess();
    const service = new RockdevPlaceService(
      { connect: vi.fn(async () => client) } as never,
      access as never,
    );

    await expect(service.createPointProposal(actorId, {
      kind: "REGION",
      mutationId,
      name: "Praia da Califórnia",
      location: { type: "Point", coordinates: [-9.101, 38.44] },
    })).resolves.toMatchObject({
      replayed: false,
      place: {
        kind: "REGION",
        name: "Praia da Califórnia",
        lifecycle: "DEVELOPMENT_STARTED",
        footprintMode: "PROVISIONAL",
        labelPoint: { type: "Point", coordinates: [-9.101, 38.44] },
      },
    });
    expect(statements.some((statement) =>
      statement.includes("INSERT INTO rockdev.development_sites"))).toBe(false);
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("serves current point proposals and rejects retired marker and Site saves without database access", async () => {
    const statements: string[] = [];
    const client = markerClient(statements);
    const access = markerAccess();
    const server = createServer({
      pool: { connect: vi.fn(async () => client), query: vi.fn() } as never,
      access: access as never,
      catalogProposals: { submit: vi.fn() } as never,
      catalogEvidenceToken: "catalog-evidence-service-token-000001",
      featureFlags: {
        spatialEpoch: true,
        dgtAcquisition: false,
        discovery: false,
      },
    });
    try {
      const payload = {
        kind: "REGION",
        mutationId,
        name: "Praia da Califórnia",
        location: { type: "Point", coordinates: [-9.101, 38.44] },
      };
      const response = await server.inject({
        method: "POST",
        url: "/v4/rockdev/places/point-proposals",
        headers: { authorization: "Bearer opaque-platform-access-token" },
        payload,
      });
      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({
        replayed: false,
        place: { name: payload.name, kind: "REGION", labelPoint: payload.location },
      });

      const count = statements.length;
      for (const url of ["/v2/rockdev/places/point-proposals", "/v1/rockdev/sites", "/v2/rockdev/places/marker-proposals"]) {
        const retired = await server.inject({ method: "POST", url,
          headers: { authorization: "Bearer opaque-platform-access-token" }, payload });
        expect(retired.statusCode).toBe(404);
      }
      expect(statements).toHaveLength(count);
      expect(statements.some((statement) =>
        statement.includes("INSERT INTO rockdev.development_sites"))).toBe(false);
    } finally {
      await server.close();
    }
  });
});
