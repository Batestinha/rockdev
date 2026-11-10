import {
  CatalogCharacteristicV3Schema,
  RockdevPlacePromotionMediaSchema,
  type CatalogProposalEnvelopeV4,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { RockdevPromotionError } from "./promotion-service.js";
import {problemPublicationBlocker} from './topo-completion.js';

interface PhotoRow {
  submission_id: string;
  boulder_id: string;
  source_kind: "DIRECT" | "MERGIN";
  source_project_id: string | null;
  source_feature_id: string | null;
  source_version: string | null;
  captured_at: Date;
  protected_photo_id: string | null;
  blob_id: string | null;
  blob_sha256: string | null;
  canonical_pixel_sha256: string | null;
  deleted_at: Date | null;
  purged_at: Date | null;
}

interface DrawingRow {
  id: string;
  photo_id: string;
  state: "PENDING_PROVISION" | "ACTIVE" | "ARCHIVED" | "FAILED";
  drawing_revision_id: string | null;
  revision_number: string | null;
  recording_prefix_sha256: string | null;
  snapshot_sha256: string | null;
  rendered_png_sha256: string | null;
  revision_verified_at: Date | null;
  verification_result: unknown;
  editing_pending: boolean;
}

interface LineRow {
  id: string;
  drawing_document_id: string;
  semantic_layer_id: string;
  drawpile_layer_id: string | null;
  label: string;
  stable_code: string;
  problem_name: string | null;
  grade_system: string | null;
  grade_value: string | null;
  description: string;
  metadata_revision: string;
  target_catalog_entity_id: string | null;
  base_catalog_version: number | null;
  state: "ACTIVE" | "WITHDRAWN";
  binding_conflict?:boolean;
}

interface CharacteristicRow {
  topo_line_id: string;
  key: string;
  value_schema_version: number;
  payload: unknown;
}

interface ExportRow {
  id: string;
  drawing_document_id: string;
  manifest_sha256: string;
  bundle_sha256: string;
  background_pixel_sha256: string;
  rendered_png_sha256: string | null;
  verified_at: Date;
  usable: boolean;
}

interface ExportMappingRow {
  bundle_id: string;
  line_id: string;
  semantic_layer_id: string;
  drawpile_layer_id: string;
}

export interface PromotionMediaAggregate {
  photos: PhotoRow[];
  drawings: DrawingRow[];
  lines: LineRow[];
  exports: ExportRow[];
  mappings: ExportMappingRow[];
  characteristics: CharacteristicRow[];
}

function selectedExports(aggregate: PromotionMediaAggregate): Map<string, ExportRow> {
  const selected = new Map<string, ExportRow>();
  for (const candidate of aggregate.exports) {
    if (candidate.usable && !selected.has(candidate.drawing_document_id)) {
      selected.set(candidate.drawing_document_id, candidate);
    }
  }
  return selected;
}

function analyzeMedia(aggregate: PromotionMediaAggregate) {
  const blockers: {code:string;detail:string;entityId?:string}[] = [];
  const add = (
    code: string,
    detail: string,
    entityId?: string,
  ) => blockers.push({ code, detail, ...(entityId ? { entityId } : {}) });

  for (const line of aggregate.lines.filter(item => item.state === "ACTIVE")) {
    if(line.binding_conflict)add('CATALOG_IDENTITY_CONFLICT','Resolve this problem’s accepted RockDB identity before publishing',line.id);
    if ((line.grade_system === null) !== (line.grade_value === null)) {
      add("TOPO_METADATA_INCOMPLETE", "A climbing line must specify both the grade system and grade value, or neither", line.id);
    }
    const drawing=aggregate.drawings.find(d=>d.id===line.drawing_document_id);
    const blocker=problemPublicationBlocker({problemId:line.id,description:line.description,
      pending:drawing?.editing_pending??true,verificationResult:drawing?.verification_result,
      ...(drawing?.drawing_revision_id&&drawing.revision_number&&drawing.rendered_png_sha256&&drawing.revision_verified_at?{
        revision:{revisionId:drawing.drawing_revision_id,revisionNumber:Number(drawing.revision_number),
          renderedPngSha256:drawing.rendered_png_sha256,verifiedAt:drawing.revision_verified_at.toISOString()}}:{})});
    if(blocker)add('TOPO_PROBLEM_UNFINISHED',blocker,line.id);
  }
  const drawingByPhoto = new Map(aggregate.drawings.map((drawing) => [drawing.photo_id, drawing]));
  const exportByDrawing = selectedExports(aggregate);
  for (const photo of aggregate.photos) {
    if (photo.protected_photo_id === null || photo.blob_id === null) {
      add(
        "PHOTO_NOT_PROTECTED",
        "An accepted photo submission has not completed immutable media verification",
        photo.submission_id,
      );
      continue;
    }
    const drawing = drawingByPhoto.get(photo.protected_photo_id);
    if ((photo.deleted_at !== null || photo.purged_at !== null) && drawing) {
      add(
        "DELETED_MEDIA_INCLUDED",
        "A topo drawing still depends on deleted or purged media",
        photo.protected_photo_id,
      );
    }
  }

  for (const drawing of aggregate.drawings) {
    const photo = aggregate.photos.find(candidate => candidate.protected_photo_id === drawing.photo_id);
    if (drawing.state !== "ACTIVE" || !photo || photo.deleted_at !== null || photo.purged_at !== null) {
      add("TOPO_EXPORT_UNVERIFIED","Every proposed topo must have an active drawing and available protected background",drawing.id);
    }
    if (!drawing.drawing_revision_id || !drawing.revision_number || !drawing.recording_prefix_sha256 ||
        !drawing.snapshot_sha256 || !drawing.rendered_png_sha256 || !drawing.revision_verified_at ||
        !Number.isSafeInteger(Number(drawing.revision_number)) || Number(drawing.revision_number) < 1) {
      add("TOPO_REVISION_UNVERIFIED","Every proposed topo must bind its latest verified native drawing revision",drawing.id);
    }
    const lines = aggregate.lines.filter(
      (line) => line.drawing_document_id === drawing.id && line.state === "ACTIVE",
    );
    if (
      lines.length === 0 || lines.length > 256 ||
      lines.some(
        (line) =>
          line.drawpile_layer_id === null ||
          (line.grade_system === null) !== (line.grade_value === null),
      )
    ) {
      add(
        "LINE_METADATA_INCOMPLETE",
        "Every topo needs at least one active line with one provisioned layer and complete grade metadata",
        drawing.id,
      );
    }
    const selected = exportByDrawing.get(drawing.id);
    if (!selected || selected.background_pixel_sha256 !== photo?.canonical_pixel_sha256 ||
        selected.rendered_png_sha256 !== drawing.rendered_png_sha256) {
      add(
        "TOPO_EXPORT_UNVERIFIED",
        "The drawing needs a receipted PNG export with verified replay, permissions, background and semantic layers",
        drawing.id,
      );
      continue;
    }
    const mappings = aggregate.mappings.filter((mapping) => mapping.bundle_id === selected.id);
    if (
      mappings.length !== lines.length ||
      lines.some(
        (line) =>
          !mappings.some(
            (mapping) =>
              mapping.line_id === line.id &&
              mapping.semantic_layer_id === line.semantic_layer_id &&
              mapping.drawpile_layer_id === line.drawpile_layer_id,
          ),
      )
    ) {
      add(
        "TOPO_EXPORT_UNVERIFIED",
        "The verified export does not contain exactly one mapping for every active semantic line",
        selected.id,
      );
    }
  }

  return blockers;
}

export function derivePlacePromotionMedia(aggregate: PromotionMediaAggregate, visibility: "PRIVATE" | "MEMBERS" | "PUBLIC") {
  const blockers = analyzeMedia(aggregate);
  if (blockers.length > 0) throw new RockdevPromotionError("snapshot_not_ready",blockers[0]!.detail);
  const { photos, drawings, lines } = aggregate;
  const exportByDrawing = selectedExports(aggregate);
  const changes: CatalogProposalEnvelopeV4["changes"] = [];
  for (const line of lines.filter((candidate) => candidate.state === "ACTIVE")) {
    const drawing = drawings.find((candidate) => candidate.id === line.drawing_document_id)!;
    const photo = photos.find((candidate) => candidate.protected_photo_id === drawing.photo_id)!;
    changes.push({
      entityKind: "PROBLEM",
      localRef: `line:${line.id}:problem`,
      ...(line.target_catalog_entity_id && line.base_catalog_version
        ? {
            targetCatalogEntityId: line.target_catalog_entity_id,
            baseCatalogVersion: line.base_catalog_version,
          }
        : {}),
      boulder: { kind: "SOURCE", localRef: `place:${photo.boulder_id}` },
      name: line.problem_name,
      stableCode: line.stable_code,
      ...(line.grade_system ? { gradeSystem: line.grade_system } : {}),
      ...(line.grade_value ? { gradeValue: line.grade_value } : {}),
      description: line.description,
      characteristics:aggregate.characteristics.filter(value=>value.topo_line_id===line.id)
        .map(value=>CatalogCharacteristicV3Schema.parse({key:value.key,
          valueSchemaVersion:value.value_schema_version,resolution:"DIRECT",value:value.payload}))
        .sort((left,right)=>left.key.localeCompare(right.key)),
      visibility,
    });
  }

  for (const drawing of drawings) {
    const selected = exportByDrawing.get(drawing.id);
    if (!selected) continue;
    const photo = photos.find((candidate) => candidate.protected_photo_id === drawing.photo_id)!;
    const drawingLines = lines.filter(
      (line) => line.drawing_document_id === drawing.id && line.state === "ACTIVE",
    );
    changes.push({
      entityKind: "TOPO",
      origin: "ROCKDEV_DRAWPILE",
      localRef: `drawing:${drawing.id}:topo`,
      photoBlobSha256: photo.blob_sha256!,
      backgroundPixelSha256: photo.canonical_pixel_sha256!,
      exportBundleSha256: selected.bundle_sha256,
      drawingDocumentId: drawing.id,
      drawingExportBundleId: selected.id,
      drawingRevision: {
        drawingRevisionId: drawing.drawing_revision_id!,
        revisionNumber: Number(drawing.revision_number),
        recordingPrefixSha256: drawing.recording_prefix_sha256!,
        snapshotSha256: drawing.snapshot_sha256!,
        renderedPngSha256: drawing.rendered_png_sha256!,
        verifiedAt: drawing.revision_verified_at!.toISOString(),
      },
      visibility,
      lines: drawingLines.map((line) => ({
        problem: { kind: "SOURCE", localRef: `line:${line.id}:problem` },
        layerId: line.semantic_layer_id,
        label: line.stable_code,
      })),
    });
  }

  const acceptedPhotos = photos.filter((photo) => photo.protected_photo_id !== null && photo.blob_id !== null
    && photo.blob_sha256 !== null && photo.canonical_pixel_sha256 !== null
    && photo.deleted_at === null && photo.purged_at === null);
  const provenance: CatalogProposalEnvelopeV4["provenance"] = [
    ...acceptedPhotos.map((photo) => ({
      kind: "FIELD_OBSERVATION" as const,
      reference: `rockdev:photo:${photo.submission_id}`,
      observedAt: photo.captured_at.toISOString(),
    })),
    ...[...exportByDrawing.values()].map((bundle) => ({
      kind: "DRAWING_EXPORT" as const,
      reference: `rockdev-export:${bundle.id}:${bundle.bundle_sha256}`,
      observedAt: bundle.verified_at.toISOString(),
    })),
  ];
  return { changes, provenance, media: RockdevPlacePromotionMediaSchema.parse({
      photos: acceptedPhotos.map((photo) => {
        const drawing = drawings.find(
          (candidate) => candidate.photo_id === photo.protected_photo_id,
        );
        return {
          id: photo.protected_photo_id!,
          blobId: photo.blob_id!,
          blobSha256: photo.blob_sha256!,
          canonicalPixelSha256: photo.canonical_pixel_sha256!,
          ...(drawing ? { drawingDocumentId: drawing.id } : {}),
        };
      }),
      exports: [...exportByDrawing.values()].map((bundle) => ({
        id: bundle.id,
        drawingDocumentId: bundle.drawing_document_id,
        bundleSha256: bundle.bundle_sha256,
        manifestSha256: bundle.manifest_sha256,
        lineIds: lines
          .filter(
            (line) =>
              line.drawing_document_id === bundle.drawing_document_id &&
              line.state === "ACTIVE",
          )
          .map((line) => line.id),
      })),
    }),
  };
}

// Readiness uses the caller's repeatable-read, read-only snapshot. Sealing and
// submission explicitly request row locks in their serializable transactions.
export async function loadPlacePromotionMedia(client: PoolClient, boulderIds: string[], lockRows: boolean): Promise<PromotionMediaAggregate> {
    const photos = boulderIds.length === 0
      ? { rows: [] as PhotoRow[] }
      : await client.query<PhotoRow>(
          `
            SELECT submission.id AS submission_id, submission.boulder_id,
                   submission.source_kind, submission.source_project_id,
                   submission.source_feature_id, submission.source_version,
                   submission.captured_at,
                   photo.id AS protected_photo_id, photo.blob_id,
                   blob.sha256 AS blob_sha256, photo.canonical_pixel_sha256,
                   photo.deleted_at, blob.purged_at
            FROM rockdev.photo_submissions AS submission
            LEFT JOIN rockdev.protected_photos AS photo
              ON photo.submission_id = submission.id
            LEFT JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
            WHERE submission.boulder_id = ANY($1::uuid[])
              AND submission.archived_at IS NULL
              AND (photo.id IS NULL OR photo.publication_state='ACTIVE')
            ORDER BY submission.id LIMIT 1001 ${lockRows ? 'FOR SHARE OF submission' : ''}
          `,
          [boulderIds],
        );
    const photoIds = photos.rows.flatMap((photo) =>
      photo.protected_photo_id ? [photo.protected_photo_id] : [],
    );
    if (lockRows && photoIds.length > 0) await client.query(`SELECT photo.id
      FROM rockdev.protected_photos photo JOIN rockdev.media_blobs blob ON blob.id=photo.blob_id
      WHERE photo.id=ANY($1::uuid[]) ORDER BY photo.id FOR SHARE OF photo,blob`,[photoIds]);
    const drawings = photoIds.length === 0
      ? { rows: [] as DrawingRow[] }
      : await client.query<DrawingRow>(
          `
            SELECT document.id,document.photo_id,document.state,
              revision.id drawing_revision_id,revision.revision_number::text,
              revision.recording_prefix_sha256,revision.snapshot_sha256,
              revision.rendered_png_sha256,revision.verified_at revision_verified_at,revision.verification_result,
              (EXISTS(SELECT 1 FROM rockdev.outbox pending WHERE pending.aggregate_id=document.id
                AND pending.topic='drawing.revision.reconcile' AND pending.delivered_at IS NULL AND pending.settled_at IS NULL)
               OR EXISTS(SELECT 1 FROM rockdev.topo_editor_leases lease WHERE lease.drawing_document_id=document.id
                 AND lease.released_at IS NULL)
               OR EXISTS(SELECT 1 FROM rockdev.topo_editor_launches launch WHERE launch.drawing_document_id=document.id
                 AND launch.consumed_at IS NULL AND launch.cancelled_at IS NULL AND launch.expires_at>clock_timestamp())) editing_pending
            FROM rockdev.drawing_documents document
            LEFT JOIN rockdev.drawing_revisions revision ON revision.id=document.latest_verified_revision_id AND revision.verified
            WHERE document.photo_id = ANY($1::uuid[])
            ORDER BY document.id LIMIT 1001 ${lockRows ? 'FOR SHARE OF document' : ''}
          `,
          [photoIds],
        );
    const drawingIds = drawings.rows.map((drawing) => drawing.id);
    const lines = drawingIds.length === 0
      ? { rows: [] as LineRow[] }
      : await client.query<LineRow>(
          `
            SELECT line.id, line.drawing_document_id, line.semantic_layer_id,
                   line.drawpile_layer_id, line.label, line.stable_code, line.problem_name, line.grade_system,
                   line.grade_value, line.description, line.metadata_revision,
                   coalesce(binding.catalog_entity_id,line.target_catalog_entity_id) target_catalog_entity_id,
                   greatest(binding.catalog_version,line.base_catalog_version)::double precision base_catalog_version,
                   (binding.catalog_entity_id IS NOT NULL AND line.target_catalog_entity_id IS NOT NULL
                     AND binding.catalog_entity_id<>line.target_catalog_entity_id) binding_conflict,line.state
            FROM rockdev.topo_lines line LEFT JOIN rockdev.catalog_entity_bindings_v3 binding
              ON binding.resource_kind='TOPO_LINE' AND binding.resource_id=line.id
            WHERE line.drawing_document_id = ANY($1::uuid[]) AND line.archived_at IS NULL
            ORDER BY line.id LIMIT 1001 ${lockRows ? 'FOR SHARE OF line' : ''}
          `,
          [drawingIds],
        );
    const exports = drawingIds.length === 0
      ? { rows: [] as ExportRow[] }
      : await client.query<ExportRow>(
          `
            SELECT bundle.id, bundle.drawing_document_id,
                   bundle.manifest_sha256, bundle.bundle_sha256,
                   bundle.background_pixel_sha256, bundle.verified_at,
                   (SELECT png.sha256 FROM rockdev.drawing_export_artifacts png
                     WHERE png.bundle_id=bundle.id AND png.kind='PNG') AS rendered_png_sha256,
                   (rockdev.export_bundle_is_promotion_usable(bundle.id) AND EXISTS (
                     SELECT 1 FROM rockdev.drawing_export_artifacts png
                     JOIN rockdev.drawpile_export_source_publications publication ON publication.export_artifact_id=png.id
                     WHERE png.bundle_id=bundle.id AND png.kind='PNG' AND publication.source_receipt IS NOT NULL
                   )) AS usable
            FROM rockdev.drawing_export_bundles AS bundle
            WHERE bundle.drawing_document_id = ANY($1::uuid[])
            ORDER BY bundle.drawing_document_id, bundle.verified_at DESC, bundle.id DESC LIMIT 1001
          `,
          [drawingIds],
        );
    const exportIds = exports.rows.map((bundle) => bundle.id);
    const mappings = exportIds.length === 0
      ? { rows: [] as ExportMappingRow[] }
      : await client.query<ExportMappingRow>(
          `
            SELECT bundle_id, line_id, semantic_layer_id, drawpile_layer_id
            FROM rockdev.drawing_export_line_mappings
            WHERE bundle_id = ANY($1::uuid[])
            ORDER BY bundle_id, line_id LIMIT 1001
          `,
          [exportIds],
        );
    const lineIds=lines.rows.map(line=>line.id);
    const characteristics=lineIds.length===0
      ? {rows:[] as CharacteristicRow[]}
      : await client.query<CharacteristicRow>(`
          SELECT topo_line_id,key::text,value_schema_version,payload
          FROM rockdev.subject_characteristics
          WHERE topo_line_id=ANY($1::uuid[]) AND status='ACTIVE'
          ORDER BY topo_line_id,key LIMIT 1001
        `,[lineIds]);
  if ([photos.rows,drawings.rows,lines.rows,exports.rows,mappings.rows,characteristics.rows].some((rows) => rows.length > 1000)) {
    throw new RockdevPromotionError("snapshot_not_ready","selected media exceeds the bounded RockDB proposal");
  }
  return { photos: photos.rows, drawings: drawings.rows, lines: lines.rows, exports: exports.rows,
    mappings: mappings.rows, characteristics:characteristics.rows };
}
