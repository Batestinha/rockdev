import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { canonicalJson, RockdevTuningCoverageReceiptSchema, RockdevTuningSourceWorkSchema,
  CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION, RockdevTuningWorkSchema, type RockdevTuningTrainingItem } from "@topomare/rockdev-contracts";
import { tuningDigest, validateTuningSearchReceipt } from "@topomare/rockdev-detector-tuning";
import { parseTuningEnvironment, type DetectorTuningWorkerConfig } from "../src/config.js";
import { DetectorTuningNative, TuningNativeFailure } from "../src/native.js";
import { DetectorTuningWorker } from "../src/worker.js";

const imageDigest = `sha256:${"d".repeat(64)}`;
it("defaults off, pins the worker boundary and rejects unrelated credentials", () => {
  const environment = { ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST: imageDigest,
    ROCKDEV_DETECTOR_TUNING_TOKEN_FILE: "/run/secrets/detector_tuning_token" };
  expect(parseTuningEnvironment(environment).ROCKDEV_DETECTOR_TUNING_ENABLED).toBe("false");
  for (const key of ["PGHOST", "PGPASSWORD", "DATABASE_URL_FILE", "AWS_ACCESS_KEY_ID", "ROCKDEV_MEDIA_TOKEN_FILE", "ROCKDEV_DETECTOR_TUNING_TOKEN", "PROVIDER_TOKEN", "API_KEY"]) {
    expect(() => parseTuningEnvironment({ ...environment, [key]: "unrelated" })).toThrow("unrelated setting or credential");
  }
  for (const [key, value] of [["ROCKDEV_DETECTOR_TUNING_API_ORIGIN", "https://outside.example"],
    ["ROCKDEV_DETECTOR_TUNING_IMAGE_DIGEST", "worker:latest"], ["ROCKDEV_DETECTOR_TUNING_SOURCE_ROOT", "/protected-media"]]) {
    expect(() => parseTuningEnvironment({ ...environment, [key!]: value })).toThrow();
  }
});

it("verifies source bytes across indexing, binds retries to their receipt and cleans private work", async () => {
  const parent = await realpath(tmpdir()), root = await mkdtemp(join(parent, "rockdev-tuning-test-"));
  try {
    const sourceRoot = join(root, "source"), temporaryRoot = join(root, "work");
    await mkdir(join(sourceRoot, "inputs"), { recursive: true }); await mkdir(temporaryRoot);
    const kinds = ["SOURCE_MANIFEST", "LIDAR_COG", "LAND_AOI", "ACCESS_WAYS"] as const;
    const artifacts = await Promise.all(kinds.map(async kind => {
      const data = Buffer.from(kind), fileName = `${kind}.fixture`, objectKey = `inputs/${fileName}`;
      await writeFile(join(sourceRoot, objectKey), data);
      return { kind, fileName, objectKey, byteSize: data.length, sha256: createHash("sha256").update(data).digest("hex") };
    }));
    const body = { sourceRegistrationId: randomUUID(), sourceReleaseId: randomUUID(), imageDigest, artifacts };
    const work = RockdevTuningSourceWorkSchema.parse({ ...body, sourceWorkSha256: tuningDigest(body) });
    const config: DetectorTuningWorkerConfig = { enabled: true, imageDigest, sourceRoot, temporaryRoot,
      apiOrigin: "http://api:3300", token: "dedicated-tuning-fixture-token-000001", pollMilliseconds: 60_000,
      nativeTimeoutMilliseconds: 1_000, pythonExecutable: "/unused/python", terrainScript: "/unused/script" };
    const native = new DetectorTuningNative(config);
    const coverage = { type: "MultiPolygon" as const, coordinates: [[[[0, 0], [1, 0], [1, 1], [0, 0]] as [number, number][]]] };
    const index = vi.spyOn(native, "index").mockResolvedValue(coverage);
    let receipt: string | undefined, crossedAcknowledgement = false, empty = false;
    const transport = vi.fn<typeof fetch>(async (input, init) => {
      expect(init?.headers).toMatchObject({ authorization: `Bearer ${config.token}`, "cache-control": "no-store" });
      expect(init?.redirect).toBe("error");
      if (String(input).endsWith("/claims")) return new Response(null, { status: 204 });
      if (String(input).endsWith("/source-work")) return empty ? new Response(null, { status: 204 }) : Response.json(work);
      expect(String(input)).toBe("http://api:3300/internal/v1/rockdev/detector-tuning/source-coverage");
      expect(init?.method).toBe("POST");
      const document = JSON.parse(String(init?.body));
      expect(canonicalJson(document)).toBe(init?.body);
      const parsed = RockdevTuningCoverageReceiptSchema.parse(JSON.parse(document.canonicalReceipt));
      expect(canonicalJson(parsed)).toBe(document.canonicalReceipt);
      expect(parsed.sourceWorkSha256).toBe(work.sourceWorkSha256);
      const replayed = receipt !== undefined; if (replayed) expect(document.canonicalReceipt).toBe(receipt);
      receipt = document.canonicalReceipt;
      return Response.json({ sourceRegistrationId: work.sourceRegistrationId,
        receiptSha256: crossedAcknowledgement ? "e".repeat(64) : tuningDigest(parsed), replayed });
    });
    const worker = new DetectorTuningWorker(config, native, transport);
    expect(await new DetectorTuningWorker({ ...config, enabled: false }, native, transport).runOnce()).toBe(false);
    expect(transport).not.toHaveBeenCalled();
    empty = true; expect(await worker.runOnce()).toBe(false); expect(index).not.toHaveBeenCalled(); empty = false;
    expect(await worker.runOnce()).toBe(true); expect(await worker.runOnce()).toBe(true);
    expect(await readdir(temporaryRoot)).toEqual([]);
    crossedAcknowledgement = true;
    await expect(worker.runOnce()).rejects.toThrow("tuning_coverage_acknowledgement_mismatch");
    expect(await readdir(temporaryRoot)).toEqual([]);
    await expect(native.verifySources({ ...work, imageDigest: `sha256:${"e".repeat(64)}` })).rejects.toThrow("tuning_source_work_integrity");
    await expect(native.verifySources({ ...work, sourceWorkSha256: "e".repeat(64) })).rejects.toThrow("tuning_source_work_integrity");
    await expect(native.verifySources({ ...work, artifacts: work.artifacts.map((artifact, i) => i ? artifact : { ...artifact, objectKey: "inputs/../secret" }) })).rejects.toThrow();
    transport.mockClear();
    index.mockImplementationOnce(async () => {
      await writeFile(join(sourceRoot, artifacts[1]!.objectKey), Buffer.alloc(artifacts[1]!.byteSize)); return coverage;
    });
    await expect(worker.runOnce()).rejects.toThrow("tuning_source_digest_mismatch");
    expect(transport).toHaveBeenCalledTimes(2); expect(await readdir(temporaryRoot)).toEqual([]);
    const script = join(root, "fixture-process.cjs");
    await writeFile(script, "setInterval(() => {}, 1000);\n");
    const cancellable = new DetectorTuningNative({ ...config, pythonExecutable: process.execPath, terrainScript: script });
    await expect(cancellable.workspace(directory => cancellable.index(work, directory, AbortSignal.timeout(50))))
      .rejects.toMatchObject({ evidence: { code: "tuning_native_cancelled", signal: "SIGKILL" } });
    expect(await readdir(temporaryRoot)).toEqual([]);
  } finally {
    expect(dirname(root)).toBe(parent); expect(await realpath(root)).toBe(root);
    await rm(root, { recursive: true, force: true });
  }
});

