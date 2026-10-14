import {PipelineYield,PipelineIoGate} from '@topomare/rockdev-contracts/pipeline-io';
import {RawFileHasher, RAW_CHUNK_BYTES, rawIdentity, readRawRecord, saveRawRecord, verifyRawFile,
  type VerifiedRawFile} from '@topomare/rockdev-contracts/native-file';
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  chmod,
  link,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rmdir,
  stat,
  statfs,
  unlink,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import { join,dirname } from "node:path";
import { spawn } from "node:child_process";
import { z } from "zod";
import type {
  RockdevDgtCollectionPolicy,
  RockdevDgtInventoryItem,
} from "@topomare/rockdev-contracts";
import type { DgtProviderSession, InventoryMeasurement, RefreshedItem } from "./provider.js";
import { evidenceSha256, reviewedDownloadPolicy } from "./provider.js";
import { safeOpenStream, SafeNetworkError } from "./safe-network.js";

export const MAXIMUM_DGT_FILE_BYTES = 64 * 1_073_741_824;
export const MAXIMUM_DGT_JOB_BYTES = 128 * 1_073_741_824;
export const DGT_STORAGE_RESERVE_BYTES = 128 * 1_073_741_824;
const ioGate=new PipelineIoGate();
const SYNC_INTERVAL_BYTES = 16 * 1_048_576;
const ResumeSchema = z.object({
  schemaVersion: z.literal(1),
  validatorKind: z.enum(["ETAG", "LAST_MODIFIED"]),
  validator: z.string().min(1).max(4_096),
  totalBytes: z.number().int().positive().max(MAXIMUM_DGT_FILE_BYTES),
}).strict();
const PreviewCheckpointSchema = z.object({
  schemaVersion: z.literal(1),
  previewId: z.string().uuid(),
  bindingSha256: z.string().regex(/^[a-f0-9]{64}$/u),
  measurements: z.array(z.object({
    collectionId: z.string().min(1).max(255),
    itemId: z.string().min(1).max(255),
    assetKey: z.string().min(1).max(255),
    stableMetadataSha256: z.string().regex(/^[a-f0-9]{64}$/u),
    estimatedBytes: z.number().int().positive().max(MAXIMUM_DGT_FILE_BYTES),
  }).strict()).max(5_000),
}).strict();

export class DgtStorageError extends Error {
  constructor(
    readonly code:
      | "storage_exhausted"
      | "unsafe_storage"
      | "download_failed"
      | "provider_unavailable"
      | "range_mismatch"
      | "validator_missing"
      | "validator_drift"
      | "file_limit"
      | "gdal_rejected" | "pdal_rejected",
    message: string,
    readonly requiredBytes=0,
  ) { super(message); }
}

export interface ResponseValidator {
  kind: "ETAG" | "LAST_MODIFIED";
  value: string;
}

