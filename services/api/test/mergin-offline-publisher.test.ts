import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { applyOfflineOperations } from "../src/rockdev/mergin-offline-publisher.js";

const schema = await readFile(
  new URL("../../../ops/mergin-project/rockdev-field-v1.sql", import.meta.url),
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

describe("Mergin offline GeoPackage publication", () => {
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
});
