#!/usr/bin/env node

import { spawn } from "node:child_process";
import {
  createHash,
  createPrivateKey,
  randomUUID,
  sign,
} from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { lstat, open, readFile, rename } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import { canonicalJson,BoulderNumberingContextSchema,type BoulderNumberingContext,type DrawingRenderedPresentation } from "@topomare/rockdev-contracts";
import { decodeCanonicalImage } from "@topomare/rockdev-pixel-decoder";
import sharp from "sharp";
import { applyFeatureTierUpdate, hasAllowedFeatureTiers } from "./feature-policy.js";
import {activeRouteNumbers,DEFAULT_ROUTE_COLOR,ROUTE_PALETTE,routeInkColor,blendRouteInk,paintRoute,routeBottomAnchor,routeLabelsSvg,sampleRouteInk,
  type RouteLabel} from "./topo-presentation.js";

const MAXIMUM_ENVELOPE_BYTES = 1_048_576;
const MAXIMUM_RECORDING_BYTES = 536_870_912;
const MAXIMUM_TOOL_DIAGNOSTIC_BYTES = 65_536;
const MAXIMUM_TEXT_HISTORY_BYTES = 536_870_912;
const MAXIMUM_ARCHIVE_ENTRY_BYTES = 536_870_912;
const MAXIMUM_CANVAS_PIXELS = 20_000_000;
const TOOL_TIMEOUT_MS = 120_000;
const SHA256 = /^[a-f0-9]{64}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const SESSION_ULID = /^[0-7][0-9a-hjkmnp-tv-z]{25}$/u;
const SAFE_SERVICE_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/u;
const SAFE_KEY_ID = /^[A-Za-z0-9._:-]{1,255}$/u;
const ANNOTATION_MESSAGES = new Set([
  "newannotation",
  "reshapeannotation",
  "editannotation",
  "deleteannotation",
]);
const PUT_IMAGE_MESSAGES = new Set(["putimage", "putimagezstd"]);

interface ActiveLine {
  lineId: string;
  semanticLayerId: string;
  drawpileLayerId: number;
  stableCode: string;
  layerName: string;
  brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY";
  lineColor?: string;
}

interface AttributedContribution {
  contributionId: string;
  lineId: string;
  actorUserId: string;
  recordingSha256: string;
  layerName: string;
  drawpileLayerId: number;
  replayPolicy: "ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1";
}

interface VerificationEnvelope {
  numbering?:BoulderNumberingContext;
  schemaVersion: 1;
  operation: "verify-export";
  exportJobId: string;
  drawingExportBundleId: string;
  drawingDocumentId: string;
  historyIndex: {
    sessionUlid: string;
    resetStartId: number;
    firstHistoryPosition: number;
    historyPosition: number;
  };
  sealedRecording: {
    exportNonce: string;
    fileName: string;
    byteSize: number;
    sha256: string;
    policyBindingSha256: string;
    sealedAt: string;
  };
  background: {
    blobSha256: string;
    canonicalPixelSha256: string;
    photoLayerId: number;
  };
  expectedAdminDescriptionSha256: string;
  retainedLines: ActiveLine[];
  activeLineIds: string[];
  attributedContributions: AttributedContribution[];
  annotationPolicy: "REJECT_AT_EXPORT";
  putImagePolicy: "OPERATOR_ONLY";
  replayToolDigestSha256: string;
  protocolDigestSha256: string;
  verifierServiceId: string;
  verifierKeyId: string;
  outputRoot: string;
}

interface TextMessage {
  position: number;
  contextId: number;
  type: string;
  payload: Record<string, unknown>;
  canonical: string;
}

interface ArtifactDescriptor {
  id: string;
  kind:
    | "RAW_DPREC"
    | "ACL_FILTERED_DPREC"
    | "DENIED_MESSAGE_AUDIT"
    | "DPCS"
    | "ORA"
    | "PNG";
  fileName: string;
  sha256: string;
  byteSize: number;
  mimeType: string;
}

