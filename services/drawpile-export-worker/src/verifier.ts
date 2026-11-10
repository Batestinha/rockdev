import { spawn } from "node:child_process";
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  randomUUID,
  verify as verifySignature,
} from "node:crypto";
import { constants, createReadStream } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  rm,
  statfs,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  canonicalJson,
  Sha256Schema,
  UuidSchema,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import type { DrawpileExportVerificationClaim } from "./database.js";
import type { DrawpileExportWorkerConfig } from "./config.js";

const NativeArtifactKindSchema = z.enum([
  "RAW_DPREC",
  "ACL_FILTERED_DPREC",
  "DENIED_MESSAGE_AUDIT",
  "DPCS",
  "ORA",
  "PNG",
]);
const ArtifactKindSchema = z.enum([
  ...NativeArtifactKindSchema.options,
  "SIGNED_MANIFEST",
]);
const ArtifactDescriptorSchema = z
  .object({
    id: UuidSchema,
    kind: ArtifactKindSchema,
    fileName: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u),
    sha256: Sha256Schema,
    byteSize: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    mimeType: z.string().min(1).max(255),
  })
  .strict();
const NativeArtifactDescriptorSchema = ArtifactDescriptorSchema.extend({
  kind: NativeArtifactKindSchema,
}).strict();

const BundleSchema = z
  .object({
    id: UuidSchema,
    manifest: z.record(z.unknown()),
    manifestSha256: Sha256Schema,
    bundleSha256: Sha256Schema,
    backgroundBlobSha256: Sha256Schema,
    backgroundPixelSha256: Sha256Schema,
    replayedBackgroundPixelSha256: Sha256Schema,
    rawHistorySha256: Sha256Schema,
    filteredHistorySha256: Sha256Schema,
    deniedMessageCount: z.number().int().nonnegative(),
    deniedMessageAuditSha256: Sha256Schema,
    annotationMessageCount: z.literal(0),
    operatorPutImageCount: z.number().int().nonnegative(),
    untrustedPutImageCount: z.literal(0),
    photoDrawpileLayerId: z.number().int().positive().max(8_388_607),
    photoLayerBottomVerified: z.literal(true),
    activeLineMappingVerified: z.literal(true),
    activeLinePixelCounts: z.record(UuidSchema, z.number().int().nonnegative().safe()),
    routeBrushPolicyVerified: z.literal(true),
    caughtUpIndexEchoVerified: z.literal(true),
    observedAdminDescriptionSha256: Sha256Schema,
    rawRecordingSealSha256: Sha256Schema,
    rawRecordingSealedAt: z.string().datetime({ offset: true }),
    replayToolDigestSha256: Sha256Schema,
    protocolDigestSha256: Sha256Schema,
    aclVerified: z.literal(true),
    replayVerified: z.literal(true),
    verifierServiceId: z.string().min(1).max(255),
    verifierKeyId: z.string().min(1).max(255),
    verificationSignature: z.string().regex(/^[A-Za-z0-9_-]{43,}$/u),
    verifiedAt: z.string().datetime({ offset: true }),
  })
  .strict();

const NativeResultSchema = z
  .object({
    schemaVersion: z.literal(1),
    operation: z.literal("verify-export"),
    status: z.literal("succeeded"),
    bundle: BundleSchema,
    artifacts: z.array(NativeArtifactDescriptorSchema).length(6),
  })
  .strict();

const RuntimeIntegritySchema = z.object({
  schemaVersion: z.literal("rockdev.drawpile-export-runtime-integrity.v1"),
  files: z.tuple([
    z.object({ name: z.literal("native-verifier-cli"), sha256: Sha256Schema }).strict(),
    z.object({ name: z.literal("dprectool"), sha256: Sha256Schema }).strict(),
    z.object({ name: z.literal("drawpile-cmd"), sha256: Sha256Schema }).strict(),
  ]),
  protocolSha256: Sha256Schema,
}).strict();

