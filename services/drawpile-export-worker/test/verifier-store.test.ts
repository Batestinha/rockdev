import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { chooseStagingParent, DrawpileExportVerificationError, storeVerifiedArtifact } from "../src/verifier.js";

const roots: string[] = [];
async function root(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), "verifier-store-"));
  roots.push(path);
  return path;
}
afterEach(async () => { await Promise.all(roots.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

async function staged(bytes: Buffer) {
  const artifactRoot = await root();
  const stagingRoot = await mkdtemp(join(artifactRoot, ".verify-"));
  await writeFile(join(stagingRoot, "verified-export.png"), bytes, { mode: 0o600 });
  const descriptor = { id: randomUUID(), kind: "PNG" as const, fileName: "verified-export.png",
    sha256: createHash("sha256").update(bytes).digest("hex"), byteSize: bytes.length, mimeType: "image/png" };
  return { artifactRoot, stagingRoot, descriptor };
}

describe("verified artifact storage", () => {
  it("stores new content once under its digest", async () => {
    const { artifactRoot, stagingRoot, descriptor } = await staged(Buffer.from("first render"));
    const stored = await storeVerifiedArtifact(artifactRoot, stagingRoot, descriptor, 1 << 20);
    expect(stored.object_key).toBe(`sha256/${descriptor.sha256.slice(0, 2)}/${descriptor.sha256}`);
    expect((await stat(join(artifactRoot, stored.object_key))).size).toBe(descriptor.byteSize);
    expect((await readdir(artifactRoot)).filter((name) => name.startsWith(".artifact-"))).toEqual([]);
  });

  it("does not write content that is already stored (an unchanged re-render)", async () => {
    const { artifactRoot, stagingRoot, descriptor } = await staged(Buffer.from("same render"));
    const first = await storeVerifiedArtifact(artifactRoot, stagingRoot, descriptor, 1 << 20);
    const before = await stat(join(artifactRoot, first.object_key));
    const again = await storeVerifiedArtifact(artifactRoot, stagingRoot, { ...descriptor, id: randomUUID() }, 1 << 20);
    const after = await stat(join(artifactRoot, first.object_key));
    expect(again.object_key).toBe(first.object_key);
    // Same inode, untouched: no copy was written and linked.
    expect([after.ino, after.mtimeMs, after.nlink]).toEqual([before.ino, before.mtimeMs, before.nlink]);
  });

  it("still refuses a staged file that does not match its descriptor when the content is stored", async () => {
    const { artifactRoot, stagingRoot, descriptor } = await staged(Buffer.from("declared"));
    await storeVerifiedArtifact(artifactRoot, stagingRoot, descriptor, 1 << 20);
    await writeFile(join(stagingRoot, "verified-export.png"), Buffer.from("tampered"));
    const error = await storeVerifiedArtifact(artifactRoot, stagingRoot, descriptor, 1 << 20).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DrawpileExportVerificationError);
    expect((error as DrawpileExportVerificationError).failureCode).toBe("artifact_digest_mismatch");
  });

  it("refuses when the stored object under that digest holds other bytes", async () => {
    const { artifactRoot, stagingRoot, descriptor } = await staged(Buffer.from("genuine"));
    const destination = join(artifactRoot, "sha256", descriptor.sha256.slice(0, 2), descriptor.sha256);
    await mkdir(join(destination, ".."), { recursive: true });
    await writeFile(destination, Buffer.from("corrupt"));
    const error = await storeVerifiedArtifact(artifactRoot, stagingRoot, descriptor, 1 << 20).catch((caught: unknown) => caught);
    expect((error as DrawpileExportVerificationError).failureCode).toBe("artifact_storage_conflict");
  });
});

describe("staging parent", () => {
  it("uses the artifact root when no scratch filesystem is configured", async () => {
    const artifactRoot = await root();
    expect(await chooseStagingParent({ artifactRoot }, join(artifactRoot, "missing.dprec"))).toBe(artifactRoot);
  });

  it("stages on the scratch filesystem when the recording's outputs fit, otherwise on the store", async () => {
    const artifactRoot = await root(), stagingRoot = await root(), recording = join(artifactRoot, "r.dprec");
    await writeFile(recording, Buffer.alloc(1024));
    expect(await chooseStagingParent({ artifactRoot, stagingRoot }, recording)).toBe(stagingRoot);
    // A recording too large for the scratch space (sparse, so nothing is written) falls back to the store.
    const handle = await import("node:fs/promises").then(({ open }) => open(recording, "r+"));
    await handle.truncate(2 ** 40);
    await handle.close();
    expect(await chooseStagingParent({ artifactRoot, stagingRoot }, recording)).toBe(artifactRoot);
    // An unreadable scratch root falls back too.
    expect(await chooseStagingParent({ artifactRoot, stagingRoot: join(stagingRoot, "gone") }, recording)).toBe(artifactRoot);
  });
});
