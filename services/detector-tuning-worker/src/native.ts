import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, open, realpath, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";
import { canonicalJson, RockdevTuningCoverageGeometrySchema, RockdevTuningSourceWorkSchema,
  type RockdevCliffToeApronConfiguration, type RockdevTuningSourceWork } from "@topomare/rockdev-contracts";
import { TuningPredictionSchema, tuningDigest } from "@topomare/rockdev-detector-tuning";
import type { DetectorTuningWorkerConfig } from "./config.js";

export class TuningNativeFailure extends Error {
  constructor(readonly evidence: { code: string; exitCode: number | null; signal: string | null; stdoutSha256: string; stderrSha256: string; stderrExcerpt: string }) {
    super(evidence.code);
  }
}
export class DetectorTuningNative {
  constructor(private readonly config: DetectorTuningWorkerConfig) {}
  async verifySources(input: RockdevTuningSourceWork, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const work = RockdevTuningSourceWorkSchema.parse(input), { sourceWorkSha256, ...body } = work;
    if (work.imageDigest !== this.config.imageDigest || tuningDigest(body) !== sourceWorkSha256) throw new Error("tuning_source_work_integrity");
    if (await realpath(join(this.config.sourceRoot, "inputs")) !== join(this.config.sourceRoot, "inputs")) throw new Error("tuning_source_directory_alias");
    for (const artifact of work.artifacts) {
      const handle = await open(join(this.config.sourceRoot, artifact.objectKey), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const before = await handle.stat({ bigint: true });
        if (!before.isFile() || before.size !== BigInt(artifact.byteSize)) throw new Error("tuning_source_size_mismatch");
        const buffer = Buffer.alloc(1_048_576), digest = createHash("sha256"); let bytes = 0;
        while (true) {
          signal?.throwIfAborted();
          const chunk = await handle.read(buffer, 0, buffer.length, null);
          if (chunk.bytesRead === 0) break;
          bytes += chunk.bytesRead;
          if (bytes > artifact.byteSize) throw new Error("tuning_source_changed_during_read");
          digest.update(buffer.subarray(0, chunk.bytesRead));
        }
        const after = await handle.stat({ bigint: true });
        if (bytes !== artifact.byteSize || after.size !== before.size || after.ino !== before.ino ||
            after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs || digest.digest("hex") !== artifact.sha256) throw new Error("tuning_source_digest_mismatch");
      } finally { await handle.close(); }
    }
  }
  async workspace<T>(operation: (directory: string) => Promise<T>): Promise<T> {
    const root = await realpath(this.config.temporaryRoot), directory = await mkdtemp(join(root, "job-"));
    try { return await operation(directory); }
    finally {
      if (dirname(resolve(directory)) !== root || !basename(directory).startsWith("job-") || await realpath(directory) !== directory) throw new Error("tuning_cleanup_path_invalid");
      await rm(directory, { recursive: true, force: true });
    }
  }
  async index(work: RockdevTuningSourceWork, directory: string, signal?: AbortSignal) {
    const output = join(directory, "coverage.json");
    await this.execute(["index", "--analysis", this.artifact(work, "LIDAR_COG"), "--aoi", this.artifact(work, "LAND_AOI"), "--output", output], directory, signal);
    return RockdevTuningCoverageGeometrySchema.parse(await this.readJson(output, 8 * 1_048_576));
  }
  async evaluate(work: RockdevTuningSourceWork, configuration: RockdevCliffToeApronConfiguration, windows: unknown[], directory: string, index: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const prefix = join(directory, `trial-${index}`), configurationPath = `${prefix}.configuration.json`, windowPath = join(directory, "windows.json");
    if (index === 0) await writeFile(windowPath, canonicalJson(windows), { flag: "wx", mode: 0o600 });
    await writeFile(configurationPath, canonicalJson(configuration), { flag: "wx", mode: 0o600 });
    const output = `${prefix}.json`;
    await this.execute(["evaluate", "--analysis", this.artifact(work, "LIDAR_COG"), "--access", this.artifact(work, "ACCESS_WAYS"),
      "--configuration", configurationPath, "--windows", windowPath, "--output", output], directory, signal);
    try {
      return z.object({ predictions: z.array(TuningPredictionSchema).max(10_000), fullWindowCandidateCount: z.number().int().min(0).max(10_000) }).strict()
        .parse(await this.readJson(output, 8 * 1_048_576));
    } finally { await rm(output, { force: true }); }
  }
  private artifact(work: RockdevTuningSourceWork, kind: string): string {
    const artifact = work.artifacts.find(item => item.kind === kind);
    if (!artifact) throw new Error("tuning_source_artifact_missing");
    return join(this.config.sourceRoot, artifact.objectKey);
  }
  private async readJson(path: string, maximumBytes: number): Promise<unknown> {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const metadata = await file.stat();
      if (!metadata.isFile() || metadata.size < 2 || metadata.size > maximumBytes) throw new Error("tuning_native_output_size");
      const bytes = Buffer.alloc(metadata.size + 1); let size = 0;
      while (size < bytes.length) {
        const chunk = await file.read(bytes, size, bytes.length - size, null);
        if (chunk.bytesRead === 0) break; size += chunk.bytesRead;
      }
      if (size !== metadata.size) throw new Error("tuning_native_output_changed");
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size)));
    } finally { await file.close(); }
  }
  private async execute(args: string[], directory: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const environment: NodeJS.ProcessEnv = { PATH: process.env.PATH, LANG: "C.UTF-8", TMPDIR: directory,
      OMP_NUM_THREADS: "1", OPENBLAS_NUM_THREADS: "1", GDAL_CACHEMAX: "32", PROJ_NETWORK: "OFF", PYTHONNOUSERSITE: "1" };
    for (const key of ["GDAL_DATA", "PROJ_DATA", "PROJ_LIB"]) if (process.env[key]) environment[key] = process.env[key];
    await new Promise<void>((resolveRun, reject) => {
      const child = spawn(this.config.pythonExecutable, [this.config.terrainScript, ...args], {
        cwd: directory, env: environment, windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"],
      });
      const stdout = createHash("sha256"), stderr = createHash("sha256");
      let bytes = 0, stderrExcerpt = "", code = "tuning_native_failed";
      const abort = () => { code = "tuning_native_cancelled"; child.kill("SIGKILL"); };
      signal?.addEventListener("abort", abort, { once: true });
      const timeout = setTimeout(() => { code = "tuning_native_timeout"; child.kill("SIGKILL"); }, this.config.nativeTimeoutMilliseconds);
      for (const [stream, hash] of [[child.stdout, stdout], [child.stderr, stderr]] as const) stream.on("data", (chunk: Buffer) => {
        hash.update(chunk); bytes += chunk.length;
        if (stream === child.stderr) stderrExcerpt = (stderrExcerpt + chunk.toString("utf8")).slice(-2_000);
        if (bytes > 262_144) { code = "tuning_native_output_limit"; child.kill("SIGKILL"); }
      });
      child.once("error", error => { clearTimeout(timeout); signal?.removeEventListener("abort", abort); reject(error); });
      child.once("close", (exitCode, childSignal) => {
        clearTimeout(timeout);
        signal?.removeEventListener("abort", abort);
        if (exitCode === 0 && code === "tuning_native_failed") resolveRun();
        else reject(new TuningNativeFailure({ code, exitCode, signal: childSignal, stdoutSha256: stdout.digest("hex"), stderrSha256: stderr.digest("hex"), stderrExcerpt }));
      });
    });
  }
}
