import { z } from "zod";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { assertOrthophotoMosaicBindings } from './lib/orthophoto-mosaic-binding.js';
import {
  canonicalJson,
  RockdevNationalMapCatalogSchema,
  RockdevGeospatialDeploymentV4Schema,
  RockdevGeospatialDeploymentV5Schema,
  RockdevGeospatialDeploymentV6Schema,
  RockdevGeospatialDeploymentV7Schema,
  type RockdevGeospatialDeploymentV7,
  type RockdevGeospatialDeploymentV6,
  type RockdevGeospatialDeploymentV4,
  type RockdevGeospatialDeploymentV5,
  type RockdevNationalMapCatalog,
} from "@topomare/rockdev-contracts";

// Keep this equal to MAX_GEOSPATIAL_DEPLOYMENT_MANIFEST_BYTES in the release
// build contract. Detailed source/acquisition evidence is intentionally retained
// in the immutable production manifest and can exceed the former 1 MiB bound.
export const MAXIMUM_MANIFEST_BYTES = 8 * 1024 * 1024;
export const ACQUISITION_RANGE_BYTES = 8 * 1024 * 1024;
export const ACQUISITION_MAX_ATTEMPTS = 5;
const ACQUISITION_ATTEMPT_TIMEOUT_MILLISECONDS = 120_000;
const ARTIFACT_IO_CHUNK_BYTES = 256 * 1024;

// Voluntary waits keep dirty-page writeback bounded without making the host's
// pressure guard mistake a constantly throttled writer for a saturated disk.
// Retain the container I/O ceiling as a backstop, above this steady rate.
function artifactIoPacer(): (bytes: number) => Promise<void> {
  const mibPerSecond = z.coerce.number().int().min(1).max(8).default(4)
    .parse(process.env.ROCKDEV_MAP_PUBLISH_MIB_PER_SECOND);
  return async bytes => {
    await delay(Math.ceil(bytes * 1000 / (mibPerSecond * 1024 * 1024)));
  };
}

export type RockdevGeospatialDeploymentManifest = RockdevGeospatialDeploymentV4 | RockdevGeospatialDeploymentV5 | RockdevGeospatialDeploymentV6 | RockdevGeospatialDeploymentV7;
export const RockdevGeospatialDeploymentManifestSchema:z.ZodType<RockdevGeospatialDeploymentManifest,z.ZodTypeDef,unknown> = z.union([RockdevGeospatialDeploymentV4Schema,RockdevGeospatialDeploymentV5Schema,RockdevGeospatialDeploymentV6Schema,RockdevGeospatialDeploymentV7Schema]);

export async function readGeospatialDeploymentManifest(
  path: string,
): Promise<RockdevGeospatialDeploymentManifest> {
  if (!isAbsolute(path) || resolve(path) !== path) {
    throw new Error("geospatial deployment manifest path must be absolute and normalized");
  }
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > MAXIMUM_MANIFEST_BYTES) {
      throw new Error("geospatial deployment manifest is not one bounded regular file");
    }
    const document = new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile());
    return RockdevGeospatialDeploymentManifestSchema.parse(JSON.parse(document));
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function digestFile(path: string, expectedBytes: number): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size !== expectedBytes) {
      throw new Error(`${path} already exists with different immutable content`);
    }
    const digest = createHash("sha256");
    const pace = artifactIoPacer();
    for await (const chunk of handle.createReadStream({ autoClose: false, highWaterMark: ARTIFACT_IO_CHUNK_BYTES })) {
      digest.update(chunk);
      await pace(chunk.byteLength);
    }
    return digest.digest("hex");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

class PermanentAcquisitionError extends Error {}

