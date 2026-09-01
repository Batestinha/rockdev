import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { TerrainDetectorWorker } from "./worker.js";

const temporaryRoots: string[] = [];
afterEach(async () => {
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
      apiOrigin: "http://api:3300",
      importToken: "x".repeat(32),
      pollMilliseconds: 60_000,
    });
    await expect(worker.runOnce()).resolves.toBe(false);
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
      apiOrigin: "http://api:3300",
      importToken: "x".repeat(32),
      pollMilliseconds: 60_000,
    });
    await expect(worker.runOnce()).rejects.toThrow(/LiDAR analysis COG differs/u);
  });
});