async function main(): Promise<void> {
  if (process.argv.length !== 3 || process.argv[2] !== "verify-export") {
    throw new Error("unsupported operation");
  }
  const envelopeBytes = await readInheritedFd(3, MAXIMUM_ENVELOPE_BYTES);
  const signingKeyBytes = await readInheritedFd(5, 16_384);
  let envelope: VerificationEnvelope;
  let privateKey;
  try {
    envelope = parseEnvelope(JSON.parse(decodeUtf8(envelopeBytes)) as unknown);
    privateKey = createPrivateKey(signingKeyBytes);
    if (privateKey.asymmetricKeyType !== "ed25519") throw new Error("signing key type");
  } finally {
    envelopeBytes.fill(0);
    signingKeyBytes.fill(0);
  }

  const outputRootStat = await lstat(envelope.outputRoot);
  if (
    typeof process.geteuid !== "function" ||
    !outputRootStat.isDirectory() ||
    (outputRootStat.mode & 0o077) !== 0 ||
    outputRootStat.uid !== process.geteuid()
  ) {
    throw new Error("output root boundary is invalid");
  }

  const paths = {
    raw: resolveOutput(envelope.outputRoot, "raw-history.dprec"),
    rawText: resolveOutput(envelope.outputRoot, "raw-history.dptxt"),
    filtered: resolveOutput(envelope.outputRoot, "acl-filtered-history.dprec"),
    filteredText: resolveOutput(envelope.outputRoot, "acl-filtered-history.dptxt"),
    audit: resolveOutput(envelope.outputRoot, "denied-message-audit.ndjson"),
    dpcs: resolveOutput(envelope.outputRoot, "verified-export.dpcs"),
    ora: resolveOutput(envelope.outputRoot, "verified-export.ora"),
    png: resolveOutput(envelope.outputRoot, "verified-export.png"),
  };

  const raw = await copyInheritedRecording(4, paths.raw, MAXIMUM_RECORDING_BYTES);
  if (
    raw.byteSize !== envelope.sealedRecording.byteSize ||
    raw.sha256 !== envelope.sealedRecording.sha256
  ) {
    throw new Error("sealed recording differs from the native cut");
  }
  const version = await runTool(
    "/usr/local/bin/dprectool",
    ["--format", "version", paths.raw],
    envelope.outputRoot,
    true,
  );
  if (!/^C dp:4\.25\.1(?:\s|$)/u.test(version.trim())) {
    throw new Error("recording protocol is incompatible");
  }

  await runTool(
    "/usr/local/bin/dprectool",
    ["--format", "text", "--out", paths.rawText, paths.raw],
    envelope.outputRoot,
  );
  await runTool(
    "/usr/local/bin/dprectool",
    ["--acl", "--format", "binary", "--out", paths.filtered, paths.raw],
    envelope.outputRoot,
  );
  await runTool(
    "/usr/local/bin/dprectool",
    ["--format", "text", "--out", paths.filteredText, paths.filtered],
    envelope.outputRoot,
  );

  const [rawTextMessages, filteredTextMessages] = await Promise.all([
    readTextMessages(paths.rawText),
    readTextMessages(paths.filteredText),
  ]);
  const expectedHistoryCount = envelope.historyIndex.historyPosition -
    envelope.historyIndex.firstHistoryPosition + 1;
  const hasToolHeaders = rawTextMessages.length === expectedHistoryCount + 2;
  if (hasToolHeaders && (
    rawTextMessages[0]?.type !== "featureaccess" ||
    rawTextMessages[1]?.type !== "featurelimits" ||
    filteredTextMessages[0]?.canonical !== rawTextMessages[0].canonical ||
    filteredTextMessages[1]?.canonical !== rawTextMessages[1].canonical ||
    filteredTextMessages[2]?.canonical !== rawTextMessages[0].canonical ||
    filteredTextMessages[3]?.canonical !== rawTextMessages[1].canonical
  )) {
    throw new Error("Drawpile replay headers differ from the recording cut");
  }
  const rawMessages = rawTextMessages.slice(hasToolHeaders ? 2 : 0).map((message, index) => ({
    ...message,
    position: envelope.historyIndex.firstHistoryPosition + index,
  }));
  const filteredMessages = filteredTextMessages.slice(hasToolHeaders ? 4 : 0);
  if (rawMessages.length !== expectedHistoryCount) {
    throw new Error("frozen history position differs from recording cut");
  }
  const denied = findDeniedMessages(rawMessages, filteredMessages);
  const annotationCount = rawMessages.filter((message) =>
    ANNOTATION_MESSAGES.has(message.type)).length;
  if (annotationCount !== 0) throw new Error("annotation policy rejected export");
  const deniedPutImages = denied.filter((message) => PUT_IMAGE_MESSAGES.has(message.type));
  if (deniedPutImages.length !== 0) throw new Error("put-image policy rejected export");

  const state = verifyFinalPolicy(envelope, filteredMessages);
  const operatorPutImageCount = filteredMessages.filter((message) =>
    PUT_IMAGE_MESSAGES.has(message.type)).length;

  const auditText = [
    canonicalJson({ schemaVersion: 1, format: "rockdev.drawpile-denial-audit.v1" }),
    ...denied.map((message) => canonicalJson({
      position: message.position,
      contextId: message.contextId,
      messageType: message.type,
      canonicalMessageSha256: digest(message.canonical),
    })),
  ].join("\n") + "\n";
  await writeExclusive(paths.audit, Buffer.from(auditText, "utf8"));

  await Promise.all([
    runTool(
      "/usr/local/bin/drawpile-cmd",
      ["--acl", "--format", "dpcs", "--out", paths.dpcs, paths.filtered],
      envelope.outputRoot,
    ),
    runTool(
      "/usr/local/bin/drawpile-cmd",
      ["--acl", "--format", "ora", "--out", paths.ora, paths.filtered],
      envelope.outputRoot,
    ),
  ]);
  await Promise.all([
    rename(resolveOutput(envelope.outputRoot, "verified-export-1.dpcs"), paths.dpcs),
    rename(resolveOutput(envelope.outputRoot, "verified-export-1.ora"), paths.ora),
  ]);

  const oraVerification = await verifyOra(envelope, state.layerTitles, paths.ora);
  const presentation = await renderActiveComposite(envelope, paths.ora, paths.png);
  const descriptors = await Promise.all([
    describeArtifact("RAW_DPREC", "raw-history.dprec", paths.raw,
      "application/x-drawpile-recording"),
    describeArtifact("ACL_FILTERED_DPREC", "acl-filtered-history.dprec", paths.filtered,
      "application/x-drawpile-recording"),
    describeArtifact("DENIED_MESSAGE_AUDIT", "denied-message-audit.ndjson", paths.audit,
      "application/x-ndjson"),
    describeArtifact("DPCS", "verified-export.dpcs", paths.dpcs,
      "application/x-drawpile-canvas"),
    describeArtifact("ORA", "verified-export.ora", paths.ora,
      "image/openraster"),
    describeArtifact("PNG", "verified-export.png", paths.png, "image/png"),
  ]);
  if (descriptors[0]?.sha256 !== raw.sha256 || descriptors[0]?.byteSize !== raw.byteSize) {
    throw new Error("raw history changed during replay");
  }

  const verifiedAt = new Date().toISOString();
  const rawRecordingSealSha256 = envelope.sealedRecording.sha256;
  const byKind = new Map(descriptors.map((artifact) => [artifact.kind, artifact]));
  const manifest = {
    schemaVersion: 1,
    exportJobId: envelope.exportJobId,
    drawingExportBundleId: envelope.drawingExportBundleId,
    drawingDocumentId: envelope.drawingDocumentId,
    historyIndex: envelope.historyIndex,
    background: {
      blobSha256: envelope.background.blobSha256,
      canonicalPixelSha256: envelope.background.canonicalPixelSha256,
      photoLayerId: envelope.background.photoLayerId,
    },
    retainedLines: envelope.retainedLines,
    activeLineIds: envelope.activeLineIds,
    activeLines: envelope.retainedLines.filter((line) =>
      envelope.activeLineIds.includes(line.lineId)),
    activeLinePixelCounts: oraVerification.activeLinePixelCounts,
    presentation,
    attributedContributions: envelope.attributedContributions,
    policies: {
      annotation: envelope.annotationPolicy,
      putImage: envelope.putImagePolicy,
      routeBrush: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
    },
    artifacts: descriptors.map(({ id: _id, ...descriptor }) => descriptor),
    rawHistorySha256: raw.sha256,
    filteredHistorySha256: requiredArtifact(byKind, "ACL_FILTERED_DPREC").sha256,
    backgroundPixelSha256: envelope.background.canonicalPixelSha256,
    sealedRecording: envelope.sealedRecording,
    rawRecordingSealSha256,
    replayToolDigestSha256: envelope.replayToolDigestSha256,
    protocolDigestSha256: envelope.protocolDigestSha256,
    verifierServiceId: envelope.verifierServiceId,
    verifierKeyId: envelope.verifierKeyId,
    verifiedAt,
  };
  const manifestText = canonicalJson(manifest);
  const manifestSha256 = digest(manifestText);
  const verificationSignature = sign(
    null,
    Buffer.from(manifestText, "utf8"),
    privateKey,
  ).toString("base64url");
  const bundleSha256 = digest(canonicalJson({
    manifestSha256,
    verificationSignature,
    artifacts: descriptors.map((artifact) => ({
      kind: artifact.kind,
      sha256: artifact.sha256,
      byteSize: artifact.byteSize,
    })),
  }));
  const bundle = {
    id: envelope.drawingExportBundleId,
    manifest,
    manifestSha256,
    bundleSha256,
    backgroundBlobSha256: envelope.background.blobSha256,
    backgroundPixelSha256: envelope.background.canonicalPixelSha256,
    replayedBackgroundPixelSha256: oraVerification.backgroundPixelSha256,
    rawHistorySha256: requiredArtifact(byKind, "RAW_DPREC").sha256,
    filteredHistorySha256: requiredArtifact(byKind, "ACL_FILTERED_DPREC").sha256,
    deniedMessageCount: denied.length,
    deniedMessageAuditSha256: requiredArtifact(byKind, "DENIED_MESSAGE_AUDIT").sha256,
    annotationMessageCount: 0,
    operatorPutImageCount,
    untrustedPutImageCount: 0,
    photoDrawpileLayerId: envelope.background.photoLayerId,
    photoLayerBottomVerified: true,
    activeLineMappingVerified: true,
    activeLinePixelCounts: oraVerification.activeLinePixelCounts,
    routeBrushPolicyVerified: true,
    caughtUpIndexEchoVerified: true,
    observedAdminDescriptionSha256: state.adminDescriptionSha256,
    rawRecordingSealSha256,
    rawRecordingSealedAt: envelope.sealedRecording.sealedAt,
    replayToolDigestSha256: envelope.replayToolDigestSha256,
    protocolDigestSha256: envelope.protocolDigestSha256,
    aclVerified: true,
    replayVerified: true,
    verifierServiceId: envelope.verifierServiceId,
    verifierKeyId: envelope.verifierKeyId,
    verificationSignature,
    verifiedAt,
  };
  process.stdout.write(JSON.stringify({
    schemaVersion: 1,
    operation: "verify-export",
    status: "succeeded",
    bundle,
    artifacts: descriptors,
  }));
}