function scalarHeader(
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined {
  const value = headers[name];
  return Array.isArray(value) ? (value.length === 1 ? value[0] : undefined) : value;
}

export function responseValidator(
  headers: Readonly<Record<string, string | string[] | undefined>>,
): ResponseValidator {
  const etag = scalarHeader(headers, "etag");
  if (etag && etag.length <= 4_096 && !etag.startsWith("W/") && !/[\r\n]/u.test(etag)) {
    return { kind: "ETAG", value: etag };
  }
  const modified = scalarHeader(headers, "last-modified");
  if (modified && modified.length <= 256 && Number.isFinite(Date.parse(modified)) && !/[\r\n]/u.test(modified)) {
    return { kind: "LAST_MODIFIED", value: modified };
  }
  throw new DgtStorageError("validator_missing", "download response has no strong resume validator");
}

export function validateRangeResponse(
  status: number,
  headers: Readonly<Record<string, string | string[] | undefined>>,
  offset: number,
  expected?: { totalBytes: number; validator: ResponseValidator },
): { totalBytes: number; validator: ResponseValidator; responseBytes: number } {
  if ([408,425,429].includes(status) || status >= 500 && status <= 599) {
    throw new DgtStorageError("provider_unavailable", "download provider is temporarily unavailable");
  }
  const validator = responseValidator(headers);
  const contentLength = scalarHeader(headers, "content-length");
  if (!contentLength || !/^[1-9][0-9]*$/u.test(contentLength)) {
    throw new DgtStorageError("range_mismatch", "download response has no exact content length");
  }
  const responseBytes = Number(contentLength);
  if (!Number.isSafeInteger(responseBytes)) {
    throw new DgtStorageError("file_limit", "download response length is not safe");
  }
  let totalBytes: number;
  if (offset === 0 && status === 200) {
    totalBytes = responseBytes;
  } else if (offset > 0 && status === 206) {
    const contentRange = scalarHeader(headers, "content-range");
    const match = /^bytes ([0-9]+)-([0-9]+)\/([0-9]+)$/u.exec(contentRange ?? "");
    if (!match || Number(match[1]) !== offset || Number(match[2]) + 1 !== Number(match[3]) ||
        Number(match[2]) - Number(match[1]) + 1 !== responseBytes) {
      throw new DgtStorageError("range_mismatch", "download response range is not exact");
    }
    totalBytes = Number(match[3]);
  } else {
    throw new DgtStorageError("range_mismatch", "download server did not honor the exact range");
  }
  if (!Number.isSafeInteger(totalBytes) || totalBytes < 1 || totalBytes > MAXIMUM_DGT_FILE_BYTES) {
    throw new DgtStorageError("file_limit", "download exceeds 64 GiB");
  }
  if (expected && (expected.totalBytes !== totalBytes ||
      expected.validator.kind !== validator.kind || expected.validator.value !== validator.value)) {
    throw new DgtStorageError("validator_drift", "download validator changed during resume");
  }
  return { totalBytes, validator, responseBytes };
}

export function providerRetryDelayMilliseconds(attempt: number): number {
  if (!Number.isInteger(attempt) || attempt < 0 || attempt > 3) {
    throw new DgtStorageError("download_failed", "download retry attempt is outside its bound");
  }
  return [5_000, 10_000, 30_000, 60_000][attempt]!;
}

async function validateDirectory(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    if (!metadata.isDirectory() || metadata.uid !== process.getuid?.() || (metadata.mode & 0o077) !== 0) {
      throw new DgtStorageError("unsafe_storage", "acquisition storage must be owner-private");
    }
  } finally { await handle.close(); }
}

export async function prepareStorage(root: string): Promise<void> {
  await validateDirectory(root);
  for (const directory of ["staging", "objects", "preview-checkpoints"]) {
    const path = join(root, directory);
    await mkdir(path, { mode: 0o700, recursive: true });
    await validateDirectory(path);
  }
}

function previewCheckpointPaths(root: string, previewId: string): { path: string; temporary: string } {
  if (!/^[a-f0-9-]{36}$/u.test(previewId)) {
    throw new DgtStorageError("unsafe_storage", "unsafe preview checkpoint identity");
  }
  const path = join(root, "preview-checkpoints", `${previewId}.json`);
  return { path, temporary: `${path}.new` };
}

