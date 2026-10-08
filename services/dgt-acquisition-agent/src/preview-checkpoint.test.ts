import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  prepareStorage,
  readPreviewCheckpoint,
  removePreviewCheckpoint,
  writePreviewCheckpoint,
} from "./storage.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function root(): Promise<string> {
  const value = await mkdtemp(join(tmpdir(), "rockdev-preview-checkpoint-"));
  roots.push(value);
  await prepareStorage(value);
  return value;
}

describe("durable preview measurements", () => {
  it("atomically resumes measurements bound to the exact preview inputs", async () => {
    const storageRoot = await root();
    const previewId = randomUUID();
    const binding = "a".repeat(64);
    const measurements = [{
      collectionId: "MDT-50cm",
      itemId: "tile-1",
      assetKey: "data",
      stableMetadataSha256: "b".repeat(64),
      estimatedBytes: 1_234_567,
    }];
    await writePreviewCheckpoint(storageRoot, previewId, binding, measurements);
    expect(await readPreviewCheckpoint(storageRoot, previewId, binding)).toEqual(measurements);
    expect(await readPreviewCheckpoint(storageRoot, previewId, "c".repeat(64))).toEqual([]);
    await removePreviewCheckpoint(storageRoot, previewId);
    expect(await readPreviewCheckpoint(storageRoot, previewId, binding)).toEqual([]);
  });

  it("discards an interrupted temporary replacement while retaining the last checkpoint", async () => {
    const storageRoot = await root();
    const previewId = randomUUID();
    const binding = "d".repeat(64);
    const measurements = [{
      collectionId: "MDT-50cm",
      itemId: "tile-2",
      assetKey: "data",
      stableMetadataSha256: "e".repeat(64),
      estimatedBytes: 2_345_678,
    }];
    await writePreviewCheckpoint(storageRoot, previewId, binding, measurements);
    await writeFile(join(storageRoot, "preview-checkpoints", `${previewId}.json.new`), "partial", { mode: 0o600 });
    expect(await readPreviewCheckpoint(storageRoot, previewId, binding)).toEqual(measurements);
  });
});
