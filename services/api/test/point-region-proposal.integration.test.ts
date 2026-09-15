import { randomUUID } from "node:crypto";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { RockdevPhotoService } from "../src/rockdev/photo-service.js";
import { RockdevPlaceService } from "../src/rockdev/place-service.js";

const databaseUrl = process.env.ROCKDEV_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase("current point Region persistence", () => {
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
      kind: "REGION" as const,
      mutationId,
      name: "Praia da Califórnia integration marker",
      location: { type: "Point" as const, coordinates: [-9.101, 38.44] as [number, number] },
    };
    try {
      const created = await service.createPointProposal(actorUserId, request);
      expect(created).toMatchObject({
        replayed: false,
        place: {
          kind: "REGION",
          name: request.name,
          labelPoint: request.location,
          footprintMode: "PROVISIONAL",
        },
      });
      await expect(service.createPointProposal(actorUserId, request)).resolves.toMatchObject({
        replayed: true,
        place: { placeId: created.place.placeId },
      });
      await expect(service.createPointProposal(actorUserId, {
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

  it("persists the Region to Area to Sector to Boulder media workflow", async () => {
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    await client.query("SET ROLE rockdev_api");
    const release = vi.fn();
    const pool = {
      query: client.query.bind(client),
      connect: vi.fn(async () => ({ query: client.query.bind(client), release })),
    };
    const access = {
      check: vi.fn(async () => ({ allowed: true })),
    };
    const places = new RockdevPlaceService(pool as never, access as never);
    const expectedPhotoSha256 = "a".repeat(64);
    const canonicalPixelSha256 = "b".repeat(64);
    const fixtureNow = (await client.query<{ fixture_now: Date }>("SELECT clock_timestamp() AS fixture_now")).rows[0]!.fixture_now.getTime();
    const photoTime = (minutes: number) => new Date(fixtureNow + minutes * 60_000).toISOString();
    const photos = new RockdevPhotoService(pool as never, access as never, {
      authorizeUpload: vi.fn(async ({ uploadId }: { uploadId: string }) => ({
        uploadUrl: `https://media.example.test/uploads/${uploadId}`,
        uploadMethod: "PUT" as const,
        requiredHeaders: { "content-type": "image/jpeg" },
      })),
      finalizeUpload: vi.fn(async () => ({
        objectKey: `sha256/${expectedPhotoSha256.slice(0, 2)}/${expectedPhotoSha256}`,
        sha256: expectedPhotoSha256,
        byteSize: 2_048,
        mimeType: "image/jpeg",
        width: 1_600,
        height: 1_200,
        canonicalPixelSha256,
        pixelDecoderSha256: "c".repeat(64),
        verifiedAt: photoTime(5),
      })),
      authorizeRead: vi.fn(async ({ photoId }: { photoId: string }) => ({
        url: `https://media.example.test/read/${photoId}`,
        expiresAt: photoTime(20),
      })),
    } as never, () => new Date(fixtureNow));
    const actorUserId = randomUUID();
    try {
      const root = (await places.createPointProposal(actorUserId, {
        mutationId: randomUUID(),
        kind: "REGION",
        name: `Praia da Califórnia workflow ${randomUUID()}`,
        location: { type: "Point", coordinates: [-9.101, 38.44] },
      })).place;
      if (root.kind === "BOULDER") throw new Error("test root unexpectedly became a Boulder");

      const contextual = await places.parentCandidates(actorUserId, {
        kind: "AREA",
        longitude: -9.103,
        latitude: 38.44,
        selectedParentPlaceId: root.placeId,
        limit: 100,
      });
      expect(contextual.recommendation).toEqual({
        parentPlaceId: root.placeId,
        basis: "SELECTED_CONTEXT",
        outsideFootprint: true,
      });

      const area = (await places.createPointProposal(actorUserId, {
        mutationId: randomUUID(),
        kind: "AREA",
        parentPlaceId: root.placeId,
        expectedParentAggregateRevision: root.aggregateRevision,
        name: "Califórnia west integration area",
        location: { type: "Point", coordinates: [-9.103, 38.44] },
      })).place;
      expect(area).toMatchObject({ kind: "AREA", parentPlaceId: root.placeId,
        footprintMode: "PROVISIONAL" });

      await expect(places.createPointProposal(actorUserId, {
        mutationId: randomUUID(),
        kind: "AREA",
        parentPlaceId: root.placeId,
        expectedParentAggregateRevision: root.aggregateRevision,
        name: "Stale area",
        location: { type: "Point", coordinates: [-9.104, 38.44] },
      })).rejects.toMatchObject({ code: "revision_conflict" });
      await expect(places.createPointProposal(actorUserId, {
        mutationId: randomUUID(),
        kind: "SECTOR",
        parentPlaceId: root.placeId,
        expectedParentAggregateRevision: root.aggregateRevision + 1,
        name: "Invalid root sector",
        location: { type: "Point", coordinates: [-9.103, 38.44] },
      })).rejects.toMatchObject({ code: "invalid_parent" });

      if (area.kind === "BOULDER") throw new Error("test Area unexpectedly became a Boulder");
      const sector = (await places.createPointProposal(actorUserId, {
        mutationId: randomUUID(),
        kind: "SECTOR",
        parentPlaceId: area.placeId,
        expectedParentAggregateRevision: area.aggregateRevision,
        name: "Sea wall integration sector",
        location: { type: "Point", coordinates: [-9.1031, 38.4401] },
      })).place;
      if (sector.kind === "BOULDER") throw new Error("test Sector unexpectedly became a Boulder");

      await expect(places.createPointProposal(actorUserId, {
        mutationId: randomUUID(),
        kind: "BOULDER",
        parentPlaceId: area.placeId,
        expectedParentAggregateRevision: area.aggregateRevision + 1,
        name: "Invalid Area Boulder",
        location: { type: "Point", coordinates: [-9.1032, 38.4402] },
        positionSource: "MANUAL",
      })).rejects.toMatchObject({ code: "invalid_parent" });

      const boulder = (await places.createPointProposal(actorUserId, {
        mutationId: randomUUID(),
        kind: "BOULDER",
        parentPlaceId: sector.placeId,
        expectedParentAggregateRevision: sector.aggregateRevision,
        name: "Wave integration Boulder",
        notes: "Dry landing at low tide",
        location: { type: "Point", coordinates: [-9.1032, 38.4402] },
        positionSource: "GPS",
      })).place;
      expect(boulder).toMatchObject({
        kind: "BOULDER",
        parentPlaceId: sector.placeId,
        notes: "Dry landing at low tide",
        location: { type: "Point", coordinates: [-9.1032, 38.4402] },
      });

      const upload = await photos.createUploadIntent(actorUserId, boulder.placeId, {
        mutationId: randomUUID(),
        fileName: "wave.jpg",
        byteSize: 2_048,
        mimeType: "image/jpeg",
        sha256: expectedPhotoSha256,
        width: 1_600,
        height: 1_200,
        capturedAt: photoTime(-1),
      });
      const completed = await photos.completeUpload(actorUserId, upload.uploadId, {});
      const media = await photos.listPlaceMedia(actorUserId, boulder.placeId);
      const read = await photos.authorizePhotoRead(actorUserId, completed.photoId);
      expect(media).toMatchObject({
        placeId: boulder.placeId,
        scopeKind: "BOULDER",
        boulders: [{
          id: boulder.placeId,
          photos: [{ id: completed.photoId, blobSha256: expectedPhotoSha256 }],
        }],
      });
      expect(read).toMatchObject({
        url: `https://media.example.test/read/${completed.photoId}`,
      });

      const evidence = await client.query<{
        exact_current_projection_count: string;
        provisional_count: string;
        photo_count: string;
      }>(`
        SELECT
          (SELECT count(*)::text
           FROM (
             SELECT place.id
             FROM rockdev.development_place_containers AS place
             WHERE place.id = ANY($1::uuid[]) AND EXISTS (
               SELECT 1 FROM rockdev.field_projection_intents AS intent
               JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id
               WHERE intent.container_place_id = place.id
                 AND intent.place_aggregate_revision = place.aggregate_revision
                 AND intent.place_geometry_revision = place.geometry_revision
                 AND work.status = 'PENDING'
             )
             UNION ALL
             SELECT candidate.id
             FROM rockdev.boulders AS candidate
             WHERE candidate.id = $2 AND EXISTS (
               SELECT 1 FROM rockdev.field_projection_intents AS intent
               JOIN rockdev.field_projection_work AS work ON work.intent_id = intent.id
               WHERE intent.boulder_id = candidate.id
                 AND intent.place_aggregate_revision = candidate.aggregate_revision
                 AND intent.place_geometry_revision = candidate.geometry_revision
                 AND work.status = 'PENDING'
             )
           ) AS exact_current) AS exact_current_projection_count,
          (SELECT count(*)::text FROM rockdev.development_place_containers
           WHERE id = ANY($1::uuid[]) AND footprint_mode = 'PROVISIONAL') AS provisional_count,
          (SELECT count(*)::text FROM rockdev.protected_photos WHERE id = $3) AS photo_count
      `, [[root.placeId, area.placeId, sector.placeId], boulder.placeId, completed.photoId]);
      expect(evidence.rows[0]).toEqual({
        exact_current_projection_count: "4",
        provisional_count: "0",
        photo_count: "1",
      });
    } finally {
      await client.end();
    }
  });
});