export async function readPreviewCheckpoint(
  root: string,
  previewId: string,
  bindingSha256: string,
): Promise<InventoryMeasurement[]> {
  const { path, temporary } = previewCheckpointPaths(root, previewId);
  await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile() || metadata.size < 2 || metadata.size > 8 * 1_048_576 ||
          metadata.uid !== process.getuid?.() || (metadata.mode & 0o077) !== 0) {
        throw new DgtStorageError("unsafe_storage", "preview checkpoint must be an owner-private regular file");
      }
      const checkpoint = PreviewCheckpointSchema.parse(JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile()),
      ));
      return checkpoint.previewId === previewId && checkpoint.bindingSha256 === bindingSha256
        ? checkpoint.measurements : [];
    } finally { await handle.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export async function writePreviewCheckpoint(
  root: string,
  previewId: string,
  bindingSha256: string,
  measurements: readonly InventoryMeasurement[],
): Promise<void> {
  const value = PreviewCheckpointSchema.parse({
    schemaVersion: 1, previewId, bindingSha256, measurements,
  });
  const { path, temporary } = previewCheckpointPaths(root, previewId);
  await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  await writeFile(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
}

export async function removePreviewCheckpoint(root: string, previewId: string): Promise<void> {
  const { path, temporary } = previewCheckpointPaths(root, previewId);
  for (const target of [temporary, path]) await unlink(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
}

export async function assertCapacity(root: string, remainingBoundedBytes: number): Promise<void> {
  if (!Number.isSafeInteger(remainingBoundedBytes) || remainingBoundedBytes < 0 ||
      remainingBoundedBytes > MAXIMUM_DGT_JOB_BYTES) {
    throw new DgtStorageError("file_limit", "remaining acquisition bound is invalid");
  }
  // Aggregate quota has already been reserved through the database before this
  // file is opened. The local check protects this filesystem's actual free space.
  await assertDiskReserve(root,remainingBoundedBytes);
}

async function assertDiskReserve(root:string,remainingBoundedBytes:number):Promise<void> {
  const filesystem = await statfs(root, { bigint: true });
  const free=filesystem.bavail*filesystem.bsize-BigInt(remainingBoundedBytes);
  if (free < BigInt(DGT_STORAGE_RESERVE_BYTES) || free*4n<filesystem.blocks*filesystem.bsize) {
    const required=Number((BigInt(DGT_STORAGE_RESERVE_BYTES)>filesystem.blocks*filesystem.bsize/4n
      ?BigInt(DGT_STORAGE_RESERVE_BYTES):filesystem.blocks*filesystem.bsize/4n)-free);
    throw new DgtStorageError("storage_exhausted", "storage cannot preserve its free-space reserve",Math.max(1,required));
  }
}

export interface DownloadResult {
  path: string;
  byteSize: number;
  contentSha256: string;
  validator: ResponseValidator;
  chunks: string[];
}

async function readResume(path: string): Promise<z.infer<typeof ResumeSchema> | undefined> {
  try {
    const metadata = await stat(path, { bigint: false });
    if (!metadata.isFile() || metadata.size < 2 || metadata.size > 8_192 ||
        metadata.uid !== process.getuid?.() || (metadata.mode & 0o077) !== 0) {
      throw new DgtStorageError("unsafe_storage", "resume evidence is not an owner-private regular file");
    }
    return ResumeSchema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path))));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function writeResume(path: string, value: z.infer<typeof ResumeSchema>): Promise<void> {
  const temporary = `${path}.new`;
  await writeFile(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
}

async function hashPrefix(handle: FileHandle, size: number): Promise<RawFileHasher> {
  const hash = new RawFileHasher();
  const buffer = Buffer.allocUnsafe(4 * 1_048_576);
  let offset = 0;
  while (offset < size) {
    if(!ioGate.allowed('bulk'))throw new PipelineYield();
    const length = Math.min(buffer.length, size - offset);
    const read = await handle.read(buffer, 0, length, offset);
    if (read.bytesRead !== length) throw new DgtStorageError("unsafe_storage", "staging file changed while hashing");
    hash.update(buffer.subarray(0, length));
    offset += length;
  }
  return hash;
}

function itemPaths(root: string, jobId: string, ordinal: number) {
  if (!/^[a-f0-9-]{36}$/u.test(jobId) || !Number.isInteger(ordinal) || ordinal < 0 || ordinal > 4_999) {
    throw new DgtStorageError("unsafe_storage", "unsafe staging identity");
  }
  const directory = join(root, "staging", jobId);
  return {
    directory,
    part: join(directory, `${ordinal}.part`),
    resume: join(directory, `${ordinal}.resume.json`),
  };
}

export function stagingFilePath(root: string, jobId: string, ordinal: number): string {
  return itemPaths(root, jobId, ordinal).part;
}

export async function hasResumableStagingBytes(
  root: string,
  jobId: string,
  ordinal: number,
): Promise<boolean> {
  const path = stagingFilePath(root, jobId, ordinal);
  let handle: FileHandle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new DgtStorageError("unsafe_storage", "staging item cannot be inspected safely");
  }
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.uid !== process.getuid?.() ||
        (metadata.mode & 0o077) !== 0 || metadata.size > MAXIMUM_DGT_FILE_BYTES) {
      throw new DgtStorageError("unsafe_storage", "staging item is not owner-private and bounded");
    }
    return metadata.size > 0;
  } finally {
    await handle.close();
  }
}