function parseEnvelope(input: unknown): VerificationEnvelope {
  const value = expectRecord(input, "envelope");
  exactKeys(value, [
    ...(value.numbering===undefined?[]:['numbering']),
    "schemaVersion", "operation", "exportJobId", "drawingExportBundleId",
    "drawingDocumentId", "historyIndex", "sealedRecording", "background",
    "expectedAdminDescriptionSha256", "retainedLines", "activeLineIds", "attributedContributions",
    "annotationPolicy", "putImagePolicy", "replayToolDigestSha256",
    "protocolDigestSha256", "verifierServiceId", "verifierKeyId", "outputRoot",
  ]);
  const history = expectRecord(value.historyIndex, "history index");
  if(value.numbering!==undefined)BoulderNumberingContextSchema.parse(value.numbering);
  exactKeys(history, [
    "sessionUlid", "resetStartId", "firstHistoryPosition", "historyPosition",
  ]);
  const sealedRecording = expectRecord(value.sealedRecording, "sealed recording");
  exactKeys(sealedRecording, [
    "exportNonce", "fileName", "byteSize", "sha256", "policyBindingSha256", "sealedAt",
  ]);
  const background = expectRecord(value.background, "background");
  exactKeys(background, ["blobSha256", "canonicalPixelSha256", "photoLayerId"]);
  if (!Array.isArray(value.retainedLines) || value.retainedLines.length < 1 || value.retainedLines.length > 256) {
    throw new Error("retained line set is invalid");
  }
  const retainedLines = value.retainedLines.map((entry, index) => {
    const line = expectRecord(entry, `retained line ${index}`);
    exactKeys(line, [
      "lineId", "semanticLayerId", "drawpileLayerId", "stableCode", "layerName",
      "brushPolicy", ...(line.lineColor===undefined?[]:["lineColor"]),
    ]);
    if (
      !isStringMatching(line.lineId, UUID) ||
      !isStringMatching(line.semanticLayerId, UUID) ||
      !isLayerId(line.drawpileLayerId) ||
      !isStringMatching(line.stableCode, /^R[0-9]{3,}$/u) ||
      typeof line.layerName !== "string" || line.layerName.length < 1 ||
      line.layerName.length > 160 ||
      (line.layerName !== line.stableCode &&
        !line.layerName.startsWith(`${String(line.stableCode)} `)) ||
      line.brushPolicy !== "AUTHENTICATED_ROUTE_BRUSH_ONLY" ||
      (line.lineColor!==undefined && !["#2204ff","#bb0000","#ff00e3","#fab500"].includes(String(line.lineColor)))
    ) {
      throw new Error("retained line binding is invalid");
    }
    return line as unknown as ActiveLine;
  });
  const lineIds = new Set(retainedLines.map((line) => line.lineId));
  const semanticIds = new Set(retainedLines.map((line) => line.semanticLayerId));
  const layerIds = new Set(retainedLines.map((line) => line.drawpileLayerId));
  const stableCodes = new Set(retainedLines.map((line) => line.stableCode));
  const retainedLineById = new Map(retainedLines.map((line) => [line.lineId, line]));
  if (!Array.isArray(value.activeLineIds) || value.activeLineIds.length > retainedLines.length ||
      value.activeLineIds.some((lineId) => !isStringMatching(lineId, UUID) || !lineIds.has(lineId)) ||
      new Set(value.activeLineIds).size !== value.activeLineIds.length) {
    throw new Error("active line selection is invalid");
  }
  const contributionValues = value.attributedContributions;
  if (!Array.isArray(contributionValues) || contributionValues.length > 4_096) {
    throw new Error("attributed contribution set is invalid");
  }
  const attributedContributions = contributionValues.map((entry, index) => {
    const contribution = expectRecord(entry, `attributed contribution ${index}`);
    exactKeys(contribution, [
      "contributionId", "lineId", "actorUserId", "recordingSha256", "layerName",
      "drawpileLayerId", "replayPolicy",
    ]);
    const expectedTitle = `${retainedLineById.get(String(contribution.lineId))?.stableCode ?? ""} ` +
      `contribution ${String(contribution.actorUserId)} ` +
      String(contribution.contributionId).slice(0, 8);
    if (
      !isStringMatching(contribution.contributionId, UUID) ||
      !isStringMatching(contribution.lineId, UUID) || !lineIds.has(String(contribution.lineId)) ||
      !isStringMatching(contribution.actorUserId, UUID) ||
      !isStringMatching(contribution.recordingSha256, SHA256) ||
      !isLayerId(contribution.drawpileLayerId) ||
      typeof contribution.layerName !== "string" || contribution.layerName !== expectedTitle ||
      contribution.layerName.length > 160 ||
      contribution.replayPolicy !== "ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1" ||
      (index > 0 && Number(contribution.drawpileLayerId) <=
        Number(expectRecord(contributionValues[index - 1], "previous contribution").drawpileLayerId))
    ) {
      throw new Error("attributed contribution binding is invalid");
    }
    return contribution as unknown as AttributedContribution;
  });
  const contributionIds = new Set(
    attributedContributions.map((contribution) => contribution.contributionId),
  );
  const contributionLayerIds = new Set(
    attributedContributions.map((contribution) => contribution.drawpileLayerId),
  );
  if (
    [lineIds, semanticIds, layerIds, stableCodes].some((set) => set.size !== retainedLines.length) ||
    layerIds.has(background.photoLayerId as number) ||
    contributionIds.size !== attributedContributions.length ||
    contributionLayerIds.size !== attributedContributions.length ||
    contributionLayerIds.has(background.photoLayerId as number) ||
    [...contributionLayerIds].some((id) => layerIds.has(id))
  ) {
    throw new Error("active line set contains duplicate bindings");
  }
  if (
    value.schemaVersion !== 1 || value.operation !== "verify-export" ||
    !isStringMatching(value.exportJobId, UUID) ||
    !isStringMatching(value.drawingExportBundleId, UUID) ||
    !isStringMatching(value.drawingDocumentId, UUID) ||
    !isStringMatching(history.sessionUlid, SESSION_ULID) ||
    !isCounter(history.resetStartId) || history.resetStartId === 0 ||
    !isCounter(history.firstHistoryPosition) || !isCounter(history.historyPosition) ||
    (history.firstHistoryPosition as number) > (history.historyPosition as number) ||
    !isStringMatching(sealedRecording.exportNonce, SHA256) ||
    sealedRecording.fileName !==
      `.topomare-export-${String(history.sessionUlid)}-${String(sealedRecording.exportNonce)}.dprec` ||
    !isCounter(sealedRecording.byteSize) || sealedRecording.byteSize === 0 ||
    (sealedRecording.byteSize as number) > MAXIMUM_RECORDING_BYTES ||
    !isStringMatching(sealedRecording.sha256, SHA256) ||
    !isStringMatching(sealedRecording.policyBindingSha256, SHA256) ||
    typeof sealedRecording.sealedAt !== "string" ||
    !Number.isFinite(Date.parse(sealedRecording.sealedAt)) ||
    !isStringMatching(background.blobSha256, SHA256) ||
    !isStringMatching(background.canonicalPixelSha256, SHA256) ||
    !isLayerId(background.photoLayerId) ||
    !isStringMatching(value.expectedAdminDescriptionSha256, SHA256) ||
    value.annotationPolicy !== "REJECT_AT_EXPORT" ||
    value.putImagePolicy !== "OPERATOR_ONLY" ||
    !isStringMatching(value.replayToolDigestSha256, SHA256) ||
    !isStringMatching(value.protocolDigestSha256, SHA256) ||
    !isStringMatching(value.verifierServiceId, SAFE_SERVICE_ID) ||
    !isStringMatching(value.verifierKeyId, SAFE_KEY_ID) ||
    typeof value.outputRoot !== "string" || !isAbsolute(value.outputRoot) ||
    resolve(value.outputRoot) !== value.outputRoot
  ) {
    throw new Error("verification envelope binding is invalid");
  }
  return {
    ...value,
    historyIndex: history,
    sealedRecording,
    background,
    retainedLines,
    activeLineIds: value.activeLineIds as string[],
    attributedContributions,
  } as VerificationEnvelope;
}

