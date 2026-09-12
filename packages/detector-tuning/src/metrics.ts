import { z } from "zod";
import { RockdevTuningCountsSchema } from "@topomare/rockdev-contracts";
import { orderedTuningTruth, type TuningMatching, type TuningTruth } from "./matching.js";
import { tuningDigest, tuningRandom } from "./random.js";

export const TuningCountsSchema = RockdevTuningCountsSchema;
export type TuningCounts = z.infer<typeof TuningCountsSchema>;
export interface TuningMetrics extends TuningCounts { balancedAccuracy: number; precision: number }
export interface TuningEvaluation {
  overall: TuningMetrics; locales: { localeId: string; metrics: TuningMetrics }[];
  blocks: { block: string; counts: TuningCounts }[]; metricsSha256: string;
}
const empty = (): TuningCounts => ({ tp: 0, fp: 0, fn: 0, tn: 0 });

export function tuningMetrics(countsInput: TuningCounts): TuningMetrics {
  const counts = TuningCountsSchema.parse(countsInput);
  if (counts.tp + counts.fn === 0 || counts.tn + counts.fp === 0) throw new Error("tuning_locale_requires_both_classes");
  return { ...counts, balancedAccuracy: 0.5 * (counts.tp / (counts.tp + counts.fn) + counts.tn / (counts.tn + counts.fp)),
    precision: counts.tp + counts.fp === 0 ? 1 : counts.tp / (counts.tp + counts.fp) };
}

export function evaluateTuningMatching(truthInput: readonly TuningTruth[], matching: TuningMatching): TuningEvaluation {
  const truth = orderedTuningTruth(truthInput), known = new Set(truth.map(item => item.id));
  const matched = new Set<string>(), predictions = new Set<string>();
  for (const pair of matching.matches) {
    if (!known.has(pair.truthId) || matched.has(pair.truthId) || predictions.has(pair.predictionId)) throw new Error("tuning_matching_identity_invalid");
    matched.add(pair.truthId); predictions.add(pair.predictionId);
  }
  const overall = empty(), locales = new Map<string, TuningCounts>(), blocks = new Map<string, TuningCounts>();
  for (const item of truth) {
    const outcome = item.label === "POSITIVE" ? matched.has(item.id) ? "tp" : "fn" : matched.has(item.id) ? "fp" : "tn";
    const locale = locales.get(item.localeId) ?? empty(), block = blocks.get(item.block) ?? empty();
    overall[outcome]++; locale[outcome]++; block[outcome]++;
    locales.set(item.localeId, locale); blocks.set(item.block, block);
  }
  const result = { overall: tuningMetrics(overall),
    locales: [...locales.keys()].sort().map(localeId => ({ localeId, metrics: tuningMetrics(locales.get(localeId)!) })),
    blocks: [...blocks.keys()].sort().map(block => ({ block, counts: blocks.get(block)! })) };
  return { ...result, metricsSha256: tuningDigest(result) };
}

export interface PairedTuningBlock { block: string; incumbent: TuningCounts; challenger: TuningCounts }
export function pairedTuningBootstrap(input: readonly PairedTuningBlock[], seed: string): {
  samples: 10_000; lowerBound95: number; classAbsentSamples: number; samplesSha256: string;
} {
  const blocks = z.array(z.object({ block: z.string().min(1).max(200),
    incumbent: TuningCountsSchema, challenger: TuningCountsSchema }).strict()).min(3).max(2_048).parse(input)
    .sort((a, b) => a.block < b.block ? -1 : a.block > b.block ? 1 : 0);
  for (const [i, block] of blocks.entries()) {
    if (blocks[i - 1]?.block === block.block ||
        block.incumbent.tp + block.incumbent.fn !== block.challenger.tp + block.challenger.fn ||
        block.incumbent.tn + block.incumbent.fp !== block.challenger.tn + block.challenger.fp) throw new Error("tuning_paired_truth_mismatch");
  }
  if (!blocks.some(b => b.incumbent.tp + b.incumbent.fn > 0) || !blocks.some(b => b.incumbent.tn + b.incumbent.fp > 0)) {
    throw new Error("tuning_holdout_requires_both_classes");
  }
  const random = tuningRandom(seed), samples: number[] = []; let classAbsentSamples = 0;
  for (let sample = 0; sample < 10_000; sample++) {
    let positives = 0, negatives = 0, tpDelta = 0, tnDelta = 0;
    for (let draw = 0; draw < blocks.length; draw++) {
      const block = blocks[Math.floor(random() * blocks.length)]!;
      positives += block.incumbent.tp + block.incumbent.fn; negatives += block.incumbent.tn + block.incumbent.fp;
      tpDelta += block.challenger.tp - block.incumbent.tp; tnDelta += block.challenger.tn - block.incumbent.tn;
    }
    if (positives === 0 || negatives === 0) classAbsentSamples++;
    // A class absent from a resample supplies no evidence of improvement.
    samples.push(0.5 * ((positives === 0 ? 0 : tpDelta / positives) + (negatives === 0 ? 0 : tnDelta / negatives)));
  }
  const samplesSha256 = tuningDigest(samples); samples.sort((a, b) => a - b);
  return { samples: 10_000, lowerBound95: samples[499]!, classAbsentSamples, samplesSha256 };
}
