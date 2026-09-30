import { createHash } from "node:crypto";
import {
  canonicalJson,
  catalogMediaReferenceIdentity,
  CatalogStoredProposalEnvelopeV5Schema,
  RockdevCatalogEvidenceRequestV1Schema,
  RockdevCatalogEvidenceResponseV1Schema,
  SourceImageReceiptV1Schema,
  SourceImageWriteRequestV1Schema,
  UuidSchema,
  type CatalogStoredProposalEnvelopeV5,
  type CatalogRockdevPhotoSourceLocator,
  type RockdevCatalogEvidenceRequestV1,
  type RockdevCatalogEvidenceResponseV1,
} from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";
import { z } from "zod";

type TopoChange = Extract<
  CatalogStoredProposalEnvelopeV5["changes"][number],
  { entityKind: "TOPO" }
>;

interface SnapshotRow {
  snapshot_id: string;
  canonical_payload: unknown;
  snapshot_sha256: string;
  proposal_id: string;
}

interface TopoRow {
  protected_photo_id: string;
  blob_id: string;
  photo_object_key: string;
  photo_sha256: string;
  photo_byte_size: string;
  photo_mime_type: "image/jpeg" | "image/png" | "image/webp";
  photo_width: number;
  photo_height: number;
  background_pixel_sha256: string;
  photo_pixel_decoder_sha256: string;
  photo_source_kind: "DIRECT" | "MERGIN";
  photo_upload_intent_id: string | null;
  photo_upload_intent_state: string | null;
  photo_mergin_import_id: string | null;
  photo_mergin_import_state: string | null;
  drawing_document_id: string;
  drawing_export_bundle_id: string;
  export_bundle_sha256: string;
  export_manifest_sha256: string;
  export_artifact_id: string;
  export_object_key: string;
  export_artifact_sha256: string;
  export_byte_size: string;
  export_mime_type: string;
  export_source_request: unknown;
  export_source_receipt: unknown;
}

interface LineRow {
  line_id: string;
  semantic_layer_id: string;
  drawpile_layer_id: string;
  label: string;
}

export class RockdevCatalogEvidenceError extends Error {
  constructor(
    readonly code: "not_found" | "conflict" | "invalid_evidence",
    message: string,
  ) {
    super(message);
  }
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function safePositiveInteger(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new RockdevCatalogEvidenceError("invalid_evidence", `${label} is invalid`);
  }
  return parsed;
}

function sourceLocator(source: TopoRow): CatalogRockdevPhotoSourceLocator {
  if (
    source.photo_source_kind === "DIRECT" &&
    source.photo_upload_intent_state === "COMPLETED" &&
    source.photo_mergin_import_id === null
  ) {
    const uploadId = UuidSchema.safeParse(source.photo_upload_intent_id);
    if (uploadId.success) return { kind: "DIRECT_PROTECTED_UPLOAD", uploadId: uploadId.data };
  }
  if (
    source.photo_source_kind === "MERGIN" &&
    source.photo_upload_intent_id === null &&
    source.photo_mergin_import_state === "COMPLETED"
  ) {
    const requestId = UuidSchema.safeParse(source.photo_mergin_import_id);
    if (requestId.success && requestId.data === source.protected_photo_id) {
      return { kind: "MERGIN_IMPORT", requestId: requestId.data };
    }
  }
  throw new RockdevCatalogEvidenceError(
    "invalid_evidence",
    "protected photo has no exact completed source locator",
  );
}

function lengthPrefixedUtf8(value: string): string {
  return `${Buffer.byteLength(value, "utf8")}:${value}`;
}

function lineMappingDigest(
  lines: RockdevCatalogEvidenceResponseV1["topos"][number]["lines"],
): string {
  const rows = [...lines]
    .sort((left, right) => left.sortOrder - right.sortOrder)
    .map((line) => {
      const problem = line.problem.kind === "SOURCE"
        ? line.problem.localRef
        : line.problem.catalogEntityId.toLowerCase();
      return [
        String(line.sortOrder),
        line.rockdevLineId.toLowerCase(),
        line.semanticLayerId.toLowerCase(),
        String(line.drawpileLayerId),
        line.problem.kind,
        problem,
        line.label,
      ].map(lengthPrefixedUtf8).join("|");
    })
    .join("\n");
  return sha256(`TOPOMARE_CATALOG_TOPO_LINE_MAPPING_V1\n${rows}`);
}