async function readTextMessages(path: string): Promise<TextMessage[]> {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size < 1 || stat.size > MAXIMUM_TEXT_HISTORY_BYTES) {
    throw new Error("text history size is invalid");
  }
  const text = decodeUtf8(await readFile(path));
  const messages: TextMessage[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("!")) continue;
    const match = /^(\d{1,3}) ([a-z0-9]+)(?: (\{.*\}))?$/u.exec(trimmed);
    if (!match) throw new Error("text history message is malformed");
    const contextId = Number(match[1]);
    if (!Number.isInteger(contextId) || contextId < 0 || contextId > 255) {
      throw new Error("text history context is invalid");
    }
    const payload = match[3] === undefined
      ? {}
      : expectRecord(JSON.parse(match[3]) as unknown, "message payload");
    const type = match[2]!;
    messages.push({
      position: messages.length,
      contextId,
      type,
      payload,
      canonical: canonicalJson({ contextId, type, payload }),
    });
    if (messages.length > 5_000_000) throw new Error("history message limit exceeded");
  }
  if (messages.length < 1) throw new Error("history contains no messages");
  return messages;
}

function findDeniedMessages(raw: TextMessage[], filtered: TextMessage[]): TextMessage[] {
  const denied: TextMessage[] = [];
  let rawIndex = 0;
  for (const accepted of filtered) {
    while (rawIndex < raw.length && raw[rawIndex]!.canonical !== accepted.canonical) {
      denied.push(raw[rawIndex]!);
      rawIndex += 1;
    }
    if (rawIndex >= raw.length) throw new Error("ACL-filtered history is not a subsequence");
    rawIndex += 1;
  }
  denied.push(...raw.slice(rawIndex));
  return denied;
}

function verifyFinalPolicy(envelope: VerificationEnvelope, messages: TextMessage[]): {
  layerTitles: Map<number, string>;
  adminDescriptionSha256: string;
} {
  const layerTitles = new Map<number, string>();
  const layerAcls = new Map<number, Record<string, unknown>>();
  const layerAttributes = new Map<number, Record<string, unknown>>();
  let featureTiers: unknown[] | undefined;
  let featureLimits: unknown;
  let defaultLayer: unknown;
  let pinnedMessage = "";
  for (const message of messages) {
    const payload = message.payload;
    if (message.type === "layertreecreate") {
      const id = integerField(payload, "id");
      const title = stringField(payload, "title");
      if (layerTitles.has(id)) throw new Error("duplicate layer creation");
      layerTitles.set(id, title);
    } else if (message.type === "retitlelayer") {
      layerTitles.set(integerField(payload, "id"), stringField(payload, "title"));
    } else if (message.type === "layertreedelete") {
      layerTitles.delete(integerField(payload, "id"));
    } else if (message.type === "layeracl") {
      layerAcls.set(integerField(payload, "id"), payload);
    } else if (message.type === "layerattr") {
      layerAttributes.set(integerField(payload, "id"), payload);
    } else if (message.type === "featureaccess") {
      featureTiers = applyFeatureTierUpdate(featureTiers, payload.feature_tiers);
    } else if (message.type === "featurelimits") {
      featureLimits = payload.limits;
    } else if (message.type === "defaultlayer") {
      defaultLayer = payload.id;
    } else if (
      message.type === "chat" &&
      Array.isArray(payload.oflags) && payload.oflags.includes("pin")
    ) {
      pinnedMessage = stringField(payload, "message");
    }
  }
  if (
    !hasAllowedFeatureTiers(featureTiers) ||
    !Array.isArray(featureLimits) || featureLimits.length !== 8 ||
    featureLimits.some((limit) => limit !== -1) ||
    defaultLayer !== envelope.background.photoLayerId ||
    digest(pinnedMessage) !== envelope.expectedAdminDescriptionSha256
  ) {
    throw new Error("final Drawpile document policy differs");
  }

  const expectedLayerIds = new Set([
    envelope.background.photoLayerId,
    ...envelope.retainedLines.map((line) => line.drawpileLayerId),
    ...envelope.attributedContributions.map((item) => item.drawpileLayerId),
  ]);
  if (
    layerTitles.size !== expectedLayerIds.size ||
    [...layerTitles.keys()].some((id) => !expectedLayerIds.has(id))
  ) {
    throw new Error("retained line layer set differs");
  }
  if (layerTitles.get(envelope.background.photoLayerId) !== "PHOTO") {
    throw new Error("photo layer title differs");
  }
  assertLayerAcl(layerAcls.get(envelope.background.photoLayerId), 224);
  assertLayerPresentation(layerAttributes.get(envelope.background.photoLayerId));
  for (const line of envelope.retainedLines) {
    const title = layerTitles.get(line.drawpileLayerId);
    if (title !== line.layerName) {
      throw new Error("retained line mapping differs");
    }
    assertLayerAcl(layerAcls.get(line.drawpileLayerId), 98);
    assertLayerPresentation(layerAttributes.get(line.drawpileLayerId));
  }
  for (const contribution of envelope.attributedContributions) {
    if (layerTitles.get(contribution.drawpileLayerId) !== contribution.layerName) {
      throw new Error("attributed contribution mapping differs");
    }
    assertLayerAcl(layerAcls.get(contribution.drawpileLayerId), 224);
    assertLayerPresentation(layerAttributes.get(contribution.drawpileLayerId));
  }
  return { layerTitles, adminDescriptionSha256: digest(pinnedMessage) };
}

