import { describe, expect, it } from "vitest";
import {
  ROCKDEV_OFFLINE_CONTRACT,
  ROCKDEV_OFFLINE_SYNC_V2_CONTRACT,
  RockdevOfflineSyncBatchV2Schema,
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
});