const ExportProtocolSchema = z.object({
  schemaVersion: z.literal("rockdev.drawpile-export-protocol.v1"),
  operation: z.literal("verify-export"),
  drawpileProtocolVersion: z.literal("25.1"),
  nativePayloadBinding: z.literal("TOPOMARE_DRAWPILE_EXPORT_NATIVE_PAYLOAD_V1"),
  annotationPolicy: z.literal("REJECT_AT_EXPORT"),
  putImagePolicy: z.literal("OPERATOR_ONLY"),
  routeBrushPolicy: z.literal("AUTHENTICATED_ROUTE_BRUSH_ONLY"),
  contributionReplayPolicy: z.literal("ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1"),
  artifactKinds: z.tuple([
    z.literal("RAW_DPREC"),
    z.literal("ACL_FILTERED_DPREC"),
    z.literal("DENIED_MESSAGE_AUDIT"),
    z.literal("DPCS"),
    z.literal("ORA"),
    z.literal("PNG"),
    z.literal("SIGNED_MANIFEST"),
  ]),
}).strict();

const RUNTIME_INTEGRITY_PATH =
  "/app/services/drawpile-export-worker/runtime-integrity-v1.json";
const EXPORT_PROTOCOL_PATH =
  "/app/services/drawpile-export-worker/export-protocol-v1.json";
const DPRECTOOL_PATH = "/usr/local/bin/dprectool";
const DRAWPILE_CMD_PATH = "/usr/local/bin/drawpile-cmd";

export interface StoredVerification {
  bundle: z.infer<typeof BundleSchema>;
  artifacts: Array<{
    id: string;
    kind: z.infer<typeof ArtifactKindSchema>;
    object_key: string;
    sha256: string;
    byte_size: number;
    mime_type: string;
  }>;
}

export class DrawpileExportVerificationError extends Error {
  constructor(readonly failureCode: string) {
    super("Drawpile export verification failed");
  }
}

export async function assertDrawpileExportRuntimeIntegrity(input: {
  manifestPath: string;
  protocolPath: string;
  nativeVerifierPath: string;
  dprectoolPath: string;
  drawpileCmdPath: string;
  expectedManifestSha256: string;
  expectedProtocolSha256: string;
  maximumFileBytes: number;
}): Promise<void> {
  const [manifestFile, protocolFile, nativeVerifier, dprectool, drawpileCmd] = await Promise.all([
    readAndHashSmallJson(input.manifestPath, 65_536),
    readAndHashSmallJson(input.protocolPath, 65_536),
    hashFile(input.nativeVerifierPath, input.maximumFileBytes),
    hashFile(input.dprectoolPath, input.maximumFileBytes),
    hashFile(input.drawpileCmdPath, input.maximumFileBytes),
  ]);
  const manifest = RuntimeIntegritySchema.parse(JSON.parse(manifestFile.text) as unknown);
  ExportProtocolSchema.parse(JSON.parse(protocolFile.text) as unknown);
  const actualFiles = [nativeVerifier.sha256, dprectool.sha256, drawpileCmd.sha256];
  if (
    manifestFile.sha256 !== input.expectedManifestSha256 ||
    protocolFile.sha256 !== input.expectedProtocolSha256 ||
    manifest.protocolSha256 !== input.expectedProtocolSha256 ||
    manifest.files.some((file, index) => file.sha256 !== actualFiles[index]) ||
    [manifestFile, protocolFile, nativeVerifier, dprectool, drawpileCmd]
      .some((file) => (file.mode & 0o022) !== 0) ||
    [nativeVerifier, dprectool, drawpileCmd].some((file) => (file.mode & 0o111) === 0)
  ) {
    throw new Error("Drawpile export runtime integrity mismatch");
  }
}

export class NativeDrawpileExportVerifier {
  readonly #publicKey;