function assertLayerAcl(payload: Record<string, unknown> | undefined, expectedFlags: number): void {
  if (
    !payload || payload.flags !== expectedFlags ||
    (payload.exclusive !== undefined &&
      (!Array.isArray(payload.exclusive) || payload.exclusive.length !== 0))
  ) {
    throw new Error("layer ACL differs");
  }
}

function assertLayerPresentation(payload: Record<string, unknown> | undefined): void {
  if (!payload) return;
  if (
    payload.sublayer !== 0 || payload.opacity !== 255 ||
    payload.blend !== "svg:src-over" ||
    (payload.flags !== undefined &&
      (!Array.isArray(payload.flags) || payload.flags.length !== 0))
  ) {
    throw new Error("layer presentation differs");
  }
}

async function verifyOra(
  envelope: VerificationEnvelope,
  layerTitles: Map<number, string>,
  oraPath: string,
): Promise<{ backgroundPixelSha256: string; activeLinePixelCounts: Record<string, number> }> {
  const archive = await readFile(oraPath);
  if (archive.length < 1 || archive.length > MAXIMUM_ARCHIVE_ENTRY_BYTES) {
    throw new Error("ORA size is invalid");
  }
  const entries = parseZipEntries(archive);
  const stackXml = decodeUtf8(extractZipEntry(archive, entries, "stack.xml", 4_194_304));
  if ((stackXml.match(/<stack(?:\s|>)/gu) ?? []).length !== 1 ||
      /<drawpile:annotations(?:\s|>)/u.test(stackXml)) {
    throw new Error("ORA structure is invalid");
  }
  const layerTags = [...stackXml.matchAll(/<layer\b[^>]*\/>/gu)].map((match) => match[0]);
  if (layerTags.length !== layerTitles.size) throw new Error("ORA layer count differs");
  const observed = layerTags.map(parseXmlAttributes);
  const expectedBySource = new Map([...layerTitles.entries()].map(([id,title]) =>
    [`data/layer-${id.toString(16).padStart(4, "0")}.png`,title]));
  const seenSources = new Set<string>();
  for (const attributes of observed) {
    const source = attributes.src ?? "";
    const expectedTitle = expectedBySource.get(source);
    if (
      expectedTitle === undefined || seenSources.has(source) ||
      attributes.name !== expectedTitle ||
      attributes.opacity !== "1.0000" || attributes.visibility !== undefined ||
      attributes["composite-op"] !== undefined || attributes["alpha-preserve"] !== undefined ||
      attributes["drawpile:censored"] !== undefined ||
      attributes["drawpile:censored-local"] !== undefined ||
      attributes["drawpile:sketch-opacity"] !== undefined
    ) {
      throw new Error("ORA layer presentation differs");
    }
    seenSources.add(source);
    layerCanvasOffset(attributes);
  }
  const bottom = observed.at(-1);
  const expectedPhotoSource =
    `data/layer-${envelope.background.photoLayerId.toString(16).padStart(4, "0")}.png`;
  if (bottom?.name !== "PHOTO" || bottom.src !== expectedPhotoSource) {
    throw new Error("PHOTO is not the bottom layer");
  }
  if (layerCanvasOffset(bottom).x !== 0 || layerCanvasOffset(bottom).y !== 0) {
    throw new Error("PHOTO canvas offset differs");
  }
  const photoPng = extractZipEntry(
    archive,
    entries,
    expectedPhotoSource,
    MAXIMUM_ARCHIVE_ENTRY_BYTES,
  );
  const decoded = await decodeCanonicalImage(photoPng, MAXIMUM_CANVAS_PIXELS);
  try {
    if (decoded.canonicalPixelSha256 !== envelope.background.canonicalPixelSha256) {
      throw new Error("replayed PHOTO pixels differ");
    }
    const activeLinePixelCounts: Record<string, number> = {};
    const activeLinesByLayer = new Map(envelope.retainedLines
      .filter((line) => envelope.activeLineIds.includes(line.lineId))
      .map((line) => [line.drawpileLayerId, line.lineId]));
    for(const contribution of envelope.attributedContributions)
      if(envelope.activeLineIds.includes(contribution.lineId))
        activeLinesByLayer.set(contribution.drawpileLayerId,contribution.lineId);
    for (const [layerId] of layerTitles) {
      if (layerId === envelope.background.photoLayerId) continue;
      const source = `data/layer-${layerId.toString(16).padStart(4, "0")}.png`;
      const layerPng = extractZipEntry(archive, entries, source, MAXIMUM_ARCHIVE_ENTRY_BYTES);
      try {
        const layer = await sharp(layerPng, {
          failOn: "warning",
          limitInputPixels: MAXIMUM_CANVAS_PIXELS,
          sequentialRead: true,
        }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        try {
          const fullCanvas = layer.info.width === decoded.width &&
            layer.info.height === decoded.height && layer.info.channels === 4 &&
            layer.data.length === decoded.width * decoded.height * 4;
          const emptyPlaceholder = layer.info.width === 1 && layer.info.height === 1 &&
            layer.info.channels === 4 && layer.data.length === 4 &&
            layer.data.every((channel) => channel === 0);
          if (layer.info.channels !== 4 || layer.data.length !== layer.info.width * layer.info.height * 4 ||
              (!fullCanvas && !emptyPlaceholder && layer.info.width * layer.info.height > MAXIMUM_CANVAS_PIXELS)) {
            throw new Error("retained layer pixels are invalid");
          }
          const lineId = activeLinesByLayer.get(layerId);
          if (lineId) {
            let painted = 0;
            const attributes = observed.find((item) => item.src === source)!;
            const visible = visibleLayerBounds(attributes, layer.info.width, layer.info.height,
              decoded.width, decoded.height);
            if (visible) for (let y = visible.sourceTop; y < visible.sourceTop + visible.height; y += 1) {
              for (let x = visible.sourceLeft; x < visible.sourceLeft + visible.width; x += 1) {
                if (layer.data[(y * layer.info.width + x) * 4 + 3]! > 0) painted += 1;
              }
            }
            activeLinePixelCounts[lineId] = (activeLinePixelCounts[lineId]??0)+painted;
          }
        } finally {
          layer.data.fill(0);
        }
      } finally {
        layerPng.fill(0);
      }
    }
    if (Object.keys(activeLinePixelCounts).length !== envelope.activeLineIds.length) {
      throw new Error("active route layer pixel evidence is incomplete");
    }
    return { backgroundPixelSha256: decoded.canonicalPixelSha256, activeLinePixelCounts };
  } finally {
    decoded.pixels.fill(0);
    photoPng.fill(0);
    archive.fill(0);
  }
}

async function renderActiveComposite(
  envelope: VerificationEnvelope,
  oraPath: string,
  outputPath: string,
): Promise<DrawingRenderedPresentation> {
  const archive = await readFile(oraPath);
  const buffers: Buffer[] = [];
  try {
    if (archive.length < 1 || archive.length > MAXIMUM_ARCHIVE_ENTRY_BYTES) {
      throw new Error("ORA size is invalid");
    }
    const entries = parseZipEntries(archive);
    const activeLineIds = new Set(envelope.activeLineIds);
    const activeLayerIds = new Set<number>([
      envelope.background.photoLayerId,
      ...envelope.retainedLines.filter((line) => activeLineIds.has(line.lineId))
        .map((line) => line.drawpileLayerId),
      ...envelope.attributedContributions.filter((item) => activeLineIds.has(item.lineId))
        .map((item) => item.drawpileLayerId),
    ]);
    const stackXml = decodeUtf8(extractZipEntry(archive, entries, "stack.xml", 4_194_304));
    const observedTopToBottom = [...stackXml.matchAll(/<layer\b[^>]*\/>/gu)]
      .map((match) => parseXmlAttributes(match[0]));
    const selectedBottomToTop = observedTopToBottom.reverse().filter((attributes) => {
      const match = /^data\/layer-([a-f0-9]{4,8})\.png$/u.exec(attributes.src ?? "");
      return match !== null && activeLayerIds.has(Number.parseInt(match[1]!, 16));
    });
    if (selectedBottomToTop.length < 1 ||
        selectedBottomToTop[0]?.name !== "PHOTO" ||
        selectedBottomToTop.length !== activeLayerIds.size) {
      throw new Error("active rendering selection differs from retained layers");
    }
    for (const attributes of selectedBottomToTop) {
      buffers.push(extractZipEntry(
        archive,
        entries,
        attributes.src!,
        MAXIMUM_ARCHIVE_ENTRY_BYTES,
      ));
    }
    const background = buffers[0]!;
    const photo=await sharp(background, {
      failOn: "warning",
      limitInputPixels: MAXIMUM_CANVAS_PIXELS,
      sequentialRead: true,
    }).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    const {width,height}=photo.info;
    if(width*height>MAXIMUM_CANVAS_PIXELS ||
        layerCanvasOffset(selectedBottomToTop[0]!).x !== 0 ||
        layerCanvasOffset(selectedBottomToTop[0]!).y !== 0) {
      throw new Error("PHOTO canvas geometry differs");
    }
    const output=Buffer.from(photo.data);
    try {
    const layerBuffers=new Map<number,{png:Buffer;attributes:Record<string,string>}>();
    selectedBottomToTop.forEach((attributes,index)=>{
      const match=/^data\/layer-([a-f0-9]{4,8})\.png$/u.exec(attributes.src??"");
      if(match)layerBuffers.set(Number.parseInt(match[1]!,16),{png:buffers[index]!,attributes});
    });
    const prepared:Array<{lineId:string;stableCode:string;start:[number,number]|undefined;color:readonly [number,number,number];labelColor:string;ink:Array<[number,number]>}>=[];
    const stacking=new Map([...layerBuffers.keys()].map((id,index)=>[id,index]));
    for(const {line} of activeRouteNumbers(envelope.retainedLines,envelope.activeLineIds)){
      const layerIds=[line.drawpileLayerId,...envelope.attributedContributions
        .filter(item=>item.lineId===line.lineId).map(item=>item.drawpileLayerId)];
      const mask=new Uint8Array(width*height),ink=new Uint8Array(width*height*4);
      layerIds.sort((a,b)=>stacking.get(a)!-stacking.get(b)!);
      try {
      for(const layerId of layerIds){
        const layer=layerBuffers.get(layerId);
        if(!layer)throw new Error("active problem layer is missing from ORA");
        const decoded=await sharp(layer.png,{failOn:"warning",limitInputPixels:MAXIMUM_CANVAS_PIXELS,
          sequentialRead:true}).ensureAlpha().raw().toBuffer({resolveWithObject:true});
        try{
          if(decoded.info.channels!==4)throw new Error("active problem layer channels differ");
          const visible=visibleLayerBounds(layer.attributes,decoded.info.width,decoded.info.height,width,height);
          if(visible)for(let y=0;y<visible.height;y++)for(let x=0;x<visible.width;x++){
            const source=((visible.sourceTop+y)*decoded.info.width+visible.sourceLeft+x)*4;
            const target=(visible.top+y)*width+visible.left+x;
            blendRouteInk(ink,target,routeInkColor(decoded.data[source]!,decoded.data[source+1]!,decoded.data[source+2]!),decoded.data[source+3]!);
            mask[target]=ink[target*4+3]!;
          }
        }finally{decoded.data.fill(0);}
      }
      const color:readonly [number,number,number]=line.lineColor
        ? [1,3,5].map(offset=>Number.parseInt(line.lineColor!.slice(offset,offset+2),16)) as [number,number,number]
        : DEFAULT_ROUTE_COLOR;
      const anchor=routeBottomAnchor(mask,width,height);
      if(anchor)paintRoute(output,mask,width,height,line.lineColor?color:ink);
      prepared.push({lineId:line.lineId,stableCode:line.stableCode,start:anchor,color,labelColor:line.lineColor??'#ff00e3',ink:sampleRouteInk(mask,width,height)});
      } finally { mask.fill(0); ink.fill(0); }
    }
    const ordered=activeRouteNumbers(prepared,envelope.activeLineIds).map(route=>({...route,number:route.number+(envelope.numbering?.offset??0)}));
    // A guide's printed label replaces the counted number in the image; the number keeps the route's order.
    // Labels are planned per photo when its presentation is rendered. A route that reached the photo
    // since (a late line, a problem moved from a retired crop) has none yet: like a label the renderer
    // cannot draw, that keeps the whole photo on counted numbers until the next render plans it.
    const planned=envelope.numbering?.labels;
    const printed=planned&&ordered.every(({line})=>planned[line.lineId]!==undefined)?planned:undefined;
    const labels:RouteLabel[]=ordered.flatMap(({line,number})=>line.start?[{number,text:printed?.[line.lineId],anchor:line.start,color:line.color,ink:line.ink}]:[]);
    const routes=ordered.map(({line,number})=>({lineId:line.lineId,number,labelColor:line.labelColor,labelDrawn:Boolean(line.start),startPosition:line.start??null,
      ...(printed?{label:printed[line.lineId]!}:{})}));
    const svg=routeLabelsSvg(labels,width,height);
    await sharp(output,{raw:{width,height,channels:4},limitInputPixels:MAXIMUM_CANVAS_PIXELS})
      .composite([{input:svg,blend:"over"}])
      .png({compressionLevel:9,adaptiveFiltering:false,palette:false}).toFile(outputPath);
    return {...(envelope.numbering?{schemaVersion:5,policy:'BOULDER_PHOTO_ORDER_V1',numbering:envelope.numbering}:{schemaVersion:4,policy:"LEFT_TO_RIGHT_STARTS_V1"}),
      palette:ROUTE_PALETTE.map(color=>'#'+color.map(value=>value.toString(16).padStart(2,'0')).join('')),defaultColor:"#ff00e3",routes};
    } finally { output.fill(0); photo.data.fill(0); }
  } finally {
    for (const buffer of buffers) buffer.fill(0);
    archive.fill(0);
  }
}

function layerCanvasOffset(attributes: Record<string, string>): { x: number; y: number } {
  const coordinate = (value: string | undefined): number => {
    if (value === undefined) return 0;
    if (!/^-?(?:0|[1-9][0-9]*)$/u.test(value)) throw new Error("ORA layer offset is invalid");
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || Math.abs(parsed) > 2_147_483_647) {
      throw new Error("ORA layer offset is invalid");
    }
    return parsed;
  };
  return {x: coordinate(attributes.x), y: coordinate(attributes.y)};
}

