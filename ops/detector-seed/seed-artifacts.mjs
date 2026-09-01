import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";

const MAXIMUM_MANIFEST_BYTES = 64 * 1024;
const MAXIMUM_ARTIFACT_BYTES = 64 * 1_073_741_824;
const COPY_BUFFER_BYTES = 8 * 1024 * 1024;

function absoluteScopedPath(value, label) {
  if (!isAbsolute(value) || resolve(value) !== value || value === "/") {
    throw new Error(`${label} must be one absolute normalized scoped path`);
  }
  return value;
}

async function readManifest(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > MAXIMUM_MANIFEST_BYTES) {
      throw new Error("detector seed manifest is not one bounded regular file");
    }
    const bytes = await handle.readFile();
    const document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (
      !document || document.schemaVersion !== 1 ||
      document.contract !== "topomare.rockdev.detector-artifact-seed.v1" ||
      !["SOURCE", "MODEL"].includes(document.kind) ||
      !Array.isArray(document.artifacts) || document.artifacts.length < 1 ||
      document.artifacts.length > 16
    ) {
      throw new Error("detector seed manifest has an invalid envelope");
    }
    const targets = new Set();
    for (const artifact of document.artifacts) {
      if (
        !artifact || typeof artifact.sourceFile !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u.test(artifact.sourceFile) ||
        typeof artifact.targetFile !== "string" ||
        !/^(?:inputs|jobs)\/[A-Za-z0-9][A-Za-z0-9._-]{0,254}$/u.test(artifact.targetFile) ||
        typeof artifact.sha256 !== "string" || !/^[a-f0-9]{64}$/u.test(artifact.sha256) ||
        !Number.isSafeInteger(artifact.byteSize) || artifact.byteSize < 1 ||
        artifact.byteSize > MAXIMUM_ARTIFACT_BYTES || targets.has(artifact.targetFile)
      ) {
        throw new Error("detector seed artifact binding is invalid");
      }
      targets.add(artifact.targetFile);
    }
    return {
      document,
      manifestSha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } finally { await handle.close(); }
}

async function digestIfPresent(path, expectedBytes) {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size !== expectedBytes) {
      throw new Error(`${path} conflicts with immutable detector content`);
    }
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(COPY_BUFFER_BYTES);
    let position = 0;
    while (position < expectedBytes) {
      const length = Math.min(buffer.byteLength, expectedBytes - position);
      const result = await handle.read(buffer, 0, length, position);
      if (result.bytesRead !== length) throw new Error("detector seed digest ended early");
      hash.update(buffer.subarray(0, length));
      position += length;
    }
    return hash.digest("hex");
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  } finally { await handle?.close().catch(() => undefined); }
}

async function syncDirectory(path) {
  const directory = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try { await directory.sync(); } finally { await directory.close(); }
}

async function copyArtifact(sourceRoot, outputRoot, artifact) {
  const sourcePath = join(sourceRoot, artifact.sourceFile);
  const targetPath = join(outputRoot, artifact.targetFile);
  const retained = await digestIfPresent(targetPath, artifact.byteSize);
  if (retained === artifact.sha256) return "RETAINED";
  if (retained !== undefined) {
    throw new Error(`${artifact.targetFile} conflicts with immutable detector content`);
  }
  const source = await open(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  const temporaryPath = `${targetPath}.${randomUUID()}.partial`;
  const target = await open(
    temporaryPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(COPY_BUFFER_BYTES);
  let copied = 0;
  try {
    const metadata = await source.stat();
    if (!metadata.isFile() || metadata.size !== artifact.byteSize) {
      throw new Error(`${artifact.sourceFile} differs from its declared byte size`);
    }
    while (copied < artifact.byteSize) {
      const length = Math.min(buffer.byteLength, artifact.byteSize - copied);
      const read = await source.read(buffer, 0, length, copied);
      if (read.bytesRead !== length) throw new Error("detector seed source ended early");
      let written = 0;
      while (written < length) {
        const result = await target.write(buffer, written, length - written, copied + written);
        if (result.bytesWritten < 1) throw new Error("detector seed copy made no progress");
        written += result.bytesWritten;
      }
      hash.update(buffer.subarray(0, length));
      copied += length;
    }
    await target.sync();
  } catch (error) {
    await target.close().catch(() => undefined);
    await source.close().catch(() => undefined);
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  await target.close();
  await source.close();
  if (copied !== artifact.byteSize || hash.digest("hex") !== artifact.sha256) {
    await unlink(temporaryPath).catch(() => undefined);
    throw new Error(`${artifact.sourceFile} differs from its immutable SHA-256`);
  }
  try {
    if (await digestIfPresent(targetPath, artifact.byteSize) !== undefined) {
      throw new Error(`${artifact.targetFile} appeared during one-shot seed publication`);
    }
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  await rename(temporaryPath, targetPath);
  await syncDirectory(dirname(targetPath));
  return "COPIED";
}

async function writeReceipt(outputRoot, kind, manifestSha256, receipt) {
  const path = join(outputRoot, "receipts", `${kind.toLowerCase()}-seed-${manifestSha256}.json`);
  const encoded = Buffer.from(`${JSON.stringify(receipt)}\n`);
  const expectedSha256 = createHash("sha256").update(encoded).digest("hex");
  const existing = await digestIfPresent(path, encoded.byteLength);
  if (existing === expectedSha256) return "RETAINED";
  if (existing !== undefined) {
    throw new Error(`${path} conflicts with the immutable detector seed receipt`);
  }
  const temporaryPath = `${path}.${randomUUID()}.partial`;
  const handle = await open(
    temporaryPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(encoded);
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  await handle.close();
  try {
    if (await digestIfPresent(path, encoded.byteLength) !== undefined) {
      throw new Error(`${path} appeared during one-shot seed receipt publication`);
    }
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  await rename(temporaryPath, path);
  await syncDirectory(dirname(path));
  return "WRITTEN";
}

async function main() {
  const arguments_ = process.argv.slice(2);
  if (
    arguments_.length !== 6 || arguments_[0] !== "--manifest" ||
    arguments_[2] !== "--source" || arguments_[4] !== "--output"
  ) {
    throw new Error("usage: seed-artifacts.mjs --manifest /abs/manifest.json --source /abs/source --output /abs/output");
  }
  const manifestPath = absoluteScopedPath(arguments_[1], "manifest path");
  const sourceRoot = absoluteScopedPath(arguments_[3], "source root");
  const outputRoot = absoluteScopedPath(arguments_[5], "output root");
  const manifest = await readManifest(manifestPath);
  const results = [];
  for (const artifact of manifest.document.artifacts) {
    results.push({
      targetFile: artifact.targetFile,
      sha256: artifact.sha256,
      byteSize: artifact.byteSize,
      result: await copyArtifact(sourceRoot, outputRoot, artifact),
    });
  }
  const receipt = {
    schemaVersion: 1,
    contract: "topomare.rockdev.detector-artifact-seed-receipt.v1",
    kind: manifest.document.kind,
    manifestSha256: manifest.manifestSha256,
    artifacts: manifest.document.artifacts.map((artifact) => ({
      targetFile: artifact.targetFile,
      sha256: artifact.sha256,
      byteSize: artifact.byteSize,
    })),
  };
  const receiptResult = await writeReceipt(
    outputRoot,
    manifest.document.kind,
    manifest.manifestSha256,
    receipt,
  );
  process.stdout.write(`${JSON.stringify({ ...receipt, results, receiptResult })}\n`);
}

await main();
