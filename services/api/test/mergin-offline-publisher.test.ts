import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Pool } from "pg";
import {
  applyFieldProjection,
  applyOfflineOperations,
  MerginOfflinePublisherService,
  MerginCeOfflinePublisherTransport,
} from "../src/rockdev/mergin-offline-publisher.js";

const schemaCurrent = await readFile(
  new URL("../../../ops/mergin-project-v3/rockdev-field-v3.sql", import.meta.url),
  "utf8",
);
const databases: string[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((path) => rm(path, { force: true })));
});

function databaseCurrent(): DatabaseSync {
  const path = join(tmpdir(), `rockdev-offline-publisher-v2-${randomUUID()}.gpkg`);
  databases.push(path);
  const value = new DatabaseSync(path, { allowExtension: false });
  value.exec(schemaCurrent);
  return value;
}

describe("Mergin offline GeoPackage publication", () => {
  it("waits for the current publication ledgers before leasing credentials", async () => {
    const client = {
      query: vi.fn(async (sql: string) => {
        if (sql.includes("AS current_offline_sync")) return { rows: [{ current_offline_sync: false }] };
        if (["BEGIN","COMMIT"].includes(sql)) return { rows: [] };
        throw new Error(`unexpected publication query: ${sql}`);
      }),
      release: vi.fn(),
    };
    const lease = vi.fn(), publish = vi.fn();
    const publisher = new MerginOfflinePublisherService(
      { connect: vi.fn(async () => client) } as unknown as Pool,
      { lease } as never, { publish } as never,
    );
    await expect(publisher.runOnce()).resolves.toEqual({ status: "IDLE" });
    expect(lease).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledOnce();
  });

  it.each([1,2,3])("rejects retired sync-v%s before contacting Mergin", async (schemaVersion) => {
    const fetcher = vi.fn();
    const transport = new MerginCeOfflinePublisherTransport("https://mergin.example.test",1000,fetcher);
    await expect(transport.publish({projectPath:"fixture/current",upstreamProjectId:randomUUID(),
      credential:{login:"fixture",password:"unused",expiresAt:new Date(Date.now()+60000).toISOString()},
      batch:{schemaVersion} as never,objects:[]})).rejects.toMatchObject({code:"contract_invalid"});
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("writes an ordered Area, Sector, Boulder, and protected-photo submission in one v4 batch", () => {
    const value = databaseCurrent();
    const root = randomUUID();
    applyFieldProjection(value, {
      schemaVersion: 3,
      fieldSchemaVersion: "rockdev-field-v3",
      projectionIntentId: randomUUID(),
      sourceFeatureId: root,
      kind: "REGION",
      parentFeatureId: null,
      name: "Praia da Califórnia",
      lifecycle: "DEVELOPMENT_STARTED",
      aggregateRevision: 1,
      geometryRevision: 1,
      notes: null,
      location: { type: "Point", coordinates: [-9.101, 38.443] },
      observedAt: "2026-09-07T08:00:00.000Z",
    });
    const areaOperation = randomUUID();
    const sectorOperation = randomUUID();
    const boulderOperation = randomUUID();
    const area = randomUUID();
    const sector = randomUUID();
    const boulder = randomUUID();
    const photo = randomUUID();
    applyOfflineOperations(value, [{
      kind: "PLACE_CREATE",
      operationId: areaOperation,
      featureId: area,
      placeKind: "AREA",
      parent: {
        referenceKind: "ASSIGNED_PLACE",
        placeId: root,
        sourceFeatureId: root,
        expectedAggregateRevision: 1,
        expectedGeometryRevision: 1,
      },
      name: "Califórnia West",
      lifecycle: "DEVELOPMENT_STARTED",
      location: { type: "Point", coordinates: [-9.102, 38.443] },
      observedAt: "2026-09-07T08:01:00.000Z",
    }, {
      kind: "PLACE_CREATE",
      operationId: sectorOperation,
      featureId: sector,
      placeKind: "SECTOR",
      parent: { referenceKind: "EARLIER_IN_BATCH", creationOperationId: areaOperation },
      name: "Sea wall",
      lifecycle: "DEVELOPMENT_STARTED",
      location: { type: "Point", coordinates: [-9.103, 38.443] },
      observedAt: "2026-09-07T08:02:00.000Z",
    }, {
      kind: "PLACE_CREATE",
      operationId: boulderOperation,
      featureId: boulder,
      placeKind: "BOULDER",
      parent: { referenceKind: "EARLIER_IN_BATCH", creationOperationId: sectorOperation },
      name: "Tide block",
      lifecycle: "DEVELOPMENT_STARTED",
      notes: "Dry at low tide",
      location: { type: "Point", coordinates: [-9.104, 38.443] },
      observedAt: "2026-09-07T08:03:00.000Z",
    }, {
      kind: "BOULDER_PHOTO_SUBMISSION",
      operationId: randomUUID(),
      featureId: photo,
      boulder: { referenceKind: "EARLIER_IN_BATCH", creationOperationId: boulderOperation },
      objectId: photo,
      capturedAt: "2026-09-07T08:04:00.000Z",
      width: 1600,
      height: 1200,
    }], [{
      objectId: photo,
      kind: "PHOTO",
      relativePath: `photos/${photo}.jpg`,
      sha256: "b".repeat(64),
      byteSize: 1234,
      mimeType: "image/jpeg",
    }]);

    expect(value.prepare("SELECT kind, parent_id FROM development_places WHERE id = ?")
      .get(area)).toMatchObject({ kind: "AREA", parent_id: root });
    expect(value.prepare("SELECT kind, parent_id FROM development_places WHERE id = ?")
      .get(sector)).toMatchObject({ kind: "SECTOR", parent_id: area });
    expect(value.prepare("SELECT kind, parent_id, notes FROM development_places WHERE id = ?")
      .get(boulder)).toMatchObject({ kind: "BOULDER", parent_id: sector, notes: "Dry at low tide" });
    expect(value.prepare("SELECT boulder_id, relative_path FROM photo_submissions WHERE id = ?")
      .get(photo)).toMatchObject({ boulder_id: boulder, relative_path: `photos/${photo}.jpg` });
    value.close();
  });

  it("does not let a later projection change an existing feature's place kind", () => {
    const value = databaseCurrent();
    const featureId = randomUUID();
    applyFieldProjection(value, {
      schemaVersion: 3,
      fieldSchemaVersion: "rockdev-field-v3",
      projectionIntentId: randomUUID(),
      sourceFeatureId: featureId,
      kind: "REGION",
      parentFeatureId: null,
      name: "Immutable region",
      lifecycle: "DEVELOPMENT_STARTED",
      aggregateRevision: 1,
      geometryRevision: 1,
      notes: null,
      location: { type: "Point", coordinates: [-9.101, 38.443] },
      observedAt: "2026-09-07T08:00:00.000Z",
    });

    expect(() => applyFieldProjection(value, {
      schemaVersion: 3,
      fieldSchemaVersion: "rockdev-field-v3",
      projectionIntentId: randomUUID(),
      sourceFeatureId: featureId,
      kind: "AREA",
      parentFeatureId: featureId,
      name: "Kind collision",
      lifecycle: "DEVELOPMENT_STARTED",
      aggregateRevision: 2,
      geometryRevision: 1,
      notes: null,
      location: { type: "Point", coordinates: [-9.101, 38.443] },
      observedAt: "2026-09-07T08:01:00.000Z",
    })).toThrow("different immutable place kind");
    expect(value.prepare("SELECT kind, aggregate_revision FROM development_places WHERE id = ?")
      .get(featureId)).toMatchObject({ kind: "REGION", aggregate_revision: 1 });
    value.close();
  });
});
