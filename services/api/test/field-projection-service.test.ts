import { describe, expect, it, vi } from "vitest";
import { RockdevFieldProjectionService } from "../src/rockdev/field-projection-service.js";

const actorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f16001";
const otherActorId = "018fd3dd-7f55-7c33-b2c7-66c6f7f16002";
const placeId = "018fd3dd-7f55-7c33-b2c7-66c6f7f16003";
const projectionId = "018fd3dd-7f55-7c33-b2c7-66c6f7f16004";
const mutationId = "018fd3dd-7f55-7c33-b2c7-66c6f7f16005";

function blockedProjection(creator = actorId, fieldSchemaVersion = 'rockdev-field-v4') {
  return {
    projection_id: projectionId,
    place_id: placeId,
    place_kind: "AREA" as const,
    place_aggregate_revision: "3",
    target_project_id: fieldSchemaVersion,
    field_schema_version: fieldSchemaVersion,
    source_feature_id: placeId,
    status: "BLOCKED" as const,
    attempt_count: 2,
    next_attempt_at: new Date("2026-09-07T10:00:00.000Z"),
    blocked_reason: "projection_revision_conflict",
    mergin_project_version: null,
    updated_at: new Date("2026-09-07T10:00:00.000Z"),
    assigned_actor_user_id: creator,
  };
}

function retryFixture(creator = actorId, fieldSchemaVersion = 'rockdev-field-v4') {
  let retainedAction: {
    intent_id: string;
    request_sha256: string;
    response_snapshot: unknown;
  } | undefined;
  const client = {
    query: vi.fn(async (sqlInput: string, parameters?: unknown[]) => {
      const sql = sqlInput.replaceAll(/\s+/gu, " ").trim();
      if (sql.includes("FROM rockdev.field_projection_retry_actions")) {
        return { rows: retainedAction ? [retainedAction] : [], rowCount: retainedAction ? 1 : 0 };
      }
      if (sql.includes("FROM rockdev.field_projection_intents AS intent") &&
          sql.includes("FOR UPDATE OF work")) {
        return { rows: [blockedProjection(creator, fieldSchemaVersion)], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE rockdev.field_projection_work AS work")) {
        return {
          rows: [{
            ...blockedProjection(creator, fieldSchemaVersion),
            status: "PENDING" as const,
            blocked_reason: null,
            updated_at: new Date("2026-09-07T10:01:00.000Z"),
          }],
          rowCount: 1,
        };
      }
      if (sql.startsWith("INSERT INTO rockdev.field_projection_retry_actions")) {
        retainedAction = {
          intent_id: String(parameters?.[2]),
          request_sha256: String(parameters?.[4]),
          response_snapshot: JSON.parse(String(parameters?.[5])),
        };
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }),
    release: vi.fn(),
  };
  const pool = {
    query: vi.fn(async () => ({ rows: [{ available: true }], rowCount: 1 })),
    connect: vi.fn(async () => client),
  };
  const access = {
    check: vi.fn(async ({ permissionKey }: { permissionKey: string }) => ({
      allowed: permissionKey === "rockdev.view",
    })),
  };
  return { client, pool, access };
}

describe("field projection status and retry", () => {
  it("returns an empty status history before migration 047 without querying place tables", async () => {
    const pool = {
      query: vi.fn(async () => ({ rows: [{ available: false }], rowCount: 1 })),
    };
    const service = new RockdevFieldProjectionService(
      pool as never,
      { check: vi.fn(async () => ({ allowed: true })) } as never,
    );

    await expect(service.list(actorId, placeId)).resolves.toEqual({
      schemaVersion: 1,
      contract: "topomare.rockdev.field-projection.v1",
      placeId,
      projections: [],
    });
    expect(pool.query).toHaveBeenCalledOnce();
  });

  it("requeues a creator-owned blocked projection and replays the exact response", async () => {
    const fixture = retryFixture();
    const service = new RockdevFieldProjectionService(
      fixture.pool as never,
      fixture.access as never,
    );
    const request = { mutationId, projectionId };

    const first = await service.retry(actorId, placeId, request);
    const replay = await service.retry(actorId, placeId, request);

    expect(first).toMatchObject({
      replayed: false,
      projection: { projectionId, placeId, status: "PENDING", attemptCount: 2 },
    });
    expect(replay).toEqual({ ...first, replayed: true });
    expect(fixture.client.query.mock.calls.filter(([sql]) =>
      String(sql).includes("INSERT INTO rockdev.field_projection_retry_actions"))).toHaveLength(1);
  });

  it("denies a blocked retry to a non-creator who lacks curator permission", async () => {
    const fixture = retryFixture(otherActorId);
    const service = new RockdevFieldProjectionService(
      fixture.pool as never,
      fixture.access as never,
    );

    await expect(service.retry(actorId, placeId, { mutationId, projectionId }))
      .rejects.toMatchObject({ code: "permission_denied" });
    expect(fixture.client.query.mock.calls.some(([sql]) =>
      String(sql).startsWith("UPDATE rockdev.field_projection_work"))).toBe(false);
  });

  it('retains old projection history without resubmitting work to a retired field project', async () => {
    const fixture=retryFixture(actorId,'rockdev-field-v3');
    const service=new RockdevFieldProjectionService(fixture.pool as never,fixture.access as never);
    await expect(service.retry(actorId,placeId,{mutationId,projectionId})).rejects.toMatchObject({code:'projection_not_blocked'});
    expect(fixture.client.query.mock.calls.some(([sql])=>String(sql).includes('UPDATE rockdev.field_projection_work'))).toBe(false);
  });
});
