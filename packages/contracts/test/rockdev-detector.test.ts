import { describe, expect, it } from "vitest";
import {
  RockdevCompactCnnModelSchema,
  RockdevDetectorRunImportV2Schema,
  RockdevDetectorTrainingReceiptSchema,
  RockdevTerrainChannelsSchema,
  TerrainDetectorBootstrapJobV3Schema,
  rockdevCompactCnnProbability,
  rockdevTerrainHeuristic,
} from "../src/index.js";

const sha = (digit: string) => digit.repeat(64);

describe("operational detector contracts", () => {
  it("keeps bootstrap jobs shadow-only and free of invented model evidence", () => {
    const bootstrap = {
      schemaVersion: 3,
      contract: "topomare.rockdev.terrain-detector-job.v3",
      jobId: "73f88b01-b92c-5123-bc58-66e4a370688c",
      sourceReleaseId: "d6337dbd-f0a2-5439-9320-1f4933ecee97",
      sourceFile: "arrabida-source-manifest.json",
      analysisCogFile: "arrabida-lidar-analysis-v2.cog.tif",
      aoiFile: "arrabida-land.geojson",
      generatedAt: "2026-09-01T00:00:00.000Z",
      scan: {
        analysisResolutionMetres: 2,
        heuristicThreshold: 0.35,
        minimumSeparationMetres: 12,
        maximumCandidates: 5_000,
      },
      thresholds: { heuristic: 0.35, model: 0.5, ensemble: 0.55 },
      detectorKind: "HEURISTIC_BOOTSTRAP",
      mode: "SHADOW",
    } as const;
    expect(TerrainDetectorBootstrapJobV3Schema.parse(bootstrap)).toEqual(bootstrap);
    expect(TerrainDetectorBootstrapJobV3Schema.safeParse({
      ...bootstrap,
      modelFile: "fake-model.json",
    }).success).toBe(false);
    expect(TerrainDetectorBootstrapJobV3Schema.safeParse({
      ...bootstrap,
      mode: "AUTO_CREATE",
    }).success).toBe(false);
  });

  it("accepts automatic CNN runs exactly at 100 predictions and 75% precision", () => {
    const base = {
      schemaVersion: 2,
      contract: "topomare.rockdev.detector-run.v2",
      runId: "3d0b438f-9bc4-49dc-8234-f66e8445bcde",
      jobId: "d79d8902-dd54-4f03-8dbc-710e5f88c697",
      detectorKind: "COMPACT_CNN",
      mode: "AUTO_CREATE",
      regionId: "arrabida",
      sourceReleaseId: "d6337dbd-f0a2-5439-9320-1f4933ecee97",
      sourceProvider: "DGT",
      sourceDataset: "reviewed-arrabida-lidar",
      sourceManifestSha256: sha("1"),
      mapCatalogVersion: "arrabida-2025-v1",
      generatedAt: "2026-09-01T00:00:00.000Z",
      thresholds: { heuristic: 0.35, model: 0.5, ensemble: 0.55 },
      validation: { predictedPositives: 100, truePositives: 75, precision: 0.75 },
      modelVersion: "arrabida-compact-cnn-test",
      modelSha256: sha("2"),
      snapshotSha256: sha("3"),
      trainingReceiptSha256: sha("4"),
      candidates: [{
        candidateId: "3270ca0f-cd48-4568-92db-e7eff0516825",
        stableKey: sha("5"),
        location: { type: "Point", coordinates: [-8.99, 38.5] },
        footprint: {
          type: "Polygon",
          coordinates: [[[-9, 38.5], [-8.99, 38.5], [-8.99, 38.51], [-9, 38.5]]],
        },
        candidateKind: "BOULDER_CLUSTER",
        heuristicScore: 0.35,
        modelScore: 0.5,
        ensembleScore: 0.55,
        reasonCodes: ["compact-cnn"],
      }],
      manifestSha256: sha("6"),
    } as const;
    expect(RockdevDetectorRunImportV2Schema.safeParse(base).success).toBe(true);
    expect(RockdevDetectorRunImportV2Schema.safeParse({
      ...base,
      validation: { predictedPositives: 99, truePositives: 75, precision: 75 / 99 },
    }).success).toBe(false);
    expect(RockdevDetectorRunImportV2Schema.safeParse({
      ...base,
      validation: { predictedPositives: 100, truePositives: 74, precision: 0.74 },
    }).success).toBe(false);
  });

  it("scores the fixed 16×16 four-channel and eight-filter format deterministically", () => {
    const channels = RockdevTerrainChannelsSchema.parse({
      slope: Array(256).fill(0.6),
      roughness: Array(256).fill(0.7),
      localRelief: Array(256).fill(0.8),
      curvature: Array(256).fill(-0.5),
    });
    const model = RockdevCompactCnnModelSchema.parse({
      schemaVersion: 1,
      contract: "topomare.rockdev.terrain-cnn.v1",
      modelVersion: "score-fixture",
      inputSize: 16,
      channelOrder: ["slope", "roughness", "localRelief", "curvature"],
      filters: Array.from({ length: 8 }, () => ({
        bias: 1,
        kernels: {
          slope: Array(9).fill(0),
          roughness: Array(9).fill(0),
          localRelief: Array(9).fill(0),
          curvature: Array(9).fill(0),
        },
      })),
      denseWeights: Array(8).fill(0.1),
      denseBias: -0.8,
    });
    expect(rockdevCompactCnnProbability(model, channels)).toBe(0.5);
    expect(rockdevTerrainHeuristic(channels).score).toBeCloseTo(0.675, 12);
    expect(RockdevTerrainChannelsSchema.safeParse({
      ...channels,
      slope: channels.slope.slice(1),
    }).success).toBe(false);
  });

  it("binds training receipts to their deterministic seed and coherent holdout evidence", () => {
    const snapshotSha256 = `01234567${"0".repeat(56)}`;
    const receipt = {
      schemaVersion: 1,
      contract: "topomare.rockdev.detector-training-receipt.v1",
      modelVersion: "arrabida-compact-cnn-test",
      sourceReleaseIds: ["d6337dbd-f0a2-5439-9320-1f4933ecee97"],
      snapshotId: "73f88b01-b92c-5123-bc58-66e4a370688c",
      snapshotSha256,
      split: {
        algorithm: "sha256-block-mod3-v1",
        blockSizeMetres: 2_000,
        trainingBlocks: ["0:0"],
        holdoutBlocks: ["-1:2"],
      },
      code: { treeSha256: sha("1"), trainerSha256: sha("2") },
      trainerImageDigest: `sha256:${sha("3")}`,
      hyperparameters: {
        filters: 8,
        kernelSize: 3,
        epochs: 200,
        batchSize: 32,
        learningRate: 0.001,
        l2: 0.0001,
        loss: "class-balanced-binary-cross-entropy",
        optimizer: "adam",
      },
      thresholds: { heuristic: 0.35, model: 0.5, ensemble: 0.55 },
      holdout: {
        truePositive: 1,
        falsePositive: 1,
        trueNegative: 2,
        falseNegative: 1,
        predictedPositives: 2,
        precision: 0.5,
      },
      seed: 0x0123_4567,
      modelSha256: sha("4"),
      trainedAt: "2026-09-01T00:00:00.000Z",
    } as const;
    expect(RockdevDetectorTrainingReceiptSchema.safeParse(receipt).success).toBe(true);
    expect(RockdevDetectorTrainingReceiptSchema.safeParse({
      ...receipt,
      seed: receipt.seed + 1,
    }).success).toBe(false);
    expect(RockdevDetectorTrainingReceiptSchema.safeParse({
      ...receipt,
      holdout: { ...receipt.holdout, predictedPositives: 3 },
    }).success).toBe(false);
    expect(RockdevDetectorTrainingReceiptSchema.safeParse({
      ...receipt,
      split: { ...receipt.split, holdoutBlocks: ["0:0"] },
    }).success).toBe(false);
  });
});
