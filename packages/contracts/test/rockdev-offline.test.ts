import { describe, expect, it } from "vitest";
import {
  ROCKDEV_OFFLINE_CONTRACT,
  ROCKDEV_OFFLINE_SYNC_V2_CONTRACT,
  ROCKDEV_OFFLINE_SYNC_V3_CONTRACT,
  ROCKDEV_OFFLINE_SYNC_V6_CONTRACT,
  ROCKDEV_OFFLINE_SYNC_V7_CONTRACT,
  ROCKDEV_OFFLINE_V9_CONTRACT,
  RockdevOfflineSyncBatchV2Schema,
  RockdevOfflineSyncBatchV3Schema,
  RockdevOfflineSyncBatchV6Schema,
  RockdevOfflineSyncBatchV7Schema,
  retainRockdevOfflineSyncBatchV7,
  RockdevOfflineWorkspaceManifestV9Schema,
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
        lifecycle: "DEVELOPMENT_STARTED" as const,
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
        lifecycle: "DEVELOPMENT_STARTED" as const,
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
        lifecycle: "DEVELOPMENT_STARTED" as const,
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

  it("accepts atomic field-v5 place and problem characteristic patches",()=>{
    const placeId="00000000-0000-4000-8000-000000000061";
    const batch={schemaVersion:6 as const,contract:ROCKDEV_OFFLINE_SYNC_V6_CONTRACT,
      batchId:"00000000-0000-4000-8000-000000000062",deviceId:"00000000-0000-4000-8000-000000000063",
      sequence:1,projectId:"rockdev-field-v5",fieldSchemaVersion:"rockdev-field-v5" as const,baseProjectVersion:4,
      createdAt:"2026-09-21T10:00:00.000Z",submissionState:"NEVER_ATTEMPTED" as const,objects:[],operations:[
        {kind:"PLACE_CHARACTERISTICS_PATCH" as const,operationId:"00000000-0000-4000-8000-000000000064",
          target:{referenceKind:"ASSIGNED_PLACE" as const,placeId,
            sourceFeatureId:"00000000-0000-4000-8000-000000000065",expectedAggregateRevision:7,expectedGeometryRevision:4},
          expectedRevision:7,observedAt:"2026-09-21T09:58:00.000Z",
          upsert:[{key:"TIDE_DEPENDENT" as const,valueSchemaVersion:1 as const,value:{}}],remove:[]},
        {kind:"PROBLEM_CHARACTERISTICS_PATCH" as const,operationId:"00000000-0000-4000-8000-000000000066",
          problemId:"00000000-0000-4000-8000-000000000067",expectedRevision:3,
          observedAt:"2026-09-21T09:59:00.000Z",
          upsert:[{key:"LANDING" as const,valueSchemaVersion:1 as const,value:{stars:2 as const}}],remove:[]},
      ]};
    expect(RockdevOfflineSyncBatchV6Schema.parse(batch).operations).toHaveLength(2);
    expect(()=>RockdevOfflineSyncBatchV6Schema.parse({...batch,operations:[{
      ...batch.operations[0]!,expectedRevision:6,
    }]})).toThrow(/target revision/u);
  });

  it("uses PROJECTED_PLACE on the sync-v7 wire and only normalizes after validation",()=>{
    const batch={schemaVersion:7 as const,contract:ROCKDEV_OFFLINE_SYNC_V7_CONTRACT,
      batchId:"00000000-0000-4000-8000-000000000081",deviceId:"00000000-0000-4000-8000-000000000082",
      sequence:1,projectId:"rockdev-field-v5",fieldSchemaVersion:"rockdev-field-v6" as const,baseProjectVersion:4,
      createdAt:"2026-09-21T10:00:00.000Z",submissionState:"NEVER_ATTEMPTED" as const,objects:[],operations:[{
        kind:"PLACE_CHARACTERISTICS_PATCH" as const,operationId:"00000000-0000-4000-8000-000000000083",
        target:{referenceKind:"PROJECTED_PLACE" as const,placeId:"00000000-0000-4000-8000-000000000084",
          sourceFeatureId:"00000000-0000-4000-8000-000000000085",expectedAggregateRevision:7,expectedGeometryRevision:4},
        expectedRevision:7,observedAt:"2026-09-21T09:58:00.000Z",
        upsert:[{key:"TIDE_DEPENDENT" as const,valueSchemaVersion:1 as const,value:{}}],remove:[],
      }]};
    const wire=RockdevOfflineSyncBatchV7Schema.parse(batch);
    expect(wire.operations[0]!.target.referenceKind).toBe("PROJECTED_PLACE");
    expect(retainRockdevOfflineSyncBatchV7(wire).operations[0]!.target.referenceKind).toBe("ASSIGNED_PLACE");
    expect(RockdevOfflineSyncBatchV7Schema.safeParse({...batch,operations:[{
      ...batch.operations[0]!,target:{...batch.operations[0]!.target,referenceKind:"ASSIGNED_PLACE"},
    }]}).success).toBe(false);
  });

  it("binds workspace-v9 problems to the exact projected assigned Boulder",()=>{
    const boulderId="00000000-0000-4000-8000-000000000071";
    const sourceBoulderFeatureId="00000000-0000-4000-8000-000000000072";
    const problemId="00000000-0000-4000-8000-000000000073";
    const observedAt="2026-09-21T10:00:00.000Z";
    const workspace={schemaVersion:9 as const,contract:ROCKDEV_OFFLINE_V9_CONTRACT,
      fieldSchemaVersion:"rockdev-field-v5" as const,generatedAt:observedAt,projectId:"rockdev-field-v5",projectVersion:8,
      placeAssignments:[{assignmentId:"00000000-0000-4000-8000-000000000074",placeId:boulderId,placeKind:"BOULDER" as const,
        projectId:"rockdev-field-v5",sourceFeatureId:sourceBoulderFeatureId,
        projectionId:"00000000-0000-4000-8000-000000000075",assignedAt:observedAt}],
      mapCatalog:null,placeHierarchy:{rootPlaceIds:[boulderId],truncated:false,generatedAt:observedAt,places:[{
        placeId:boulderId,kind:"BOULDER" as const,featureKind:"BOULDER" as const,name:"Offline boulder",
        parentPlaceId:null,depth:0,lifecycle:"DEVELOPMENT_ADVANCED" as const,source:"DIRECT" as const,
        aggregateRevision:4,geometryRevision:2,management:{renameMode:"DIRECT" as const,
          deletion:{status:"ALLOWED" as const,blockers:[] as []}},
        createdAt:observedAt,updatedAt:observedAt,location:{type:"Point" as const,coordinates:[-8.5,40]},
        positionSource:"GPS" as const,originatingCandidateId:null,characteristics:[]}]},
      limits:{maximumPortablePackBytes:17_179_869_184 as const,maximumPortablePackEntries:58 as const,
        maximumRegionalCacheTiles:20_000 as const,maximumPackZoom:19 as const,portablePackRetentionDays:7 as const,
        routingGraphMaximumBytes:67_108_864 as const,mobileDataAllowedByDefault:false as const},
      problems:[{problemId,sourceFeatureId:problemId,boulderId,sourceBoulderFeatureId,projectId:"rockdev-field-v5",
        projectionId:"00000000-0000-4000-8000-000000000076",stableCode:"R001",name:"Offline problem",
        metadataRevision:2,characteristics:[{key:"LANDING" as const,valueSchemaVersion:1 as const,resolution:"DIRECT" as const,
          sourceSubject:{kind:"PROBLEM" as const,subjectId:problemId},observedAt,value:{stars:3 as const}}]}]};
    expect(RockdevOfflineWorkspaceManifestV9Schema.parse(workspace).problems[0]?.problemId).toBe(problemId);
    expect(()=>RockdevOfflineWorkspaceManifestV9Schema.parse({...workspace,problems:[{
      ...workspace.problems[0]!,sourceBoulderFeatureId:"00000000-0000-4000-8000-000000000077",
    }]})).toThrow(/projected identity/u);
  });
});
