import { createHash } from "node:crypto";
import { access, mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RockdevTerrainPatchSchema,
  TerrainDetectorBootstrapJobV3Schema,
} from "@topomare/rockdev-contracts";
import {
  TerrainDetectorWorker,
  buildDetectorRunV3,
  detectorFeatureBatches,
} from "./worker.js";

const temporaryRoots: string[] = [];
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, { recursive: true })));
});

describe("owned terrain-detector queue", () => {
  it("does not invent work when the immutable job inbox is empty", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-detector-worker-"));
    temporaryRoots.push(root);
    await Promise.all(["jobs", "inputs", "runs", "receipts"].map((directory) =>
      mkdir(join(root, directory), { mode: 0o700 })));
    const worker = new TerrainDetectorWorker({
      dataRoot: root,
      tsxExecutable: "/unused/tsx",
      buildScript: "/unused/build-terrain-detector-run.ts",
      pythonExecutable: "/unused/python",
      generatorScript: "/unused/generate-terrain-candidates.py",
      cliffGeneratorScript: "/unused/generate-cliff-toe-candidates.py",
      manualExtractorScript: "/unused/extract-manual-boulder-features.py",
      extractorImageDigest: `sha256:${"1".repeat(64)}`,
      apiOrigin: "http://api:3300",
      importToken: "x".repeat(32),
      pollMilliseconds: 60_000,
      detectorGenerationEnabled: false,
    });
    await expect(worker.runOnce()).resolves.toBe(false);
    const requestedUrls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
    expect(requestedUrls).toContain("http://api:3300/internal/v1/rockdev/detector-jobs/next");
    expect(requestedUrls).not.toContain(
      "http://api:3300/internal/v1/rockdev/detector-generation-jobs/next",
    );
    expect(requestedUrls).not.toContain(
      "http://api:3300/internal/v1/rockdev/manual-boulder-feature-work/next",
    );
  });

  it("polls generation work only when its migration-phase flag is enabled", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-detector-worker-"));
    temporaryRoots.push(root);
    await Promise.all(["jobs", "inputs", "runs", "receipts"].map((directory) =>
      mkdir(join(root, directory), { mode: 0o700 })));
    const worker = new TerrainDetectorWorker({
      dataRoot: root,
      tsxExecutable: "/unused/tsx",
      buildScript: "/unused/build-terrain-detector-run.ts",
      pythonExecutable: "/unused/python",
      generatorScript: "/unused/generate-terrain-candidates.py",
      cliffGeneratorScript: "/unused/generate-cliff-toe-candidates.py",
      manualExtractorScript: "/unused/extract-manual-boulder-features.py",
      extractorImageDigest: `sha256:${"1".repeat(64)}`,
      apiOrigin: "http://api:3300",
      importToken: "x".repeat(32),
      pollMilliseconds: 60_000,
      detectorGenerationEnabled: true,
    });

    await expect(worker.runOnce()).resolves.toBe(false);
    const requestedUrls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
    expect(requestedUrls).toEqual([
      "http://api:3300/internal/v1/rockdev/detector-generation-jobs/next",
      "http://api:3300/internal/v1/rockdev/manual-boulder-feature-work/next",
      "http://api:3300/internal/v1/rockdev/detector-jobs/next",
    ]);
  });

  it("refuses a generated-candidate job whose COG is not bound by the source manifest", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-detector-worker-"));
    temporaryRoots.push(root);
    await Promise.all(["jobs", "inputs", "runs", "receipts"].map((directory) =>
      mkdir(join(root, directory), { mode: 0o700 })));
    const aoi = Buffer.from("{}\n");
    await Promise.all([
      writeFile(join(root, "inputs", "analysis.cog.tif"), "not-the-reviewed-cog"),
      writeFile(join(root, "inputs", "land.geojson"), aoi),
      writeFile(join(root, "inputs", "source.json"), JSON.stringify({
        sourceReleaseId: "81b5b6d3-a4c1-4814-8c68-9457708ae616",
        regionId: "arrabida",
        provider: "DGT",
        dataset: "reviewed-arrabida-lidar",
        mapCatalogVersion: "arrabida-2025-v1",
        observedAt: "2026-08-29T20:00:00.000Z",
        inputs: [{
          kind: "AOI", fileName: "land.geojson",
          sha256: createHash("sha256").update(aoi).digest("hex"), byteSize: aoi.byteLength,
        }],
        privateArtifacts: [{
          fileName: "analysis.cog.tif", sha256: "0".repeat(64), byteSize: 20,
        }],
      })),
      writeFile(join(root, "jobs", "first.job.json"), JSON.stringify({
        schemaVersion: 2,
        contract: "topomare.rockdev.terrain-detector-job.v2",
        sourceFile: "source.json",
        modelFile: "model.json",
        labelsFile: "labels.json",
        analysisCogFile: "analysis.cog.tif",
        aoiFile: "land.geojson",
        generatedAt: "2026-08-29T20:00:00.000Z",
        mode: "SHADOW",
        thresholds: { heuristic: 0.4, model: 0.5, ensemble: 0.5 },
      })),
    ]);
    const worker = new TerrainDetectorWorker({
      dataRoot: root,
      tsxExecutable: "/unused/tsx",
      buildScript: "/unused/build-terrain-detector-run.ts",
      pythonExecutable: "/unused/python",
      generatorScript: "/unused/generate-terrain-candidates.py",
      cliffGeneratorScript: "/unused/generate-cliff-toe-candidates.py",
      manualExtractorScript: "/unused/extract-manual-boulder-features.py",
      extractorImageDigest: `sha256:${"1".repeat(64)}`,
      apiOrigin: "http://api:3300",
      importToken: "x".repeat(32),
      pollMilliseconds: 60_000,
      detectorGenerationEnabled: false,
    });
    await expect(worker.runOnce()).rejects.toThrow(/LiDAR analysis COG differs/u);
  });
});

