import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, readdir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ROCKDEV_ARRABIDA_DETECTOR_SOURCE,
  TerrainDetectorBootstrapJobV3Schema,
} from "@topomare/rockdev-contracts";
import { z } from "zod";

const COPY_BUFFER_BYTES = 8 * 1024 * 1024;
const MAXIMUM_SOURCE_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAXIMUM_JOB_BYTES = 64 * 1024;

export const ARRABIDA_DETECTOR_SOURCE = ROCKDEV_ARRABIDA_DETECTOR_SOURCE;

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
  sourceManifestPath: string;
  lidarCogPath: string;
  landAoiPath: string;
  accessWaysPath: string;
  bootstrapJobPath: string;
  outputRoot: string;
}): Promise<{ manifestSha256: string; artifactCount: number }> {
  const sourceManifestPath = absoluteScopedPath(input.sourceManifestPath, "source manifest path");
  const lidarCogPath = absoluteScopedPath(input.lidarCogPath, "LiDAR COG path");
  const landAoiPath = absoluteScopedPath(input.landAoiPath, "land AOI path");
  const accessWaysPath = absoluteScopedPath(input.accessWaysPath, "access ways path");
  const bootstrapJobPath = absoluteScopedPath(input.bootstrapJobPath, "bootstrap job path");
  const outputRoot = absoluteScopedPath(input.outputRoot, "seed context path");
  const outputDirectory = await open(
    outputRoot,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try {
    if (!(await outputDirectory.stat()).isDirectory()) {
      throw new Error("seed context is not one regular directory");
    }
  } finally { await outputDirectory.close(); }

  const allowedNames = new Set([
    ARRABIDA_DETECTOR_SOURCE.sourceManifest.fileName,
    ARRABIDA_DETECTOR_SOURCE.lidarCog.fileName,
    ARRABIDA_DETECTOR_SOURCE.landAoi.fileName,
    ARRABIDA_DETECTOR_SOURCE.accessWays.fileName,
    ARRABIDA_DETECTOR_SOURCE.bootstrapJob.fileName,
    "seed-manifest.json",
  ]);
  for (const entry of await readdir(outputRoot)) {
    if (!allowedNames.has(entry)) throw new Error(`unexpected seed-context entry: ${entry}`);
  }

  // Hash sequentially: the reviewed COG is 4.6 GB and must never compete with another bulk read.
  const sourceManifest = await digestRegularFile(
    sourceManifestPath,
    MAXIMUM_SOURCE_MANIFEST_BYTES,
  );
  if (sourceManifest.sha256 !== ARRABIDA_DETECTOR_SOURCE.sourceManifest.sha256) {
    throw new Error("source manifest differs from reviewed SHA-256");
  }
  const lidarCog = await digestRegularFile(
    lidarCogPath,
    64 * 1_073_741_824,
    ARRABIDA_DETECTOR_SOURCE.lidarCog.byteSize,
  );
  if (lidarCog.sha256 !== ARRABIDA_DETECTOR_SOURCE.lidarCog.sha256) {
    throw new Error("LiDAR detector COG differs from reviewed SHA-256");
  }
  const landAoi = await digestRegularFile(
    landAoiPath,
    32 * 1_048_576,
    ARRABIDA_DETECTOR_SOURCE.landAoi.byteSize,
  );
  if (landAoi.sha256 !== ARRABIDA_DETECTOR_SOURCE.landAoi.sha256) {
    throw new Error("land AOI differs from reviewed SHA-256");
  }
  const accessWays = await digestRegularFile(
    accessWaysPath,
    512 * 1_048_576,
    ARRABIDA_DETECTOR_SOURCE.accessWays.byteSize,
  );
  if (accessWays.sha256 !== ARRABIDA_DETECTOR_SOURCE.accessWays.sha256) {
    throw new Error("access ways differ from reviewed SHA-256");
  }
  const bootstrapJob = await digestRegularFile(bootstrapJobPath, MAXIMUM_JOB_BYTES);

  const sourceDocument = SourceManifestSchema.parse(
    await readBoundedJson(sourceManifestPath, MAXIMUM_SOURCE_MANIFEST_BYTES),
  );
  if (sourceDocument.sourceReleaseId !== ARRABIDA_DETECTOR_SOURCE.sourceReleaseId ||
      !exactBinding(sourceDocument.privateArtifacts, ARRABIDA_DETECTOR_SOURCE.lidarCog) ||
      !exactBinding(
        sourceDocument.inputs.filter((value) => value.kind === "AOI"),
        ARRABIDA_DETECTOR_SOURCE.landAoi,
      )) {
    throw new Error("source manifest does not bind the reviewed release, COG, and land AOI");
  }
  const job = TerrainDetectorBootstrapJobV3Schema.parse(
    await readBoundedJson(bootstrapJobPath, MAXIMUM_JOB_BYTES),
  );
  if (job.sourceReleaseId !== ARRABIDA_DETECTOR_SOURCE.sourceReleaseId ||
      job.sourceFile !== ARRABIDA_DETECTOR_SOURCE.sourceManifest.fileName ||
      job.analysisCogFile !== ARRABIDA_DETECTOR_SOURCE.lidarCog.fileName ||
      job.aoiFile !== ARRABIDA_DETECTOR_SOURCE.landAoi.fileName ||
      job.scan.analysisResolutionMetres !== 2 || job.scan.heuristicThreshold !== 0.35 ||
      job.scan.minimumSeparationMetres !== 12 || job.scan.maximumCandidates !== 5_000) {
    throw new Error("bootstrap job differs from the reviewed initial scan");
  }

  const artifacts = [
    {
      sourcePath: sourceManifestPath,
      source: sourceManifest,
      sourceFile: ARRABIDA_DETECTOR_SOURCE.sourceManifest.fileName,
      targetFile: `inputs/${ARRABIDA_DETECTOR_SOURCE.sourceManifest.fileName}`,
    },
    {
      sourcePath: lidarCogPath,
      source: lidarCog,
      sourceFile: ARRABIDA_DETECTOR_SOURCE.lidarCog.fileName,
      targetFile: `inputs/${ARRABIDA_DETECTOR_SOURCE.lidarCog.fileName}`,
    },
    {
      sourcePath: landAoiPath,
      source: landAoi,
      sourceFile: ARRABIDA_DETECTOR_SOURCE.landAoi.fileName,
      targetFile: `inputs/${ARRABIDA_DETECTOR_SOURCE.landAoi.fileName}`,
    },
    {
      sourcePath: accessWaysPath,
      source: accessWays,
      sourceFile: ARRABIDA_DETECTOR_SOURCE.accessWays.fileName,
      targetFile: `inputs/${ARRABIDA_DETECTOR_SOURCE.accessWays.fileName}`,
    },
    {
      sourcePath: bootstrapJobPath,
      source: bootstrapJob,
      sourceFile: ARRABIDA_DETECTOR_SOURCE.bootstrapJob.fileName,
      targetFile: `jobs/${ARRABIDA_DETECTOR_SOURCE.bootstrapJob.fileName}`,
    },
  ];
  for (const artifact of artifacts) {
    if (dirname(artifact.sourcePath) === outputRoot &&
        basename(artifact.sourcePath) === artifact.sourceFile) continue;
    await ensureHardLink(
      artifact.sourcePath,
      join(outputRoot, artifact.sourceFile),
      artifact.source,
    );
  }
  const seedManifest = {
    schemaVersion: 1,
    contract: "topomare.rockdev.detector-artifact-seed.v1",
    kind: "SOURCE",
    artifacts: artifacts.map((artifact) => ({
      sourceFile: artifact.sourceFile,
      targetFile: artifact.targetFile,
      sha256: artifact.source.sha256,
      byteSize: artifact.source.byteSize,
    })),
  };
  await writeImmutableJson(join(outputRoot, "seed-manifest.json"), seedManifest);
  const directory = await open(
    outputRoot,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
  );
  try { await directory.sync(); } finally { await directory.close(); }
  return {
    manifestSha256: createHash("sha256").update(`${JSON.stringify(seedManifest)}\n`).digest("hex"),
    artifactCount: artifacts.length,
  };
}

async function main(): Promise<void> {
  const values = process.argv.slice(2);
  if (values.length !== 12 || values[0] !== "--source-manifest" ||
      values[2] !== "--lidar-cog" || values[4] !== "--land-aoi" ||
      values[6] !== "--access-ways" || values[8] !== "--bootstrap-job" ||
      values[10] !== "--output") {
    throw new Error(
      "usage: prepare-detector-source-seed.ts --source-manifest /abs/source.json " +
      "--lidar-cog /abs/analysis.cog.tif --land-aoi /abs/land.geojson " +
      "--access-ways /abs/access.geojson --bootstrap-job /abs/bootstrap.job.json " +
      "--output /abs/existing-context",
    );
  }
  const result = await prepareDetectorSourceSeed({
    sourceManifestPath: values[1]!,
    lidarCogPath: values[3]!,
    landAoiPath: values[5]!,
    accessWaysPath: values[7]!,
    bootstrapJobPath: values[9]!,
    outputRoot: values[11]!,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) await main();
