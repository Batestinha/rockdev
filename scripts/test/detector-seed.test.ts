import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ROCKDEV_ARRABIDA_DETECTOR_SOURCE } from "@topomare/rockdev-contracts";

const seeder = resolve("ops/detector-seed/seed-artifacts.mjs");

function sha256(value: Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function runSeeder(manifest: string, source: string, output: string) {
  return spawnSync(process.execPath, [
    seeder,
    "--manifest", manifest,
    "--source", source,
    "--output", output,
  ], {
    encoding: "utf8",
    timeout: 10_000,
    env: { PATH: process.env.PATH, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
  });
}

async function makeOutput(root: string, name: string): Promise<string> {
  const output = join(root, name);
  await mkdir(join(output, "inputs"), { recursive: true, mode: 0o700 });
  await mkdir(join(output, "jobs"), { mode: 0o700 });
  await mkdir(join(output, "receipts"), { mode: 0o700 });
  return output;
}

describe("immutable detector artifact seeder", () => {
  it("binds the reviewed access-way artifact into the source-v2 seed path", async () => {
    expect(ROCKDEV_ARRABIDA_DETECTOR_SOURCE.accessWays).toEqual({
      fileName: "arrabida-access-ways-v1.geojson",
      byteSize: 3_306_382,
      sha256: "3a3423b7c40580bdf7c85100410bad00882628ef226b48bd86a6d9b894d01eae",
    });
    const preparer = await readFile(resolve("scripts/prepare-detector-source-seed.ts"), "utf8");
    expect(preparer).toContain('values[6] !== "--access-ways"');
    expect(preparer).toContain(
      "targetFile: `inputs/${ARRABIDA_DETECTOR_SOURCE.accessWays.fileName}`",
    );
  });

  it("makes protected seed inputs readable by the non-root runtime user", async () => {
    const containerfile = await readFile(
      resolve("ops/detector-seed/Containerfile.source"),
      "utf8",
    );
    expect(containerfile).toContain(
      "COPY --chown=10001:10001 --from=detector_source_seed / /seed/",
    );
    expect(containerfile).toContain("USER 10001:10001");
  });

  it("publishes bounded artifacts idempotently and refuses a conflicting destination", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-detector-seed-"));
    try {
      const source = join(root, "source");
      await mkdir(source, { mode: 0o700 });
      const sourceBytes = Buffer.from("reviewed detector source\n");
      const jobBytes = Buffer.from('{"schemaVersion":3}\n');
      await writeFile(join(source, "source.json"), sourceBytes, { mode: 0o600 });
      await writeFile(join(source, "bootstrap.job.json"), jobBytes, { mode: 0o600 });
      const manifestDocument = {
        schemaVersion: 1,
        contract: "topomare.rockdev.detector-artifact-seed.v1",
        kind: "SOURCE",
        artifacts: [{
          sourceFile: "source.json",
          targetFile: "inputs/source.json",
          sha256: sha256(sourceBytes),
          byteSize: sourceBytes.byteLength,
        }, {
          sourceFile: "bootstrap.job.json",
          targetFile: "jobs/bootstrap.job.json",
          sha256: sha256(jobBytes),
          byteSize: jobBytes.byteLength,
        }],
      } as const;
      const manifest = join(source, "seed-manifest.json");
      await writeFile(manifest, `${JSON.stringify(manifestDocument)}\n`, { mode: 0o600 });

      const output = await makeOutput(root, "output");
      const first = runSeeder(manifest, source, output);
      expect(first.status, first.stderr).toBe(0);
      expect(JSON.parse(first.stdout)).toMatchObject({
        kind: "SOURCE",
        results: [{ result: "COPIED" }, { result: "COPIED" }],
        receiptResult: "WRITTEN",
      });
      expect(await readFile(join(output, "inputs/source.json"))).toEqual(sourceBytes);
      expect(await readFile(join(output, "jobs/bootstrap.job.json"))).toEqual(jobBytes);
      expect((await readdir(join(output, "receipts"))).filter((name) =>
        name.startsWith("source-seed-") && name.endsWith(".json"))).toHaveLength(1);

      const replay = runSeeder(manifest, source, output);
      expect(replay.status, replay.stderr).toBe(0);
      expect(JSON.parse(replay.stdout)).toMatchObject({
        results: [{ result: "RETAINED" }, { result: "RETAINED" }],
        receiptResult: "RETAINED",
      });

      const conflicting = await makeOutput(root, "conflicting-output");
      const conflictBytes = Buffer.from("different retained bytes\n");
      await writeFile(join(conflicting, "inputs/source.json"), conflictBytes, { mode: 0o600 });
      const rejected = runSeeder(manifest, source, conflicting);
      expect(rejected.status).not.toBe(0);
      expect(rejected.stderr).toMatch(/conflicts with immutable detector content/u);
      expect(await readFile(join(conflicting, "inputs/source.json"))).toEqual(conflictBytes);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
