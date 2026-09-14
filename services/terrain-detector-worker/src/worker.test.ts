import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TerrainDetectorWorker } from "./worker.js";

const temporaryRoots: string[] = [];
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, { recursive: true })));
});

describe("owned terrain-detector queue", () => {
  it("idles without reading retained job files or contacting the API while disabled", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-detector-worker-"));
    temporaryRoots.push(root);
    await Promise.all(["jobs", "inputs", "runs", "receipts"].map((directory) =>
      mkdir(join(root, directory), { mode: 0o700 })));
    await writeFile(join(root, "jobs", "retired.job.json"), "retired inbox bytes must never be read");
    const worker = new TerrainDetectorWorker({
      dataRoot: root,
      pythonExecutable: "/unused/python",
      cliffGeneratorScript: "/unused/generate-cliff-toe-candidates.py",
      manualExtractorScript: "/unused/extract-manual-boulder-features.py",
      extractorImageDigest: `sha256:${"1".repeat(64)}`,
      apiOrigin: "http://api:3300",
      importToken: "x".repeat(32),
      pollMilliseconds: 60_000,
      detectorGenerationEnabled: false,
    });
    await expect(worker.runOnce()).resolves.toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("polls only current generation and manual evidence work when enabled", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-detector-worker-"));
    temporaryRoots.push(root);
    await Promise.all(["jobs", "inputs", "runs", "receipts"].map((directory) =>
      mkdir(join(root, directory), { mode: 0o700 })));
    await writeFile(join(root, "jobs", "retired.job.json"), "retired inbox bytes must never be read");
    const worker = new TerrainDetectorWorker({
      dataRoot: root,
      pythonExecutable: "/unused/python",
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
      "http://api:3300/internal/v1/rockdev/national-detector/claim",
      "http://api:3300/internal/v1/rockdev/manual-boulder-feature-work/next",
      "http://api:3300/internal/v1/rockdev/detector-generation-jobs/next",
      "http://api:3300/internal/v1/rockdev/national-training/manual-claim",
      "http://api:3300/internal/v1/rockdev/national-training/training-claim",
      "http://api:3300/internal/v1/rockdev/national-acquisition/claim",
      "http://api:3300/internal/v1/rockdev/national-ranking/claim",
    ]);
  });

});