function visibleLayerBounds(
  attributes: Record<string, string>, width: number, height: number,
  canvasWidth: number, canvasHeight: number,
): {sourceLeft: number; sourceTop: number; left: number; top: number; width: number; height: number} | null {
  const {x,y} = layerCanvasOffset(attributes);
  const left = Math.max(0,x);
  const top = Math.max(0,y);
  const right = Math.min(canvasWidth,x+width);
  const bottom = Math.min(canvasHeight,y+height);
  if (right <= left || bottom <= top) return null;
  return {sourceLeft:left-x,sourceTop:top-y,left,top,width:right-left,height:bottom-top};
}

interface ZipEntry {
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

function parseZipEntries(archive: Buffer): Map<string, ZipEntry> {
  const minimum = Math.max(0, archive.length - 65_557);
  let eocd = -1;
  for (let offset = archive.length - 22; offset >= minimum; offset -= 1) {
    if (archive.readUInt32LE(offset) === 0x06054b50) {
      eocd = offset;
      break;
    }
  }
  if (eocd < 0) throw new Error("ZIP directory is absent");
  const count = archive.readUInt16LE(eocd + 10);
  const directorySize = archive.readUInt32LE(eocd + 12);
  const directoryOffset = archive.readUInt32LE(eocd + 16);
  if (count < 1 || count > 10_000 || directoryOffset + directorySize > eocd) {
    throw new Error("ZIP directory is invalid");
  }
  const entries = new Map<string, ZipEntry>();
  let offset = directoryOffset;
  for (let index = 0; index < count; index += 1) {
    if (offset + 46 > archive.length || archive.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("ZIP entry is invalid");
    }
    const flags = archive.readUInt16LE(offset + 8);
    const method = archive.readUInt16LE(offset + 10);
    const compressedSize = archive.readUInt32LE(offset + 20);
    const uncompressedSize = archive.readUInt32LE(offset + 24);
    const nameLength = archive.readUInt16LE(offset + 28);
    const extraLength = archive.readUInt16LE(offset + 30);
    const commentLength = archive.readUInt16LE(offset + 32);
    const localOffset = archive.readUInt32LE(offset + 42);
    const end = offset + 46 + nameLength + extraLength + commentLength;
    if (
      end > archive.length || (flags & 0x1) !== 0 || ![0, 8].includes(method) ||
      uncompressedSize > MAXIMUM_ARCHIVE_ENTRY_BYTES
    ) {
      throw new Error("ZIP entry boundary is invalid");
    }
    const name = decodeUtf8(archive.subarray(offset + 46, offset + 46 + nameLength));
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/u.test(name) ||
        name.startsWith("/") || name.split("/").includes("..") || entries.has(name)) {
      throw new Error("ZIP entry name is invalid");
    }
    entries.set(name, { method, compressedSize, uncompressedSize, localOffset });
    offset = end;
  }
  if (offset !== directoryOffset + directorySize) throw new Error("ZIP directory size differs");
  return entries;
}

