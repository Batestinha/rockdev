import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { canonicalJson, RockdevTuningCoverageReceiptSchema, RockdevTuningSourceWorkSchema } from "@topomare/rockdev-contracts";
import { tuningDigest } from "@topomare/rockdev-detector-tuning";
import { parseTuningEnvironment, type DetectorTuningWorkerConfig } from "../src/config.js";
import { DetectorTuningNative } from "../src/native.js";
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
    expect(transport).toHaveBeenCalledTimes(1); expect(await readdir(temporaryRoot)).toEqual([]);
  } finally {
    expect(dirname(root)).toBe(parent); expect(await realpath(root)).toBe(root);
    await rm(root, { recursive: true, force: true });
  }
});
