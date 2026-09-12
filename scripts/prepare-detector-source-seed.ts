import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, readdir } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonicalJson, RockdevDetectorSourceV2RegistrationRequestSchema,
} from "@topomare/rockdev-contracts";
import { z } from "zod";

const COPY_BUFFER_BYTES = 8 * 1024 * 1024;
const MAXIMUM_SOURCE_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAXIMUM_REGISTRATION_BYTES = 64 * 1024;

const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u);
const SourceManifestSchema = z.object({
  sourceReleaseId: z.string().uuid(),
  inputs: z.array(z.object({
    kind: z.string(),
    fileName: z.string(),
    byteSize: z.number().int().positive(),
    sha256: Sha256Schema,
  }).passthrough()).max(10_000),
  privateArtifacts: z.array(z.object({
    fileName: z.string(),
    byteSize: z.number().int().positive(),
    sha256: Sha256Schema,
  }).passthrough()).max(32),
}).passthrough();

interface FileDigest {
  byteSize: number;
  sha256: string;
  device: number;
  inode: number;
}

function absoluteScopedPath(path: string, label: string): string {
  if (!isAbsolute(path) || resolve(path) !== path || path === "/") {
    throw new Error(`${label} must be one absolute normalized scoped path`);
  }
  return path;
}

async function digestRegularFile(
  path: string,
  maximumBytes: number,
  expectedBytes?: number,
): Promise<FileDigest> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 1 || metadata.size > maximumBytes ||
        (expectedBytes !== undefined && metadata.size !== expectedBytes)) {
      throw new Error(`${basename(path)} differs from its reviewed byte-size binding`);
    }
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(COPY_BUFFER_BYTES);
    let position = 0;
    while (position < metadata.size) {
      const length = Math.min(buffer.byteLength, metadata.size - position);
      const result = await handle.read(buffer, 0, length, position);
      if (result.bytesRead !== length) throw new Error(`${basename(path)} ended during hashing`);
      hash.update(buffer.subarray(0, length));
      position += length;
    }
    return {
      byteSize: metadata.size,
      sha256: hash.digest("hex"),
      device: metadata.dev,
      inode: metadata.ino,
    };
  } finally { await handle.close(); }
}

async function readBoundedJson(path: string, maximumBytes: number): Promise<unknown> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > maximumBytes) {
      throw new Error(`${basename(path)} is not one bounded regular JSON file`);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile()));
  } finally { await handle.close(); }
}

