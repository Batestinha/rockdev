import { describe, expect, it } from "vitest";
import { RockdevDetectorShadowComparisonSchema, RockdevDetectorGenerationProfileSchema,
  CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION } from "../src/index.js";

const distribution = { minimum: 0.1, maximum: 0.9, mean: 0.5 };

const comparison = {
  comparisonId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d31",
  profileId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d32",
  activeProfileId: null,
  candidateCount: 1,
  activeCandidateCount: 0,
  overlapCount: 0,
  componentDistributions: {
    sourceSlope: distribution,
    sourceCurvature: distribution,
    verticalDrop: distribution,
    landingGentleness: distribution,
    landingRoughness: distribution,
    landingRelief: distribution,
    access: distribution,
  },
  manualPositiveCoverage: 0,
  holdout: { precision: 0, recall: 0, sampleSize: 0 },
  addedCandidateIds: [],
  removedCandidateIds: [],
  createdAt: "2026-09-05T16:57:00.000Z",
};

describe("detector-generation shadow comparison contract", () => {
  it("requires current explicit actor attribution and rejects the old profile contract", () => {
    const profile = { schemaVersion:2,contract:"topomare.rockdev.detector-generation-profile.v2",profileId:comparison.profileId,
      name:"Current profile",baseProfileId:null,areaPlaceId:comparison.profileId,areaGeometryRevision:1,sourceReleaseId:comparison.profileId,
      sourceManifestSha256:"a".repeat(64),configuration:CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION,configurationSha256:"b".repeat(64),
      changeReason:"Current actor attribution",createdAt:comparison.createdAt,createdBy:{kind:"SERVICE",name:"rockdev.detector-tuning"} };
    expect(RockdevDetectorGenerationProfileSchema.parse(profile)).toEqual(profile);
    expect(RockdevDetectorGenerationProfileSchema.safeParse({ ...profile,createdBy:{kind:"PLATFORM_USER",subject:comparison.profileId} }).success).toBe(true);
    expect(RockdevDetectorGenerationProfileSchema.safeParse({ ...profile,createdBy:comparison.profileId }).success).toBe(false);
    expect(RockdevDetectorGenerationProfileSchema.safeParse({ ...profile,schemaVersion:1,contract:"topomare.rockdev.detector-generation-profile.v1" }).success).toBe(false);
    expect(RockdevDetectorGenerationProfileSchema.safeParse({ ...profile,createdBy:{ ...profile.createdBy,subject:comparison.profileId } }).success).toBe(false);
  });
  it("accepts the exact camel-case score component distributions emitted by the API", () => {
    expect(RockdevDetectorShadowComparisonSchema.parse(comparison)).toEqual(comparison);
  });

  it("rejects misspelled or differently cased score component distributions", () => {
    const { sourceSlope, ...withoutSourceSlope } = comparison.componentDistributions;
    expect(sourceSlope).toBeDefined();
    expect(RockdevDetectorShadowComparisonSchema.safeParse({
      ...comparison,
      componentDistributions: { ...withoutSourceSlope, source_slope: distribution },
    }).success).toBe(false);
  });
});