async function verifyFile(
  path: string,
  byteSize: number,
  sha256: string,
  requireReadOnly = false,
): Promise<boolean> {
  let handle: FileHandle;
  try { handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw new DgtStorageError("unsafe_storage", "stored object cannot be opened safely");
  }
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size !== byteSize || before.uid !== process.getuid?.() ||
        (requireReadOnly && (before.mode & 0o222) !== 0)) return false;
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    const after = await handle.stat();
    return before.dev === after.dev && before.ino === after.ino && before.size === after.size &&
      before.mtimeMs === after.mtimeMs && digest.digest("hex") === sha256;
  } finally { await handle.close(); }
}

export async function verifyPublishedObject(
  root: string,
  objectKey: string,
  byteSize: number,
  sha256: string,
): Promise<boolean> {
  if (objectKey !== `sha256/${sha256.slice(0, 2)}/${sha256}` ||
      !/^[a-f0-9]{64}$/u.test(sha256)) return false;
  try {
    await verifyRawFile(join(root, 'objects', objectKey), {byteSize, sha256}, {
      shouldYield:()=>!ioGate.allowed('bulk'),
      recordDirectories: [join(root, 'objects', 'verification')], writeDirectory: join(root, 'objects', 'verification'),
    });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    if ((error as NodeJS.ErrnoException).code === 'WORK_YIELD') throw new PipelineYield();
    throw error;
  }
}

export async function verifyStagingObject(
  root: string,
  jobId: string,
  ordinal: number,
  byteSize: number,
  sha256: string,
): Promise<string> {
  const path = stagingFilePath(root, jobId, ordinal);
  if (!await verifyFile(path, byteSize, sha256)) {
    throw new DgtStorageError("unsafe_storage", "validated staging object is missing or changed");
  }
  return path;
}

export async function purgeRetainedStaging(root: string, jobId: string, shouldYield=()=>false): Promise<void> {
  const paths = itemPaths(root, jobId, 0);
  let names: string[];
  try {
    await validateDirectory(paths.directory);
    names = await readdir(paths.directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const deadline=Date.now()+240_000;
  for (const name of names.sort()) {
    if(shouldYield()||Date.now()>=deadline)throw new PipelineYield();
    if (!/^(?:[0-9]|[1-9][0-9]{1,2}|[1-4][0-9]{3})\.(?:part|resume\.json(?:\.new)?)$/u.test(name)) {
      throw new DgtStorageError("unsafe_storage", "retained staging directory has an unexpected entry");
    }
    const candidate = join(paths.directory, name);
    const handle = await open(candidate, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => {
      throw new DgtStorageError("unsafe_storage", "retained staging entry cannot be opened safely");
    });
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile() || metadata.uid !== process.getuid?.() || (metadata.mode & 0o077) !== 0 ||
          metadata.size > MAXIMUM_DGT_FILE_BYTES) {
        throw new DgtStorageError("unsafe_storage", "retained staging entry is unsafe");
      }
    } finally {
      await handle.close();
    }
    await unlink(candidate);
  }
  await rmdir(paths.directory);
}