  constructor(private readonly config: Pick<DrawpileExportWorkerConfig,
    | "artifactRoot"
    | "stagingRoot"
    | "recordingRoot"
    | "nativeExecutable"
    | "nativeSha256"
    | "protocolSha256"
    | "signingKey"
    | "signingKeyId"
    | "workerInstanceId"
    | "maximumRecordingBytes"
    | "maximumArtifactBytes"
    | "requestTimeoutMs"
  >) {
    try {
      const privateKey = createPrivateKey(config.signingKey);
      if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("key type");
      this.#publicKey = createPublicKey(privateKey);
    } catch {
      throw new Error("Drawpile export verifier signing key must be Ed25519 PKCS#8");
    }
  }

  async assertRuntime(): Promise<void> {
    const [artifactRoot, recordingRoot] = await Promise.all([
      lstat(this.config.artifactRoot),
      lstat(this.config.recordingRoot),
    ]);
    if (
      !artifactRoot.isDirectory() || (artifactRoot.mode & 0o022) !== 0 ||
      !recordingRoot.isDirectory() || (recordingRoot.mode & 0o022) !== 0
    ) {
      throw new Error("Drawpile export verifier filesystem boundary is invalid");
    }
    if (this.config.stagingRoot) {
      const staging = await lstat(this.config.stagingRoot);
      if (!staging.isDirectory() || (staging.mode & 0o022) !== 0) {
        throw new Error("Drawpile export verifier staging boundary is invalid");
      }
    }
    await assertDrawpileExportRuntimeIntegrity({
      manifestPath: RUNTIME_INTEGRITY_PATH,
      protocolPath: EXPORT_PROTOCOL_PATH,
      nativeVerifierPath: this.config.nativeExecutable,
      dprectoolPath: DPRECTOOL_PATH,
      drawpileCmdPath: DRAWPILE_CMD_PATH,
      expectedManifestSha256: this.config.nativeSha256,
      expectedProtocolSha256: this.config.protocolSha256,
      maximumFileBytes: Math.min(this.config.maximumArtifactBytes, 536_870_912),
    });
  }

  async verify(claim: DrawpileExportVerificationClaim): Promise<StoredVerification> {
    const recordingPath = join(this.config.recordingRoot, claim.cut_recording_file_name);
    if (
      basename(recordingPath) !== claim.cut_recording_file_name ||
      claim.cut_recording_file_name !==
        `.topomare-export-${claim.cut_session_ulid}-${claim.cut_export_nonce}.dprec`
    ) {
      throw new DrawpileExportVerificationError("recording_path_invalid");
    }
    const parent = await chooseStagingParent(this.config, recordingPath);
    try {
      return await this.#verifyIn(claim, recordingPath, parent);
    } catch (error) {
      // A full or failing scratch filesystem must not stall revisions: verify again on the store's filesystem.
      if (parent === this.config.artifactRoot || !(error instanceof DrawpileExportVerificationError)) throw error;
      process.stderr.write(JSON.stringify({ event: "drawpile_export_staging_fallback",
        failureCode: error.failureCode }) + "\n");
      return await this.#verifyIn(claim, recordingPath, this.config.artifactRoot);
    }
  }

