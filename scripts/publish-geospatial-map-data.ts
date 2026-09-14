import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  RockdevMapCatalogSchema,
  RockdevGeospatialDeploymentV3Schema,
  RockdevGeospatialDeploymentV4Schema,
  type RockdevGeospatialDeploymentV4,
  type RockdevGeospatialDeploymentV3,
  Sha256Schema,
  type RockdevMapCatalog,
  type RockdevMapSource,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import { RockdevImageryDerivationReceiptSchema } from "./lib/imagery-overview-derivation.js";

// Keep this equal to MAX_GEOSPATIAL_DEPLOYMENT_MANIFEST_BYTES in the release
// build contract. Detailed source/acquisition evidence is intentionally retained
// in the immutable production manifest and can exceed the former 1 MiB bound.
export const MAXIMUM_MANIFEST_BYTES = 8 * 1024 * 1024;
// The immutable full-resolution imagery master may exceed the per-user
// portable-pack ceiling. Portable packs remain independently capped at 8 GiB.
const MAXIMUM_ARTIFACT_BYTES = 64 * 1_073_741_824;
export const ACQUISITION_RANGE_BYTES = 8 * 1024 * 1024;
export const ACQUISITION_MAX_ATTEMPTS = 5;
const ACQUISITION_ATTEMPT_TIMEOUT_MILLISECONDS = 120_000;

const HttpsAcquisitionUrlSchema = z.string().url().superRefine((value, context) => {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "geospatial acquisition URLs must be credential-free HTTPS",
    });
  }
});

const GeospatialArtifactSchema = z.object({
  sourceId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/u),
  acquisitionUrl: HttpsAcquisitionUrlSchema,
  fileName: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.(?:pmtiles|pbf)$/u),
  sha256: Sha256Schema,
  byteSize: z.number().int().positive().max(MAXIMUM_ARTIFACT_BYTES),
}).strict();

export const RockdevGeospatialDeploymentManifestV1Schema = z.object({
  schemaVersion: z.literal(1),
  contract: z.literal("topomare.rockdev.geospatial-deployment.v1"),
  publicMapOrigin: HttpsAcquisitionUrlSchema.refine(
    (value) => new URL(value).origin === value,
    "public map origin must be one exact HTTPS origin",
  ),
  catalog: RockdevMapCatalogSchema,
  artifacts: z.array(GeospatialArtifactSchema).min(1).max(20),
}).strict().superRefine((manifest, context) => {
  validateManifestBindings(manifest, context);
  const imagery = manifest.catalog.sources.find((source) =>
    source.sourceId === "arrabida-ortofotos-2025");
  const artifact = manifest.artifacts.find((candidate) =>
    candidate.sourceId === "arrabida-ortofotos-2025");
  if (imagery?.sourceVersion === "dgt-ortofotos-2025-webp95-z8-19-v2" ||
      artifact?.fileName === "arrabida-ortofotos-2025-v2.pmtiles") {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["schemaVersion"],
      message: "the z8-19 Ortofotos release requires deployment manifest v2 and its receipt",
    });
  }
});

