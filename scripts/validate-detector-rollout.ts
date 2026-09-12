import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { canonicalJson, RockdevDetectorSourceV2RegistrationRequestSchema, RockdevDetectorSeedReceiptV2Schema,
  RockdevDetectorWorkerReceiptV4Schema, RockdevDetectorRolloutEvidenceV3Schema,
  type RockdevDetectorSourceV2RegistrationRequest, type RockdevDetectorRolloutEvidenceV3,
  type RockdevDetectorReleaseRun } from "@topomare/rockdev-contracts";

const COPY_BUFFER_BYTES = 8 * 1024 * 1024;
const MAXIMUM_JSON_BYTES = 2 * 1024 * 1024;
const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export type DetectorRolloutStage = "SEEDED" | "FIELD_REVIEW" | "ACTIVE";
interface LocalRolloutEvidence { exactSourceArtifacts: boolean; sourceSeedReceipt: boolean;
  scanReceipt: boolean; shadowReceipt: boolean; automaticReceipt: boolean; }
function invariant(condition: boolean, code: string): asserts condition { if (!condition) throw new Error(code); }

export function validateDetectorRolloutStage(stage: DetectorRolloutStage,
  database: RockdevDetectorRolloutEvidenceV3 | undefined, local: LocalRolloutEvidence): string[] {
  invariant(local.exactSourceArtifacts, "detector_source_artifacts_not_exact");
  invariant(local.sourceSeedReceipt, "detector_source_seed_receipt_missing");
  const checks = ["exact_source_artifacts", "source_seed_receipt"];
  if (stage === "SEEDED") return checks;
  invariant(database !== undefined, "detector_rollout_api_evidence_missing");
  invariant(database.sourceRegistered && database.sourceArtifactsExact && database.sourceApproved && database.sourceCurrent,
    "detector_source_not_current_and_approved");
  invariant(database.scan?.mode === "SHADOW" && database.scan.succeeded && database.scan.candidateCount>0 &&
    database.scan.featureComplete && local.scanReceipt, "detector_field_review_gate_not_met");
  checks.push("approved_current_source","successful_current_scan_receipt","cliff_toe_candidates","complete_features");
  if (stage === "FIELD_REVIEW") return checks;
  invariant(database.active?.shadowEligible === true && database.active.shadow.mode === "SHADOW" && database.active.shadow.succeeded &&
    database.active.automatic?.mode === "AUTO_CREATE" && database.active.automatic.succeeded &&
    database.active.automatic.featureComplete && local.shadowReceipt && local.automaticReceipt, "detector_active_gate_not_met");
  checks.push("current_training_publication","active_model","successful_shadow_receipt","successful_automatic_receipt");
  return checks;
}

function absoluteScopedPath(value: string, label: string): string {
  invariant(isAbsolute(value) && resolve(value) === value && value !== "/", `${label}_invalid`);
  return value;
}

async function readBounded(path: string, maximumBytes = MAXIMUM_JSON_BYTES): Promise<Buffer> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    invariant(metadata.isFile() && metadata.size > 0 && metadata.size <= maximumBytes,
      "detector_rollout_file_invalid");
    return await handle.readFile();
  } finally { await handle.close(); }
}

async function digestFile(
  path: string,
  expectedBytes?: number,
  maximumBytes = 64 * 1_073_741_824,
): Promise<{
  sha256: string;
  byteSize: number;
}> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    invariant(metadata.isFile() && metadata.size > 0 && metadata.size <= maximumBytes &&
      (expectedBytes === undefined || metadata.size === expectedBytes),
    "detector_rollout_artifact_size_mismatch");
    const digest = createHash("sha256");
    const buffer = Buffer.allocUnsafe(COPY_BUFFER_BYTES);
    let position = 0;
    while (position < metadata.size) {
      const length = Math.min(buffer.byteLength, metadata.size - position);
      const read = await handle.read(buffer, 0, length, position);
      invariant(read.bytesRead === length, "detector_rollout_artifact_ended_early");
      digest.update(buffer.subarray(0, length));
      position += length;
    }
    return { sha256: digest.digest("hex"), byteSize: metadata.size };
  } finally { await handle.close(); }
}

