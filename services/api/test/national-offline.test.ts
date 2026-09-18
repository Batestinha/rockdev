import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { describe, it, expect } from "vitest";
import { RockdevOfflineSyncBatchV3Schema, RockdevOfflineSyncBatchV4Schema, RockdevOfflineSyncBatchV5Schema } from "@topomare/rockdev-contracts";
import { applyOfflineOperations, offlineBatchMarkerBytes } from "../src/rockdev/mergin-offline-publisher.js";
import { deriveOfflineV3PlaceDeltas } from "../src/rockdev/mergin-reconciliation-service.js";
import { createRockdevFieldGeoPackageExtractor } from "../src/rockdev/mergin-rockdev-field-extractor.js";

describe("national ordered offline publication", () => {
  it.each([3,4])("round trips physical identity, creation, rename, transition, position and protected photo through field-v%i", async version => {
    const creation = randomUUID(), feature = randomUUID(), objectId = randomUUID(), photo = randomUUID();
    const observedAt = "2026-09-14T01:00:00.000Z";
    const target = { referenceKind: "EARLIER_IN_BATCH", creationOperationId: creation };
    const batchSchema=version===4?RockdevOfflineSyncBatchV5Schema:RockdevOfflineSyncBatchV4Schema;
    const batch = batchSchema.parse({
      schemaVersion: version+1, contract: `topomare.rockdev.offline-sync.v${version+1}`, fieldSchemaVersion: `rockdev-field-v${version}`,
      batchId: randomUUID(), deviceId: randomUUID(), sequence: 1, projectId: "field-national",
      baseProjectVersion: 0, createdAt: observedAt, submissionState: "NEVER_ATTEMPTED",
      operations: [
        { kind: "PLACE_CREATE", operationId: creation, featureId: feature, placeKind: "BOULDER", parent: null,
          name: "First name", ...(version===4?{featureKind:"LOW_CLIFF"}:{}), location: { type: "Point", coordinates: [-25.5,37.8] }, observedAt },
        { kind: "PLACE_RENAME", operationId: randomUUID(), target, expectedName: "First name", name: "Visited Boulder", observedAt },
        { kind: "PLACE_TRANSITION", operationId: randomUUID(), target, lifecycle: "DEVELOPMENT_STARTED", ...(version===3?{reason:"Field visit"}:{}), observedAt },
        { kind: "BOULDER_POSITION", operationId: randomUUID(), target,
          location: { type: "Point", coordinates: [-25.5001,37.8001] }, positionSource: "GPS", accuracyMetres: 5, observedAt },
        { kind: "BOULDER_PHOTO_SUBMISSION", operationId: randomUUID(), featureId: photo, boulder: target,
          objectId, capturedAt: observedAt, width: 2, height: 2 },
      ],
      objects: [{ objectId, kind: "PHOTO", relativePath: `photos/${objectId}.png`,
        sha256: "a".repeat(64), byteSize: 80, mimeType: "image/png" }],
    });
    expect(deriveOfflineV3PlaceDeltas(batch).get(feature)).toEqual({ created: true, aggregateDelta: 3, geometryDelta: 1 });
    expect(JSON.parse(offlineBatchMarkerBytes(batch).toString())).toMatchObject({ schemaVersion: version+1 });
    expect(() => batchSchema.parse({ ...batch, operations: batch.operations.toReversed() })).toThrow();
    const { fieldSchemaVersion: _marker, ...legacy } = batch;
    expect(() => RockdevOfflineSyncBatchV3Schema.parse({ ...legacy, schemaVersion: 3, contract: "topomare.rockdev.offline-sync.v3" })).toThrow();
    const directory = await mkdtemp(join(tmpdir(), "national-offline-")), path = join(directory, "rockdev.gpkg");
    const database = new DatabaseSync(path);
    try {
      database.exec(await readFile(new URL(`../../../ops/mergin-project-v${version}/rockdev-field-v${version}.sql`, import.meta.url), "utf8"));
      database.exec("PRAGMA ignore_check_constraints=ON; UPDATE topomare_field_schema SET schema_version = 'rockdev-field-v2'; PRAGMA ignore_check_constraints=OFF");
      expect(() => applyOfflineOperations(database, batch.operations, batch.objects)).toThrow(/versions differ/);
      database.exec(`UPDATE topomare_field_schema SET schema_version = 'rockdev-field-v${version}'`);
      expect(database.prepare("SELECT count(*) AS n FROM development_places").get()?.n).toBe(0);
      applyOfflineOperations(database, batch.operations, batch.objects);
      expect(database.prepare("SELECT id,parent_id,name,lifecycle,aggregate_revision,geometry_revision FROM development_places").get())
        .toMatchObject({ id: feature, parent_id: null, name: "Visited Boulder", lifecycle: "DEVELOPMENT_STARTED", aggregate_revision: 4, geometry_revision: 2 });
      expect(database.prepare("SELECT boulder_id,sha256 FROM photo_submissions").get()).toMatchObject({ boulder_id: feature, sha256: "a".repeat(64) });
      database.close();
      const bytes = await readFile(path), digest = (algorithm: string) => createHash(algorithm).update(bytes).digest("hex");
      const result = await createRockdevFieldGeoPackageExtractor()({
        providerNamespace: "fixture", upstreamProjectId: randomUUID(), projectPath: "topomare/field-national",
        projectVersion: 1, expectedFieldSchemaVersion: `rockdev-field-v${version}`, merginAuthor: "fixture",
        sourceGeoPackage: { path: "rockdev.gpkg", bytes, size: bytes.length, sha1: digest("sha1"), sha256: digest("sha256"), changeKind: "ADDED" },
        nativeChangeset: null, nativeChangesetSha256: null,
      });
      expect(result.changes.find(change => change.featureId === feature)).toMatchObject({
        payload: { ...(version===4?{featureKind:"LOW_CLIFF"}:{}), parentFeatureId: null, lifecycle: "DEVELOPMENT_STARTED", aggregateRevision: 4, geometryRevision: 2,
          location: { type: "Point", coordinates: [-25.5001,37.8001] } },
      });
      expect(result.changes.find(change => change.featureId === photo)).toMatchObject({ entityKind: "PHOTO_SUBMISSION", payload: { boulderFeatureId: feature } });
    } finally { try { database.close(); } catch {} await rm(directory, { recursive: true, force: true }); }
  });
});