async function readArtifactRange(
  artifact: RockdevGeospatialDeploymentManifest["artifacts"][number],
  start: number,
  end: number,
): Promise<Uint8Array> {
  const expectedLength = end - start + 1;
  let lastError: unknown;
  for (let attempt = 0; attempt < ACQUISITION_MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetch(artifact.acquisitionUrl, {
        redirect: "error",
        headers: { range: `bytes=${String(start)}-${String(end)}` },
        signal: AbortSignal.timeout(ACQUISITION_ATTEMPT_TIMEOUT_MILLISECONDS),
      });
      if (response.status !== 206) {
        if (response.status === 429 || response.status >= 500) {
          throw new Error(`temporary geospatial acquisition response ${String(response.status)}`);
        }
        throw new PermanentAcquisitionError(
          `geospatial acquisition requires byte ranges for ${artifact.sourceId}`,
        );
      }
      const expectedContentRange =
        `bytes ${String(start)}-${String(end)}/${String(artifact.byteSize)}`;
      if (response.headers.get("content-range") !== expectedContentRange) {
        throw new PermanentAcquisitionError(
          `geospatial acquisition range differs for ${artifact.sourceId}`,
        );
      }
      const declaredLength = response.headers.get("content-length");
      if (declaredLength !== null && Number(declaredLength) !== expectedLength) {
        throw new PermanentAcquisitionError(
          `geospatial acquisition length differs for ${artifact.sourceId}`,
        );
      }
      if (!response.body) throw new Error(`geospatial acquisition has no body for ${artifact.sourceId}`);
      const reader = response.body.getReader();
      const bytes = new Uint8Array(expectedLength);
      let received = 0;
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          if (received + chunk.value.length > expectedLength) {
            throw new PermanentAcquisitionError(
              `geospatial acquisition exceeded its range for ${artifact.sourceId}`,
            );
          }
          bytes.set(chunk.value, received);
          received += chunk.value.length;
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      if (received !== expectedLength) {
        throw new Error(`geospatial acquisition range ended early for ${artifact.sourceId}`);
      }
      return bytes;
    } catch (error) {
      if (error instanceof PermanentAcquisitionError) throw error;
      lastError = error;
      if (attempt + 1 < ACQUISITION_MAX_ATTEMPTS) {
        await delay(250 * (2 ** attempt));
      }
    }
  }
  throw new Error(
    `geospatial acquisition exhausted bounded retries for ${artifact.sourceId}`,
    { cause: lastError },
  );
}

async function writeFully(
  handle: Awaited<ReturnType<typeof open>>,
  bytes: Uint8Array,
  position: number,
  pace: (bytes: number) => Promise<void>,
): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const result = await handle.write(
      bytes,
      offset,
      Math.min(ARTIFACT_IO_CHUNK_BYTES, bytes.byteLength - offset),
      position + offset,
    );
    if (result.bytesWritten < 1) throw new Error("geospatial acquisition write made no progress");
    offset += result.bytesWritten;
    await pace(result.bytesWritten);
  }
}

async function acquireArtifact(
  root: string,
  artifact: RockdevGeospatialDeploymentManifest["artifacts"][number],
  reuseVerifiedMetadata = false,
): Promise<void> {
  const finalPath = join(root, artifact.fileName);
  if (reuseVerifiedMetadata) return;
  const existingDigest = await digestFile(finalPath, artifact.byteSize);
  if (existingDigest === artifact.sha256) return;
  if (existingDigest !== undefined) {
    throw new Error(`${artifact.fileName} already exists with different immutable content`);
  }
  const pace = artifactIoPacer();
  const temporaryPath = join(root, `.${artifact.fileName}.${crypto.randomUUID()}.partial`);
  const handle = await open(
    temporaryPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o644,
  );
  const digest = createHash("sha256");
  let byteSize = 0;
  try {
    while (byteSize < artifact.byteSize) {
      const end = Math.min(
        artifact.byteSize - 1,
        byteSize + ACQUISITION_RANGE_BYTES - 1,
      );
      const chunk = await readArtifactRange(artifact, byteSize, end);
      await writeFully(handle, chunk, byteSize, pace);
      byteSize += chunk.byteLength;
      digest.update(chunk);
    }
    await handle.sync();
  } catch (error) {
    await handle.close().catch(() => undefined);
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  await handle.close();
  if (byteSize !== artifact.byteSize || digest.digest("hex") !== artifact.sha256) {
    await unlink(temporaryPath).catch(() => undefined);
    throw new Error(`geospatial acquisition integrity differs for ${artifact.sourceId}`);
  }
  await rename(temporaryPath, finalPath);
}

async function readCurrentCatalog(root: string): Promise<RockdevNationalMapCatalog | undefined> {
  let handle;
  try {
    handle = await open(join(root, "catalog.json"), constants.O_RDONLY | constants.O_NOFOLLOW);
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size < 2 ||
        before.size > MAXIMUM_MANIFEST_BYTES ||
        (before.mode & 0o022) !== 0) return undefined;
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) return undefined;
    return RockdevNationalMapCatalogSchema.parse(JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    ));
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function catalogArtifactBinding(catalog: RockdevNationalMapCatalog, sourceId: string): unknown {
  if((catalog.schemaVersion===5||catalog.schemaVersion===6)&&sourceId.startsWith('navigation:'))return catalog.navigationDatasets.find(d=>'navigation:'+d.datasetId===sourceId);
  const evidence=catalog.sources.find(s=>s.role==='AUTHORITY_ROUTES'&&s.sourceId+':evidence'===sourceId);
  if(evidence?.role==='AUTHORITY_ROUTES')return evidence.authorityRouteSnapshot.evidence;
  const graph = catalog.trailRoutingGraph;
  if (graph?.contract === "topomare.rockdev.trail-routing-graph.v2") {
    const shard = graph.shards.find((candidate) => candidate.shardId === sourceId);
    if (shard) return shard;
  } else if (sourceId === "arrabida-trail-routing") {
    return graph;
  }
  const source=catalog.sources.find((source) => source.sourceId === sourceId);
  if(source)return source;
  for(const coverage of catalog.coverage)for(const [index,archive] of coverage.hosted.entries()) {
    if((index===0?coverage.sourceId:`${coverage.sourceId}-${index}`)===sourceId)return archive;
  }
  return undefined;
}