it("runs claims through search with lease renewal, bounded pages, retained failures and exact receipt retries", async () => {
  vi.useFakeTimers();
  try {
    for (const scenario of ["SUCCESS", "NATIVE_FAILURE", "TRAINING_TAMPER", "LEASE_LOST", "STOPPED"]) {
      const config: DetectorTuningWorkerConfig = { enabled: true, imageDigest, sourceRoot: "/unused/source", temporaryRoot: "/unused/work",
        apiOrigin: "http://api:3300", token: "dedicated-tuning-fixture-token-000001", pollMilliseconds: 60_000,
        nativeTimeoutMilliseconds: 900_000, pythonExecutable: "/unused/python", terrainScript: "/unused/script" };
      const sourceBody = { sourceRegistrationId: randomUUID(), sourceReleaseId: randomUUID(), imageDigest,
        artifacts: ["SOURCE_MANIFEST", "LIDAR_COG", "LAND_AOI", "ACCESS_WAYS"].map(kind => ({ kind,
          fileName: `${kind}.fixture`, objectKey: `inputs/${kind}.fixture`, byteSize: 10, sha256: "a".repeat(64) })) };
      const source = RockdevTuningSourceWorkSchema.parse({ ...sourceBody, sourceWorkSha256: tuningDigest(sourceBody) });
      const items: RockdevTuningTrainingItem[] = Array.from({ length: 40 }, (_, ordinal) => ({ ordinal,
        truth: { id: `truth:${ordinal}`, label: ordinal < 20 ? "POSITIVE" : "NEGATIVE", point: [ordinal * 60, 0], localeId: "sector", block: "0:0" },
        window: { type: "MultiPolygon", coordinates: [[[[0, 0], [600, 0], [600, 600], [0, 0]]]] } }));
      const body = { jobId: randomUUID(), snapshotSha256: tuningDigest(scenario), imageDigest, source,
        incumbent: CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION, priorConfigurations: [], trainingItemCount: items.length, trainingSha256: tuningDigest(items) };
      let lease = { eventId: randomUUID(), revision: 1, expiresAt: new Date(Date.now() + 300_000).toISOString() };
      let claimId = "", claimCalls = 0, receiptCalls = 0, canonicalReceipt = "", firstBeat: unknown;
      const beats: unknown[] = [];
      const transport = vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input)), request = init?.body ? JSON.parse(String(init.body)) : undefined;
        if (url.pathname.endsWith("/claims")) {
          claimCalls++;
          if (claimId) expect(request.claimId).toBe(claimId); else claimId = request.claimId;
          if (scenario === "SUCCESS" && claimCalls === 1) throw new TypeError("Lost claim response");
          return Response.json(RockdevTuningWorkSchema.parse({ ...body, workSha256: tuningDigest(body), claimId, lease }));
        }
        if (url.pathname.endsWith("/training")) {
          const offset = url.searchParams.has("cursor") ? 20 : 0, page = structuredClone(items.slice(offset, offset + 20));
          if (scenario === "TRAINING_TAMPER") page[0]!.truth.point[0] += 1;
          return Response.json({ jobId: body.jobId, claimId, snapshotSha256: body.snapshotSha256, items: page,
            nextCursor: offset === 0 ? "opaque-training-cursor" : null });
        }
        if (url.pathname.endsWith("/heartbeat")) {
          beats.push(request);
          if (scenario === "LEASE_LOST") return new Response(null, { status: 409 });
          if (scenario === "SUCCESS" && beats.length === 1) { firstBeat = request; throw new TypeError("Lost heartbeat response"); }
          if (firstBeat && beats.length === 2) expect(request).toEqual(firstBeat);
          lease = { eventId: request.eventId, revision: request.expectedRevision + 1, expiresAt: new Date(Date.now() + 300_000).toISOString() };
          return Response.json({ jobId: body.jobId, claimId, lease, replayed: beats.length === 2 });
        }
        expect(url.pathname).toBe(`/internal/v1/rockdev/detector-tuning/jobs/${body.jobId}/receipts`);
        receiptCalls++;
        if (canonicalReceipt) expect(request.canonicalReceipt).toBe(canonicalReceipt);
        canonicalReceipt = request.canonicalReceipt;
        if (scenario === "SUCCESS" && receiptCalls === 1) return new Response(null, { status: 503 });
        return Response.json({ jobId: body.jobId, receiptSha256: JSON.parse(canonicalReceipt).receiptSha256,
          accepted: scenario !== "LEASE_LOST", replayed: receiptCalls > 1, state: scenario === "SUCCESS" ? "NO_CHANGE" : scenario === "LEASE_LOST" ? "RUNNING" : "FAILED" });
      });
      const native = new DetectorTuningNative(config);
      vi.spyOn(native, "verifySources").mockResolvedValue();
      vi.spyOn(native, "workspace").mockImplementation(async operation => operation("/unused/work/job"));
      let release: (() => void) | undefined, started: () => void = () => undefined;
      const waiting = new Promise<void>(resolve => { started = resolve; });
      const evaluate = vi.spyOn(native, "evaluate").mockImplementation(async (_source, _configuration, _windows, _directory, index, signal) => {
        if (index === 1 && ["SUCCESS", "LEASE_LOST", "STOPPED"].includes(scenario)) await new Promise<void>((resolve, reject) => {
          release = resolve; signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }); started();
        });
        if (scenario === "NATIVE_FAILURE" && index === 3) throw new TuningNativeFailure({ code: "tuning_native_failed", exitCode: 2, signal: null,
          stdoutSha256: "b".repeat(64), stderrSha256: "c".repeat(64), stderrExcerpt: "Fixture native error" });
        return { predictions: [], fullWindowCandidateCount: 0 };
      });
      const worker = new DetectorTuningWorker(config, native, transport);
      if (scenario === "SUCCESS") await expect(worker.runOnce()).rejects.toThrow("Lost claim response");
      const result = worker.runOnce().then(value => ({ value, error: undefined }), error => ({ value: undefined, error }));
      if (["SUCCESS", "LEASE_LOST", "STOPPED"].includes(scenario)) {
        await waiting;
        if (scenario === "STOPPED") worker.stop();
        else { await vi.advanceTimersByTimeAsync(60_000); if (scenario === "SUCCESS") release!(); }
      }
      const completed = await result;
      if (scenario === "SUCCESS") {
        expect(completed.error).toMatchObject({ message: "tuning_http_503" });
        expect(await worker.runOnce()).toBe(true); expect(claimCalls).toBe(2); expect(evaluate).toHaveBeenCalledTimes(64);
        expect(beats.length).toBeGreaterThanOrEqual(3);
      } else expect(completed.value).toBe(true);
      const receipt = validateTuningSearchReceipt(canonicalReceipt, { ...body, training: items.map(item => item.truth) });
      expect(receipt.trials).toHaveLength(scenario === "SUCCESS" ? 64 : scenario === "NATIVE_FAILURE" ? 3 : scenario === "TRAINING_TAMPER" ? 0 : 1);
      if (receipt.outcome === "FAILED") {
        expect(receipt.failure.phase).toBe(scenario === "TRAINING_TAMPER" ? "INPUT" : "EVALUATION");
        if (scenario === "NATIVE_FAILURE") expect(receipt.failure).toMatchObject({ exitCode: 2, stderrExcerpt: "Fixture native error" });
      }
      expect(vi.getTimerCount()).toBe(0); vi.restoreAllMocks();
    }
  } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
});
