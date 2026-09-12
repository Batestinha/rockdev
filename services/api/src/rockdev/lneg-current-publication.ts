import { createHash } from "node:crypto";
import {
  canonicalJson, RockdevLnegPreparedInputSchema, RockdevLnegCurrentPublicationSchema, Sha256Schema,
  rockdevLnegLogisticProbability, rockdevTrainLnegLogisticModel, rockdevLnegLogisticImplementationSource,
  type RockdevLnegCurrentPublication, type RockdevLnegTrainingInput,
} from "@topomare/rockdev-contracts";

export const lnegCanonicalSha256 = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");

function evaluate(input: RockdevLnegTrainingInput, model: RockdevLnegCurrentPublication["model"], baseline: boolean) {
  const rows = input.examples.filter(row => row.partition === "HOLDOUT").map(row => ({ ...row,
    score: baseline ? row.baselineScore : rockdevLnegLogisticProbability(model, row.baselineScore, row.geology),
  })).sort((left, right) => right.score - left.score || left.exampleId.localeCompare(right.exampleId));
  let truePositive = 0, falsePositive = 0, trueNegative = 0, falseNegative = 0, seenPositive = 0, precisionSum = 0, brierSum = 0;
  rows.forEach((row, index) => {
    const predicted = row.score >= 0.5;
    if (row.truth) { seenPositive += 1; precisionSum += seenPositive / (index + 1); }
    if (predicted && row.truth) truePositive += 1;
    else if (predicted) falsePositive += 1;
    else if (row.truth) falseNegative += 1;
    else trueNegative += 1;
    brierSum += (row.score - (row.truth ? 1 : 0)) ** 2;
  });
  return { truePositive, falsePositive, trueNegative, falseNegative,
    precision: truePositive + falsePositive === 0 ? 0 : truePositive / (truePositive + falsePositive),
    recall: truePositive / (truePositive + falseNegative), averagePrecision: precisionSum / seenPositive,
    brierScore: brierSum / rows.length, coverage: rows.filter(row => !row.geology.missing).length / rows.length,
  };
}

export function buildCurrentLnegPublication(raw: unknown, implementationDigest: string): RockdevLnegCurrentPublication {
  const prepared = RockdevLnegPreparedInputSchema.parse(raw);
  const { input } = prepared;
  Sha256Schema.parse(implementationDigest);
  if (lnegCanonicalSha256(input) !== prepared.inputSha256) throw new Error("LNEG training input does not match its sealed digest");
  const seed = Number.parseInt(input.basis.trainingSnapshotSha256.slice(0, 12), 16);
  const model = rockdevTrainLnegLogisticModel(input.examples, input.regularization, seed);
  const baseline = evaluate(input, model, true), experimental = evaluate(input, model, false);
  const deltas = { precision: experimental.precision - baseline.precision, recall: experimental.recall - baseline.recall,
    averagePrecision: experimental.averagePrecision - baseline.averagePrecision, brierScore: experimental.brierScore - baseline.brierScore };
  return RockdevLnegCurrentPublicationSchema.parse({
    experiment: { schemaVersion: 2, contract: "topomare.rockdev.lneg-shadow-experiment.v2", experimentId: input.experimentId,
      inputSha256: prepared.inputSha256, basis: input.basis,
      trainingCount: input.examples.filter(row => row.partition === "TRAIN").length,
      holdoutCount: input.examples.filter(row => row.partition === "HOLDOUT").length, candidateCount: input.candidates.length,
      algorithm: { kind: "L2_LOGISTIC_REGRESSION", implementationDigest, regularization: input.regularization, seed,
        prohibitedInputs: ["UNIT_NAME", "FEATURE_ID"] },
      baseline, experimental, deltas,
      warnings: [...(deltas.averagePrecision < 0 ? ["AVERAGE_PRECISION_REGRESSION"] : []), ...(deltas.brierScore > 0 ? ["BRIER_SCORE_REGRESSION"] : [])],
      modelSha256: lnegCanonicalSha256(model), preparedBy: input.preparedBy, preparedAt: input.preparedAt,
      productionInfluence: false, reviewerLabel: "Experimental · 1:1,000,000 · not used for place creation.",
    }, model,
    scores: input.candidates.map(candidate => ({ candidateId: candidate.candidateId, baselineScore: candidate.baselineScore,
      experimentalGeologyScore: rockdevLnegLogisticProbability(model, candidate.baselineScore, candidate.geology),
      scoreFeaturesSha256: lnegCanonicalSha256({ inputSha256: prepared.inputSha256, candidate }),
    })),
  });
}

export function currentLnegImplementationDigest(): string {
  return lnegCanonicalSha256({ ...rockdevLnegLogisticImplementationSource(),
    evaluate: evaluate.toString(), publication: buildCurrentLnegPublication.toString() });
}
