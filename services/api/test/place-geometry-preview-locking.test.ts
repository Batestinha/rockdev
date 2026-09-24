import { describe, expect, it, vi } from "vitest";
import { RockdevPlaceService } from "../src/rockdev/place-service.js";

const actorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
const previewId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";
const mutationId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d03";
const parentId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d04";
const requestSha256 = "a".repeat(64);

describe("place geometry preview confirmation locking", () => {
  it("rejects retired manual confirmations before reading preview evidence", async () => {
    const statements: string[] = [];
    const stopAfterPreview = new Error("stop after immutable preview read");
    const client = {
      query: vi.fn(async (statement: string) => {
        statements.push(statement);
        if (statement.includes("pg_advisory_xact_lock")) return {rows:[]};
        if (statement === "BEGIN" || statement === "ROLLBACK") return { rows: [] };
        if (statement.includes("set_config('rockdev.human_actor_id'")) return {rows:[]};
        if (statement.includes("FROM rockdev.place_actions")) return { rows: [] };
        if (statement.includes("FROM rockdev.place_geometry_previews")) {
          return {
            rows: [{
              id: previewId,
              actor_user_id: actorId,
              request_sha256: requestSha256,
              parent_place_id: parentId,
              parent_aggregate_revision: "1",
              child_revision_bindings: [],
              assignment_ids: [],
              computed_label_point: '{"type":"Point","coordinates":[-8.9,38.5]}',
              computed_footprint: '{"type":"Polygon","coordinates":[[[-9,38],[-8,38],[-8,39],[-9,38]]]}',
              direct_sibling_subtree_ids: [],
              basis: {},
              basis_sha256: "b".repeat(64),
              created_at: new Date(),
              expires_at: new Date(Date.now() + 60_000),
            }],
          };
        }
        if (statement.includes("FROM rockdev.development_place_containers")) {
          throw stopAfterPreview;
        }
        throw new Error(`unexpected statement: ${statement}`);
      }),
      release: vi.fn(),
    };
    const service = new RockdevPlaceService(
      { connect: vi.fn(async () => client) } as never,
      { check: vi.fn(async () => ({ allowed: true })) } as never,
    );

    await expect(service.confirmContainer(actorId, {
      mutationId,
      previewId,
      requestSha256,
    })).rejects.toMatchObject({code:"invalid_place_kind"});

    const previewRead = statements.find((statement) =>
      statement.includes("FROM rockdev.place_geometry_previews"));
    expect(previewRead).toBeUndefined();
    expect(statements.some(statement=>/^\s*(INSERT|UPDATE|DELETE)\b/iu.test(statement))).toBe(false);
    expect(client.release).toHaveBeenCalledOnce();
  });
});
