import { describe, expect, it } from "vitest";
import {
  MerginChangesetEnvelopeV1Schema,
  MerginFeatureChangeSchema,
  RockdevActorSchema,
  RockdevDetectorCandidateReviewV2RequestSchema,
  RockdevDetectorCandidateReviewV3RequestSchema,
  RockdevDetectorCandidateReviewV3ResponseSchema,
  RockdevPlaceActionDetailSchema,
  RockdevPlaceActionCapabilitySchema,
  RockdevPlaceMerginCommandListQuerySchema,
  RockdevPlaceMerginCommandRequestSchema,
  RockdevPlaceMerginCommandSchema,
} from "../src/index.js";

const id = "10000000-0000-4000-8000-000000000001";
const secondId = "10000000-0000-4000-8000-000000000002";
const actor = { kind: "PLATFORM_USER", subject: id } as const;
const point = { type: "Point", coordinates: [-9,38] };
const instant = "2026-09-11T18:00:00.000Z";
const request = { mutationId: id, expectedAggregateRevision: 4, expectedGeometryRevision: 2,
  expectedSourceProjectVersion: 8, reason: "Correct the source name", operation: "RENAME", name: "Pedra alta" };
const command = { schemaVersion: 1, contract: "topomare.rockdev.place-mergin-command.v1", commandId: id,
  placeId: secondId, placeKind: "SECTOR", source: { projectId: "rockdev-field-v2", featureId: secondId, fieldSchemaVersion: "rockdev-field-v2" },
  actor, request, requestSha256: "a".repeat(64), status: "queued", statusRevision: 1, createdAt: instant, statusAt: instant };
const observation = { location: point, accuracyMetres: 5, observedAt: instant };
const positive = { schemaVersion: 3, candidateId: id, label: "POSITIVE", evidenceId: secondId, observation };

