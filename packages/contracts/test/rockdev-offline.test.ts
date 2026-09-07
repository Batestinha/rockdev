import { describe, expect, it } from "vitest";
import {
  ROCKDEV_OFFLINE_CONTRACT,
  ROCKDEV_OFFLINE_SYNC_V2_CONTRACT,
  ROCKDEV_OFFLINE_SYNC_V3_CONTRACT,
  RockdevOfflineSyncBatchV2Schema,
  RockdevOfflineSyncBatchV3Schema,
  RockdevPlaceFieldAssignmentV2Schema,
  RockdevOfflineSyncBatchV1Schema,
} from "../src/index.js";

const objectId = "00000000-0000-4000-8000-000000000011";

function fixture() {
  return {
    schemaVersion: 1 as const,
    contract: ROCKDEV_OFFLINE_CONTRACT,
    batchId: "00000000-0000-4000-8000-000000000001",
    deviceId: "00000000-0000-4000-8000-000000000002",
    sequence: 1,
    projectId: "rockdev-field",
    baseProjectVersion: 7,
    createdAt: "2026-08-27T12:00:00.000Z",
    operations: [{
      kind: "PHOTO_SUBMISSION" as const,
      operationId: "00000000-0000-4000-8000-000000000003",
      featureId: "00000000-0000-4000-8000-000000000004",
      siteId: "00000000-0000-4000-8000-000000000005",
      boulderFeatureId: "00000000-0000-4000-8000-000000000006",
      objectId,
      capturedAt: "2026-08-27T11:58:00.000Z",
      width: 1920,
      height: 1080,
    }],
    objects: [{
      objectId,
      kind: "PHOTO" as const,
      relativePath: `attachments/${objectId}.jpg`,
      sha256: "a".repeat(64),
      byteSize: 1024,
      mimeType: "image/jpeg",
    }],
  };
}