export class RockdevCatalogEvidenceService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly ttlMs = 60_000,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (!Number.isInteger(ttlMs) || ttlMs < 1_000 || ttlMs > 300_000) {
      throw new Error("Rockdev Catalog evidence TTL must be from 1000 to 300000 milliseconds");
    }
  }

  async load(
    proposalIdInput: string,
    requestInput: RockdevCatalogEvidenceRequestV1,
  ): Promise<RockdevCatalogEvidenceResponseV1> {
    const request = RockdevCatalogEvidenceRequestV1Schema.parse(requestInput);
    const proposalId = UuidSchema.parse(proposalIdInput);
    if (request.proposalId !== proposalId) {
      throw new RockdevCatalogEvidenceError("conflict", "proposal path and body differ");
    }
    const snapshotResult = await this.pool.query<SnapshotRow>(
      `
        SELECT snapshot_id, canonical_payload, snapshot_sha256, proposal_id
        FROM rockdev.catalog_evidence_snapshots
        WHERE proposal_id = $1 LIMIT 2
      `,
      [proposalId],
    );
    const snapshot = snapshotResult.rows[0];
    if (!snapshot) {
      throw new RockdevCatalogEvidenceError("not_found", "proposal evidence was not found");
    }
    if (snapshotResult.rows.length !== 1) {
      throw new RockdevCatalogEvidenceError("invalid_evidence","proposal has ambiguous snapshot evidence");
    }
    if (sha256(canonicalJson(snapshot.canonical_payload)) !== snapshot.snapshot_sha256) {
      throw new RockdevCatalogEvidenceError("invalid_evidence", "snapshot digest is invalid");
    }
    const parsedSnapshot = RockdevSnapshotSchema.safeParse(snapshot.canonical_payload);
    if (!parsedSnapshot.success) {
      throw new RockdevCatalogEvidenceError("invalid_evidence", "snapshot payload is invalid");
    }
    const envelope = parsedSnapshot.data.envelope;
    const envelopeSha256 = sha256(canonicalJson(envelope));
    if (
      envelope.sourceSystem !== "ROCKDEV" ||
      envelopeSha256 !== request.proposalPayloadSha256
    ) {
      throw new RockdevCatalogEvidenceError(
        "conflict",
        "proposal payload digest does not match the sealed Rockdev envelope",
      );
    }
    const changes = envelope.changes.filter(
      (change): change is TopoChange => change.entityKind === "TOPO",
    );
    const requestedRefs = new Set(request.importRequest.topos.map((topo) => topo.localRef));
    if (
      changes.length === 0 ||
      requestedRefs.size !== changes.length ||
      changes.some((change) => !requestedRefs.has(change.localRef))
    ) {
      throw new RockdevCatalogEvidenceError(
        "conflict",
        "media import request must cover every sealed topo exactly once",
      );
    }
    const topos = [];
    for (const change of changes) {
      topos.push(await this.loadTopo(snapshot.snapshot_id, envelope, change));
    }
    const generatedAt = this.now();
    const body = {
      schemaVersion: 1 as const,
      contract: "topomare.rockdev.catalog-evidence.v1" as const,
      requestId: request.requestId,
      proposalId,
      proposalPayloadSha256: envelopeSha256,
      generatedAt: generatedAt.toISOString(),
      expiresAt: new Date(generatedAt.getTime() + this.ttlMs).toISOString(),
      topos,
    };
    return RockdevCatalogEvidenceResponseV1Schema.parse({
      ...body,
      evidenceSha256: sha256(canonicalJson(body)),
    });
  }

  private async loadTopo(
    snapshotId: string,
    envelope: CatalogStoredProposalEnvelopeV5,
    change: TopoChange,
  ): Promise<RockdevCatalogEvidenceResponseV1["topos"][number]> {
    const result = await this.pool.query<TopoRow>(
      `
        SELECT photo.id AS protected_photo_id,
               blob.id AS blob_id,
               blob.object_key AS photo_object_key,
               blob.sha256 AS photo_sha256,
               blob.byte_size::text AS photo_byte_size,
               blob.mime_type AS photo_mime_type,
               blob.width AS photo_width,
               blob.height AS photo_height,
               photo.canonical_pixel_sha256 AS background_pixel_sha256,
               photo.pixel_decoder_sha256 AS photo_pixel_decoder_sha256,
               photo_submission.source_kind::text AS photo_source_kind,
               photo_submission.upload_intent_id::text AS photo_upload_intent_id,
               upload_intent.state::text AS photo_upload_intent_state,
               attachment_import.id::text AS photo_mergin_import_id,
               attachment_import.state::text AS photo_mergin_import_state,
               document.id AS drawing_document_id,
               bundle.id AS drawing_export_bundle_id,
               bundle.bundle_sha256 AS export_bundle_sha256,
               bundle.manifest_sha256 AS export_manifest_sha256,
               artifact.id AS export_artifact_id,
               artifact.object_key AS export_object_key,
               artifact.sha256 AS export_artifact_sha256,
               artifact.byte_size::text AS export_byte_size,
               artifact.mime_type AS export_mime_type,
               publication.source_request AS export_source_request,
               publication.source_receipt AS export_source_receipt
        FROM rockdev.catalog_evidence_snapshots AS snapshot
        JOIN rockdev.catalog_evidence_export_links AS snapshot_export
          ON snapshot_export.snapshot_id = snapshot.snapshot_id
        JOIN rockdev.drawing_export_bundles AS bundle
          ON bundle.id = snapshot_export.drawing_export_bundle_id
        JOIN rockdev.drawing_documents AS document ON document.id = bundle.drawing_document_id
        JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
        JOIN rockdev.photo_submissions AS photo_submission ON photo_submission.id = photo.submission_id
        JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
        LEFT JOIN rockdev.photo_upload_intents AS upload_intent
          ON upload_intent.id = photo_submission.upload_intent_id
        LEFT JOIN rockdev.mergin_attachment_imports AS attachment_import
          ON attachment_import.id = photo.id
         AND attachment_import.photo_submission_id = photo_submission.id
        JOIN rockdev.catalog_evidence_blob_links AS snapshot_blob
          ON snapshot_blob.snapshot_id = snapshot.snapshot_id AND snapshot_blob.blob_id = blob.id
        JOIN rockdev.drawing_export_artifacts AS artifact
          ON artifact.bundle_id = bundle.id AND artifact.kind = 'PNG'
        JOIN rockdev.drawpile_export_source_publications AS publication
          ON publication.export_artifact_id = artifact.id
        WHERE snapshot.snapshot_id = $1
          AND document.id = $2
          AND bundle.id = $3
          AND blob.sha256 = $4
          AND photo.canonical_pixel_sha256 = $5
          AND bundle.bundle_sha256 = $6
          AND snapshot.canonical_payload->'envelope' = $7::jsonb
          AND photo.deleted_at IS NULL
          AND blob.purged_at IS NULL
          AND rockdev.export_bundle_is_promotion_usable(bundle.id)
      `,
      [
        snapshotId,
        change.drawingDocumentId,
        change.drawingExportBundleId,
        change.photoBlobSha256,
        change.backgroundPixelSha256,
        change.exportBundleSha256,
        canonicalJson(envelope),
      ],
    );
    const source = result.rows[0];
    if (!source || result.rows.length !== 1 || source.export_mime_type !== "image/png") {
      throw new RockdevCatalogEvidenceError(
        "invalid_evidence",
        `topo ${change.localRef} has no unique usable photo/export evidence`,
      );
    }
    if ("drawingRevision" in change) {
      const revision = change.drawingRevision;
      const verified = await this.pool.query(`SELECT id FROM rockdev.drawing_revisions
        WHERE id=$1 AND drawing_document_id=$2 AND revision_number=$3
          AND recording_prefix_sha256=$4 AND snapshot_sha256=$5 AND rendered_png_sha256=$6
          AND verified AND verified_at=$7::timestamptz`,
        [revision.drawingRevisionId, change.drawingDocumentId, revision.revisionNumber,
          revision.recordingPrefixSha256, revision.snapshotSha256, revision.renderedPngSha256, revision.verifiedAt]);
      if (verified.rows.length !== 1 || source.export_artifact_sha256 !== revision.renderedPngSha256) {
        throw new RockdevCatalogEvidenceError("invalid_evidence",
          `topo ${change.localRef} export does not match its verified drawing revision`);
      }
    }
    const lineResult = await this.pool.query<LineRow>(
      `
        SELECT line.id AS line_id,
               line.semantic_layer_id::text AS semantic_layer_id,
               mapping.drawpile_layer_id::text AS drawpile_layer_id,
               line.label
        FROM rockdev.drawing_export_line_mappings AS mapping
        JOIN rockdev.topo_lines AS line ON line.id = mapping.line_id
        WHERE mapping.bundle_id = $1
          AND line.drawing_document_id = $2
          AND line.state = 'ACTIVE'
          AND line.semantic_layer_id = mapping.semantic_layer_id
          AND line.drawpile_layer_id = mapping.drawpile_layer_id
      `,
      [source.drawing_export_bundle_id, source.drawing_document_id],
    );
    const byLayer = new Map(lineResult.rows.map((line) => [line.semantic_layer_id, line]));
    const lines = change.lines.map((proposed, sortOrder) => {
      const line = byLayer.get(proposed.layerId);
      if (!line || line.label !== proposed.label) {
        throw new RockdevCatalogEvidenceError(
          "invalid_evidence",
          `topo ${change.localRef} line mapping is incomplete`,
        );
      }
      return {
        rockdevLineId: line.line_id,
        semanticLayerId: line.semantic_layer_id,
        drawpileLayerId: safePositiveInteger(line.drawpile_layer_id, "Drawpile layer ID"),
        problem: catalogMediaReferenceIdentity(proposed.problem),
        label: line.label,
        sortOrder,
      };
    });
    if (lines.length !== lineResult.rows.length) {
      throw new RockdevCatalogEvidenceError(
        "invalid_evidence",
        `topo ${change.localRef} line count differs from its verified export`,
      );
    }
    const mappingSha256 = lineMappingDigest(lines);
    const sourceRequest = SourceImageWriteRequestV1Schema.safeParse(
      source.export_source_request,
    );
    const sourceReceipt = SourceImageReceiptV1Schema.safeParse(
      source.export_source_receipt,
    );
    if (!sourceRequest.success || !sourceReceipt.success) {
      throw new RockdevCatalogEvidenceError(
        "invalid_evidence",
        `topo ${change.localRef} has no exact Drawpile source publication`,
      );
    }
    const binding = sourceRequest.data.sourceBinding;
    const receipt = sourceReceipt.data;
    const { receiptSha256: _receiptSha256, ...receiptBody } = receipt;
    if (
      sourceRequest.data.authority !== "DRAWPILE_EXPORT_WRITE" ||
      sourceRequest.data.requestId !== source.export_artifact_id ||
      binding.kind !== "DRAWPILE_EXPORT" ||
      (binding.kind === "DRAWPILE_EXPORT" && (
        binding.drawingDocumentId !== source.drawing_document_id ||
        binding.drawingExportBundleId !== source.drawing_export_bundle_id ||
        binding.exportArtifactId !== source.export_artifact_id ||
        binding.exportBundleSha256 !== source.export_bundle_sha256 ||
        binding.exportManifestSha256 !== source.export_manifest_sha256 ||
        binding.lineMappingSha256 !== mappingSha256
      )) ||
      sourceRequest.data.expectedSha256 !== source.export_artifact_sha256 ||
      sourceRequest.data.expectedByteSize !==
        safePositiveInteger(source.export_byte_size, "export byte size") ||
      receipt.authority !== "DRAWPILE_EXPORT_WRITE" ||
      receipt.requestId !== source.export_artifact_id ||
      receipt.requestSha256 !== sha256(canonicalJson(sourceRequest.data)) ||
      receipt.sourceBindingSha256 !== sha256(canonicalJson(binding)) ||
      receipt.object.objectKey !== source.export_object_key ||
      receipt.object.sha256 !== source.export_artifact_sha256 ||
      receipt.object.byteSize !== sourceRequest.data.expectedByteSize ||
      receipt.object.mimeType !== "image/png" ||
      receipt.receiptSha256 !== sha256(canonicalJson(receiptBody))
    ) {
      throw new RockdevCatalogEvidenceError(
        "invalid_evidence",
        `topo ${change.localRef} Drawpile source publication conflicts with export evidence`,
      );
    }
    return {
      localRef: change.localRef,
      sourceSnapshotId: snapshotId,
      photoSource: {
        kind: "ROCKDEV_PHOTO",
        protectedPhotoId: source.protected_photo_id,
        blobId: source.blob_id,
        sourceLocator: sourceLocator(source),
        objectKey: source.photo_object_key,
        sha256: source.photo_sha256,
        byteSize: safePositiveInteger(source.photo_byte_size, "photo byte size"),
        mimeType: source.photo_mime_type,
        width: source.photo_width,
        height: source.photo_height,
        canonicalPixelSha256: source.background_pixel_sha256,
        pixelDecoderSha256: source.photo_pixel_decoder_sha256,
      },
      exportSource: {
        kind: "DRAWPILE_TOPO_PNG",
        drawingDocumentId: source.drawing_document_id,
        drawingExportBundleId: source.drawing_export_bundle_id,
        exportArtifactId: source.export_artifact_id,
        objectKey: source.export_object_key,
        sha256: source.export_artifact_sha256,
        byteSize: safePositiveInteger(source.export_byte_size, "export byte size"),
        mimeType: "image/png",
        exportBundleSha256: source.export_bundle_sha256,
        exportManifestSha256: source.export_manifest_sha256,
        lineMappingSha256: mappingSha256,
      },
      lines,
      lineMappingSha256: mappingSha256,
    };
  }
}

const RockdevSnapshotSchema = z
  .object({ envelope: CatalogStoredProposalEnvelopeV5Schema })
  .passthrough();