describe("current actor and review policy boundaries", () => {
  it("keeps user and service actors exclusive and rejects arbitrary principal fields", () => {
    expect(RockdevActorSchema.parse(actor)).toEqual(actor);
    expect(RockdevActorSchema.parse({ kind: "SERVICE", name: "detector-tuner" })).toEqual({ kind: "SERVICE", name: "detector-tuner" });
    for (const bad of [{ ...actor, name: "detector-tuner" }, { kind: "SERVICE", name: "detector-tuner", subject: id },
      { ...actor, subject: "admin" }, { kind: "SERVICE", name: "../admin" }, { ...actor, role: "admin" }]) {
      expect(RockdevActorSchema.safeParse(bad).success).toBe(false);
    }
  });
  it("accepts current positive evidence without potential while preserving the V2 historical codec", () => {
    expect(RockdevDetectorCandidateReviewV3RequestSchema.parse(positive)).toEqual(positive);
    expect(RockdevDetectorCandidateReviewV3RequestSchema.safeParse({ ...positive, potential: 2 }).success).toBe(false);
    expect(RockdevDetectorCandidateReviewV2RequestSchema.safeParse({ ...positive, schemaVersion: 2 }).success).toBe(false);
    expect(RockdevDetectorCandidateReviewV2RequestSchema.safeParse({ ...positive, schemaVersion: 2, potential: 2 }).success).toBe(true);
  });
  it("requires negative field evidence and a reason, and leaves unsure reviews undecided", () => {
    for (const bad of [{ ...positive, observation: { ...observation, accuracyMetres: 31 } },
      { ...positive, label: "NEGATIVE" }, { ...positive, label: "NEGATIVE", note: "   " },
      { ...positive, label: "UNSURE" }, { ...positive, actor }, { ...positive, actorUserId: id }]) {
      expect(RockdevDetectorCandidateReviewV3RequestSchema.safeParse(bad).success).toBe(false);
    }
    expect(RockdevDetectorCandidateReviewV3RequestSchema.safeParse({ ...positive, label: "NEGATIVE", note: "Only loose soil" }).success).toBe(true);
    expect(RockdevDetectorCandidateReviewV3RequestSchema.safeParse({ schemaVersion: 3, candidateId: id, label: "UNSURE" }).success).toBe(true);
  });
  it("requires exact current review policy and complete positive place resolution", () => {
    const response = { schemaVersion: 3, contract: "topomare.rockdev.detector-review.v3", reviewPolicyVersion: 2,
      candidateId: id, actor, label: "POSITIVE", resolved: true, placeId: id, boulderId: secondId, reviewedAt: instant, replayed: false };
    expect(RockdevDetectorCandidateReviewV3ResponseSchema.safeParse(response).success).toBe(true);
    for (const bad of [{ ...response, reviewPolicyVersion: 1 }, { ...response, boulderId: undefined },
      { ...response, label: "UNSURE" }, { ...response, label: "NEGATIVE" }, { ...response, potential: 3 }]) {
      expect(RockdevDetectorCandidateReviewV3ResponseSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("Mergin command and action evidence boundaries", () => {
  it("admits only current field changes and rejects the retired semantic payloads", () => {
    const place={operation:"UPSERT",entityKind:"DEVELOPMENT_PLACE",featureId:id,
      payload:{kind:"BOULDER",parentFeatureId:secondId,name:"Current Boulder",lifecycle:"POTENTIAL_UNVISITED",
        aggregateRevision:1,geometryRevision:1,location:point,observedAt:instant}};
    const photo={operation:"UPSERT",entityKind:"PHOTO_SUBMISSION",featureId:secondId,
      payload:{boulderFeatureId:id,relativePath:"photos/current.png",capturedAt:instant}};
    const envelope={schemaVersion:1,projectId:"rockdev-field-v2",projectVersion:4,fieldSchemaVersion:"rockdev-field-v2",
      changesetSha256:"a".repeat(64),merginAuthor:"fixture-author",changes:[place,photo]};
    expect(MerginChangesetEnvelopeV1Schema.parse(envelope)).toEqual(envelope);
    for(const fieldSchemaVersion of ["rockdev-field-v1","rockdev-qgis-v1"])
      expect(MerginChangesetEnvelopeV1Schema.safeParse({...envelope,fieldSchemaVersion}).success).toBe(false);
    for(const [entityKind,payload] of [
      ["AREA",{name:"Old area",observedAt:instant}],
      ["SITE",{name:"Old site",location:point,state:"SCOUTED",potential:2,observedAt:instant}],
      ["BOULDER",{name:"Old boulder",siteFeatureId:secondId,observedAt:instant}],
    ]) {
      expect(MerginFeatureChangeSchema.safeParse({operation:"UPSERT",entityKind,featureId:id,payload}).success).toBe(false);
      expect(MerginFeatureChangeSchema.safeParse({operation:"DELETE",entityKind,featureId:id}).success).toBe(false);
    }
  });

  it("retains bounded GPS evidence and forbids non-finite or informal observation timestamps", () => {
    const { name: _name, ...base } = request;
    const position = { ...base, operation:"BOULDER_POSITION",location:point,positionSource:"GPS",accuracyMetres:4.25,observedAt:instant };
    expect(RockdevPlaceMerginCommandRequestSchema.parse(position)).toEqual(position);
    for(const invalid of [{accuracyMetres:-1},{accuracyMetres:101},{accuracyMetres:Infinity},{observedAt:"infinity"},{observedAt:"2026-09-11"}]) {
      expect(RockdevPlaceMerginCommandRequestSchema.safeParse({...position,...invalid}).success).toBe(false);
    }
  });
  it("keeps action transports exclusive and bounds command list cursors", () => {
    const native={transport:"MERGIN_COMMAND",sourceProjectId:"rockdev-field-v2",sourceFeatureId:id,expectedSourceProjectVersion:0};
    expect(RockdevPlaceActionCapabilitySchema.parse(native)).toEqual(native);
    for(const invalid of [{...native,transport:"DIRECT"},{...native,expectedSourceProjectVersion:-1},
      {transport:"BLOCKED",reason:"invented"},{transport:"OFFLINE_SYNC_V3"}]) {
      expect(RockdevPlaceActionCapabilitySchema.safeParse(invalid).success).toBe(false);
    }
    expect(RockdevPlaceMerginCommandListQuerySchema.parse({limit:"25"})).toEqual({limit:25});
    for(const invalid of [{limit:101},{limit:0},{cursor:"x".repeat(513)},{actorUserId:id}]) {
      expect(RockdevPlaceMerginCommandListQuerySchema.safeParse(invalid).success).toBe(false);
    }
  });
  it("rejects client-supplied authority and incomplete revision/source preconditions", () => {
    expect(RockdevPlaceMerginCommandRequestSchema.parse(request)).toEqual(request);
    for (const bad of [{ ...request, actor }, { ...request, sourceProjectId: "other" },
      { ...request, expectedSourceProjectVersion: undefined }, { ...request, expectedAggregateRevision: 0 },
      { ...request, expectedGeometryRevision: Number.MAX_SAFE_INTEGER + 1 }, { ...request, reason: "  " }]) {
      expect(RockdevPlaceMerginCommandRequestSchema.safeParse(bad).success).toBe(false);
    }
  });
  it("accepts all four explicit operations with strict geometry envelopes", () => {
    const { name: _name, ...base } = request;
    const polygon = { type: "Polygon", coordinates: [[[-10,37],[-8,37],[-8,39],[-10,39],[-10,37]]] };
    const position = { ...base, operation: "BOULDER_POSITION", location: point, positionSource: "GPS" };
    const geometry = { ...base, operation: "CONTAINER_GEOMETRY", labelPoint: point, footprint: polygon };
    expect(RockdevPlaceMerginCommandRequestSchema.safeParse(position).success).toBe(true);
    expect(RockdevPlaceMerginCommandRequestSchema.safeParse(geometry).success).toBe(true);
    expect(RockdevPlaceMerginCommandRequestSchema.safeParse({ ...base, operation: "LIFECYCLE", lifecycle: "ARCHIVED" }).success).toBe(true);
    for (const bad of [{ ...position, positionSource: null }, { ...position, location: null },
      { ...position, location: { ...point, coordinates: [-9,38,7] } },
      { ...position, location: { ...point, crs: "EPSG:4326" } },
      { ...geometry, footprint: { ...polygon, coordinates: [...polygon.coordinates,...polygon.coordinates] } }]) {
      expect(RockdevPlaceMerginCommandRequestSchema.safeParse(bad).success).toBe(false);
    }
  });
  it("does not present queue admission as a native commit or canonical mutation", () => {
    expect(RockdevPlaceMerginCommandSchema.safeParse(command).success).toBe(true);
    expect(RockdevPlaceMerginCommandSchema.safeParse({ ...command, status: "committed", sourceProjectVersion: 9 }).success).toBe(true);
    for (const bad of [{ ...command, status: "committed" }, { ...command, sourceProjectVersion: 9 },
      { ...command, status: "committed", sourceProjectVersion: 8 }, { ...command, status: "failed" },
      { ...command, failureCode: "stale_revision" }, { ...command, statusRevision: 10001 },
      { ...command, actor: { kind: "SERVICE", name: "detector-tuner" } },
      { ...command, placeKind: "BOULDER", request: { ...request, name: undefined, operation: "LIFECYCLE", lifecycle: "SCOUTED" } }]) {
      expect(RockdevPlaceMerginCommandSchema.safeParse(bad).success).toBe(false);
    }
    expect(RockdevPlaceMerginCommandSchema.safeParse({ ...command, status: "failed", failureCode: "stale_revision" }).success).toBe(true);
  });
  it("distinguishes creation, applied revision, and pending command evidence", () => {
    const detail = { schemaVersion: 1, contract: "topomare.rockdev.place-action-detail.v1", detailId: id, actionId: secondId,
      actionSource: "PLACE", placeId: id, actor, reason: "Created from a field observation", beforeAggregateRevision: null,
      afterAggregateRevision: 1, requestSha256: "a".repeat(64), sourceEvidenceSha256: null, occurredAt: instant };
    expect(RockdevPlaceActionDetailSchema.safeParse(detail).success).toBe(true);
    expect(RockdevPlaceActionDetailSchema.safeParse({ ...detail, beforeAggregateRevision: 4, afterAggregateRevision: 5 }).success).toBe(true);
    expect(RockdevPlaceActionDetailSchema.safeParse({ ...detail, actionSource: "MERGIN_COMMAND", beforeAggregateRevision: 4, afterAggregateRevision: null }).success).toBe(true);
    for (const bad of [{ ...detail, afterAggregateRevision: null }, { ...detail, afterAggregateRevision: 2 },
      { ...detail, beforeAggregateRevision: 4, afterAggregateRevision: 6 },
      { ...detail, actor: { kind: "SERVICE", name: "detector-tuner" } }]) {
      expect(RockdevPlaceActionDetailSchema.safeParse(bad).success).toBe(false);
    }
  });
});
