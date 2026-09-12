import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";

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
  await mkdir(join(output, "receipts"), { mode: 0o700 });
  return output;
}

describe("immutable detector artifact seeder", () => {
  it("makes protected seed inputs readable by the non-root runtime user", async () => {
    const containerfile = await readFile(
      resolve("ops/detector-seed/Containerfile.source"),
      "utf8",
    );
    expect(containerfile).toContain(
      "COPY --chown=62004:62004 --from=detector_source_seed / /seed/",
    );
    expect(containerfile).toContain("USER 62004:62004");
  });

  it("publishes bounded artifacts idempotently and refuses a conflicting destination", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-detector-seed-"));
    try {
      const source = join(root, "source");
      await mkdir(source, { mode: 0o700 });
      const sourceBytes = Buffer.from("reviewed detector source\n");
      const registrationSha256="a".repeat(64);
      const registrationFile=`registration-${registrationSha256}.json`;
      const registrationBytes=Buffer.from("reviewed current registration");
      await writeFile(join(source, "source.json"), sourceBytes, { mode: 0o600 });
      await writeFile(join(source,registrationFile),registrationBytes,{mode:0o600});
      for (const name of ["terrain.tif","land.json","access.json"]) await writeFile(join(source,name),sourceBytes,{mode:0o600});
      const manifestDocument = {
        schemaVersion: 2,
        contract: "topomare.rockdev.detector-artifact-seed.v2",
        kind: "SOURCE", registrationSha256,
        artifacts: [{
          sourceFile: "source.json",
          targetFile: "inputs/source.json",
          sha256: sha256(sourceBytes),
          byteSize: sourceBytes.byteLength,
        }, {
          sourceFile:registrationFile,targetFile:`inputs/${registrationFile}`,sha256:sha256(registrationBytes),byteSize:registrationBytes.byteLength,
        }, ...["terrain.tif","land.json","access.json"].map(name=>({sourceFile:name,targetFile:`inputs/${name}`,sha256:sha256(sourceBytes),byteSize:sourceBytes.byteLength}))],
      } as const;
      const manifest = join(source, "seed-manifest.json");
      await writeFile(manifest, `${JSON.stringify(manifestDocument)}\n`, { mode: 0o600 });

      const output = await makeOutput(root, "output");
      const first = runSeeder(manifest, source, output);
      expect(first.status, first.stderr).toBe(0);
      expect(JSON.parse(first.stdout)).toMatchObject({
        kind: "SOURCE",
        results: Array.from({length:5},()=>({result:"COPIED"})),
        receiptResult: "WRITTEN",
      });
      expect(await readFile(join(output, "inputs/source.json"))).toEqual(sourceBytes);
      expect(await readFile(join(output,`inputs/${registrationFile}`))).toEqual(registrationBytes);
      expect((await readdir(join(output, "receipts"))).filter((name) =>
        name.startsWith("source-seed-v2-") && name.endsWith(".json"))).toHaveLength(1);

      const replay = runSeeder(manifest, source, output);
      expect(replay.status, replay.stderr).toBe(0);
      expect(JSON.parse(replay.stdout)).toMatchObject({
        results: Array.from({length:5},()=>({result:"RETAINED"})),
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
