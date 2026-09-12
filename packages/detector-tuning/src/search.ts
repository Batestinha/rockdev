import { canonicalJson, ROCKDEV_TUNING_SEARCH_CONTRACT, RockdevCliffToeApronConfigurationSchema, Sha256Schema,
  RockdevTuningImageDigestSchema, RockdevTuningSearchReceiptSchema,
  RockdevTuningFailureReceiptSchema, RockdevTuningReceiptSchema,
  type RockdevCliffToeApronConfiguration, type RockdevTuningSearchReceipt, type RockdevTuningReceipt,
  type RockdevTuningFailureEvidence, type RockdevTuningFailureReceipt } from "@topomare/rockdev-contracts";
import { breedTuningConfiguration, tuningConfigurationDistance } from "./configuration.js";
import { evaluateTuningMatching, type TuningEvaluation } from "./metrics.js";
import { matchTuningPredictions, orderedTuningTruth, type TuningPrediction, type TuningTruth } from "./matching.js";
import { tuningDigest, tuningRandom } from "./random.js";

export const TUNING_OPTIMIZER_VERSION = "CLIFF_TOE_NSGA2_V1";
export const TUNING_TRIAL_COUNT = 64;
export const TUNING_POPULATION_SIZE = 16;
export interface TuningTrial {
  index: number; origin: "INCUMBENT" | "PREVIOUS_PASS" | "SEARCH";
  configuration: RockdevCliffToeApronConfiguration; configurationSha256: string;
  evaluation: TuningEvaluation; candidateCount: number; candidateSha256: string; matchingSha256: string;
  configurationDistance: number;
}
export class TuningSearchFailure extends Error {
  constructor(readonly failedConfiguration: RockdevCliffToeApronConfiguration | null, readonly completedTrials: readonly TuningTrial[], options: ErrorOptions,
    readonly phase: "CONFIGURATION" | "EVALUATION" | "REPORTING" = "EVALUATION") {
    super("tuning_trial_failed", options);
  }
}
export interface TuningSearchInput {
  snapshotSha256: string; imageDigest: string; incumbent: RockdevCliffToeApronConfiguration;
  /** API supplies compatible gate-passing configurations in descending decision order. */
  priorConfigurations: readonly RockdevCliffToeApronConfiguration[];
  training: readonly TuningTruth[];
  evaluate(configuration: RockdevCliffToeApronConfiguration, index: number): Promise<{
    predictions: TuningPrediction[]; fullWindowCandidateCount: number;
  }>;
  onTrial?(trial: TuningTrial): Promise<void>;
}
export async function runTuningSearch(input: TuningSearchInput): Promise<RockdevTuningSearchReceipt> {
  Sha256Schema.parse(input.snapshotSha256);
  RockdevTuningImageDigestSchema.parse(input.imageDigest);
  const incumbent = RockdevCliffToeApronConfigurationSchema.parse(input.incumbent);
  const training = orderedTuningTruth(input.training);
  const partitions = evaluateTuningMatching(training, matchTuningPredictions(training, []));
  // Reserve bounded room for every configuration, digest, worst-case numeric
  // metric expansion and failure evidence before paying for native work.
  const receiptBound = TUNING_TRIAL_COUNT * (Buffer.byteLength(canonicalJson(partitions)) + 4_096 +
    (partitions.locales.length + partitions.blocks.length) * 128);
  if (receiptBound > 15 * 1_048_576) throw new Error("tuning_receipt_capacity");
  const seed = tuningDigest({ optimizerVersion: TUNING_OPTIMIZER_VERSION, snapshotSha256: input.snapshotSha256 });
  const random = tuningRandom(seed), seen = new Set<string>();
  const seeds = priorSeeds(incumbent, input.priorConfigurations);
  const trials: TuningTrial[] = []; let population: RankedTrial[] = [];
  while (trials.length < TUNING_TRIAL_COUNT) {
    const index = trials.length; let configuration: RockdevCliffToeApronConfiguration;
    try { configuration = trialConfiguration(index, seeds, population, seen, random); }
    catch (cause) { throw new TuningSearchFailure(null, structuredClone(trials), { cause }, "CONFIGURATION"); }
    const configurationSha256 = tuningDigest(configuration); seen.add(configurationSha256);
    let phase: "EVALUATION" | "REPORTING" = "EVALUATION";
    try {
      const generated = await input.evaluate(structuredClone(configuration), index);
      if (!Number.isSafeInteger(generated.fullWindowCandidateCount) || generated.fullWindowCandidateCount < generated.predictions.length ||
          generated.fullWindowCandidateCount > 100_000_000) throw new Error("tuning_candidate_count_invalid");
      const matching = matchTuningPredictions(training, generated.predictions);
      const trial: TuningTrial = { index, origin: index === 0 ? "INCUMBENT" : index < seeds.length ? "PREVIOUS_PASS" : "SEARCH",
        configuration, configurationSha256, evaluation: evaluateTuningMatching(training, matching),
        candidateCount: generated.fullWindowCandidateCount, candidateSha256: matching.candidateSha256,
        matchingSha256: matching.matchingSha256, configurationDistance: tuningConfigurationDistance(configuration, incumbent) };
      trials.push(trial); population = rankTuningTrials([...population.map(item => item.trial), trial]).slice(0, TUNING_POPULATION_SIZE);
      phase = "REPORTING";
      await input.onTrial?.(structuredClone(trial));
    } catch (cause) { throw new TuningSearchFailure(configuration, structuredClone(trials), { cause }, phase); }
  }
  const selected = rankTuningTrials(trials).filter(item => item.rank === 0).map(item => item.trial).sort(compareTuningSelection)[0]!;
  const receipt = { schemaVersion: 1, contract: ROCKDEV_TUNING_SEARCH_CONTRACT,
    snapshotSha256: input.snapshotSha256, imageDigest: input.imageDigest,
    optimizerVersion: TUNING_OPTIMIZER_VERSION, seed, trials,
    selectedIndex: selected.index, outcome: selected.index === 0 ? "NO_CHANGE" as const : "CHALLENGER" as const };
  return RockdevTuningSearchReceiptSchema.parse({ ...receipt, receiptSha256: tuningDigest(receipt) });
}

