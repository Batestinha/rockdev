import { describe, expect, it, vi } from "vitest";
import { canonicalJson, CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION as incumbent,
  CLIFF_TOE_APRON_V1_PARAMETERS, RockdevCliffToeApronConfigurationSchema } from "@topomare/rockdev-contracts";
import { parameterValue, runTuningSearch, tuningDigest, TuningSearchFailure, validateTuningSearchReceipt,
  type TuningSearchInput } from "../src/index.js";

const training: TuningSearchInput["training"] = [0, 60, 200, 260].map((x, index) => ({
  id: String(index), point: [x, 0], label: index < 2 ? "POSITIVE" : "NEGATIVE", localeId: "sector", block: "0:0",
}));
const predictions = training.slice(0, 2).map(item => ({ id: `prediction-${item.id}`, point: item.point }));
const prior = { ...incumbent, acceptanceScore: 0.6 };
const context = { snapshotSha256: "a".repeat(64), imageDigest: `sha256:${"b".repeat(64)}`, incumbent,
  priorConfigurations: [incumbent, prior, prior], training };

describe("deterministic detector tuning search", () => {
  it("evaluates exactly 64 unique configurations, preserves fixed fields and selects no change on a tie", async () => {
    const evaluate = vi.fn(async () => ({ predictions, fullWindowCandidateCount: 2 }));
    const receipt = await runTuningSearch({ ...context, evaluate });
    expect(evaluate).toHaveBeenCalledTimes(64); expect(receipt.trials).toHaveLength(64);
    expect(receipt.outcome).toBe("NO_CHANGE"); expect(receipt.selectedIndex).toBe(0);
    expect(receipt.trials[0]!.configuration).toEqual(incumbent);
    expect(receipt.trials[1]!.origin).toBe("PREVIOUS_PASS"); expect(receipt.trials[1]!.configuration).toEqual(prior);
    expect(new Set(receipt.trials.map(trial => trial.configurationSha256)).size).toBe(64);
    for (const trial of receipt.trials) {
      expect(RockdevCliffToeApronConfigurationSchema.parse(trial.configuration)).toEqual(trial.configuration);
      expect(trial.configuration.algorithm).toBe(incumbent.algorithm);
      expect(trial.configuration.reasonThresholds).toEqual(incumbent.reasonThresholds);
      expect(Object.values(trial.configuration.weights).reduce((sum, value) => sum + value, 0)).toBe(100);
    }
    // Every candidate-affecting editor field is part of the genome and explored.
    const paths = Object.entries(incumbent).flatMap(([key, value]) => key === "algorithm" || key === "reasonThresholds" ? [] :
      typeof value === "object" ? Object.keys(value).map(child => `${key}.${child}`) : [key]);
    expect(CLIFF_TOE_APRON_V1_PARAMETERS.map(parameter => parameter.path).sort()).toEqual(paths.sort());
    for (const parameter of CLIFF_TOE_APRON_V1_PARAMETERS) expect(receipt.trials.some(trial =>
      parameterValue(trial.configuration, parameter) !== parameterValue(incumbent, parameter)), parameter.path).toBe(true);
    expect(await runTuningSearch({ ...context, training: [...training].reverse(), evaluate })).toEqual(receipt);
    expect(validateTuningSearchReceipt(canonicalJson(receipt), context)).toEqual(receipt);
    expect(evaluate).toHaveBeenCalledTimes(128); // Receipt verification never reruns native work.
    expect(() => validateTuningSearchReceipt(JSON.stringify(receipt, null, 2), context)).toThrow("not_canonical");
    for (const mutate of [
      (copy: typeof receipt) => { copy.imageDigest = `sha256:${"c".repeat(64)}`; },
      (copy: typeof receipt) => { copy.selectedIndex = 1; copy.outcome = "CHALLENGER"; },
      (copy: typeof receipt) => {
        copy.trials[10]!.configuration.acceptanceScore = copy.trials[10]!.configuration.acceptanceScore === 1 ? 0 : 1;
        copy.trials[10]!.configurationSha256 = tuningDigest(copy.trials[10]!.configuration);
      },
    ]) {
      const copy = structuredClone(receipt); mutate(copy);
      const { receiptSha256: _digest, ...body } = copy; copy.receiptSha256 = tuningDigest(body);
      expect(() => validateTuningSearchReceipt(canonicalJson(copy), context)).toThrow(/mismatch/u);
    }
  });

  it("selects improved locale accuracy and retains a failed trial with its completed history", async () => {
    const receipt = await runTuningSearch({ ...context, evaluate: async configuration => ({
      predictions: configuration.acceptanceScore > incumbent.acceptanceScore ? predictions : [predictions[0]!,
        { id: "false-positive", point: training[2]!.point }], fullWindowCandidateCount: 2,
    }) });
    expect(receipt.outcome).toBe("CHALLENGER");
    expect(receipt.trials[receipt.selectedIndex]!.evaluation.overall.balancedAccuracy).toBe(1);
    expect(receipt.trials[0]!.evaluation.overall.balancedAccuracy).toBe(0.5);
    expect(validateTuningSearchReceipt(canonicalJson(receipt), context)).toEqual(receipt);
    let failure: unknown;
    try {
      await runTuningSearch({ ...context, evaluate: async (_configuration, index) => {
        if (index === 3) throw new Error("native generator failed");
        return { predictions, fullWindowCandidateCount: 2 };
      } });
    } catch (error) { failure = error; }
    expect(failure).toBeInstanceOf(TuningSearchFailure);
    expect((failure as TuningSearchFailure).completedTrials).toHaveLength(3);
    expect((failure as TuningSearchFailure).cause).toMatchObject({ message: "native generator failed" });
  });
});