describe("terrain-detector v3 bootstrap", () => {
  const channels = {
    slope: Array(256).fill(0.8) as number[],
    roughness: Array(256).fill(0.8) as number[],
    localRelief: Array(256).fill(0.8) as number[],
    curvature: Array(256).fill(0.8) as number[],
  };
  const job = TerrainDetectorBootstrapJobV3Schema.parse({
    schemaVersion: 3,
    contract: "topomare.rockdev.terrain-detector-job.v3",
    jobId: "73f88b01-b92c-5123-bc58-66e4a370688c",
    sourceReleaseId: "81b5b6d3-a4c1-4814-8c68-9457708ae616",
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
  });
  const source = {
    sourceReleaseId: job.sourceReleaseId,
    regionId: "arrabida",
    provider: "DGT",
    dataset: "reviewed-arrabida-lidar",
    mapCatalogVersion: "arrabida-2025-v1",
    observedAt: job.generatedAt,
    inputs: [],
    privateArtifacts: [],
  };

  it("keeps stable IDs and context-only kinds without inventing model evidence", () => {
    const patches = (["BOULDER_CLUSTER", "CLIFF_OUTCROP", "TALUS"] as const).map(
      (candidateKind, index) => RockdevTerrainPatchSchema.parse({
        location: { type: "Point", coordinates: [-8.99 + index * 0.001, 38.5] },
        footprint: {
          type: "Polygon",
          coordinates: [[
            [-8.991 + index * 0.001, 38.499],
            [-8.989 + index * 0.001, 38.499],
            [-8.989 + index * 0.001, 38.501],
            [-8.991 + index * 0.001, 38.499],
          ]],
        },
        candidateKind,
        channels,
      }),
    );
    const input = {
      job,
      jobSha256: "1".repeat(64),
      source,
      sourceManifestSha256: "2".repeat(64),
      candidateSet: {
        schemaVersion: 1 as const,
        contract: "topomare.rockdev.terrain-candidates.v1" as const,
        mode: "SHADOW" as const,
        generatedAt: job.generatedAt,
        thresholds: job.thresholds,
        candidates: patches,
      },
    };
    const first = buildDetectorRunV3(input);
    const second = buildDetectorRunV3(input);
    expect(first.run).toEqual(second.run);
    expect(first.run.detectorKind).toBe("HEURISTIC_BOOTSTRAP");
    expect(first.run.validation).toEqual({
      predictedPositives: 0,
      truePositives: 0,
      precision: 0,
    });
    expect(first.run.candidates.map((candidate) => candidate.candidateKind)).toEqual([
      "BOULDER_CLUSTER", "CLIFF_OUTCROP", "TALUS",
    ]);
    expect(first.run.candidates.every((candidate) => candidate.modelScore === undefined)).toBe(true);
  });

  it("emits normalized features in deterministic batches of at most 250", () => {
    const patches = Array.from({ length: 251 }, (_, index) =>
      RockdevTerrainPatchSchema.parse({
        location: { type: "Point", coordinates: [-9 + index * 0.00001, 38.5] },
        footprint: {
          type: "Polygon",
          coordinates: [[[-9, 38.5], [-8.999, 38.5], [-8.999, 38.501], [-9, 38.5]]],
        },
        candidateKind: "BOULDER_CLUSTER",
        channels,
      }));
    const built = buildDetectorRunV3({
      job,
      jobSha256: "3".repeat(64),
      source,
      sourceManifestSha256: "4".repeat(64),
      candidateSet: {
        schemaVersion: 1,
        contract: "topomare.rockdev.terrain-candidates.v1",
        mode: "SHADOW",
        generatedAt: job.generatedAt,
        thresholds: job.thresholds,
        candidates: patches,
      },
    });
    const batches = detectorFeatureBatches(built.run, built.features);
    expect(batches.map((batch) => batch.items.length)).toEqual([250, 1]);
    expect(detectorFeatureBatches(built.run, built.features)).toEqual(batches);
  });

  it("registers an exact source, waits for approval, and retries without scanning early", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-detector-worker-"));
    temporaryRoots.push(root);
    await Promise.all(["jobs", "inputs", "runs", "receipts"].map((directory) =>
      mkdir(join(root, directory), { mode: 0o700 })));
    const analysis = Buffer.from("bounded-analysis-cog-fixture\n");
    const aoi = Buffer.from("{\"type\":\"Polygon\",\"coordinates\":[]}\n");
    const sourceDocument = {
      sourceReleaseId: job.sourceReleaseId,
      regionId: "arrabida",
      provider: "DGT",
      dataset: "reviewed-arrabida-lidar",
      mapCatalogVersion: "arrabida-2025-v1",
      observedAt: job.generatedAt,
      inputs: [{
        kind: "AOI",
        fileName: job.aoiFile,
        sha256: createHash("sha256").update(aoi).digest("hex"),
        byteSize: aoi.byteLength,
      }],
      privateArtifacts: [{
        fileName: job.analysisCogFile,
        sha256: createHash("sha256").update(analysis).digest("hex"),
        byteSize: analysis.byteLength,
      }],
    };
    const generator = join(root, "fixture-generator.mjs");
    await Promise.all([
      writeFile(join(root, "inputs", job.sourceFile), JSON.stringify(sourceDocument)),
      writeFile(join(root, "inputs", job.analysisCogFile), analysis),
      writeFile(join(root, "inputs", job.aoiFile), aoi),
      writeFile(join(root, "jobs", "bootstrap.job.json"), JSON.stringify(job)),
      writeFile(generator, String.raw`
import { writeFileSync } from "node:fs";
const values = process.argv.slice(2);
const value = (name) => values[values.indexOf(name) + 1];
const channels = {
  slope: Array(256).fill(0.8),
  roughness: Array(256).fill(0.8),
  localRelief: Array(256).fill(0.8),
  curvature: Array(256).fill(0.2),
};
writeFileSync(value("--output"), JSON.stringify({
  schemaVersion: 1,
  contract: "topomare.rockdev.terrain-candidates.v1",
  mode: value("--mode"),
  generatedAt: value("--generated-at"),
  thresholds: {
    heuristic: Number(value("--heuristic-threshold")),
    model: Number(value("--model-threshold")),
    ensemble: Number(value("--ensemble-threshold")),
  },
  candidates: [{
    location: { type: "Point", coordinates: [-8.98, 38.5] },
    footprint: { type: "Polygon", coordinates: [[
      [-8.981, 38.499], [-8.979, 38.499], [-8.979, 38.501],
      [-8.981, 38.501], [-8.981, 38.499]
    ]] },
    candidateKind: "BOULDER_CLUSTER",
    channels,
  }],
}));
`),
    ]);
    let approved = false;
    const requestedUrls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.endsWith("/internal/v1/rockdev/detector-jobs/next") ||
          url.endsWith("/internal/v1/rockdev/detector-generation-jobs/next") ||
          url.endsWith("/internal/v1/rockdev/manual-boulder-feature-work/next")) {
        return new Response(null, { status: 204 });
      }
      if (url.endsWith("/internal/v1/rockdev/detector-sources")) {
        return Response.json({
          sourceReleaseId: job.sourceReleaseId,
          replayed: approved,
          approved,
          registeredAt: "2026-09-01T00:00:00.000Z",
        }, { status: approved ? 200 : 201 });
      }
      return new Response(null, { status: 202 });
    }));
    const worker = new TerrainDetectorWorker({
      dataRoot: root,
      tsxExecutable: "/unused/tsx",
      buildScript: "/unused/build-terrain-detector-run.ts",
      pythonExecutable: process.execPath,
      generatorScript: generator,
      cliffGeneratorScript: "/unused/generate-cliff-toe-candidates.py",
      manualExtractorScript: "/unused/extract-manual-boulder-features.py",
      extractorImageDigest: `sha256:${"1".repeat(64)}`,
      apiOrigin: "http://api:3300",
      importToken: "x".repeat(32),
      pollMilliseconds: 60_000,
      detectorGenerationEnabled: false,
    });
    await expect(worker.runOnce()).resolves.toBe(false);
    await expect(access(join(root, "runs"))).resolves.toBeUndefined();
    expect(await readdir(join(root, "runs"))).toEqual([]);
    expect(await readdir(join(root, "receipts"))).toEqual([]);

    approved = true;
    await expect(worker.runOnce()).resolves.toBe(true);
    expect((await readdir(join(root, "runs"))).some((name) =>
      name.endsWith(".candidates.json"))).toBe(true);
    expect(await readdir(join(root, "receipts"))).toHaveLength(1);
    expect(requestedUrls.filter((url) =>
      url.endsWith("/internal/v1/rockdev/detector-sources"))).toHaveLength(2);
  });
});