async function hasSafeArtifactMetadata(
  root: string,
  artifact: RockdevGeospatialDeploymentManifest["artifacts"][number],
): Promise<boolean> {
  let handle;
  try {
    handle = await open(join(root, artifact.fileName), constants.O_RDONLY | constants.O_NOFOLLOW);
    const metadata = await handle.stat();
    return metadata.isFile() && metadata.size === artifact.byteSize && metadata.nlink === 1 &&
      (metadata.mode & 0o022) === 0;
  } catch {
    return false;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function reusableArtifactSourceIds(
  manifest: RockdevGeospatialDeploymentManifest,
  root: string,
): Promise<Set<string>> {
  const currentManifest = RockdevGeospatialDeploymentManifestSchema.parse(manifest);
  const current = await readCurrentCatalog(root);
  if (!current || current.catalogVersion !== currentManifest.previousCatalogVersion) return new Set();
  const changed = new Set(currentManifest.changedArtifactIds);
  const reusable = currentManifest.artifacts.filter((artifact) => !changed.has(artifact.artifactId));
  for (const artifact of reusable) {
    const currentBinding = catalogArtifactBinding(current, artifact.sourceId);
    const incomingBinding = catalogArtifactBinding(manifest.catalog, artifact.sourceId);
    if (!currentBinding || !incomingBinding ||
        JSON.stringify(currentBinding) !== JSON.stringify(incomingBinding) ||
        !await hasSafeArtifactMetadata(root, artifact)) {
      return new Set();
    }
  }
  return new Set(reusable.map((artifact) => artifact.sourceId));
}

async function publishCatalog(root: string, catalog: RockdevNationalMapCatalog): Promise<void> {
  const path = join(root, "catalog.json");
  const temporaryPath = join(root, `.catalog.${crypto.randomUUID()}.partial`);
  const handle = await open(
    temporaryPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o644,
  );
  try {
    await handle.writeFile(`${JSON.stringify(catalog)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temporaryPath, path);
}

export async function publishGeospatialMapData(
  manifest: RockdevGeospatialDeploymentManifest,
  outputRoot: string,
): Promise<void> {
  manifest = RockdevGeospatialDeploymentManifestSchema.parse(manifest);
  assertOrthophotoMosaicBindings(manifest.catalog);
  for (const derivation of manifest.nationalDerivations) {
    const digest = createHash("sha256").update(canonicalJson(derivation.receipt)).digest("hex");
    if (digest !== derivation.receiptSha256) {
      throw new Error("national derivation receipt digest mismatch");
    }
  }
  if (!isAbsolute(outputRoot) || resolve(outputRoot) !== outputRoot || outputRoot === "/") {
    throw new Error("geospatial output root must be absolute, normalized, and scoped");
  }
  const root = await open(outputRoot, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const metadata = await root.stat();
    if (!metadata.isDirectory()) throw new Error("geospatial output root is not a directory");
  } finally {
    await root.close();
  }
  const reusable = await reusableArtifactSourceIds(manifest, outputRoot);
  // The API mounts only this subdirectory writable; published archives remain
  // read-only. It contains evictable delivery tiles, never detector evidence.
  await mkdir(join(outputRoot,"national-cache"),{recursive:true,mode:0o700});
  const cacheDirectory=await open(join(outputRoot,"national-cache"),constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  try {
    if(((await cacheDirectory.stat()).mode & 0o777)!==0o700)await cacheDirectory.chmod(0o700);
    if(process.getuid?.()===0)await cacheDirectory.chown(62004,62004);
  } finally {await cacheDirectory.close();}
  for (const artifact of manifest.artifacts) {
    await acquireArtifact(outputRoot, artifact, reusable.has(artifact.sourceId));
  }
  await publishCatalog(outputRoot, manifest.catalog);
}

async function main(): Promise<void> {
  const arguments_ = process.argv.slice(2);
  if (
    arguments_.length !== 5 || arguments_[0] !== "--manifest" ||
    arguments_[2] !== "--output" || arguments_[4] !== "--apply"
  ) {
    throw new Error(
      "usage: publish-geospatial-map-data.ts --manifest /absolute/manifest.json --output /absolute/map-data --apply",
    );
  }
  const manifest = await readGeospatialDeploymentManifest(arguments_[1]!);
  await publishGeospatialMapData(manifest, arguments_[3]!);
  process.stdout.write(`published map catalog ${manifest.catalog.catalogVersion}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}
