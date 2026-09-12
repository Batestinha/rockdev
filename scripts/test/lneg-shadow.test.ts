import { describe, expect, it } from "vitest";
import { normalizeLnegFeature, validateLnegNextUrl } from "../acquire-lneg-ogc.js";
import { buildLnegPublication } from "../train-lneg-shadow.js";
import { lnegCanonicalSha256 as hash } from "../../services/api/src/rockdev/lneg-current-publication.js";

const sha = "a".repeat(64);

function example(index: number, partition: "TRAIN" | "HOLDOUT", truth: boolean) {
  const candidateId = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  return {
    ordinal: index - 1, exampleId: candidateId, subjectId: candidateId,
    sourceKind: truth ? "MANUAL_BOULDER" as const : "CANDIDATE_LABEL" as const,
    geometryRevision: truth ? 1 : null, featureSha256: sha,
    location: { type: "Point" as const, coordinates: [-9,38] as [number,number] },
    partition,
    truth,
    baselineScore: truth ? 0.7 : 0.3,
    geology: {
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
    const input = {
      schemaVersion: 2 as const, contract: "topomare.rockdev.lneg-shadow-training-request.v2" as const,
      experimentId: "10000000-0000-4000-8000-000000000001", preparedBy: "10000000-0000-4000-8000-000000000002",
      preparedAt: "2026-09-12T00:00:00.000Z", regularization: 0.0001,
      basis: {
        trainingSnapshotId: "10000000-0000-4000-8000-000000000003", trainingSnapshotSha256: sha,
        trainingReceiptId: "10000000-0000-4000-8000-000000000004", trainingReceiptSha256: sha,
        baselineModelVersion: "current-baseline", baselineModelSha256: sha,
        areaBindingId: "10000000-0000-4000-8000-000000000005", sourceRegistrationId: "10000000-0000-4000-8000-000000000006",
        sourceReleaseId: "10000000-0000-4000-8000-000000000007", generationProfileId: "10000000-0000-4000-8000-000000000008",
        generationProfileDigest: sha, candidateRunId: "10000000-0000-4000-8000-000000000009",
        contextReleaseId: "10000000-0000-4000-8000-000000000010", featureBatchId: "10000000-0000-4000-8000-000000000011",
        featureBatchSha256: sha, sourceReviewSha256: sha,
      },
      examples: [example(1,"TRAIN",true),example(2,"TRAIN",false),example(3,"HOLDOUT",true),example(4,"HOLDOUT",false)],
      candidates: [{ candidateId: "10000000-0000-4000-8000-000000000012", featureSha256: sha,
        location: { type: "Point" as const, coordinates: [-9,38] as [number,number] }, baselineScore: .6, geology: example(1,"TRAIN",true).geology }],
    };
    const request = { input, inputSha256: hash(input), replayed: false };
    const first = buildLnegPublication(request, "4".repeat(64));
    const second = buildLnegPublication(request, "4".repeat(64));
    expect(second).toEqual(first);
    expect(JSON.stringify(first.model.featureOrder)).not.toMatch(/unitName|providerFeatureId|FEATURE_ID/u);
    expect(first.experiment.productionInfluence).toBe(false);
    expect(first.scores).toHaveLength(1);
    const changed = structuredClone(input);
    changed.examples[2]!.baselineScore = .1;
    changed.examples[2]!.geology.lithology = "holdout-only-value";
    changed.examples[0]!.geology.provenanceFeatureId = "changed-provenance-only";
    const heldout = buildLnegPublication({ input: changed,inputSha256: hash(changed),replayed: true },"4".repeat(64));
    expect(heldout.model).toEqual(first.model);
    expect(heldout.experiment.baseline).not.toEqual(first.experiment.baseline);
    expect(() => buildLnegPublication({ ...request,input: changed },"4".repeat(64))).toThrow(/sealed digest/u);
    expect(() => buildLnegPublication({ ...request,input: { ...input,schemaVersion: 1 } },"4".repeat(64))).toThrow();
  });
});
