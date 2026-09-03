import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, open, unlink } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonicalJson,
  rockdevLnegLogisticProbability,
  rockdevTrainLnegLogisticModel,
  RockdevCandidateGeologyContextSchema,
  RockdevLnegShadowExperimentPublicationSchema,
  RockdevTerrainChannelsSchema,
  type RockdevLnegLogisticModel,
} from "@topomare/rockdev-contracts";
import { z } from "zod";

const MAXIMUM_INPUT_BYTES = 256 * 1_048_576;

const TrainingExampleSchema = z.object({
  candidateId: z.string().uuid(),
  truth: z.boolean().nullable(),
  partition: z.enum(["TRAIN", "HOLDOUT", "UNLABELED"]),
  baselineScore: z.number().min(0).max(1),
  channels: RockdevTerrainChannelsSchema,
  geology: RockdevCandidateGeologyContextSchema,
}).strict().superRefine((example, context) => {
  if (example.geology.candidateId !== example.candidateId) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["geology", "candidateId"], message: "geology context must bind the candidate" });
  }
  if ((example.partition === "UNLABELED") !== (example.truth === null)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["truth"], message: "only unlabeled candidates omit truth" });
  }
});

const TrainingRequestSchema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.lneg-shadow-training-request.v1"),
  experimentId: z.string().uuid(),
  trainingSnapshotId: z.string().uuid(),
  trainingSnapshotSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  generationProfileId: z.string().uuid(),
  generationProfileDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  contextReleaseId: z.string().uuid(),
  contextFeatureBatchSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  regularization: z.number().positive().max(100),
  publishedAt: z.string().datetime({ offset: true }),
  examples: z.array(TrainingExampleSchema).min(3).max(10_000),
}).strict().superRefine((request, context) => {
  const ids = request.examples.map((example) => example.candidateId);
  if (new Set(ids).size !== ids.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["examples"], message: "training candidate IDs must be unique" });
  }
  const training = request.examples.filter((example) => example.partition === "TRAIN");
  const holdout = request.examples.filter((example) => example.partition === "HOLDOUT");
  if (!training.some((example) => example.truth === true) ||
      !training.some((example) => example.truth === false) ||
      !holdout.some((example) => example.truth === true) ||
      !holdout.some((example) => example.truth === false)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["examples"], message: "train and holdout partitions must contain both classes" });
  }
});
type TrainingRequest = z.infer<typeof TrainingRequestSchema>;
type TrainingExample = z.infer<typeof TrainingExampleSchema>;

