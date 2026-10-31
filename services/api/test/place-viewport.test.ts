import { describe, expect, it, vi } from "vitest";
import { adaptiveRevealZoom, RockdevPlaceService } from "../src/rockdev/place-service.js";

describe("place hierarchy viewport", () => {
  it('accepts a world overview and filtered map read with the same permission and result limits',async()=>{
    const query=vi.fn(async(_sql:string,_args?:unknown[])=>({rows:[]})),release=vi.fn(),check=vi.fn(async()=>({allowed:true}));
    const service=new RockdevPlaceService({query,connect:async()=>({query,release})} as never,{check} as never);
    const world={west:-180,south:-85,east:180,north:85,zoom:1,limit:50};
    await expect(service.rootRegionViewport('actor',world,true)).resolves.toMatchObject({places:[],truncated:false});
    expect(query.mock.calls[0]?.[1]).toEqual(expect.arrayContaining([-180,-85,180,85,51]));
    await expect(service.mapViewport('actor',world)).resolves.toMatchObject({places:[],truncated:false});
    expect(check).toHaveBeenCalledWith(expect.objectContaining({permissionKey:'rockdev.view'}));
    expect(release).toHaveBeenCalledOnce();
    await expect(service.viewport('actor',world)).rejects.toThrow('place viewport exceeds its bound');
  });
  it("reveals a small Sector's children by the first unclustered place zoom", () => {
    expect(adaptiveRevealZoom({west:-8.5004,south:39.9996,east:-8.4996,north:40.0004})).toBe(17);
  });
  it("includes a reviewed root Boulder with media in a valid feed", async () => {
    const actor = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
    const boulderId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";
    const query = vi.fn(async (statement: string) => {
      if (statement.includes("WITH RECURSIVE included")) return { rows: [] };
      if (statement.includes("FROM rockdev.boulders boulder")) return { rows: [{
        id: boulderId,
        parent_place_id: null,
        parent_depth: -1,
        name: "Reviewed root Boulder",
        notes: null,
        feature_kind: "BOULDER",
        parent_lifecycle: "DEVELOPMENT_ADVANCED",
        location: '{"type":"Point","coordinates":[-9.09,38.44]}',
        position_source: "MANUAL",
        aggregate_revision: "1",
        geometry_revision: "1",
        creation_origin: "DIRECT",
        source_kind: "DIRECT",
        originating_candidate_id: null,
        created_by: actor,
        created_at: new Date("2026-09-19T12:00:00Z"),
        updated_at: new Date("2026-09-19T12:00:00Z"),
        tombstoned_at: null,
        has_discovery_evidence: true,
        has_media: true,
        has_topos: false,
        has_assignments: false,
        assigned_actor_ids: [],
        has_promotion_work: false,
        has_catalog_submission: false,
      }] };
      throw new Error(`unexpected query: ${statement}`);
    });
    const client = { query, release: vi.fn() };
    const service = new RockdevPlaceService(
      { connect: vi.fn(async () => client) } as never,
      { check: vi.fn(async () => ({ allowed: true })) } as never,
    );

    const feed = await service.viewport(actor, {
      west: -9.1, south: 38.43, east: -9.08, north: 38.45, zoom: 19,
    });
    expect(feed.places).toMatchObject([{
      placeId: boulderId,
      management: { deletion: {
        status: "BLOCKED",
        blockers: ["HAS_DISCOVERY_EVIDENCE", "HAS_BOULDER_MEDIA"],
      } },
    }]);
  });

  it("binds fractional MapLibre zoom values as double precision", async () => {
    const zoom = 19.790310153201077;
    const query = vi.fn(async (statement: string, parameters?: unknown[]) => {
      if (statement.includes("WITH RECURSIVE included")) return { rows: [] };
      if (statement.includes("FROM rockdev.boulders boulder")) {
        expect(statement).toContain("$5::double precision >= 17");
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
