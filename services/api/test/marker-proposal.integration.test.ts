import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { RockdevPlaceService } from "../src/rockdev/place-service.js";

const databaseUrl = process.env.ROCKDEV_DETECTOR_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase("v2 marker proposal persistence", () => {
  it("commits an exact label point with immutable geometry/action evidence and replays safely", async () => {
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    await client.query("SET ROLE rockdev_api");
    const release = vi.fn();
    const service = new RockdevPlaceService({
      connect: vi.fn(async () => ({
        query: client.query.bind(client),
        release,
      })),
    } as never, {
      check: vi.fn(async ({ permissionKey }: { permissionKey: string }) => ({
        allowed: permissionKey === "rockdev.location.create",
      })),
    } as never);
    const actorUserId = randomUUID();
    const mutationId = randomUUID();
    const request = {
      mutationId,
      name: "Praia da Califórnia integration marker",
      location: { type: "Point" as const, coordinates: [-9.101, 38.44] as [number, number] },
    };
    try {
      const created = await service.createMarkerProposal(actorUserId, request);
      expect(created).toMatchObject({
        replayed: false,
        place: {
          kind: "REGION",
          name: request.name,
          labelPoint: request.location,
          footprintMode: "PROVISIONAL",
        },
      });
      await expect(service.createMarkerProposal(actorUserId, request)).resolves.toMatchObject({
        replayed: true,
        place: { placeId: created.place.placeId },
      });
      await expect(service.createMarkerProposal(actorUserId, {
        ...request,
        name: `${request.name} conflict`,
      })).rejects.toMatchObject({ code: "idempotency_conflict" });

      const evidence = await client.query<{
        geometry_count: string;
        action_count: string;
        distance_metres: number;
      }>(`
        SELECT
          (SELECT count(*)::text FROM rockdev.place_geometry_revisions
            WHERE place_id = $1) AS geometry_count,
          (SELECT count(*)::text FROM rockdev.place_actions
            WHERE target_place_id = $1) AS action_count,
          ST_Distance(container.label_point::geography,
            ST_SetSRID(ST_Point($2,$3),4326)::geography) AS distance_metres
        FROM rockdev.development_place_containers container
        WHERE container.id = $1
      `, [created.place.placeId, request.location.coordinates[0], request.location.coordinates[1]]);
      expect(evidence.rows[0]).toEqual({
        geometry_count: "1",
        action_count: "1",
        distance_metres: 0,
      });
    } finally {
      await client.end();
    }
    expect(release).toHaveBeenCalledTimes(3);
  });
});