export const RockdevGeospatialDeploymentManifestV2Schema = z.object({
  schemaVersion: z.literal(2),
  contract: z.literal("topomare.rockdev.geospatial-deployment.v2"),
  publicMapOrigin: HttpsAcquisitionUrlSchema.refine(
    (value) => new URL(value).origin === value,
    "public map origin must be one exact HTTPS origin",
  ),
  previousCatalogVersion: z.string().trim().min(1).max(255),
  changedSourceIds: z.array(
    z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,254}$/u),
  ).min(1).max(20),
  catalog: RockdevMapCatalogSchema,
  artifacts: z.array(GeospatialArtifactSchema).min(1).max(20),
  imageryDerivationReceipt: z.object({
    fileName: z.literal("arrabida-ortofotos-2025-v2.receipt.json"),
    sha256: Sha256Schema,
    byteSize: z.number().int().min(2).max(1_048_576),
    receipt: RockdevImageryDerivationReceiptSchema,
  }).strict(),
}).strict().superRefine((manifest, context) => {
  validateManifestBindings(manifest, context);
  const changed = new Set(manifest.changedSourceIds);
  if (changed.size !== manifest.changedSourceIds.length ||
      manifest.catalog.catalogVersion === manifest.previousCatalogVersion ||
      [...changed].some((sourceId) => !manifest.catalog.sources.some((source) =>
        source.sourceId === sourceId))) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["changedSourceIds"],
      message: "changed source IDs must be unique current sources in a new catalog version",
    });
  }
  const receipt = manifest.imageryDerivationReceipt.receipt;
  const source = manifest.catalog.sources.find((candidate) =>
    candidate.sourceId === receipt.output.sourceId);
  const artifact = manifest.artifacts.find((candidate) =>
    candidate.sourceId === receipt.output.sourceId);
  if (!changed.has(receipt.output.sourceId) ||
      receipt.parent.catalogVersion !== manifest.previousCatalogVersion ||
      !source || source.kind !== "COMPOSITE_IMAGERY" ||
      source.sourceVersion !== receipt.output.sourceVersion ||
      source.minimumZoom !== receipt.output.minimumZoom ||
      source.maximumZoom !== receipt.output.maximumZoom ||
      source.archiveSha256 !== receipt.output.sha256 ||
      source.archiveByteSize !== receipt.output.byteSize ||
      !artifact || artifact.fileName !== receipt.output.fileName ||
      artifact.sha256 !== receipt.output.sha256 || artifact.byteSize !== receipt.output.byteSize) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["imageryDerivationReceipt"],
      message: "imagery derivation receipt is not bound to the catalog transition and artifact",
    });
  }
});

type RockdevGeospatialDeploymentManifestV1 = z.infer<
  typeof RockdevGeospatialDeploymentManifestV1Schema
>;
type RockdevGeospatialDeploymentManifestV2 = z.infer<
  typeof RockdevGeospatialDeploymentManifestV2Schema
>;
export type RockdevGeospatialDeploymentManifest = RockdevGeospatialDeploymentManifestV1 |
  RockdevGeospatialDeploymentManifestV2 | RockdevGeospatialDeploymentV3 | RockdevGeospatialDeploymentV4;

export const RockdevGeospatialDeploymentManifestSchema:
z.ZodType<RockdevGeospatialDeploymentManifest, z.ZodTypeDef, unknown> = z.union([
  RockdevGeospatialDeploymentV4Schema,
  RockdevGeospatialDeploymentV3Schema,
  RockdevGeospatialDeploymentManifestV2Schema,
  RockdevGeospatialDeploymentManifestV1Schema,
]);

type ManifestBindingInput = {
  publicMapOrigin: string;
  catalog: RockdevMapCatalog;
  artifacts: Array<z.infer<typeof GeospatialArtifactSchema>>;
};