  async #verifyIn(
    claim: DrawpileExportVerificationClaim,
    recordingPath: string,
    parent: string,
  ): Promise<StoredVerification> {
    const stagingRoot = await mkdtemp(join(parent, ".verify-"));
    try {
      const result = NativeResultSchema.parse(await this.runNative(claim, recordingPath, stagingRoot));
      this.assertResultBindings(claim, result);
      const artifacts = [];
      for (const descriptor of result.artifacts) {
        artifacts.push(await this.storeArtifact(stagingRoot, descriptor));
      }
      const signedManifestText = canonicalJson({
        schemaVersion: 1,
        manifest: result.bundle.manifest,
        manifestSha256: result.bundle.manifestSha256,
        verifierKeyId: result.bundle.verifierKeyId,
        verificationSignature: result.bundle.verificationSignature,
      });
      const signedManifestBytes = Buffer.from(signedManifestText, "utf8");
      const signedManifestFileName = "signed-manifest.json";
      await writeFile(join(stagingRoot, signedManifestFileName), signedManifestBytes, {
        flag: "wx",
        mode: 0o600,
      });
      artifacts.push(await this.storeArtifact(stagingRoot, {
        id: randomUUID(),
        kind: "SIGNED_MANIFEST",
        fileName: signedManifestFileName,
        sha256: digest(signedManifestText),
        byteSize: signedManifestBytes.length,
        mimeType: "application/json",
      }));
      return { bundle: result.bundle, artifacts };
    } catch (error) {
      if (error instanceof DrawpileExportVerificationError) throw error;
      // Anything else is reported as a rejection; log what it actually was.
      process.stderr.write(JSON.stringify({ event: "drawpile_export_verification_error",
        errorName: error instanceof Error ? error.name : typeof error,
        message: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300) }) + "\n");
      throw new DrawpileExportVerificationError("native_verifier_rejected");
    } finally {
      await rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private assertResultBindings(
    claim: DrawpileExportVerificationClaim,
    result: z.infer<typeof NativeResultSchema>,
  ): void {
    const bundle = result.bundle;
    const history = z.object({
      sessionUlid: z.string(),
      resetStartId: z.number().int(),
      firstHistoryPosition: z.number().int(),
      historyPosition: z.number().int(),
    }).strict().parse(bundle.manifest.historyIndex);
    const kinds = new Set(result.artifacts.map((artifact) => artifact.kind));
    const byKind = new Map(result.artifacts.map((artifact) => [artifact.kind, artifact]));
    const signature = Buffer.from(bundle.verificationSignature, "base64url");
    if (
      kinds.size !== 6 || NativeArtifactKindSchema.options.some((kind) => !kinds.has(kind)) ||
      history.sessionUlid !== claim.cut_session_ulid ||
      history.resetStartId !== claim.cut_reset_start_id ||
      history.firstHistoryPosition !== claim.cut_first_history_position ||
      history.historyPosition !== claim.cut_history_position ||
      bundle.id !== claim.drawing_export_bundle_id ||
      bundle.backgroundBlobSha256 !== claim.background_blob_sha256 ||
      bundle.backgroundPixelSha256 !== claim.background_pixel_sha256 ||
      bundle.replayedBackgroundPixelSha256 !== claim.background_pixel_sha256 ||
      bundle.photoDrawpileLayerId !== claim.photo_drawpile_layer_id ||
      bundle.observedAdminDescriptionSha256 !== claim.expected_admin_description_sha256 ||
      bundle.rawHistorySha256 !== claim.cut_recording_sha256 ||
      bundle.rawRecordingSealSha256 !== claim.cut_recording_sha256 ||
      bundle.rawRecordingSealedAt !== claim.cut_sealed_at ||
      bundle.replayToolDigestSha256 !== this.config.nativeSha256 ||
      bundle.protocolDigestSha256 !== this.config.protocolSha256 ||
      bundle.verifierKeyId !== this.config.signingKeyId ||
      bundle.manifestSha256 !== digest(canonicalJson(bundle.manifest)) ||
      canonicalJson(bundle.activeLinePixelCounts) !==
        canonicalJson(bundle.manifest.activeLinePixelCounts) ||
      byKind.get("RAW_DPREC")?.sha256 !== bundle.rawHistorySha256 ||
      byKind.get("ACL_FILTERED_DPREC")?.sha256 !== bundle.filteredHistorySha256 ||
      byKind.get("DENIED_MESSAGE_AUDIT")?.sha256 !== bundle.deniedMessageAuditSha256 ||
      byKind.get("PNG")?.mimeType !== "image/png" ||
      !verifySignature(
        null,
        Buffer.from(canonicalJson(bundle.manifest), "utf8"),
        this.#publicKey,
        signature,
      )
    ) {
      throw new DrawpileExportVerificationError("verification_binding_conflict");
    }
  }

  private async runNative(
    claim: DrawpileExportVerificationClaim,
    recordingPath: string,
    outputRoot: string,
  ): Promise<unknown> {
    const recording = await open(recordingPath, constants.O_RDONLY | constants.O_NOFOLLOW)
      .catch(() => { throw new DrawpileExportVerificationError("recording_unavailable"); });
    const stat = await recording.stat();
    if (
      !stat.isFile() || stat.size !== claim.cut_recording_byte_size ||
      stat.size > this.config.maximumRecordingBytes
    ) {
      await recording.close();
      throw new DrawpileExportVerificationError("recording_size_invalid");
    }
    const envelope = {
      ...(claim.numbering?{numbering:claim.numbering}:{}),
      schemaVersion: 1,
      operation: "verify-export",
      exportJobId: claim.export_job_id,
      drawingExportBundleId: claim.drawing_export_bundle_id,
      drawingDocumentId: claim.drawing_document_id,
      historyIndex: {
        sessionUlid: claim.cut_session_ulid,
        resetStartId: claim.cut_reset_start_id,
        firstHistoryPosition: claim.cut_first_history_position,
        historyPosition: claim.cut_history_position,
      },
      sealedRecording: {
        exportNonce: claim.cut_export_nonce,
        fileName: claim.cut_recording_file_name,
        byteSize: claim.cut_recording_byte_size,
        sha256: claim.cut_recording_sha256,
        policyBindingSha256: claim.cut_policy_binding_sha256,
        sealedAt: claim.cut_sealed_at,
      },
      background: {
        blobSha256: claim.background_blob_sha256,
        canonicalPixelSha256: claim.background_pixel_sha256,
        photoLayerId: claim.photo_drawpile_layer_id,
      },
      expectedAdminDescriptionSha256: claim.expected_admin_description_sha256,
      retainedLines: claim.line_set.map(({ active: _active, ...line }) => line),
      activeLineIds: claim.line_set.filter((line) => line.active !== false)
        .map((line) => line.lineId),
      attributedContributions: claim.contribution_set,
      annotationPolicy: "REJECT_AT_EXPORT",
      putImagePolicy: "OPERATOR_ONLY",
      replayToolDigestSha256: this.config.nativeSha256,
      protocolDigestSha256: this.config.protocolSha256,
      verifierServiceId: this.config.workerInstanceId,
      verifierKeyId: this.config.signingKeyId,
      outputRoot,
    };
    const child = spawn(this.config.nativeExecutable, ["verify-export"], {
      shell: false,
      detached: true,
      stdio: ["ignore", "pipe", "pipe", "pipe", "pipe", "pipe"],
      env: {
        PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        HOME: outputRoot,
        XDG_CONFIG_HOME: join(outputRoot, "config"),
        XDG_CACHE_HOME: join(outputRoot, "cache"),
      },
    });
    const stdio = child.stdio as unknown as Array<Readable | Writable | null | undefined>;
    const output = collectBounded(child.stdout, 1_048_576);
    const stderrTail = { text: "" };
    const errors = drainBounded(child.stderr, 65_536, stderrTail);
    const writers = Promise.all([
      writeFd(stdio[3] as Writable | null, Buffer.from(JSON.stringify(envelope), "utf8")),
      pipeline(createReadStream(recordingPath, { fd: recording.fd, autoClose: false }), stdio[4] as Writable),
      writeFd(stdio[5] as Writable | null, Buffer.from(this.config.signingKey)),
    ]);
    const exit = new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => signal === null && code !== null ? resolve(code) : reject());
    });
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new DrawpileExportVerificationError("native_verifier_timeout")),
        this.config.requestTimeoutMs);
    });
    try {
      const [code, bytes] = await Promise.race([
        Promise.all([exit, output, errors, writers]).then(([status, stdout]) => [status, stdout] as const),
        deadline,
      ]);
      if (code !== 0) {
        // The native verifier says why on stderr; keep its last lines for the operator.
        process.stderr.write(JSON.stringify({ event: "drawpile_native_verifier_rejected", exitCode: code,
          stderrTail: stderrTail.text.slice(-1_000) }) + "\n");
        throw new DrawpileExportVerificationError("native_verifier_rejected");
      }
      const after = await recording.stat();
      if (
        after.dev !== stat.dev || after.ino !== stat.ino || after.size !== stat.size ||
        after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs
      ) {
        throw new DrawpileExportVerificationError("sealed_recording_changed");
      }
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
    } finally {
      if (timer) clearTimeout(timer);
      try { if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL"); } catch {}
      for (const stream of stdio) stream?.destroy();
      await recording.close().catch(() => undefined);
    }
  }

  private async storeArtifact(
    stagingRoot: string,
    descriptor: z.infer<typeof ArtifactDescriptorSchema>,
  ): Promise<StoredVerification["artifacts"][number]> {
    return storeVerifiedArtifact(this.config.artifactRoot, stagingRoot, descriptor, this.config.maximumArtifactBytes);
  }
}