export function tuningFailureReceipt(input: Pick<TuningSearchInput, "snapshotSha256" | "imageDigest">,
  error: unknown, evidence: RockdevTuningFailureEvidence): RockdevTuningFailureReceipt {
  const failure = error instanceof TuningSearchFailure ? error : null, trials = failure?.completedTrials ?? [];
  const body = { schemaVersion: 1, contract: ROCKDEV_TUNING_SEARCH_CONTRACT,
    snapshotSha256: input.snapshotSha256, imageDigest: input.imageDigest,
    optimizerVersion: TUNING_OPTIMIZER_VERSION, seed: tuningDigest({ optimizerVersion: TUNING_OPTIMIZER_VERSION, snapshotSha256: input.snapshotSha256 }),
    trials, outcome: "FAILED", failure: { ...evidence, phase: failure?.phase ?? "INPUT", configuration: failure?.failedConfiguration ?? null,
      trialIndex: failure ? trials.length - (failure.phase === "REPORTING" ? 1 : 0) : null } };
  return RockdevTuningFailureReceiptSchema.parse({ ...body, receiptSha256: tuningDigest(body) });
}

function priorSeeds(incumbent: RockdevCliffToeApronConfiguration, prior: readonly RockdevCliffToeApronConfiguration[]): RockdevCliffToeApronConfiguration[] {
  if (prior.length > 1_024) throw new Error("tuning_prior_configuration_limit");
  const seeds = [incumbent], seen = new Set([tuningDigest(incumbent)]);
  for (const candidate of prior) {
    const parsed = RockdevCliffToeApronConfigurationSchema.parse(candidate), digest = tuningDigest(parsed);
    if (canonicalJson(parsed.reasonThresholds) !== canonicalJson(incumbent.reasonThresholds) || seen.has(digest)) continue;
    seen.add(digest); seeds.push(parsed);
    if (seeds.length === TUNING_POPULATION_SIZE) break;
  }
  return seeds;
}
function trialConfiguration(index: number, seeds: RockdevCliffToeApronConfiguration[], population: RankedTrial[], seen: Set<string>, random: () => number): RockdevCliffToeApronConfiguration {
  if (seeds[index]) return seeds[index]!;
  const tournament = (): RockdevCliffToeApronConfiguration => {
    const a = population[Math.floor(random() * population.length)]!, b = population[Math.floor(random() * population.length)]!;
    return (compareRanked(a, b) <= 0 ? a : b).trial.configuration;
  };
  for (let attempt = 0; attempt < 1_024; attempt++) {
    const candidate = breedTuningConfiguration(tournament(), tournament(), index - seeds.length, random);
    if (!seen.has(tuningDigest(candidate))) return candidate;
  }
  throw new Error("tuning_unique_search_exhausted");
}

