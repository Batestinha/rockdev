import { describe, expect, it } from "vitest";
import { normalizeLnegFeature, validateLnegNextUrl } from "../acquire-lneg-ogc.js";
import { buildLnegPublication } from "../train-lneg-shadow.js";

const sha = "a".repeat(64);
const channels = {
  slope: Array(256).fill(0.2),
  roughness: Array(256).fill(0.3),
  localRelief: Array(256).fill(0.4),
  curvature: Array(256).fill(-0.1),
};

function example(index: number, partition: "TRAIN" | "HOLDOUT", truth: boolean) {
  const candidateId = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  return {
    candidateId,
    partition,
    truth,
    baselineScore: truth ? 0.7 : 0.3,
    channels,
    geology: {
      candidateId,
      lithology: truth ? "carbonate" : "siliciclastic",
      geologicalSystem: truth ? "Jurassic" : "Cretaceous",
      provenanceFeatureId: `provider:${index}`,
      ambiguous: false,
      missing: false,
      contactDistanceBand: "LT_100M" as const,
      faultDistanceBand: "GE_500M" as const,
      contextFeatureSha256: sha,
    },
  };
}

describe("LNEG shadow boundaries", () => {
  it("accepts only same-origin next links", () => {
    const current = new URL("https://geo.example.test/collections/lith/items?crs=3763");
    expect(validateLnegNextUrl(current, "?crs=3763&offset=10", current.origin).origin)
      .toBe(current.origin);
    expect(() => validateLnegNextUrl(current, "https://evil.example/items", current.origin)).toThrow();
  });

  it("normalizes only the reviewed property mappings", () => {
    const normalized = normalizeLnegFeature({
      collectionId: "lithology-1m",
      itemsUrl: "https://geo.example.test/items?crs=EPSG%3A3763",
      featureKind: "LITHOLOGY",
      idProperty: "fid",
      lithologyProperty: "lith",
      geologicalSystemProperty: "system",
    }, {
      type: "Feature",
      geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
      properties: { fid: "unit-7", lith: "carbonate", system: "Jurassic", unitName: "ignored" },
    }, 0);
    expect(normalized.providerFeatureId).toBe("lithology-1m:unit-7");
    expect(normalized).not.toHaveProperty("unitName");
  });

  it("produces deterministic model bytes with no unit-name or feature-id input", () => {
    const request = {
      schemaVersion: 1 as const,
      contract: "topomare.rockdev.lneg-shadow-training-request.v1" as const,
      experimentId: "10000000-0000-4000-8000-000000000001",
      trainingSnapshotId: "10000000-0000-4000-8000-000000000002",
      trainingSnapshotSha256: "1".repeat(64),
      generationProfileId: "10000000-0000-4000-8000-000000000003",
      generationProfileDigest: "2".repeat(64),
      contextReleaseId: "10000000-0000-4000-8000-000000000004",
      contextFeatureBatchSha256: "3".repeat(64),
      regularization: 0.0001,
      publishedAt: "2026-09-03T00:00:00.000Z",
      examples: [example(1, "TRAIN", true), example(2, "TRAIN", false),
        example(3, "HOLDOUT", true), example(4, "HOLDOUT", false)],
    };
    const first = buildLnegPublication(request, "4".repeat(64));
    const second = buildLnegPublication(request, "4".repeat(64));
    expect(second).toEqual(first);
    expect(JSON.stringify(first.model.featureOrder)).not.toMatch(/unitName|providerFeatureId|FEATURE_ID/u);
    expect(first.experiment.productionInfluence).toBe(false);
  });
});
