import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CHARACTERISTIC_REGISTRY_DOCUMENT,
  CHARACTERISTIC_REGISTRY_SHA256,
  CharacteristicPatchSchema,
  CharacteristicFilterQuerySchema,
  PlaceCharacteristicFilterQuerySchema,
  TideDependentCharacteristicValueV1Schema,
  approachDistanceCharacteristic,
  assertCharacteristicPatchApplies,
  matchesCharacteristicFilters,
  RockdevApproachRouteCreateRequestSchema,
  canonicalJson,
} from "../src/index.js";

const ID = {
  mutation: "11111111-1111-4111-8111-111111111111",
  parking: "22222222-2222-4222-8222-222222222222",
  leg: "33333333-3333-4333-8333-333333333333",
  sectorPoint: "44444444-4444-4444-8444-444444444444",
  subject: "55555555-5555-4555-8555-555555555555",
};

describe("characteristic registry", () => {
  it("binds the advertised registry digest to definitions and presentation metadata", () => {
    expect(createHash("sha256").update(canonicalJson(CHARACTERISTIC_REGISTRY_DOCUMENT)).digest("hex"))
      .toBe(CHARACTERISTIC_REGISTRY_SHA256);
  });
  it("uses the inclusive approach distance boundaries", () => {
    expect(approachDistanceCharacteristic(500).stars).toBe(3);
    expect(approachDistanceCharacteristic(500.01).stars).toBe(2);
    expect(approachDistanceCharacteristic(2_000).stars).toBe(2);
    expect(approachDistanceCharacteristic(2_000.01).stars).toBe(1);
  });

  it("requires complete measured tide references", () => {
    expect(TideDependentCharacteristicValueV1Schema.safeParse({}).success).toBe(true);
    expect(TideDependentCharacteristicValueV1Schema.safeParse({ maximumUsableHeightMetres: 1.2 }).success).toBe(false);
    expect(TideDependentCharacteristicValueV1Schema.safeParse({
      maximumUsableHeightMetres: 1.2,
      referenceStation: "Cascais",
      datum: "CHART_DATUM",
    }).success).toBe(true);
  });

  it("rejects empty, duplicate, overlapping, and derived mutations", () => {
    const base = { mutationId: ID.mutation, expectedRevision: 1,
      observedAt: "2026-09-21T10:00:00.000Z", upsert: [], remove: [] };
    expect(CharacteristicPatchSchema.safeParse(base).success).toBe(false);
    const landing = { key: "LANDING", valueSchemaVersion: 1, value: { stars: 3 } };
    expect(CharacteristicPatchSchema.safeParse({ ...base, upsert: [landing, landing] }).success).toBe(false);
    expect(CharacteristicPatchSchema.safeParse({ ...base, upsert: [landing], remove: ["LANDING"] }).success).toBe(false);
    expect(CharacteristicPatchSchema.safeParse({ ...base, upsert: [{ key: "APPROACH_DISTANCE",
      valueSchemaVersion: 1, value: { stars: 3, distanceMetres: 10 } }] }).success).toBe(false);
  });

  it("enforces applicability and accepted-set filters", () => {
    const patch = CharacteristicPatchSchema.parse({ mutationId: ID.mutation, expectedRevision: 1,
      observedAt: "2026-09-21T10:00:00.000Z", upsert: [{ key: "LANDING", valueSchemaVersion: 1,
        value: { stars: 2 } }], remove: [] });
    expect(() => assertCharacteristicPatchApplies(patch,
      { kind: "PLACE", subjectId: ID.subject, placeKind: "AREA" })).toThrow(/does not apply/);
    expect(() => assertCharacteristicPatchApplies(patch,
      { kind: "PROBLEM", subjectId: ID.subject })).not.toThrow();
    const reads = [{ key: "LANDING" as const, valueSchemaVersion: 1 as const, resolution: "DIRECT" as const,
      sourceSubject: { kind: "PROBLEM" as const, subjectId: ID.subject }, value: { stars: 2 as const } }];
    expect(matchesCharacteristicFilters(reads, [{ key: "LANDING", acceptedStars: [3,2] }])).toBe(true);
    expect(matchesCharacteristicFilters(reads, [{ key: "LANDING", acceptedStars: [1] }])).toBe(false);
    expect(matchesCharacteristicFilters([], [{ key: "LANDING" }])).toBe(false);
  });

  it("decodes bounded query filters and keeps place filters tide-only", () => {
    expect(CharacteristicFilterQuerySchema.parse(JSON.stringify([
      { key: "APPROACH_STEEPNESS", acceptedStars: [2, 3] },
    ]))).toEqual([{ key: "APPROACH_STEEPNESS", acceptedStars: [2, 3] }]);
    expect(CharacteristicFilterQuerySchema.safeParse(JSON.stringify([
      { key: "LANDING" }, { key: "LANDING", acceptedStars: [3] },
    ])).success).toBe(false);
    expect(PlaceCharacteristicFilterQuerySchema.safeParse(JSON.stringify([
      { key: "HIGHBALL" },
    ])).success).toBe(false);
    expect(PlaceCharacteristicFilterQuerySchema.parse(undefined)).toEqual([]);
  });

  it("requires a recorded measurement for numeric filters", () => {
    const sourceSubject = { kind: "PROBLEM" as const, subjectId: ID.subject };
    const highball = [{ key: "HIGHBALL" as const, valueSchemaVersion: 1 as const,
      resolution: "DIRECT" as const, sourceSubject, value: {} }];
    const tide = [{ key: "TIDE_DEPENDENT" as const, valueSchemaVersion: 1 as const,
      resolution: "DIRECT" as const, sourceSubject, value: {} }];
    expect(matchesCharacteristicFilters(highball, [{ key: "HIGHBALL" }])).toBe(true);
    expect(matchesCharacteristicFilters(highball, [{ key: "HIGHBALL", minimumKnownHeightMetres: 5 }])).toBe(false);
    expect(matchesCharacteristicFilters(tide, [{ key: "TIDE_DEPENDENT", usableAtHeightMetres: 1 }])).toBe(false);
  });
});

describe("saved approach route contract", () => {
  const request = {
    mutationId: ID.mutation,
    observedAt: "2026-09-21T10:00:00.000Z",
    name: "Main approach",
    parkingId: ID.parking,
    destination: { kind: "SECTOR_ACCESS_POINT", accessPointId: ID.sectorPoint },
    provenance: { source: "MANUAL" },
    legs: [{
      legId: ID.leg,
      from: { kind: "PARKING", parkingId: ID.parking },
      to: { kind: "SECTOR_ACCESS_POINT", accessPointId: ID.sectorPoint },
      direction: "BOTH",
      geometry: { type: "LineString", coordinates: [[-9.4, 38.7], [-9.399, 38.701]] },
    }],
    characteristics: [{ key: "APPROACH_SAFETY", valueSchemaVersion: 1,
      value: { stars: 2 } }],
  };

  it("accepts a complete route and rejects cross-route or derived characteristic input", () => {
    expect(RockdevApproachRouteCreateRequestSchema.safeParse(request).success).toBe(true);
    expect(RockdevApproachRouteCreateRequestSchema.safeParse({ ...request,
      destination: { kind: "BOULDER", boulderId: ID.subject } }).success).toBe(false);
    expect(RockdevApproachRouteCreateRequestSchema.safeParse({ ...request,
      characteristics: [{ key: "LANDING", valueSchemaVersion: 1, value: { stars: 3 } }] }).success).toBe(false);
  });
});