function extractZipEntry(
  archive: Buffer,
  entries: Map<string, ZipEntry>,
  name: string,
  maximumBytes: number,
): Buffer {
  const entry = entries.get(name);
  if (!entry || entry.uncompressedSize < 1 || entry.uncompressedSize > maximumBytes) {
    throw new Error("required ZIP entry is absent");
  }
  const offset = entry.localOffset;
  if (offset + 30 > archive.length || archive.readUInt32LE(offset) !== 0x04034b50) {
    throw new Error("ZIP local entry is invalid");
  }
  const nameLength = archive.readUInt16LE(offset + 26);
  const extraLength = archive.readUInt16LE(offset + 28);
  const dataOffset = offset + 30 + nameLength + extraLength;
  const dataEnd = dataOffset + entry.compressedSize;
  if (dataEnd > archive.length) throw new Error("ZIP entry data is truncated");
  const compressed = archive.subarray(dataOffset, dataEnd);
  const result = entry.method === 0
    ? Buffer.from(compressed)
    : inflateRawSync(compressed, { maxOutputLength: maximumBytes });
  if (result.length !== entry.uncompressedSize) throw new Error("ZIP entry size differs");
  return result;
}

function parseXmlAttributes(tag: string): Record<string, string> {
  const attributes: Record<string, string> = {};
  const body = tag.replace(/^<layer\b/u, "").replace(/\/>$/u, "");
  let consumed = "";
  const expression = /\s+([A-Za-z_:][A-Za-z0-9_.:-]*)="([^"]*)"/gu;
  for (const match of body.matchAll(expression)) {
    consumed += match[0];
    const key = match[1]!;
    if (attributes[key] !== undefined) throw new Error("duplicate XML attribute");
    attributes[key] = decodeXml(match[2]!);
  }
  if (consumed !== body) throw new Error("ORA layer XML is malformed");
  return attributes;
}

