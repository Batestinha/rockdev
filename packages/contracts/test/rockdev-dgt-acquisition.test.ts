import { describe, expect, it } from "vitest";
import {
  RockdevDgtCollectionPolicyCreateRequestSchema,
  RockdevDgtMainlandBoundaryCreateRequestSchema,
} from "../src/index.js";

const policy = {
  mutationId: "11111111-1111-4111-8111-111111111111",
  policyId: "22222222-2222-4222-8222-222222222222",
  policySha256: "a".repeat(64),
  policy: {
    schemaVersion: 1 as const,
    collectionKey: "ORTOS_2025" as const,
    collectionId: "ortos-2025",
    providerCatalogSha256: "b".repeat(64),
    allowedAssetKeys: ["data"],
    allowedOrigins: ["https://download.dgterritorio.gov.pt"],
    allowedPathPrefixes: ["/ortos/2025"],
    gdalProfile: "DGT_ORTOS_2025_GEOTIFF_V1" as const,
    licenseSha256: "c".repeat(64),
    attribution: "Direção-Geral do Território — Ortofotos 2025",
    agentImageDigest: `sha256:${"d".repeat(64)}`,
  },
};

describe("DGT reviewed configuration contracts", () => {
  it("accepts only a strict image-bound policy with collection-matched validation", () => {
    expect(RockdevDgtCollectionPolicyCreateRequestSchema.parse(policy).policy.collectionKey)
      .toBe("ORTOS_2025");
    expect(() => RockdevDgtCollectionPolicyCreateRequestSchema.parse({
      ...policy,
      policy: { ...policy.policy, gdalProfile: "DGT_MDT_50CM_GEOTIFF_V1" },
    })).toThrow(/match the reviewed collection/u);
    expect(() => RockdevDgtCollectionPolicyCreateRequestSchema.parse({
      ...policy,
      credential: "must-never-cross-this-boundary",
    })).toThrow();
  });

  it("bounds reviewed mainland geometry and requires closed rings", () => {
    const request = {
      mutationId: "33333333-3333-4333-8333-333333333333",
      boundaryId: "44444444-4444-4444-8444-444444444444",
      boundary: {
        type: "MultiPolygon" as const,
        coordinates: [[[[-9.6, 36.9], [-6.1, 36.9], [-6.1, 42.2], [-9.6, 36.9]]]],
      },
      sourceSha256: "e".repeat(64),
      reviewedAt: "2026-09-03T10:00:00.000Z",
    };
    expect(RockdevDgtMainlandBoundaryCreateRequestSchema.parse(request).boundary.type)
      .toBe("MultiPolygon");
    expect(() => RockdevDgtMainlandBoundaryCreateRequestSchema.parse({
      ...request,
      boundary: { ...request.boundary, coordinates: [[[[-9.6, 36.9], [-6.1, 36.9], [-6.1, 42.2], [-9.5, 37]]]] },
    })).toThrow(/closed/u);
  });
});