/** Where a verification stages its native output: the configured scratch filesystem (tmpfs) when it has room
 * for this recording's outputs, otherwise the store's own filesystem. Staging on the store wrote every artifact
 * twice (2026-11-10: ~31 GB a day steady, ~300 GB during a re-render storm). */
export async function chooseStagingParent(
  config: { artifactRoot: string; stagingRoot?: string | undefined },
  recordingPath: string,
): Promise<string> {
  if (!config.stagingRoot) return config.artifactRoot;
  try {
    const [recording, space] = await Promise.all([lstat(recordingPath), statfs(config.stagingRoot)]);
    // Outputs are two recording copies and their text dumps, an ORA, a DPCS, a PNG and the replay tool's own
    // home and caches: eight recordings plus 128 MiB keeps clear of the limit.
    const needed = 8 * recording.size + 134_217_728;
    return space.bavail * space.bsize >= needed ? config.stagingRoot : config.artifactRoot;
  } catch {
    return config.artifactRoot;
  }
}

/** Store one verified artifact in the content-addressed tree. Content that is already stored is not written
 * again (re-rendering an unchanged drawing used to copy every artifact and then discard the copy); the staged
 * file is still read and must match its descriptor. */
export async function storeVerifiedArtifact(
  artifactRoot: string,
  stagingRoot: string,
  descriptor: z.infer<typeof ArtifactDescriptorSchema>,
  maximumArtifactBytes: number,
): Promise<StoredVerification["artifacts"][number]> {
  const sourcePath = join(stagingRoot, descriptor.fileName);
  if (dirname(sourcePath) !== stagingRoot) {
    throw new DrawpileExportVerificationError("artifact_path_invalid");
  }
  const objectKey = `sha256/${descriptor.sha256.slice(0, 2)}/${descriptor.sha256}`;
  const destination = join(artifactRoot, objectKey);
  const stored = {
    id: descriptor.id,
    kind: descriptor.kind,
    object_key: objectKey,
    sha256: descriptor.sha256,
    byte_size: descriptor.byteSize,
    mime_type: descriptor.mimeType,
  };
  const present = await lstat(destination).catch(() => undefined);
  if (present) {
    const staged = await hashFile(sourcePath, maximumArtifactBytes).catch(() => undefined);
    if (!staged || staged.byteSize !== descriptor.byteSize || staged.sha256 !== descriptor.sha256) {
      throw new DrawpileExportVerificationError("artifact_digest_mismatch");
    }
    const existing = present.isFile() && present.size === descriptor.byteSize
      ? await hashFile(destination, maximumArtifactBytes).catch(() => undefined) : undefined;
    if (!existing || existing.sha256 !== descriptor.sha256) {
      throw new DrawpileExportVerificationError("artifact_storage_conflict");
    }
    return stored;
  }
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  const temporary = join(artifactRoot, `.artifact-${randomUUID()}`);
  try {
    const copied = await copyAndHash(sourcePath, temporary, maximumArtifactBytes);
    if (copied.byteSize !== descriptor.byteSize || copied.sha256 !== descriptor.sha256) {
      throw new DrawpileExportVerificationError("artifact_digest_mismatch");
    }
    try {
      await link(temporary, destination);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const existing = await hashFile(destination, maximumArtifactBytes);
      if (existing.byteSize !== descriptor.byteSize || existing.sha256 !== descriptor.sha256) {
        throw new DrawpileExportVerificationError("artifact_storage_conflict");
      }
    }
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
  return stored;
}

async function copyAndHash(sourcePath: string, destinationPath: string, maximumBytes: number) {
  const source = await open(sourcePath, constants.O_RDONLY | constants.O_NOFOLLOW);
  const destination = await open(
    destinationPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  const hash = createHash("sha256");
  let byteSize = 0;
  const buffer = Buffer.allocUnsafe(1_048_576);
  try {
    const stat = await source.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > maximumBytes) {
      throw new DrawpileExportVerificationError("artifact_size_invalid");
    }
    for (;;) {
      const read = await source.read(buffer, 0, buffer.length, null);
      if (read.bytesRead === 0) break;
      byteSize += read.bytesRead;
      if (byteSize > maximumBytes) throw new DrawpileExportVerificationError("artifact_size_invalid");
      const chunk = buffer.subarray(0, read.bytesRead);
      hash.update(chunk);
      let offset = 0;
      while (offset < chunk.length) {
        const written = await destination.write(chunk, offset, chunk.length - offset, null);
        offset += written.bytesWritten;
      }
    }
    await destination.sync();
    return { byteSize, sha256: hash.digest("hex") };
  } finally {
    buffer.fill(0);
    await Promise.allSettled([source.close(), destination.close()]);
  }
}

async function hashFile(path: string, maximumBytes: number) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const hash = createHash("sha256");
  let byteSize = 0;
  const buffer = Buffer.allocUnsafe(1_048_576);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > maximumBytes) throw new Error("file size");
    for (;;) {
      const read = await handle.read(buffer, 0, buffer.length, null);
      if (read.bytesRead === 0) break;
      byteSize += read.bytesRead;
      hash.update(buffer.subarray(0, read.bytesRead));
    }
    const after = await handle.stat();
    if (stat.dev !== after.dev || stat.ino !== after.ino || stat.size !== after.size ||
        stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs) {
      throw new Error("file changed while it was read");
    }
    return { byteSize, sha256: hash.digest("hex"), mode: stat.mode };
  } finally {
    buffer.fill(0);
    await handle.close();
  }
}