function decodeXml(value: string): string {
  return value.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/gu, (entity) => {
    if (entity === "&amp;") return "&";
    if (entity === "&lt;") return "<";
    if (entity === "&gt;") return ">";
    if (entity === "&quot;") return '"';
    if (entity === "&apos;") return "'";
    const hexadecimal = entity.startsWith("&#x");
    const value = Number.parseInt(entity.slice(hexadecimal ? 3 : 2, -1), hexadecimal ? 16 : 10);
    if (!Number.isInteger(value) || value < 0 || value > 0x10ffff ||
        (value >= 0xd800 && value <= 0xdfff)) {
      throw new Error("XML scalar is invalid");
    }
    return String.fromCodePoint(value);
  });
}

async function runTool(
  executable: string,
  args: string[],
  workingDirectory: string,
  captureOutput = false,
): Promise<string> {
  const child = spawn(executable, args, {
    cwd: workingDirectory,
    shell: false,
    windowsHide: true,
    stdio: ["ignore", captureOutput ? "pipe" : "ignore", "pipe"],
    env: {
      PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
      HOME: workingDirectory,
      XDG_CONFIG_HOME: `${workingDirectory}/config`,
      XDG_CACHE_HOME: `${workingDirectory}/cache`,
    },
  });
  const stdout = captureOutput
    ? collectBounded(child.stdout, MAXIMUM_TOOL_DIAGNOSTIC_BYTES)
    : Promise.resolve(Buffer.alloc(0));
  const stderr = collectBounded(child.stderr, MAXIMUM_TOOL_DIAGNOSTIC_BYTES);
  let timer: NodeJS.Timeout | undefined;
  try {
    const exit = new Promise<number>((resolveExit, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => {
        if (signal !== null || code === null) reject(new Error("tool terminated"));
        else resolveExit(code);
      });
    });
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("tool timed out"));
      }, TOOL_TIMEOUT_MS);
    });
    const [code, output] = await Promise.race([
      Promise.all([exit, stdout, stderr]).then(([status, bytes]) => [status, bytes] as const),
      timeout,
    ]);
    if (code !== 0) throw new Error("Drawpile replay tool rejected input");
    return decodeUtf8(output);
  } finally {
    if (timer) clearTimeout(timer);
    child.kill("SIGKILL");
  }
}

async function describeArtifact(
  kind: ArtifactDescriptor["kind"],
  fileName: string,
  path: string,
  mimeType: string,
): Promise<ArtifactDescriptor> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const hash = createHash("sha256");
  let byteSize = 0;
  const buffer = Buffer.allocUnsafe(1_048_576);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > MAXIMUM_ARCHIVE_ENTRY_BYTES) {
      throw new Error("artifact size is invalid");
    }
    for (;;) {
      const read = await handle.read(buffer, 0, buffer.length, null);
      if (read.bytesRead === 0) break;
      byteSize += read.bytesRead;
      hash.update(buffer.subarray(0, read.bytesRead));
    }
  } finally {
    buffer.fill(0);
    await handle.close();
  }
  return {
    id: randomUUID(),
    kind,
    fileName,
    sha256: hash.digest("hex"),
    byteSize,
    mimeType,
  };
}

async function copyInheritedRecording(
  fd: number,
  path: string,
  maximumBytes: number,
): Promise<{ sha256: string; byteSize: number }> {
  const destination = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  const hash = createHash("sha256");
  let byteSize = 0;
  try {
    const source = createReadStream("", { fd, autoClose: false });
    for await (const value of source) {
      const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value as Uint8Array);
      byteSize += chunk.length;
      if (byteSize > maximumBytes) throw new Error("recording size limit exceeded");
      hash.update(chunk);
      let offset = 0;
      while (offset < chunk.length) {
        const written = await destination.write(chunk, offset, chunk.length - offset, null);
        if (written.bytesWritten < 1) throw new Error("recording write stalled");
        offset += written.bytesWritten;
      }
    }
    if (byteSize < 1) throw new Error("recording is empty");
    await destination.sync();
    return { sha256: hash.digest("hex"), byteSize };
  } finally {
    await destination.close();
  }
}

async function writeExclusive(path: string, bytes: Buffer): Promise<void> {
  const handle = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function readInheritedFd(fd: number, maximumBytes: number): Promise<Buffer> {
  return collectBounded(createReadStream("", { fd, autoClose: false }), maximumBytes);
}

function collectBounded(
  stream: NodeJS.ReadableStream | null,
  maximumBytes: number,
): Promise<Buffer> {
  if (!stream) return Promise.reject(new Error("required stream is absent"));
  return new Promise((resolveResult, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    const fail = (error: unknown): void => {
      if (settled) return;
      settled = true;
      for (const chunk of chunks) chunk.fill(0);
      reject(error);
    };
    stream.on("data", (value: Buffer | Uint8Array | string) => {
      if (settled) return;
      const chunk = Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(value);
      total += chunk.length;
      if (total > maximumBytes) {
        fail(new Error("stream size limit exceeded"));
      } else {
        chunks.push(chunk);
      }
    });
    stream.once("error", fail);
    stream.once("end", () => {
      if (settled) return;
      settled = true;
      resolveResult(Buffer.concat(chunks, total));
    });
  });
}

function resolveOutput(root: string, fileName: string): string {
  const path = resolve(root, fileName);
  if (path !== `${root}/${fileName}`) throw new Error("output path differs");
  return path;
}

function requiredArtifact(
  artifacts: Map<string, ArtifactDescriptor>,
  kind: ArtifactDescriptor["kind"],
): ArtifactDescriptor {
  const artifact = artifacts.get(kind);
  if (!artifact) throw new Error("required artifact is absent");
  return artifact;
}

function expectRecord(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: string[]): void {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw new Error("object keys differ from contract");
  }
}

function integerField(value: Record<string, unknown>, key: string): number {
  const field = value[key];
  if (!Number.isInteger(field) || (field as number) < 0) throw new Error(`${key} is invalid`);
  return field as number;
}

function stringField(value: Record<string, unknown>, key: string): string {
  const field = value[key];
  if (typeof field !== "string") throw new Error(`${key} is invalid`);
  return field;
}

function isStringMatching(value: unknown, pattern: RegExp): value is string {
  return typeof value === "string" && pattern.test(value);
}

function isLayerId(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 8_388_607;
}

function isCounter(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 4_294_967_295;
}

function decodeUtf8(bytes: Buffer): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function digest(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

void main().catch((error: unknown) => {
  // The caller logs the tail of stderr; say which check failed (never input contents).
  const name = error instanceof Error ? error.name : typeof error;
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`${name}: ${message.slice(0, 300)}\n`);
  process.exitCode = 1;
});