export async function downloadItem(input: {
  root: string;
  jobId: string;
  item: RockdevDgtInventoryItem;
  refreshed: RefreshedItem;
  policy: RockdevDgtCollectionPolicy;
  session: DgtProviderSession;
  remainingBoundedBytes: number;
  onProgress?: () => Promise<void>;
  shouldYield?:()=>boolean;
}): Promise<DownloadResult> {
  if(input.shouldYield?.())throw new PipelineYield();
  const paths = itemPaths(input.root, input.jobId, input.item.ordinal);
  await mkdir(paths.directory, { recursive: false, mode: 0o700 }).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  await validateDirectory(paths.directory);
  await assertCapacity(input.root, input.remainingBoundedBytes);
  let handle: FileHandle;
  try {
    handle = await open(paths.part, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
  } catch {
    throw new DgtStorageError("unsafe_storage", "staging item cannot be opened safely");
  }
  try {
    let metadata = await handle.stat();
    if (!metadata.isFile() || metadata.uid !== process.getuid?.() || (metadata.mode & 0o077) !== 0 ||
        metadata.size > MAXIMUM_DGT_FILE_BYTES) {
      throw new DgtStorageError("unsafe_storage", "staging item is not a bounded owner-private file");
    }
    let resume = await readResume(paths.resume);
    if (metadata.size > 0 && !resume) {
      throw new DgtStorageError("unsafe_storage", "non-empty staging item has no validator evidence");
    }
    if (resume && metadata.size > resume.totalBytes) {
      throw new DgtStorageError("unsafe_storage", "staging item exceeds its validator-bound length");
    }
    const hash = await hashPrefix(handle, metadata.size);
    for (let attempt = 0; attempt < 5 && (!resume || metadata.size < resume.totalBytes); attempt += 1) {
      const offset = metadata.size;
      const resolver = input.session.resolver();
      let response: Awaited<ReturnType<typeof safeOpenStream>> | undefined;
      try {
        const downloadPolicy = reviewedDownloadPolicy(input.policy);
        response = await safeOpenStream(input.refreshed.href, {
          method: "GET",
          headers: offset > 0 && resume
            ? { range: `bytes=${offset}-`, "if-range": resume.validator }
            : { accept: input.policy.collectionKey === "LIDAR_LAZ"
              ? "application/vnd.laszip,application/octet-stream" : "image/tiff,application/octet-stream" },
          policy: downloadPolicy,
          redirectPolicy: downloadPolicy,
          cookieJar: input.session.cookieJar(),
          pacer: input.session.pacer(),
          ...(resolver ? { resolver } : {}),
          timeoutMs: 180_000,
        });
        const totalDeadline=setTimeout(()=>response?.stream.destroy(new DgtStorageError("download_failed","download exceeded its total time limit")),20*60*1000);
        response.stream.once("close",()=>clearTimeout(totalDeadline));
        const responseFacts = validateRangeResponse(response.status, response.headers, offset,
          resume ? {
            totalBytes: resume.totalBytes,
            validator: { kind: resume.validatorKind, value: resume.validator },
          } : undefined);
        if (input.item.estimatedBytes !== MAXIMUM_DGT_FILE_BYTES &&
            input.item.estimatedBytes !== responseFacts.totalBytes) {
          throw new DgtStorageError("range_mismatch", "download length differs from frozen inventory");
        }
        if (!resume) {
          resume = ResumeSchema.parse({
            schemaVersion: 1,
            validatorKind: responseFacts.validator.kind,
            validator: responseFacts.validator.value,
            totalBytes: responseFacts.totalBytes,
          });
          await writeResume(paths.resume, resume);
        }
        await assertCapacity(input.root,
          Math.max(0, input.remainingBoundedBytes - offset));
        await input.onProgress?.();
        let unsynced = 0;
        for await (const rawChunk of response.stream) {
          if(input.shouldYield?.()){await handle.datasync();throw new PipelineYield();}
          const chunk = Buffer.from(rawChunk as Uint8Array);
          if (metadata.size + chunk.length > responseFacts.totalBytes ||
              metadata.size + chunk.length > MAXIMUM_DGT_FILE_BYTES) {
            throw new DgtStorageError("file_limit", "provider streamed beyond the exact file length");
          }
          let written = 0;
          while (written < chunk.length) {
            const result = await handle.write(chunk, written, chunk.length - written, metadata.size);
            if (result.bytesWritten < 1) throw new DgtStorageError("download_failed", "staging write made no progress");
            hash.update(chunk.subarray(written, written + result.bytesWritten));
            written += result.bytesWritten;
            metadata = { ...metadata, size: metadata.size + result.bytesWritten };
            unsynced += result.bytesWritten;
          }
          if (unsynced >= SYNC_INTERVAL_BYTES) {
            await handle.datasync();
            // The single host heavy-work lock protects the complete byte reservation
            // checked before this bounded response. Check disk pressure during writes
            // without walking every retained geodata file for each 16 MiB chunk.
            await assertDiskReserve(input.root, Math.max(0, input.remainingBoundedBytes - metadata.size));
            await input.onProgress?.();
            unsynced = 0;
          }
        }
        await handle.datasync();
      } catch (error) {
        // IncomingMessage emits plain ECONNRESET/premature-close errors after
        // headers have arrived. Keep these transport failures resumable too;
        // never reclassify a filesystem, validator or bounds error this way.
        if(response?.stream.errored===error&&!(error instanceof DgtStorageError)&&!(error instanceof SafeNetworkError))
          error=new SafeNetworkError('transport_failed','provider response stream failed');
        response?.stream.destroy();
        if(error instanceof PipelineYield)throw error;
        if(error instanceof SafeNetworkError&&!['timeout','transport_failed'].includes(error.code))throw error;
        if (error instanceof DgtStorageError) {
          if (error.code !== "provider_unavailable" || attempt === 4) throw error;
          await input.onProgress?.();
          await new Promise((resolve) => setTimeout(resolve, providerRetryDelayMilliseconds(attempt)));
          await input.onProgress?.();
        }
        if (attempt === 4) {
          if(error instanceof SafeNetworkError)throw error;
          throw new DgtStorageError("download_failed", "download failed after five attempts");
        }
      }
      metadata = await handle.stat();
    }
    if (!resume || metadata.size !== resume.totalBytes) {
      throw new DgtStorageError("download_failed", "download did not complete after five attempts");
    }
    const verified = hash.finish();
    return {
      path: paths.part,
      byteSize: metadata.size,
      contentSha256: verified.sha256,
      chunks: verified.chunks,
      validator: { kind: resume.validatorKind, value: resume.validator },
    };
  } finally { await handle.close(); }
}

const GdalDocumentSchema = z.object({
  driverShortName: z.literal("GTiff"),
  size: z.tuple([
    z.number().int().min(1).max(100_000),
    z.number().int().min(1).max(100_000),
  ]),
  coordinateSystem: z.object({ wkt: z.string().min(1).max(2 * 1_048_576) }).passthrough(),
  bands: z.array(z.object({
    band: z.number().int().positive(),
    type: z.string().min(1).max(64),
    colorInterpretation: z.string().min(1).max(64).optional(),
  }).passthrough()).min(1).max(8),
}).passthrough();

export async function validateGeoTiff(
  gdalinfo: string,
  path: string,
  profile: RockdevDgtCollectionPolicy["gdalProfile"],
  onNative?: (metadata: NonNullable<VerifiedRawFile['native']>) => void,
): Promise<string> {
  const pointCloud=profile==='DGT_LAZ_14_V1';
  // Staged downloads deliberately use .part names. Select the reviewed reader
  // explicitly instead of relying on PDAL's filename extension inference.
  const child = spawn(pointCloud?join(dirname(gdalinfo),'pdal'):gdalinfo, pointCloud?["info","--driver","readers.las","--metadata",path]:["-json", "-noct", path], {
    stdio: ["ignore", "pipe", "ignore"],
    env: {
      PATH: "/usr/bin:/bin", LANG: "C.UTF-8", LC_ALL: "C.UTF-8",
      // PDAL's local-file reader initializes Arbiter, which requires the
      // container's existing home location even for an absolute local path.
      // Preserve only this non-secret setting, not the worker's credentials.
      ...(pointCloud ? { HOME: '/tmp' } : {}),
    },
  });
  const chunks: Buffer[] = [];
  let bytes = 0;
  child.stdout.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > 2 * 1_048_576) child.kill("SIGKILL");
    else chunks.push(chunk);
  });
  const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
  const exitCode = await new Promise<number | null>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  }).finally(() => clearTimeout(timer));
  if (exitCode !== 0 || bytes < 2 || bytes > 2 * 1_048_576) {
    throw new DgtStorageError(pointCloud?"pdal_rejected":"gdal_rejected", pointCloud?"PDAL rejected the downloaded LAZ object":"GDAL rejected the downloaded object");
  }
  let raw: unknown;
  try { raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw new DgtStorageError(pointCloud?"pdal_rejected":"gdal_rejected", pointCloud?"PDAL produced invalid LAZ metadata":"GDAL produced invalid JSON"); }
  if (!pointCloud) return validateGeoTiffDocument(raw, profile);
  const metadataSha256 = validateLazDocument(raw);
  const m = (raw as {metadata: {count: number; minx: number; miny: number; maxx: number; maxy: number}}).metadata;
  onNative?.({profile, metadataSha256, pointCount: m.count, metricBounds: [m.minx,m.miny,m.maxx,m.maxy],
    nativeCrs: 'EPSG:3763', pointFormat: 8, lasVersion: '1.4', compressed: true});
  return metadataSha256;
}