/** API-side admission checks the exact disclosed truth partitions, canonical
 * digests and deterministic search history. Native prediction digests attest to
 * the separately authenticated, pinned worker; holdout validation remains in the API. */
export function validateTuningSearchReceipt(
  canonicalReceipt: string,
  expected: Pick<TuningSearchInput, "snapshotSha256" | "imageDigest" | "incumbent" | "priorConfigurations" | "training">,
): RockdevTuningReceipt {
  if (Buffer.byteLength(canonicalReceipt) > 16 * 1024 * 1024) throw new Error("tuning_receipt_too_large");
  const parsed: unknown = JSON.parse(canonicalReceipt);
  if (canonicalJson(parsed) !== canonicalReceipt) throw new Error("tuning_receipt_not_canonical");
  const receipt = RockdevTuningReceiptSchema.parse(parsed), { receiptSha256, ...body } = receipt;
  if (tuningDigest(body) !== receiptSha256 || receipt.snapshotSha256 !== expected.snapshotSha256 || receipt.imageDigest !== expected.imageDigest ||
      receipt.seed !== tuningDigest({ optimizerVersion: TUNING_OPTIMIZER_VERSION, snapshotSha256: expected.snapshotSha256 })) throw new Error("tuning_receipt_binding_mismatch");
  const incumbent = RockdevCliffToeApronConfigurationSchema.parse(expected.incumbent);
  const training = orderedTuningTruth(expected.training);
  const partition = evaluateTuningMatching(training, matchTuningPredictions(training, []));
  const seeds = priorSeeds(incumbent, expected.priorConfigurations), random = tuningRandom(receipt.seed), seen = new Set<string>();
  let population: RankedTrial[] = [];
  const sameTruth = (a: { tp: number; fn: number; tn: number; fp: number }, b: typeof a) =>
    a.tp + a.fn === b.tp + b.fn && a.tn + a.fp === b.tn + b.fp;
  for (const trial of receipt.trials) {
    const configuration = trialConfiguration(trial.index, seeds, population, seen, random);
    const { metricsSha256, ...evaluation } = trial.evaluation;
    if (trial.configurationSha256 !== tuningDigest(configuration) || trial.configurationSha256 !== tuningDigest(trial.configuration) ||
        metricsSha256 !== tuningDigest(evaluation) || trial.configurationDistance !== tuningConfigurationDistance(configuration, incumbent) ||
        trial.origin !== (trial.index === 0 ? "INCUMBENT" : trial.index < seeds.length ? "PREVIOUS_PASS" : "SEARCH") ||
        !sameTruth(evaluation.overall, partition.overall) || evaluation.locales.length !== partition.locales.length ||
        evaluation.blocks.length !== partition.blocks.length || evaluation.locales.some((locale, i) =>
          locale.localeId !== partition.locales[i]!.localeId || !sameTruth(locale.metrics, partition.locales[i]!.metrics)) ||
        evaluation.blocks.some((block, i) => block.block !== partition.blocks[i]!.block || !sameTruth(block.counts, partition.blocks[i]!.counts))) {
      throw new Error("tuning_trial_binding_mismatch");
    }
    seen.add(trial.configurationSha256); population = rankTuningTrials([...population.map(item => item.trial), trial]).slice(0, TUNING_POPULATION_SIZE);
  }
  if (receipt.outcome === "FAILED") {
    if (receipt.failure.phase === "EVALUATION" && tuningDigest(receipt.failure.configuration) !==
        tuningDigest(trialConfiguration(receipt.trials.length, seeds, population, seen, random))) throw new Error("tuning_failed_configuration_mismatch");
    if (receipt.failure.phase === "REPORTING" && tuningDigest(receipt.failure.configuration) !== receipt.trials.at(-1)!.configurationSha256) throw new Error("tuning_failed_configuration_mismatch");
    if (receipt.failure.phase === "CONFIGURATION") {
      let failed = false;
      try { trialConfiguration(receipt.trials.length, seeds, population, seen, random); } catch { failed = true; }
      if (!failed) throw new Error("tuning_failed_configuration_mismatch");
    }
    return receipt;
  }
  const selected = rankTuningTrials(receipt.trials).filter(item => item.rank === 0).map(item => item.trial).sort(compareTuningSelection)[0]!;
  if (selected.index !== receipt.selectedIndex) throw new Error("tuning_selection_mismatch");
  return receipt;
}

