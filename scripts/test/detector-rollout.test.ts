import { describe, expect, it } from "vitest";
import type { RockdevDetectorRolloutEvidence } from "@topomare/rockdev-contracts";
import {
  requiredDetectorSourceTargetFiles,
  validateDetectorRolloutStage,
} from "../validate-detector-rollout.js";

const run = {
  runId: "28c89aee-1867-41c7-b529-7832ef9fc9e3",
  jobId: "3afdf198-c176-4acb-a58e-9d5c86ecc896",
  jobSha256: "1".repeat(64),
  succeeded: true,
};
const evidence: RockdevDetectorRolloutEvidence = {
  sourceReleaseId: "81b5b6d3-a4c1-4814-8c68-9457708ae616",
  sourceRegistered: true,
  sourceArtifactsExact: true,
  sourceApproved: true,
  bootstrap: {
    ...run,
    candidateCount: 5,
    boulderCandidateCount: 2,
    featureCount: 5,
    featureComplete: true,
  },
  active: {
    modelVersion: "arrabida-cnn-test",
    trainingReceiptPresent: true,
    shadowEligible: true,
    shadow: run,
    automatic: { ...run, runId: "bf41eeec-c63b-49fa-89d0-b3c5f95c36c4" },
  },
};
const local = {
  exactSourceArtifacts: true,
  sourceSeedReceipt: true,
  bootstrapReceipt: true,
  modelSeedReceipt: true,
  shadowReceipt: true,
  automaticReceipt: true,
};

describe("detector rollout stage declarations", () => {
  it("keeps access ways outside the phase-37 reader source contract", () => {
    const phase37Files = requiredDetectorSourceTargetFiles(false);
    const generationFiles = requiredDetectorSourceTargetFiles(true);

    expect(phase37Files).toHaveLength(4);
    expect(phase37Files).not.toContain("inputs/arrabida-access-ways-v1.geojson");
    expect(generationFiles).toHaveLength(5);
    expect(generationFiles).toContain("inputs/arrabida-access-ways-v1.geojson");
  });

  it("requires progressively stronger evidence", () => {
    expect(validateDetectorRolloutStage("SEEDED", undefined, local)).toHaveLength(2);
    expect(validateDetectorRolloutStage("FIELD_REVIEW", evidence, local)).toContain(
      "complete_features",
    );
    expect(validateDetectorRolloutStage("ACTIVE", evidence, local)).toContain("active_model");
  });

  it("cannot declare field review with no boulder candidates", () => {
    expect(() => validateDetectorRolloutStage("FIELD_REVIEW", {
      ...evidence,
      bootstrap: { ...evidence.bootstrap!, boulderCandidateCount: 0 },
    }, local)).toThrow(/detector_field_review_gate_not_met/u);
  });

  it("cannot declare active without an eligible shadow and both immutable receipts", () => {
    expect(() => validateDetectorRolloutStage("ACTIVE", {
      ...evidence,
      active: { ...evidence.active!, shadowEligible: false },
    }, local)).toThrow(/detector_active_gate_not_met/u);
    expect(() => validateDetectorRolloutStage("ACTIVE", evidence, {
      ...local,
      modelSeedReceipt: false,
    })).toThrow(/detector_model_seed_receipt_missing/u);
  });
});