export function validateLazDocument(raw:unknown):string{
  const document=z.object({metadata:z.object({
    major_version:z.literal(1),minor_version:z.literal(4),dataformat_id:z.literal(8),compressed:z.literal(true),
    count:z.number().int().positive().max(50_000_000),
    minx:z.number().finite(),miny:z.number().finite(),minz:z.number().finite(),maxx:z.number().finite(),maxy:z.number().finite(),maxz:z.number().finite(),
    scale_x:z.number().positive().max(.01),scale_y:z.number().positive().max(.01),scale_z:z.number().positive().max(.01),
    srs:z.object({wkt:z.string().min(1).max(2*1024**2)}).passthrough(),
  }).passthrough()}).passthrough().safeParse(raw);
  if(!document.success)throw new DgtStorageError('pdal_rejected','Raw LiDAR must match the reviewed compressed LAS 1.4 point-format-8 profile');
  const m=document.data.metadata;
  if(!/(?:ID|AUTHORITY)\["EPSG",\s*"?3763"?\]/u.test(m.srs.wkt)||m.maxx<=m.minx||m.maxy<=m.miny||m.maxz<m.minz||
    (m.maxx-m.minx)*(m.maxy-m.miny)>4_000_000||m.maxz-m.minz>3000)
    throw new DgtStorageError('pdal_rejected','Raw LiDAR has an unreviewed CRS or unbounded spatial extent');
  return evidenceSha256({profile:'DGT_LAZ_14_V1',metadata:m});
}

