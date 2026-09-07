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
} from "../src/rockdev/mergin-offline-publisher.js";

const schema = await readFile(
  new URL("../../../ops/mergin-project/rockdev-field-v1.sql", import.meta.url),
  "utf8",
);
const schemaV2 = await readFile(
  new URL("../../../ops/mergin-project-v2/rockdev-field-v2.sql", import.meta.url),
  "utf8",
);
const databases: string[] = [];

afterEach(async () => {
  await Promise.all(databases.splice(0).map((path) => rm(path, { force: true })));
});

function database(): DatabaseSync {
  const path = join(tmpdir(), `rockdev-offline-publisher-${randomUUID()}.gpkg`);
  databases.push(path);
  const value = new DatabaseSync(path, { allowExtension: false });
  value.exec(schema);
  return value;
}

function databaseV2(): DatabaseSync {
  const path = join(tmpdir(), `rockdev-offline-publisher-v2-${randomUUID()}.gpkg`);
  databases.push(path);
  const value = new DatabaseSync(path, { allowExtension: false });
  value.exec(schemaV2);
  return value;
}

describe("Mergin offline GeoPackage publication", () => {
  it("keeps publishing legacy work before the field-projection ledger exists", async () => {
    const statements: string[] = [];
    const client = {
      query: vi.fn(async (sqlInput: string) => {
        const sql = sqlInput.replaceAll(/\s+/gu, " ").trim();
        statements.push(sql);
        if (sql.includes("AS offline_sync_v2")) {
          return {
            rows: [{ offline_sync_v2: true, field_projection_v1: false }],
            rowCount: 1,
          };
        }
        if (sql.includes("FROM rockdev.offline_sync_batches AS batch")) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [], rowCount: 0 };
      }),
      release: vi.fn(),
    };
    const publisher = new MerginOfflinePublisherService(
      { connect: vi.fn(async () => client) } as unknown as Pool,
      { lease: vi.fn() } as never,
      { publish: vi.fn() } as never,
    );

    await expect(publisher.runOnce()).resolves.toEqual({ status: "IDLE" });
    const selection = statements.find((sql) =>
      sql.includes("FROM rockdev.offline_sync_batches AS batch"));
    expect(selection).toBeDefined();
    expect(selection).not.toContain("rockdev.field_projection_work");
    expect(client.release).toHaveBeenCalledOnce();
  });

  it("materializes a dependency-ordered site, boulder, and content-addressed photo", () => {
    const value = database();
    const site = randomUUID();
    const boulder = randomUUID();
    const photo = randomUUID();
    applyOfflineOperations(value, [{
      kind: "SITE_CREATE",
      operationId: randomUUID(),
      featureId: site,
      name: "Offline granite",
      location: { type: "Point", coordinates: [-8.61, 41.14] },
      observedAt: "2026-08-27T12:00:00.000Z",
    }, {
      kind: "BOULDER_CREATE",
      operationId: randomUUID(),
      featureId: boulder,
      siteId: randomUUID(),
      siteFeatureId: site,
      name: "West block",
      observedAt: "2026-08-27T12:01:00.000Z",
    }, {
      kind: "PHOTO_SUBMISSION",
      operationId: randomUUID(),
      featureId: photo,
      siteId: randomUUID(),
      boulderFeatureId: boulder,
      objectId: photo,
      capturedAt: "2026-08-27T12:02:00.000Z",
      width: 1600,
      height: 1200,
    }], [{
      objectId: photo,
      kind: "PHOTO",
      relativePath: `photos/${photo}.jpg`,
      sha256: "a".repeat(64),
      byteSize: 1234,
      mimeType: "image/jpeg",
    }]);

    expect(value.prepare("SELECT name, site_state FROM development_sites WHERE id = ?")
      .get(site)).toMatchObject({ name: "Offline granite", site_state: "POTENTIAL_UNVISITED" });
    expect(value.prepare("SELECT site_id FROM boulders WHERE id = ?").get(boulder))
      .toMatchObject({ site_id: site });
    expect(value.prepare("SELECT relative_path, sha256 FROM photo_submissions WHERE id = ?")
      .get(photo)).toMatchObject({ relative_path: `photos/${photo}.jpg`, sha256: "a".repeat(64) });
    value.close();
  });

  it("updates only an exact projected site identity", () => {
    const value = database();
    const site = randomUUID();
    applyOfflineOperations(value, [{
      kind: "SITE_CREATE",
      operationId: randomUUID(),
      featureId: site,
      name: "Projected site",
      location: { type: "Point", coordinates: [-8.61, 41.14] },
      observedAt: "2026-08-27T12:00:00.000Z",
    }, {
      kind: "SITE_TRANSITION",
      operationId: randomUUID(),
      siteId: randomUUID(),
      sourceFeatureId: site,
      expectedStateVersion: 1,
      state: "SCOUTED",
      potential: 2,
      reason: "Field visit",
      observedAt: "2026-08-27T13:00:00.000Z",
    }]);
    expect(value.prepare("SELECT site_state, potential, transition_reason FROM development_sites WHERE id = ?")
      .get(site)).toMatchObject({ site_state: "SCOUTED", potential: 2, transition_reason: "Field visit" });
    value.close();
  });

  it("writes an ordered Area, Sector, Boulder, and protected-photo submission in one v3 batch", () => {
    const value = databaseV2();
    const root = randomUUID();
    applyFieldProjection(value, {
      schemaVersion: 2,
      fieldSchemaVersion: "rockdev-field-v2",
      projectionIntentId: randomUUID(),
      sourceFeatureId: root,
      kind: "REGION",
      parentFeatureId: null,
      name: "Praia da Califórnia",
      lifecycle: "POTENTIAL_UNVISITED",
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
      lifecycle: "POTENTIAL_UNVISITED",
      location: { type: "Point", coordinates: [-9.102, 38.443] },
      observedAt: "2026-09-07T08:01:00.000Z",
    }, {
      kind: "PLACE_CREATE",
      operationId: sectorOperation,
      featureId: sector,
      placeKind: "SECTOR",
      parent: { referenceKind: "EARLIER_IN_BATCH", creationOperationId: areaOperation },
      name: "Sea wall",
      lifecycle: "POTENTIAL_UNVISITED",
      location: { type: "Point", coordinates: [-9.103, 38.443] },
      observedAt: "2026-09-07T08:02:00.000Z",
    }, {
      kind: "PLACE_CREATE",
      operationId: boulderOperation,
      featureId: boulder,
      placeKind: "BOULDER",
      parent: { referenceKind: "EARLIER_IN_BATCH", creationOperationId: sectorOperation },
      name: "Tide block",
      lifecycle: "POTENTIAL_UNVISITED",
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
    const value = databaseV2();
    const featureId = randomUUID();
    applyFieldProjection(value, {
      schemaVersion: 2,
      fieldSchemaVersion: "rockdev-field-v2",
      projectionIntentId: randomUUID(),
      sourceFeatureId: featureId,
      kind: "REGION",
      parentFeatureId: null,
      name: "Immutable region",
      lifecycle: "POTENTIAL_UNVISITED",
      aggregateRevision: 1,
      geometryRevision: 1,
      notes: null,
      location: { type: "Point", coordinates: [-9.101, 38.443] },
      observedAt: "2026-09-07T08:00:00.000Z",
    });

    expect(() => applyFieldProjection(value, {
      schemaVersion: 2,
      fieldSchemaVersion: "rockdev-field-v2",
      projectionIntentId: randomUUID(),
      sourceFeatureId: featureId,
      kind: "AREA",
      parentFeatureId: featureId,
      name: "Kind collision",
      lifecycle: "POTENTIAL_UNVISITED",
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