function digestCanonical(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function trainLnegModel(
  examplesInput: TrainingExample[],
  regularization: number,
  seed: number,
): RockdevLnegLogisticModel {
  const examples = examplesInput.map((example) => TrainingExampleSchema.parse(example));
  return rockdevTrainLnegLogisticModel(
    examples.flatMap((example) => example.truth === null ? [] : [{
      candidateId: example.candidateId,
      truth: example.truth,
      partition: example.partition as "TRAIN" | "HOLDOUT",
      baselineScore: example.baselineScore,
      geology: example.geology,
    }]),
    regularization,
    seed,
  );
}

function evaluate(examples: TrainingExample[], scores: Map<string, number>, baseline: boolean) {
  const holdout = examples.filter((example) => example.partition === "HOLDOUT");
  const ordered = [...holdout].sort((left, right) => {
    const leftScore = baseline ? left.baselineScore : scores.get(left.candidateId)!;
    const rightScore = baseline ? right.baselineScore : scores.get(right.candidateId)!;
    return rightScore - leftScore || left.candidateId.localeCompare(right.candidateId);
  });
  let tp = 0; let fp = 0; let tn = 0; let fn = 0;
  let positivesSeen = 0; let precisionSum = 0; let brier = 0;
  const positives = ordered.filter((example) => example.truth).length;
  ordered.forEach((example, index) => {
    const score = baseline ? example.baselineScore : scores.get(example.candidateId)!;
    const truth = example.truth === true;
    if (score >= 0.5 && truth) tp += 1;
    else if (score >= 0.5) fp += 1;
    else if (truth) fn += 1;
    else tn += 1;
    if (truth) { positivesSeen += 1; precisionSum += positivesSeen / (index + 1); }
    brier += (score - (truth ? 1 : 0)) ** 2;
  });
  return {
    truePositive: tp, falsePositive: fp, trueNegative: tn, falseNegative: fn,
    precision: tp + fp === 0 ? 0 : tp / (tp + fp),
    recall: positives === 0 ? 0 : tp / positives,
    averagePrecision: positives === 0 ? 0 : precisionSum / positives,
    brierScore: brier / ordered.length,
    coverage: ordered.filter((example) => !example.geology.missing).length / ordered.length,
  };
}

export function buildLnegPublication(requestInput: TrainingRequest, implementationDigest: string) {
  const request = TrainingRequestSchema.parse(requestInput);
  const examples = [...request.examples].sort((left, right) => left.candidateId.localeCompare(right.candidateId));
  const seed = Number.parseInt(request.trainingSnapshotSha256.slice(0, 12), 16);
  const model = trainLnegModel(examples, request.regularization, seed);
  const modelSha256 = digestCanonical(model);
  const scores = examples.map((example) => {
    const scoreBasis = { candidateId: example.candidateId, baselineScore: example.baselineScore,
      contextFeatureSha256: example.geology.contextFeatureSha256 };
    return {
      candidateId: example.candidateId,
      baselineScore: example.baselineScore,
      experimentalGeologyScore: rockdevLnegLogisticProbability(model, example.baselineScore, example.geology),
      scoreFeaturesSha256: digestCanonical(scoreBasis),
    };
  });
  const scoreMap = new Map(scores.map((score) => [score.candidateId, score.experimentalGeologyScore]));
  const baseline = evaluate(examples, scoreMap, true);
  const experimental = evaluate(examples, scoreMap, false);
  const deltas = {
    precision: experimental.precision - baseline.precision,
    recall: experimental.recall - baseline.recall,
    averagePrecision: experimental.averagePrecision - baseline.averagePrecision,
    brierScore: experimental.brierScore - baseline.brierScore,
  };
  const channelBinding = examples.map((example) => ({ candidateId: example.candidateId,
    baselineScore: example.baselineScore, channels: example.channels }));
  return RockdevLnegShadowExperimentPublicationSchema.parse({
    experiment: {
      schemaVersion: 1,
      contract: "topomare.rockdev.lneg-shadow-experiment.v1",
      experimentId: request.experimentId,
      trainingSnapshotId: request.trainingSnapshotId,
      trainingSnapshotSha256: request.trainingSnapshotSha256,
      generationProfileId: request.generationProfileId,
      generationProfileDigest: request.generationProfileDigest,
      candidateChannelsSha256: digestCanonical(channelBinding),
      contextReleaseId: request.contextReleaseId,
      contextFeatureBatchSha256: request.contextFeatureBatchSha256,
      algorithm: { kind: "L2_LOGISTIC_REGRESSION", implementationDigest,
        regularization: request.regularization, seed,
        prohibitedInputs: ["UNIT_NAME", "FEATURE_ID"] },
      baseline,
      experimental,
      deltas,
      warnings: [
        ...(deltas.averagePrecision < 0 ? ["AVERAGE_PRECISION_REGRESSION" as const] : []),
        ...(deltas.brierScore > 0 ? ["BRIER_SCORE_REGRESSION" as const] : []),
      ],
      modelSha256,
      publishedAt: request.publishedAt,
      productionInfluence: false,
      reviewerLabel: "Experimental · 1:1,000,000 · not used for site creation.",
    },
    model,
    scores,
  });
}

async function readInput(path: string): Promise<TrainingRequest> {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("LNEG training input path must be absolute and normalized");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > MAXIMUM_INPUT_BYTES) {
      throw new Error("LNEG training input is not one bounded regular file");
    }
    return TrainingRequestSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile())));
  } finally { await handle.close(); }
}

async function writeExclusive(path: string, value: unknown): Promise<void> {
  if (!isAbsolute(path) || resolve(path) !== path) throw new Error("LNEG training output path must be absolute and normalized");
  const temporary = `${path}.${randomUUID()}.partial`;
  const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await handle.writeFile(`${canonicalJson(value)}\n`); await handle.sync(); } finally { await handle.close(); }
  try { await link(temporary, path); } finally { await unlink(temporary).catch(() => undefined); }
}

async function main(): Promise<void> {
  if (process.argv.length !== 6 || process.argv[2] !== "--input" || process.argv[4] !== "--output") {
    throw new Error("usage: train-lneg-shadow --input ABSOLUTE_JSON --output ABSOLUTE_JSON");
  }
  const request = await readInput(process.argv[3]!);
  const implementationDigest = createHash("sha256").update(await open(fileURLToPath(import.meta.url)).then(
    async (handle) => { try { return await handle.readFile(); } finally { await handle.close(); } },
  )).digest("hex");
  const publication = buildLnegPublication(request, implementationDigest);
  await writeExclusive(process.argv[5]!, publication);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