/** Shared by the actual gdalinfo subprocess boundary and exact metadata tests.
 * DGT's reviewed five-band product puts NIR fourth and alpha fifth; it is not
 * an arbitrary multispectral input or a four-band image with NIR as alpha. */
export function validateGeoTiffDocument(raw: unknown, profile: RockdevDgtCollectionPolicy["gdalProfile"]): string {
  const parsed = GdalDocumentSchema.safeParse(raw);
  if (!parsed.success) throw new DgtStorageError("gdal_rejected", "GDAL metadata does not match a bounded GeoTIFF profile");
  const document = parsed.data;
  if (!/ID\["EPSG",3763\]/u.test(document.coordinateSystem.wkt) ||
      document.bands.some((band, index) => band.band !== index + 1)) {
    throw new DgtStorageError("gdal_rejected", "GeoTIFF does not use the reviewed EPSG:3763 profile");
  }
  if (profile === "DGT_MDT_50CM_GEOTIFF_V1" && document.bands.length !== 1) {
    throw new DgtStorageError("gdal_rejected", "MDT GeoTIFF must have one elevation band");
  }
  const colors = document.bands.map((band) => band.colorInterpretation).join(",");
  if (profile === "DGT_ORTOS_2025_GEOTIFF_V1" &&
      (!["Red,Green,Blue", "Red,Green,Blue,Alpha", "Red,Green,Blue,NIR", "Red,Green,Blue,NIR,Alpha"].includes(colors) ||
       document.bands.some((band) => band.type !== "Byte"))) {
    throw new DgtStorageError("gdal_rejected", "orthophoto GeoTIFF has an unreviewed band profile");
  }
  return evidenceSha256({ profile, document: {
    driverShortName: document.driverShortName,
    size: document.size,
    crs: "EPSG:3763",
    bands: document.bands.map((band) => ({ band: band.band, type: band.type, colorInterpretation: band.colorInterpretation ?? null })),
    ...(profile === "DGT_ORTOS_2025_GEOTIFF_V1" ? {
      rgbBands: [1, 2, 3], alphaBand: document.bands.at(-1)?.colorInterpretation === "Alpha" ? document.bands.length : null,
      ignoredBands: document.bands[3]?.colorInterpretation === "NIR" ? [4] : [],
    } : {}),
  } });
}