async function ensureHardLink(
  sourcePath: string,
  targetPath: string,
  source: FileDigest,
): Promise<void> {
  try {
    const retained = await lstat(targetPath);
    if (!retained.isFile() || retained.dev !== source.device || retained.ino !== source.inode ||
        retained.size !== source.byteSize) {
      throw new Error(`${basename(targetPath)} conflicts with the immutable seed context`);
    }
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  try {
    await link(sourcePath, targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EXDEV") {
      throw new Error(
        `${basename(sourcePath)} is on another filesystem; create the seed context beside the ` +
        "protected artifacts so preparation does not duplicate the 4.6 GB COG",
      );
    }
    throw error;
  }
}

async function writeImmutableJson(path: string, value: unknown): Promise<void> {
  const bytes = Buffer.from(`${JSON.stringify(value)}\n`);
  try {
    const retained = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const metadata = await retained.stat();
      if (!metadata.isFile() || metadata.size !== bytes.byteLength ||
          !Buffer.from(await retained.readFile()).equals(bytes)) {
        throw new Error(`${basename(path)} conflicts with the prepared detector seed manifest`);
      }
      return;
    } finally { await retained.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const output = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await output.writeFile(bytes);
    await output.sync();
  } finally { await output.close(); }
}

function exactBinding(
  values: Array<{ fileName: string; byteSize: number; sha256: string }>,
  expected: { fileName: string; byteSize: number; sha256: string },
): boolean {
  return values.some((value) => value.fileName === expected.fileName &&
    value.byteSize === expected.byteSize && value.sha256 === expected.sha256);
}

export async function prepareDetectorSourceSeed(input: {
  registrationPath: string; sourceRoot: string; outputRoot: string;
}): Promise<{ manifestSha256: string; registrationFile: string; artifactCount: number }> {
  const registrationPath = absoluteScopedPath(input.registrationPath, "registration path");
  const sourceRoot = absoluteScopedPath(input.sourceRoot, "source root");
  const outputRoot = absoluteScopedPath(input.outputRoot, "seed context path");
  const request = RockdevDetectorSourceV2RegistrationRequestSchema.parse(
    await readBoundedJson(registrationPath, MAXIMUM_REGISTRATION_BYTES));
  const registrationBytes = canonicalJson(request);
  const registrationSha256 = createHash("sha256").update(registrationBytes).digest("hex");
  const registrationFile = `registration-${registrationSha256}.json`;
  const files = request.source.artifacts;
  const allowedNames = new Set([...files.map(file => file.fileName), registrationFile, "seed-manifest.json"]);
  if (allowedNames.size !== 6) throw new Error("source artifacts must have distinct, non-reserved file names");
  for (const directoryPath of [sourceRoot, outputRoot]) {
    const directory = await open(directoryPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      if (!(await directory.stat()).isDirectory()) throw new Error("source and context roots must be regular directories");
    } finally { await directory.close(); }
  }
  for (const entry of await readdir(outputRoot)) {
    if (!allowedNames.has(entry)) throw new Error(`unexpected seed-context entry: ${entry}`);
  }
  const manifestArtifact = files.find(file => file.kind === "SOURCE_MANIFEST")!;
  const sourceDocument = SourceManifestSchema.parse(await readBoundedJson(
    join(sourceRoot, manifestArtifact.fileName), MAXIMUM_SOURCE_MANIFEST_BYTES));
  if (sourceDocument.sourceReleaseId !== request.source.sourceReleaseId ||
      !exactBinding(sourceDocument.privateArtifacts, files.find(file => file.kind === "LIDAR_COG")!) ||
      !exactBinding(sourceDocument.inputs.filter(file => file.kind === "AOI"), files.find(file => file.kind === "LAND_AOI")!)) {
    throw new Error("source manifest does not bind the reviewed release, COG and land AOI");
  }
  const artifacts: Array<{ sourceFile: string; targetFile: string; sha256: string; byteSize: number }> = [];
  // Read large protected files sequentially; reuse hard links on the same encrypted filesystem.
  for (const file of files) {
    const maximum = file.kind === "SOURCE_MANIFEST" ? MAXIMUM_SOURCE_MANIFEST_BYTES
      : file.kind === "LAND_AOI" ? 32 * 1_048_576 : file.kind === "ACCESS_WAYS" ? 512 * 1_048_576 : 64 * 1_073_741_824;
    const sourcePath = join(sourceRoot, file.fileName);
    const digest = await digestRegularFile(sourcePath, maximum, file.byteSize);
    if (digest.sha256 !== file.sha256) throw new Error(`${file.fileName} differs from its reviewed SHA-256`);
    if (sourceRoot !== outputRoot) await ensureHardLink(sourcePath, join(outputRoot, file.fileName), digest);
    artifacts.push({ sourceFile: file.fileName, targetFile: `inputs/${file.fileName}`, sha256: file.sha256, byteSize: file.byteSize });
  }
  await writeImmutableJson(join(outputRoot, registrationFile), request);
  const registrationDigest = await digestRegularFile(join(outputRoot, registrationFile), MAXIMUM_REGISTRATION_BYTES);
  artifacts.push({ sourceFile: registrationFile, targetFile: `inputs/${registrationFile}`,
    sha256: registrationDigest.sha256, byteSize: registrationDigest.byteSize });
  const seedManifest = { schemaVersion: 2, contract: "topomare.rockdev.detector-artifact-seed.v2",
    kind: "SOURCE", registrationSha256, artifacts };
  await writeImmutableJson(join(outputRoot, "seed-manifest.json"), seedManifest);
  const directory = await open(outputRoot, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await directory.sync(); } finally { await directory.close(); }
  return { manifestSha256: createHash("sha256").update(`${JSON.stringify(seedManifest)}\n`).digest("hex"),
    registrationFile, artifactCount: artifacts.length };
}

async function main(): Promise<void> {
  const values = process.argv.slice(2);
  if (values.length !== 6 || values[0] !== "--registration" || values[2] !== "--source" || values[4] !== "--output") {
    throw new Error("usage: prepare-detector-source-seed.ts --registration /abs/reviewed-registration.json --source /abs/protected-artifacts --output /abs/existing-context");
  }
  process.stdout.write(`${JSON.stringify(await prepareDetectorSourceSeed({ registrationPath: values[1]!, sourceRoot: values[3]!, outputRoot: values[5]! }))}\n`);
}

if (process.argv[1] && /^prepare-detector-source-seed\.[tj]s$/u.test(basename(process.argv[1])) && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
