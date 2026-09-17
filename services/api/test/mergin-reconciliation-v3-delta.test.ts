import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  canonicalJson,
  ROCKDEV_OFFLINE_SYNC_V4_CONTRACT,
} from "@topomare/rockdev-contracts";
import {
  deriveOfflineV3PlaceDeltas,
  MerginReconciliationService,
} from "../src/rockdev/mergin-reconciliation-service.js";
import {
  offlineBatchMarkerBytes,
  offlineBatchMarkerPath,
} from "../src/rockdev/mergin-offline-publisher.js";

describe("offline v3 reconciliation deltas", () => {
  it("retains retired entity payloads in quarantine while admitting only current changes", () => {
    const featureId="00000000-0000-4000-8000-000000000301";
    const retired=["AREA","SITE","BOULDER"].map(entityKind=>({
      operation:"UPSERT",entityKind,featureId,payload:{retained:"original source evidence"},
    }));
    const photo={operation:"UPSERT",entityKind:"PHOTO_SUBMISSION",featureId,
      payload:{boulderFeatureId:"00000000-0000-4000-8000-000000000302",
        relativePath:"photos/current.jpg",capturedAt:"2026-09-12T10:00:00.000Z"}};
    const service=new MerginReconciliationService({} as never,{} as never);
    const result=(service as unknown as {classifyChanges(version:unknown):{
      applicable:unknown[];quarantine:{payload:unknown;reasonCode:string;sourceChangeCount:number}[];
    }}).classifyChanges({fieldSchemaVersion:"rockdev-field-v3",changes:[...retired,photo]});
    expect(result.applicable).toEqual([photo]);
    expect(result.quarantine.map(item=>item.payload)).toEqual(retired);
    expect(result.quarantine.every(item=>item.reasonCode==="field_schema_entity_mismatch"&&item.sourceChangeCount===1)).toBe(true);
  });

  it("quarantines an applied projection echo that changes its immutable place kind", async () => {
    const intentId = "00000000-0000-4000-8000-000000000011";
    const featureId = "00000000-0000-4000-8000-000000000012";
    const placeId = "00000000-0000-4000-8000-000000000013";
    const actorUserId = "00000000-0000-4000-8000-000000000014";
    const client = {
      query: vi.fn(async (sqlInput: string) => {
        const sql = sqlInput.replaceAll(/\s+/gu, " ").trim();
        if (sql.includes("FROM rockdev.field_projection_intents AS intent")) {
          expect(sql).toContain("intent.place_kind");
          return { rows: [{
            id: intentId,
            intent_sha256: "a".repeat(64),
            source_feature_id: featureId,
            place_kind: "REGION",
            place_aggregate_revision: "1",
            assigned_actor_user_id: actorUserId,
            container_place_id: placeId,
            boulder_id: null,
            status: "APPLIED",
            attempt_count: 1,
            latest_attempt_id: "00000000-0000-4000-8000-000000000015",
            direct_source: true,
          }], rowCount: 1 };
        }
        throw new Error(`unexpected query: ${sql}`);
      }),
    };
    const service = new MerginReconciliationService({} as never, {} as never);
    const apply = (service as unknown as {
      applyDevelopmentPlace(
        candidateClient: typeof client,
        batchId: string,
        project: unknown,
        finalVersion: unknown,
        actor: string,
        permissions: unknown,
        change: unknown,
      ): Promise<void>;
    }).applyDevelopmentPlace.bind(service);

    await expect(apply(
      client,
      "00000000-0000-4000-8000-000000000016",
      { id: "rockdev-field-v3", field_schema_version: "rockdev-field-v3" },
      {},
      actorUserId,
      {},
      {
        kind: "UPSERT",
        entityKind: "DEVELOPMENT_PLACE",
        featureId,
        payload: {
          projectionIntentId: intentId,
          kind: "BOULDER",
          parentFeatureId: "00000000-0000-4000-8000-000000000017",
          name: "Kind collision",
          lifecycle: "POTENTIAL_UNVISITED",
          aggregateRevision: 2,
          geometryRevision: 1,
          notes: null,
          location: { type: "Point", coordinates: [-9.104, 38.445] },
          observedAt: "2026-09-07T10:00:00.000Z",
        },
      },
    )).rejects.toThrow("cannot change the place kind");
    expect(client.query).toHaveBeenCalledOnce();
  });

  it("recomputes an automatic ancestor hull when a later Boulder position changes it", async () => {
    const placeId = "00000000-0000-4000-8000-000000000001";
    const actorUserId = "00000000-0000-4000-8000-000000000002";
    const before = {
      id: placeId,
      kind: "SECTOR",
      parent_id: null,
      depth: 2,
      name: "Sea wall",
      lifecycle: "DEVELOPMENT_STARTED",
      label_point: JSON.stringify({ type: "Point", coordinates: [-9.104, 38.445] }),
      footprint: JSON.stringify({ type: "Polygon", coordinates: [[
        [-9.1041, 38.4449], [-9.1039, 38.4449], [-9.1039, 38.4451],
        [-9.1041, 38.4451], [-9.1041, 38.4449],
      ]] }),
      footprint_mode: "AUTOMATIC",
      aggregate_revision: "4",
      geometry_revision: "3",
      source_kind: "DIRECT",
      source_project_id: null,
      source_feature_id: null,
      created_by: actorUserId,
      updated_at: new Date("2026-09-07T10:00:00.000Z"),
    };
    const after = {
      ...before,
      aggregate_revision: "5",
      geometry_revision: "4",
      label_point: JSON.stringify({ type: "Point", coordinates: [-9.105, 38.446] }),
      footprint: JSON.stringify({ type: "Polygon", coordinates: [[
        [-9.1051, 38.4459], [-9.1049, 38.4459], [-9.1049, 38.4461],
        [-9.1051, 38.4461], [-9.1051, 38.4459],
      ]] }),
    };
    let containerReadCount = 0;
    const queries: string[] = [];
    const actionKinds: unknown[] = [];
    const client = {
      query: vi.fn(async (sqlInput: string, parameters?: unknown[]) => {
        const sql = sqlInput.replaceAll(/\s+/gu, " ").trim();
        queries.push(sql);
        if (sql.startsWith("WITH RECURSIVE chain AS")) {
          return { rows: [{ id: placeId }], rowCount: 1 };
        }
        if (sql.includes("FROM rockdev.development_place_containers") &&
            sql.includes("WHERE id = $1") && sql.startsWith("SELECT id, kind")) {
          containerReadCount += 1;
          return { rows: [containerReadCount === 1 ? before : after], rowCount: 1 };
        }
        if (sql.startsWith("WITH RECURSIVE descendants AS")) {
          return { rows: [{
            footprint: after.footprint,
            label_point: after.label_point,
            curated_covers_all: true,
          }], rowCount: 1 };
        }
        if (sql.startsWith("SELECT NOT ST_Equals")) {
          expect(sql).toContain("AS changed");
          return { rows: [{ changed: true }], rowCount: 1 };
        }
        if (sql.startsWith("INSERT INTO rockdev.place_actions")) {
          actionKinds.push(parameters?.[2]);
        }
        return { rows: [], rowCount: 1 };
      }),
    };
    const service = new MerginReconciliationService({} as never, {} as never);
    const refresh = (service as unknown as {
      refreshV2AncestorFootprints(
        candidateClient: typeof client,
        startingPlaceId: string,
        actor: string,
        batchId: string,
        sourceFeatureId: string,
      ): Promise<void>;
    }).refreshV2AncestorFootprints.bind(service);

    await expect(refresh(
      client,
      placeId,
      actorUserId,
      "00000000-0000-4000-8000-000000000003",
      "00000000-0000-4000-8000-000000000004",
    )).resolves.toBeUndefined();
    expect(queries.some((sql) => sql.startsWith(
      "UPDATE rockdev.development_place_containers SET footprint",
    ))).toBe(true);
    expect(actionKinds).toEqual(["AUTOMATIC_HULL_RECOMPUTED"]);
  });

  it("derives collapsed create and assigned-place revision increments from ordered operations", () => {
    const boulderCreation = "00000000-0000-4000-8000-000000000101";
    const boulderFeature = "00000000-0000-4000-8000-000000000102";
    const assignedAreaFeature = "00000000-0000-4000-8000-000000000103";
    const photoObject = "00000000-0000-4000-8000-000000000104";
    const batch = {
      schemaVersion: 4, fieldSchemaVersion:"rockdev-field-v3",
      contract: ROCKDEV_OFFLINE_SYNC_V4_CONTRACT,
      batchId: "00000000-0000-4000-8000-000000000105",
      deviceId: "00000000-0000-4000-8000-000000000106",
      sequence: 9,
      projectId: "rockdev-field-v3",
      baseProjectVersion: 12,
      createdAt: "2026-09-07T10:00:00.000Z",
      submissionState: "NEVER_ATTEMPTED",
      operations: [{
        kind: "PLACE_RENAME",
        operationId: "00000000-0000-4000-8000-000000000107",
        target: {
          referenceKind: "ASSIGNED_PLACE",
          placeId: "00000000-0000-4000-8000-000000000108",
          sourceFeatureId: assignedAreaFeature,
          expectedAggregateRevision: 7,
          expectedGeometryRevision: 4,
        },
        expectedName: "Old area",
        name: "New area",
        observedAt: "2026-09-07T10:01:00.000Z",
      }, {
        kind: "PLACE_TRANSITION",
        operationId: "00000000-0000-4000-8000-000000000109",
        target: {
          referenceKind: "ASSIGNED_PLACE",
          placeId: "00000000-0000-4000-8000-000000000108",
          sourceFeatureId: assignedAreaFeature,
          expectedAggregateRevision: 8,
          expectedGeometryRevision: 4,
        },
        lifecycle: "DEVELOPMENT_STARTED",
        reason: "Checked on foot",
        observedAt: "2026-09-07T10:02:00.000Z",
      }, {
        kind: "PLACE_CREATE",
        operationId: boulderCreation,
        featureId: boulderFeature,
        placeKind: "BOULDER",
        parent: {
          referenceKind: "ASSIGNED_PLACE",
          placeId: "00000000-0000-4000-8000-000000000110",
          sourceFeatureId: "00000000-0000-4000-8000-000000000111",
          expectedAggregateRevision: 3,
          expectedGeometryRevision: 2,
        },
        name: "First name",
        lifecycle: "POTENTIAL_UNVISITED",
        location: { type: "Point", coordinates: [-9.104, 38.445] },
        observedAt: "2026-09-07T10:03:00.000Z",
      }, {
        kind: "PLACE_RENAME",
        operationId: "00000000-0000-4000-8000-000000000112",
        target: { referenceKind: "EARLIER_IN_BATCH", creationOperationId: boulderCreation },
        expectedName: "First name",
        name: "Final name",
        observedAt: "2026-09-07T10:04:00.000Z",
      }, {
        kind: "BOULDER_POSITION",
        operationId: "00000000-0000-4000-8000-000000000113",
        target: { referenceKind: "EARLIER_IN_BATCH", creationOperationId: boulderCreation },
        location: { type: "Point", coordinates: [-9.105, 38.446] },
        positionSource: "GPS",
        accuracyMetres: 4,
        observedAt: "2026-09-07T10:05:00.000Z",
      }, {
        kind: "BOULDER_PHOTO_SUBMISSION",
        operationId: "00000000-0000-4000-8000-000000000114",
        featureId: "00000000-0000-4000-8000-000000000115",
        boulder: { referenceKind: "EARLIER_IN_BATCH", creationOperationId: boulderCreation },
        objectId: photoObject,
        capturedAt: "2026-09-07T10:06:00.000Z",
        width: 1600,
        height: 1200,
      }],
      objects: [{
        objectId: photoObject,
        kind: "PHOTO",
        relativePath: `photos/${photoObject}.jpg`,
        sha256: "c".repeat(64),
        byteSize: 4096,
        mimeType: "image/jpeg",
      }],
    };

    const deltas = deriveOfflineV3PlaceDeltas(batch);
    expect([...deltas.entries()]).toEqual([
      [assignedAreaFeature, { created: false, aggregateDelta: 2, geometryDelta: 0 }],
      [boulderFeature, { created: true, aggregateDelta: 2, geometryDelta: 1 }],
    ]);
  });

  it("recovers a committed v3 batch only from its exact immutable version marker", async () => {
    const batch = {
      schemaVersion: 4 as const, fieldSchemaVersion:"rockdev-field-v3" as const,
      contract: ROCKDEV_OFFLINE_SYNC_V4_CONTRACT,
      batchId: "00000000-0000-4000-8000-000000000201",
      deviceId: "00000000-0000-4000-8000-000000000202",
      sequence: 10,
      projectId: "rockdev-field-v3",
      baseProjectVersion: 12,
      createdAt: "2026-09-07T11:00:00.000Z",
      submissionState: "NEVER_ATTEMPTED" as const,
      operations: [{
        kind: "PLACE_RENAME" as const,
        operationId: "00000000-0000-4000-8000-000000000203",
        target: {
          referenceKind: "ASSIGNED_PLACE" as const,
          placeId: "00000000-0000-4000-8000-000000000204",
          sourceFeatureId: "00000000-0000-4000-8000-000000000205",
          expectedAggregateRevision: 3,
          expectedGeometryRevision: 2,
        },
        expectedName: "Old name",
        name: "New name",
        observedAt: "2026-09-07T11:01:00.000Z",
      }],
      objects: [],
    };
    const markerBytes = offlineBatchMarkerBytes(batch);
    const finalVersion = {
      schemaVersion: 1 as const,
      provenanceKind: "MERGIN_NATIVE_GPKG_V1" as const,
      providerNamespace: "topomare-ce",
      upstreamProjectId: "00000000-0000-4000-8000-000000000206",
      projectPath: "topomare/rockdev-field-v3",
      projectVersion: 13,
      versionManifestSha256: "a".repeat(64),
      fieldSchemaVersion: "rockdev-field-v3",
      merginAuthor: "field-scout",
      publicationMarkers: [{
        kind: "OFFLINE_BATCH" as const,
        ledgerId: batch.batchId,
        path: offlineBatchMarkerPath(batch.batchId),
        size: markerBytes.byteLength,
        sha1: createHash("sha1").update(markerBytes).digest("hex"),
      }],
      changes: [],
      changesetSha256: "b".repeat(64),
      canonicalPayload: "{}",
      sourceGeoPackagePath: "rockdev.gpkg" as const,
      sourceGeoPackageSize: 4096,
      sourceGeoPackageSha1: "c".repeat(40),
      sourceGeoPackageSha256: "d".repeat(64),
      sourceChangeKind: "UPDATED" as const,
      nativeChangesetSha256: "e".repeat(64),
    };
    const actorUserId = "00000000-0000-4000-8000-000000000207";
    const queries: string[] = [];
    let retainedVersion = 4;
    const client = {
      query: vi.fn(async (sqlInput: string) => {
        const sql = sqlInput.replaceAll(/\s+/gu, " ").trim();
        queries.push(sql);
        if (sql.includes("FROM rockdev.offline_sync_batches") && sql.includes("FOR UPDATE")) {
          return { rows: [{
            id: batch.batchId,
            actor_user_id: actorUserId,
            project_id: batch.projectId,
            sync_schema_version: retainedVersion,
            request_sha256: createHash("sha256").update(canonicalJson(batch)).digest("hex"),
            payload: batch,
            stage: "PUBLISHING",
            submission_state: "SUBMISSION_ATTEMPTED",
            mergin_project_version: null,
          }], rowCount: 1 };
        }
        return { rows: [], rowCount: 1 };
      }),
    };
    const service = new MerginReconciliationService(
      {} as never,
      {} as never,
    );
    const recover = (service as unknown as {
      recoverOfflinePublicationCommit(
        candidateClient: typeof client,
        project: unknown,
        version: typeof finalVersion,
        actor: string,
      ): Promise<void>;
    }).recoverOfflinePublicationCommit.bind(service);

    await expect(recover(client, {
      id: batch.projectId,
      field_schema_version: "rockdev-field-v3",
    }, finalVersion, actorUserId)).resolves.toBeUndefined();
    expect(queries.some((sql) => sql.startsWith("UPDATE rockdev.offline_sync_batches")))
      .toBe(true);
    expect(queries.some((sql) => sql.includes("INSERT INTO rockdev.offline_sync_receipts_v3")))
      .toBe(true);
    expect(queries.some((sql) =>
      sql.includes("rockdev.offline.batch.mergin_commit_recovered"))).toBe(true);
    for (retainedVersion of [1,2]) {
      queries.length = 0;
      await expect(recover(client, {id:batch.projectId,field_schema_version:"rockdev-field-v3"},
        finalVersion,actorUserId)).rejects.toMatchObject({code:"offline_publication_identity_mismatch"});
      expect(queries.some((sql) => /^(UPDATE|INSERT)/u.test(sql))).toBe(false);
    }
  });
});