export async function publishContentAddressed(
  root: string,
  stagingPath: string,
  sha256: string,
  byteSize: number,
  verified?: {chunks: string[]; native?: VerifiedRawFile['native']},
): Promise<{ objectKey: string; objectPath: string; deduplicated: boolean }> {
  if (!/^[a-f0-9]{64}$/u.test(sha256)) throw new DgtStorageError("unsafe_storage", "content digest is invalid");
  const prefixRoot = join(root, "objects", "sha256");
  const digestRoot = join(prefixRoot, sha256.slice(0, 2));
  for (const directory of [prefixRoot, digestRoot]) {
    await mkdir(directory, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  }
  await validateDirectory(prefixRoot);
  await validateDirectory(digestRoot);
  const objectPath = join(digestRoot, sha256);
  let deduplicated = false;
  // Make the inode immutable to the unprivileged agent before publishing its
  // content-addressed name. The hard link and staging name share this mode.
  await chmod(stagingPath, 0o400);
  try { await link(stagingPath, objectPath); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    deduplicated = true;
    const existing = await stat(objectPath);
    if (!existing.isFile() || existing.size !== byteSize || existing.uid !== process.getuid?.()) {
      throw new DgtStorageError("unsafe_storage", "content-addressed object conflicts with publication");
    }
    if (!await verifyPublishedObject(root, `sha256/${sha256.slice(0,2)}/${sha256}`, byteSize, sha256)) {
      throw new DgtStorageError("unsafe_storage", "content-addressed object digest conflicts");
    }
  }
  // The hard-linked object remains immutable; removing the staging name does not remove its bytes.
  await unlink(stagingPath);
  await unlink(`${stagingPath.slice(0, -".part".length)}.resume.json`).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  const records = join(root, 'objects', 'verification');
  const handle = await open(objectPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    await handle.sync();
    const identity = rawIdentity(await handle.stat({bigint: true}));
    const retained = deduplicated ? await readRawRecord(records, sha256) : undefined;
    if (verified || retained) await saveRawRecord(records, {
      contract: 'topomare.rockdev.verified-raw-file.v1', sha256, byteSize, identity,
      chunkBytes: RAW_CHUNK_BYTES, chunks: (verified ?? retained)!.chunks,
      verifiedAt: retained?.verifiedAt ?? new Date().toISOString(),
      ...((verified?.native ?? retained?.native) ? {native: (verified?.native ?? retained?.native)!} : {}),
    });
  } finally {await handle.close();}
  const directory = await open(digestRoot, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {await directory.sync();} finally {await directory.close();}
  return { objectKey: `sha256/${sha256.slice(0, 2)}/${sha256}`, objectPath, deduplicated };
}
