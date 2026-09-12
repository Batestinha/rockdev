import { describe, expect, it } from "vitest";
import { evaluateTuningMatching, matchTuningPredictions, pairedTuningBootstrap,
  tuningMetrics, tuningRandom, type TuningTruth } from "../src/index.js";

const truth = (id: string, x: number, label: "POSITIVE" | "NEGATIVE" = "POSITIVE"): TuningTruth =>
  ({ id, point: [x, 0], label, localeId: "sector", block: "0:0" });
const seed = "0123456789abcdef".repeat(4);

describe("detector tuning evaluation", () => {
  it("reassigns a nearest match to maximize cardinality and keeps unmatched predictions unknown", () => {
    const items = [truth("first", 0), truth("second", 30), truth("negative", 100, "NEGATIVE")];
    const predictions = [{ id: "near", point: [5, 0] as [number, number] },
      { id: "other", point: [-20, 0] as [number, number] }, { id: "unknown", point: [900, 0] as [number, number] }];
    const result = matchTuningPredictions(items, predictions);
    expect(result.matches).toEqual([
      { truthId: "first", predictionId: "other", distanceMetres: 20 },
      { truthId: "second", predictionId: "near", distanceMetres: 25 },
    ]);
    expect(result.unknownPredictions).toBe(1);
    expect(evaluateTuningMatching(items, result).overall).toEqual({ tp: 2, fp: 0, fn: 0, tn: 1,
      balancedAccuracy: 1, precision: 1 });
    expect(matchTuningPredictions([...items].reverse(), [...predictions].reverse())).toEqual(result);
  });

  it("minimizes total distance among maximum-cardinality matchings and resolves ties deterministically", () => {
    const items = [truth("a", 0), truth("b", 20, "NEGATIVE")];
    const predictions = [{ id: "x", point: [8, 0] as [number, number] }, { id: "y", point: [12, 0] as [number, number] }];
    const matching = matchTuningPredictions(items, predictions);
    expect(matching.matches.map(pair => [pair.truthId, pair.predictionId, pair.distanceMetres]))
      .toEqual([["a", "x", 8], ["b", "y", 8]]);
    expect(evaluateTuningMatching(items, matching).overall).toEqual({ tp: 1, fp: 1, fn: 0, tn: 0,
      balancedAccuracy: 0.5, precision: 0.5 });
    const tied = items.map(item => ({ ...item, point: [10, 0] as [number, number] }));
    expect(matchTuningPredictions(tied, predictions)).toEqual(matchTuningPredictions(tied.reverse(), predictions.reverse()));
  });

  it("keeps empty-prediction precision at one and refuses ambiguous identities and single-class locales", () => {
    expect(tuningMetrics({ tp: 0, fp: 0, fn: 3, tn: 2 })).toMatchObject({ precision: 1, balancedAccuracy: 0.5 });
    expect(() => matchTuningPredictions([truth("same", 0), truth("same", 10)], [])).toThrow("duplicate_identity");
    expect(() => evaluateTuningMatching([truth("p", 0)], matchTuningPredictions([truth("p", 0)], [])))
      .toThrow("requires_both_classes");
    expect(() => matchTuningPredictions(Array.from({ length: 1_024 }, (_, i) => truth(String(i), 0)), [{ id: "dense", point: [0, 0] }]))
      .toThrow("matching_capacity_exceeded");
  });

  it("agrees with exhaustive assignment on small overlapping spatial components", () => {
    const random = tuningRandom(seed);
    for (let scenario = 0; scenario < 40; scenario++) {
      const items = Array.from({ length: 4 }, (_, i) => truth(String(i), Math.floor(random() * 80)));
      const predictions = Array.from({ length: 4 }, (_, i) => ({ id: String(i), point: [Math.floor(random() * 80), 0] as [number, number] }));
      let bestCount = -1, bestDistance = Infinity;
      const enumerate = (p: number, used: Set<number>, total: number): void => {
        if (p === predictions.length) {
          if (used.size > bestCount || (used.size === bestCount && total < bestDistance)) {
            bestCount = used.size; bestDistance = total;
          }
          return;
        }
        enumerate(p + 1, used, total);
        items.forEach((item, index) => {
          const distance = Math.abs(item.point[0] - predictions[p]!.point[0]);
          if (used.has(index) || distance > 25) return;
          used.add(index); enumerate(p + 1, used, total + distance); used.delete(index);
        });
      };
      enumerate(0, new Set(), 0);
      const matches = matchTuningPredictions(items, predictions).matches;
      expect(matches.length).toBe(bestCount);
      expect(matches.reduce((sum, pair) => sum + pair.distanceMetres, 0)).toBe(bestDistance);
    }
  });

  it("produces 10,000 paired block samples and requires confidence rather than a positive point estimate", () => {
    const incumbent = { tp: 3, fn: 2, tn: 4, fp: 1 };
    const improved = { tp: 4, fn: 1, tn: 5, fp: 0 };
    const blocks = ["0:0", "1:0", "2:0"].map(block => ({ block, incumbent, challenger: improved }));
    const result = pairedTuningBootstrap(blocks, seed);
    expect(result.samples).toBe(10_000); expect(result.lowerBound95).toBeCloseTo(0.2);
    expect(result.classAbsentSamples).toBe(0);
    expect(pairedTuningBootstrap([...blocks].reverse(), seed)).toEqual(result);
    expect(pairedTuningBootstrap(blocks.map(block => ({ ...block, challenger: incumbent })), seed).lowerBound95).toBe(0);
    expect(pairedTuningBootstrap(blocks.map((block, index) => ({ ...block, challenger: index === 0
      ? { tp: 5, fn: 0, tn: 5, fp: 0 } : { tp: 2, fn: 3, tn: 5, fp: 0 } })), seed).lowerBound95).toBeLessThanOrEqual(0);
    expect(() => pairedTuningBootstrap([{ ...blocks[0]!, challenger: { ...improved, fn: 2 } }, ...blocks.slice(1)], seed))
      .toThrow("paired_truth_mismatch");
  });
});