function objectives(trial: TuningTrial): number[] {
  return [...trial.evaluation.locales.map(locale => -locale.metrics.balancedAccuracy), trial.candidateCount, trial.configurationDistance];
}
interface RankedTrial { trial: TuningTrial; rank: number; crowding: number }
function compareRanked(a: RankedTrial, b: RankedTrial): number {
  return a.rank - b.rank || (a.crowding === b.crowding ? 0 : a.crowding > b.crowding ? -1 : 1) ||
    (a.trial.configurationSha256 < b.trial.configurationSha256 ? -1 : a.trial.configurationSha256 > b.trial.configurationSha256 ? 1 : 0);
}
function rankTuningTrials(trials: TuningTrial[]): RankedTrial[] {
  let remaining = trials.map(trial => ({ trial, objectives: objectives(trial) }));
  const result: RankedTrial[] = []; let rank = 0;
  while (remaining.length) {
    const front = remaining.filter(candidate => !remaining.some(other => other !== candidate &&
      other.objectives.every((value, i) => value <= candidate.objectives[i]!) &&
      other.objectives.some((value, i) => value < candidate.objectives[i]!)));
    const ranked = front.map(item => ({ trial: item.trial, rank, crowding: 0 }));
    for (let axis = 0; axis < front[0]!.objectives.length; axis++) {
      const ordered = [...ranked].sort((a, b) => objectives(a.trial)[axis]! - objectives(b.trial)[axis]! || a.trial.index - b.trial.index);
      const minimum = objectives(ordered[0]!.trial)[axis]!, maximum = objectives(ordered.at(-1)!.trial)[axis]!;
      if (minimum === maximum) continue;
      ordered[0]!.crowding = Infinity; ordered.at(-1)!.crowding = Infinity;
      for (let i = 1; i < ordered.length - 1; i++) ordered[i]!.crowding +=
        (objectives(ordered[i + 1]!.trial)[axis]! - objectives(ordered[i - 1]!.trial)[axis]!) / (maximum - minimum);
    }
    result.push(...ranked); remaining = remaining.filter(item => !front.includes(item)); rank++;
  }
  return result.sort(compareRanked);
}
export function compareTuningSelection(a: TuningTrial, b: TuningTrial): number {
  const values = (trial: TuningTrial) => trial.evaluation.locales.map(locale => locale.metrics.balancedAccuracy);
  const left = values(a), right = values(b), macro = (items: number[]) => items.reduce((sum, value) => sum + value, 0) / items.length;
  return Math.min(...right) - Math.min(...left) || macro(right) - macro(left) || a.candidateCount - b.candidateCount ||
    a.configurationDistance - b.configurationDistance || (a.configurationSha256 < b.configurationSha256 ? -1 : a.configurationSha256 > b.configurationSha256 ? 1 : 0);
}