export function requiredDetectorSourceTargetFiles(registration: RockdevDetectorSourceV2RegistrationRequest): string[] {
  return [...registration.source.artifacts.map(file => `inputs/${file.fileName}`),
    `inputs/registration-${hash(canonicalJson(registration))}.json`];
}

export async function exactSourceEvidence(dataRoot: string, registrationFile: string) {
  invariant(/^registration-[a-f0-9]{64}\.json$/u.test(registrationFile), "detector_registration_filename_invalid");
  const bytes = await readBounded(join(dataRoot,"inputs",registrationFile),65_536);
  const registration = RockdevDetectorSourceV2RegistrationRequestSchema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(bytes)));
  const registrationSha256 = hash(canonicalJson(registration));
  invariant(registrationFile === `registration-${registrationSha256}.json`, "detector_registration_digest_mismatch");
  const bindings = [];
  let exact = true;
  for (const artifact of registration.source.artifacts) {
    const maximum = artifact.kind === "SOURCE_MANIFEST" ? 16*1_048_576 : artifact.kind === "LAND_AOI" ? 32*1_048_576
      : artifact.kind === "ACCESS_WAYS" ? 512*1_048_576 : 64*1_073_741_824;
    const actual = await digestFile(join(dataRoot,"inputs",artifact.fileName),artifact.byteSize,maximum);
    exact &&= actual.sha256 === artifact.sha256;
    bindings.push({targetFile:`inputs/${artifact.fileName}`,...actual});
  }
  bindings.push({targetFile:`inputs/${registrationFile}`,sha256:hash(bytes),byteSize:bytes.byteLength});
  invariant(new Set(bindings.map(file=>file.targetFile)).size === 5,"detector_source_binding_set_invalid");
  const names = (await readdir(join(dataRoot,"receipts"))).filter(name=>/^source-seed-v2-[a-f0-9]{64}\.json$/u.test(name));
  invariant(names.length<=100,"detector_seed_receipt_count_exceeded");
  let sourceSeedReceipt = false;
  for (const name of names) {
    const receipt = RockdevDetectorSeedReceiptV2Schema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true})
      .decode(await readBounded(join(dataRoot,"receipts",name),65_536))));
    if (receipt.registrationSha256 !== registrationSha256) continue;
    const manifest = {schemaVersion:2,contract:"topomare.rockdev.detector-artifact-seed.v2",kind:"SOURCE",registrationSha256,
      artifacts:receipt.artifacts.map(file=>({sourceFile:file.targetFile.slice(7),targetFile:file.targetFile,sha256:file.sha256,byteSize:file.byteSize}))};
    const manifestSha256 = hash(`${JSON.stringify(manifest)}\n`);
    invariant(receipt.manifestSha256 === manifestSha256 && name === `source-seed-v2-${manifestSha256}.json`,"detector_seed_receipt_digest_mismatch");
    sourceSeedReceipt = canonicalJson(receipt.artifacts)===canonicalJson(bindings);
    if (sourceSeedReceipt) break;
  }
  return {exact,registration,registrationSha256,sourceSeedReceipt};
}

export async function workerReceiptExists(dataRoot: string, run: RockdevDetectorReleaseRun | null | undefined): Promise<boolean> {
  if (!run) return false;
  try {
    const receipt = RockdevDetectorWorkerReceiptV4Schema.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(
      await readBounded(join(dataRoot,"receipts",`${run.jobSha256}.v4.json`),65_536))));
    if (receipt.jobSha256!==run.jobSha256 || receipt.runId!==run.runId || receipt.receiptSha256!==run.receiptSha256) return false;
    const retained = await digestFile(join(dataRoot,"runs",`${run.jobSha256}.v4-run.json`),undefined,64*1_048_576);
    if (retained.sha256!==run.runSha256) return false;
    const generated = await digestFile(join(dataRoot,"runs",`${run.jobSha256}.cliff-toe.json`),undefined,64*1_048_576);
    return generated.sha256 === receipt.generatedCandidateSetSha256;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