async function readAndHashSmallJson(path: string, maximumBytes: number) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size < 2 || before.size > maximumBytes) {
      throw new Error("JSON file size");
    }
    const bytes = await handle.readFile();
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      throw new Error("JSON file changed while it was read");
    }
    return {
      text: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      mode: before.mode,
    };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function collectBounded(stream: Readable | null, maximumBytes: number): Promise<Buffer> {
  if (!stream) return Promise.reject(new Error("missing native stdout"));
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    stream.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maximumBytes) {
        stream.destroy();
        reject(new DrawpileExportVerificationError("native_output_oversized"));
      } else chunks.push(Buffer.from(chunk));
    });
    stream.once("error", reject);
    stream.once("end", () => resolve(Buffer.concat(chunks, total)));
  });
}

function drainBounded(stream: Readable | null, maximumBytes: number, tail?: { text: string }): Promise<void> {
  if (!stream) return Promise.reject(new Error("missing native stderr"));
  return new Promise((resolve, reject) => {
    let total = 0;
    stream.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (tail) tail.text = (tail.text + chunk.toString("utf8")).slice(-2_000);
      if (total > maximumBytes) {
        stream.destroy();
        reject(new DrawpileExportVerificationError("native_error_oversized"));
      }
    });
    stream.once("error", reject);
    stream.once("end", resolve);
  });
}

function writeFd(stream: Writable | null, bytes: Buffer): Promise<void> {
  if (!stream) return Promise.reject(new Error("missing native fd"));
  return new Promise((resolve, reject) => {
    stream.once("error", reject);
    stream.end(bytes, (error?: Error | null) => {
      bytes.fill(0);
      if (error) reject(error); else resolve();
    });
  });
}