function validateManifestBindings(manifest: ManifestBindingInput, context: z.RefinementCtx): void {
  const artifacts = new Map(manifest.artifacts.map((artifact) => [artifact.sourceId, artifact]));
  if (artifacts.size !== manifest.artifacts.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["artifacts"],
      message: "geospatial artifact source IDs must be unique",
    });
  }
  for (const [index, source] of manifest.catalog.sources.entries()) {
    if (!isArchiveSource(source)) continue;
    const artifact = artifacts.get(source.sourceId);
    const archiveUrl = new URL(source.archiveUrl);
    if (
      !artifact || artifact.sha256 !== source.archiveSha256 ||
      artifact.byteSize !== source.archiveByteSize ||
      archiveUrl.origin !== manifest.publicMapOrigin ||
      archiveUrl.pathname !== `/maps/${artifact.fileName}`
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["catalog", "sources", index],
        message: "hosted catalog source is not bound to its exact acquisition artifact",
      });
    }
  }
  const archiveIdentities = new Set(manifest.catalog.sources.filter(isArchiveSource)
    .map((source) => source.sourceId));
  if ((manifest.catalog.schemaVersion === 2 || manifest.catalog.schemaVersion === 3) &&
      manifest.catalog.trailRoutingGraph) {
    const graphArtifact = artifacts.get("arrabida-trail-routing");
    const graph = manifest.catalog.trailRoutingGraph;
    if (!graphArtifact || graphArtifact.sha256 !== graph.archiveSha256 ||
        graphArtifact.byteSize !== graph.archiveByteSize ||
        new URL(graph.archiveUrl).origin !== manifest.publicMapOrigin ||
        new URL(graph.archiveUrl).pathname !== `/maps/${graphArtifact.fileName}`) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["catalog", "trailRoutingGraph"],
        message: "routing graph is not bound to its exact acquisition artifact",
      });
    } else archiveIdentities.add("arrabida-trail-routing");
  }
  for (const [index, artifact] of manifest.artifacts.entries()) {
    if (!archiveIdentities.has(artifact.sourceId)) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["artifacts", index, "sourceId"],
        message: "acquisition artifact has no hosted catalog source",
      });
    }
  }
}

function isArchiveSource(source: RockdevMapSource): source is Extract<
  RockdevMapSource,
  { kind: "VECTOR_PMTILES" | "VECTOR_TRAILS_PMTILES" | "RASTER_PMTILES" |
    "COMPOSITE_IMAGERY" | "RASTER_DEM_PMTILES" | "GEOLOGY_RASTER_PMTILES" }
> {
  return source.kind === "VECTOR_PMTILES" || source.kind === "VECTOR_TRAILS_PMTILES" ||
    source.kind === "RASTER_PMTILES" || source.kind === "COMPOSITE_IMAGERY" ||
    source.kind === "RASTER_DEM_PMTILES" || source.kind === "GEOLOGY_RASTER_PMTILES";
}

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
    if (!metadata.isFile() || metadata.size !== expectedBytes) return undefined;
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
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
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength !== expectedLength) {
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
): Promise<void> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const result = await handle.write(
      bytes,
      offset,
      bytes.byteLength - offset,
      position + offset,
    );
    if (result.bytesWritten < 1) throw new Error("geospatial acquisition write made no progress");
    offset += result.bytesWritten;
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
      await writeFully(handle, chunk, byteSize);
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

async function readCurrentCatalog(root: string): Promise<RockdevMapCatalog | undefined> {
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
    return RockdevMapCatalogSchema.parse(JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    ));
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function catalogArtifactBinding(catalog: RockdevMapCatalog, sourceId: string): unknown {
  if(catalog.schemaVersion===4&&catalog.trailRoutingGraph?.contract==="topomare.rockdev.trail-routing-graph.v2") {
    const shard=catalog.trailRoutingGraph.shards.find(s=>s.shardId===sourceId);if(shard)return shard;
  }
  if (sourceId === "arrabida-trail-routing" &&
      (catalog.schemaVersion === 2 || catalog.schemaVersion === 3 || catalog.schemaVersion===4)) {
    return catalog.trailRoutingGraph;
  }
  return catalog.sources.find((source) => source.sourceId === sourceId);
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
  const currentManifest = RockdevGeospatialDeploymentV4Schema.or(RockdevGeospatialDeploymentV3Schema).parse(manifest);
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

async function publishCatalog(root: string, catalog: RockdevMapCatalog): Promise<void> {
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
  // Historical manifests remain readable, but cannot publish active map data.
  manifest = RockdevGeospatialDeploymentV4Schema.or(RockdevGeospatialDeploymentV3Schema).parse(manifest);
  if(manifest.schemaVersion===4)for(const derivation of manifest.nationalDerivations) {
    const {canonicalJson}=await import("@topomare/rockdev-contracts");
    if(createHash("sha256").update(canonicalJson(derivation.receipt)).digest("hex")!==derivation.receiptSha256)throw new Error("national derivation receipt digest mismatch");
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