async function readToken(path: string): Promise<string> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    invariant(metadata.isFile() && metadata.size >= 32 && metadata.size <= 4_096 &&
      (metadata.mode & 0o077) === 0, "detector_rollout_token_invalid");
    const token = (await handle.readFile("utf8")).trim();
    invariant(token.length >= 32 && !/[\0\r\n]/u.test(token), "detector_rollout_token_invalid");
    return token;
  } finally { await handle.close(); }
}

function exactApiOrigin(value: string): string {
  const url = new URL(value);
  const privateHttp = url.protocol === "http:" &&
    (url.hostname === "api" || url.hostname === "localhost" || url.hostname === "127.0.0.1");
  invariant(
    (url.protocol === "https:" || privateHttp) && url.origin === value &&
      !url.username && !url.password && !url.search && !url.hash,
    "detector_rollout_api_origin_invalid",
  );
  return value;
}

async function boundedJsonResponse(response: Response): Promise<unknown> {
  invariant(response.ok, `detector_rollout_api_rejected:${response.status}`);
  const declared = Number(response.headers.get("content-length") ?? "0");
  invariant(declared <= 64 * 1024, "detector_rollout_api_response_too_large");
  invariant(response.body !== null, "detector_rollout_api_response_missing");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      byteLength += next.value.byteLength;
      if (byteLength > 64 * 1024) {
        await reader.cancel().catch(() => undefined);
        throw new Error("detector_rollout_api_response_too_large");
      }
      chunks.push(next.value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

async function main(): Promise<void> {
  const values = process.argv.slice(2);
  invariant(values.length===10 && values[0]==="--stage" && values[2]==="--data-root" && values[4]==="--registration" &&
    values[6]==="--api-origin" && values[8]==="--token-file", "usage");
  const stage=z.enum(["SEEDED","FIELD_REVIEW","ACTIVE"]).parse(values[1]);
  const dataRoot=absoluteScopedPath(values[3]!,"detector_data_root");
  const source=await exactSourceEvidence(dataRoot,values[5]!);
  const local: LocalRolloutEvidence = {exactSourceArtifacts:source.exact,sourceSeedReceipt:source.sourceSeedReceipt,
    scanReceipt:false,shadowReceipt:false,automaticReceipt:false};
  let database: RockdevDetectorRolloutEvidenceV3 | undefined;
  if (stage!=="SEEDED") {
    const apiOrigin=exactApiOrigin(values[7]!);
    const token=await readToken(absoluteScopedPath(values[9]!,"detector_token_file"));
    database=RockdevDetectorRolloutEvidenceV3Schema.parse(await boundedJsonResponse(await fetch(
      `${apiOrigin}/internal/v3/rockdev/detector-rollout-evidence`,{method:"POST",redirect:"error",
        headers:{authorization:`Bearer ${token}`,"content-type":"application/json"},body:JSON.stringify(source.registration),
        signal:AbortSignal.timeout(30_000)})));
    invariant(database.registrationSha256===source.registrationSha256 && canonicalJson(database.source)===canonicalJson(source.registration.source),
      "detector_rollout_source_binding_mismatch");
    local.scanReceipt=await workerReceiptExists(dataRoot,database.scan);
    if (stage==="ACTIVE") {
      local.shadowReceipt=database.active?.shadow.runId===database.scan?.runId ? local.scanReceipt
        : await workerReceiptExists(dataRoot,database.active?.shadow);
      local.automaticReceipt=await workerReceiptExists(dataRoot,database.active?.automatic);
    }
  }
  const checks=validateDetectorRolloutStage(stage,database,local);
  process.stdout.write(`${JSON.stringify({schemaVersion:3,contract:"topomare.rockdev.detector-rollout-validation.v3",stage,status:"passed",
    registrationSha256:source.registrationSha256,checks,remainingCandidates:database?.active?.remainingCount ?? null,checkedAt:new Date().toISOString()})}\n`);
}
if (process.argv[1] && /^validate-detector-rollout\.[tj]s$/u.test(basename(process.argv[1])) && fileURLToPath(import.meta.url)===resolve(process.argv[1])) await main();