describe("RockDev offline contract", () => {
  it("accepts one exact object-bound field batch", () => {
    expect(RockdevOfflineSyncBatchV1Schema.parse(fixture()).batchId)
      .toBe("00000000-0000-4000-8000-000000000001");
  });

  it("rejects missing objects, duplicate operation identities, and MIME drift", () => {
    const missing = fixture();
    missing.objects = [];
    expect(() => RockdevOfflineSyncBatchV1Schema.parse(missing)).toThrow();

    const duplicate = fixture();
    duplicate.operations.push({ ...duplicate.operations[0]! });
    expect(() => RockdevOfflineSyncBatchV1Schema.parse(duplicate)).toThrow();

    const mime = fixture();
    mime.objects[0]!.mimeType = "application/octet-stream";
    expect(() => RockdevOfflineSyncBatchV1Schema.parse(mime)).toThrow();
  });

  it("binds v2 place assignments to exact Mergin feature identities", () => {
    expect(RockdevPlaceFieldAssignmentV2Schema.parse({
      assignmentId: "00000000-0000-4000-8000-000000000021",
      placeId: "00000000-0000-4000-8000-000000000022",
      placeKind: "BOULDER",
      projectId: "rockdev-field",
      sourceFeatureId: "00000000-0000-4000-8000-000000000023",
      assignedAt: "2026-09-03T10:00:00.000Z",
    }).placeKind).toBe("BOULDER");
    expect(() => RockdevPlaceFieldAssignmentV2Schema.parse({
      assignmentId: "00000000-0000-4000-8000-000000000021",
      placeId: "00000000-0000-4000-8000-000000000022",
      placeKind: "BOULDER",
      projectId: "rockdev-field",
      sourceFeatureId: "00000000-0000-4000-8000-000000000023",
      assignedAt: "2026-09-03T10:00:00.000Z",
      credential: "must-never-cross-the-boundary",
    })).toThrow();
  });

  it("requires pending-place renames to follow their creation in a v2 batch", () => {
    const creation = {
      kind: "SITE_CREATE" as const,
      operationId: "00000000-0000-4000-8000-000000000031",
      featureId: "00000000-0000-4000-8000-000000000032",
      name: "Pending place",
      location: { type: "Point" as const, coordinates: [-8.9, 38.5] },
      observedAt: "2026-09-03T10:00:00.000Z",
    };
    const rename = {
      kind: "PLACE_RENAME" as const,
      operationId: "00000000-0000-4000-8000-000000000033",
      target: {
        referenceKind: "PENDING_CREATION" as const,
        creationOperationId: creation.operationId,
        expectedName: creation.name,
      },
      name: "Renamed pending place",
      observedAt: "2026-09-03T10:01:00.000Z",
    };
    const batch = {
      schemaVersion: 2 as const,
      contract: ROCKDEV_OFFLINE_SYNC_V2_CONTRACT,
      batchId: "00000000-0000-4000-8000-000000000034",
      deviceId: "00000000-0000-4000-8000-000000000035",
      sequence: 1,
      projectId: "rockdev-field",
      baseProjectVersion: 7,
      createdAt: "2026-09-03T10:00:00.000Z",
      submissionState: "NEVER_ATTEMPTED" as const,
      operations: [creation, rename],
      objects: [],
    };
    expect(RockdevOfflineSyncBatchV2Schema.parse(batch).operations).toHaveLength(2);
    expect(() => RockdevOfflineSyncBatchV2Schema.parse({
      ...batch,
      operations: [rename, creation],
    })).toThrow();
  });

  it("accepts one ordered field-v2 Area, Sector, Boulder, and photo batch", () => {
    const areaOperationId = "00000000-0000-4000-8000-000000000041";
    const sectorOperationId = "00000000-0000-4000-8000-000000000042";
    const boulderOperationId = "00000000-0000-4000-8000-000000000043";
    const photoObjectId = "00000000-0000-4000-8000-000000000044";
    const parent = {
      referenceKind: "ASSIGNED_PLACE" as const,
      placeId: "00000000-0000-4000-8000-000000000045",
      sourceFeatureId: "00000000-0000-4000-8000-000000000045",
      expectedAggregateRevision: 7,
      expectedGeometryRevision: 4,
    };
    const operations = [
      {
        kind: "PLACE_CREATE" as const,
        operationId: areaOperationId,
        featureId: "00000000-0000-4000-8000-000000000046",
        placeKind: "AREA" as const,
        parent,
        name: "Praia west",
        lifecycle: "POTENTIAL_UNVISITED" as const,
        location: { type: "Point" as const, coordinates: [-9.102, 38.443] },
        observedAt: "2026-09-07T10:00:00.000Z",
      },
      {
        kind: "PLACE_CREATE" as const,
        operationId: sectorOperationId,
        featureId: "00000000-0000-4000-8000-000000000047",
        placeKind: "SECTOR" as const,
        parent: { referenceKind: "EARLIER_IN_BATCH" as const, creationOperationId: areaOperationId },
        name: "Sea wall",
        lifecycle: "POTENTIAL_UNVISITED" as const,
        location: { type: "Point" as const, coordinates: [-9.103, 38.444] },
        observedAt: "2026-09-07T10:01:00.000Z",
      },
      {
        kind: "PLACE_CREATE" as const,
        operationId: boulderOperationId,
        featureId: "00000000-0000-4000-8000-000000000048",
        placeKind: "BOULDER" as const,
        parent: { referenceKind: "EARLIER_IN_BATCH" as const, creationOperationId: sectorOperationId },
        name: "Wave",
        lifecycle: "POTENTIAL_UNVISITED" as const,
        notes: "Dry landing",
        location: { type: "Point" as const, coordinates: [-9.104, 38.445] },
        observedAt: "2026-09-07T10:02:00.000Z",
      },
      {
        kind: "BOULDER_PHOTO_SUBMISSION" as const,
        operationId: "00000000-0000-4000-8000-000000000049",
        featureId: "00000000-0000-4000-8000-000000000050",
        boulder: {
          referenceKind: "EARLIER_IN_BATCH" as const,
          creationOperationId: boulderOperationId,
        },
        objectId: photoObjectId,
        capturedAt: "2026-09-07T10:03:00.000Z",
        width: 1600,
        height: 1200,
      },
    ];
    const batch = {
      schemaVersion: 3 as const,
      contract: ROCKDEV_OFFLINE_SYNC_V3_CONTRACT,
      batchId: "00000000-0000-4000-8000-000000000051",
      deviceId: "00000000-0000-4000-8000-000000000052",
      sequence: 1,
      projectId: "rockdev-field-v2",
      baseProjectVersion: 2,
      createdAt: "2026-09-07T10:00:00.000Z",
      submissionState: "NEVER_ATTEMPTED" as const,
      operations,
      objects: [{
        objectId: photoObjectId,
        kind: "PHOTO" as const,
        relativePath: `photos/${photoObjectId}.jpg`,
        sha256: "b".repeat(64),
        byteSize: 2048,
        mimeType: "image/jpeg",
      }],
    };

    expect(RockdevOfflineSyncBatchV3Schema.parse(batch).operations).toHaveLength(4);
    expect(() => RockdevOfflineSyncBatchV3Schema.parse({
      ...batch,
      operations: operations.map((operation) => operation.operationId === boulderOperationId
        ? { ...operation, parent: {
          referenceKind: "EARLIER_IN_BATCH" as const,
          creationOperationId: areaOperationId,
        } } : operation),
    })).toThrow(/parent kind/u);
  });
});
