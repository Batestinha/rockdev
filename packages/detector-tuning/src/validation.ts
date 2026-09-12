import { z } from "zod";
import { matchTuningPredictions, orderedTuningTruth, type TuningPrediction, type TuningTruth } from "./matching.js";
import { evaluateTuningMatching, pairedTuningBootstrap } from "./metrics.js";
import { tuningSpatialPartition } from "./evidence.js";
import { tuningDigest } from "./random.js";

export type TuningShadowResult = { state: "COMPLETED"; predictions: readonly TuningPrediction[] } |
  { state: "FAILED" | "CANCELLED" };
/** Called inside the API's activation transaction after it has verified both
 * full-Area receipts and locked/reloaded every member of the frozen basis. */
export function validateTuningHoldout(input: {
  snapshotSha256: string; expectedBasisSha256: string; currentBasisSha256: string;
  holdout: readonly TuningTruth[]; incumbent: TuningShadowResult; challenger: TuningShadowResult;
}) {
  for (const digest of [input.snapshotSha256, input.expectedBasisSha256, input.currentBasisSha256]) z.string().regex(/^[a-f0-9]{64}$/u).parse(digest);
  const reasons: string[] = [];
  if (input.expectedBasisSha256 !== input.currentBasisSha256) reasons.push("STALE_BASIS");
  if (input.incumbent.state !== "COMPLETED" || input.challenger.state !== "COMPLETED") {
    return { passed: false, reasons: [...reasons, "SHADOW_FAILED"], metrics: null };
  }
  const holdout = orderedTuningTruth(input.holdout);
  if (holdout.some(item => item.block !== `${Math.floor(item.point[0] / 2_000)}:${Math.floor(item.point[1] / 2_000)}` ||
      tuningSpatialPartition(item.block) !== "HOLDOUT")) throw new Error("tuning_holdout_partition_invalid");
  if (holdout.filter(item => item.label === "POSITIVE").length < 10 || holdout.filter(item => item.label === "NEGATIVE").length < 10) {
    throw new Error("tuning_holdout_insufficient");
  }
  const incumbentMatching = matchTuningPredictions(holdout, input.incumbent.predictions);
  const challengerMatching = matchTuningPredictions(holdout, input.challenger.predictions);
  const incumbent = evaluateTuningMatching(holdout, incumbentMatching), challenger = evaluateTuningMatching(holdout, challengerMatching);
  const a = incumbent.overall, b = challenger.overall;
  if (b.tp < a.tp || b.fp > a.fp || b.fn > a.fn) reasons.push("CONFUSION_COUNTS_REGRESSED");
  if (!(b.tp > a.tp || b.fp < a.fp || b.fn < a.fn)) reasons.push("NO_STRICT_IMPROVEMENT");
  if (b.precision < a.precision) reasons.push("PRECISION_REGRESSED");
  const seed = tuningDigest({ purpose: "PAIRED_SPATIAL_HOLDOUT_V1", snapshotSha256: input.snapshotSha256 });
  const confidence = pairedTuningBootstrap(incumbent.blocks.map((block, index) => ({ block: block.block,
    incumbent: block.counts, challenger: challenger.blocks[index]!.counts })), seed);
  if (confidence.lowerBound95 <= 0) reasons.push("CONFIDENCE_NOT_ESTABLISHED");
  const incumbentCount = input.incumbent.predictions.length, challengerCount = input.challenger.predictions.length;
  const candidateLimit = Math.ceil(incumbentCount * 11 / 10);
  if (challengerCount > candidateLimit) reasons.push("CANDIDATE_COUNT_EXCEEDED");
  return { passed: reasons.length === 0, reasons, metrics: { incumbent, challenger,
    incumbentCandidateCount: incumbentCount, challengerCandidateCount: challengerCount, candidateLimit,
    incumbentMatchingSha256: incumbentMatching.matchingSha256, challengerMatchingSha256: challengerMatching.matchingSha256,
    incumbentCandidatesSha256: incumbentMatching.candidateSha256, challengerCandidatesSha256: challengerMatching.candidateSha256,
    confidence: { ...confidence, seed } } };
}
