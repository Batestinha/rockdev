import { createHash, randomUUID } from "node:crypto";
import { reconcilePlaceGroups } from "./place-grouping.js";
import type {ClimbingNative} from './climbing-native.js';
import {
  canonicalJson,
  CharacteristicReadValueSchema,
  RockdevLineCreateRequestSchema,
  RockdevDraftLineCreateRequestSchema,
  RockdevLineCreateResponseSchema,
  RockdevLineUpdateRequestSchema,
  RockdevLineUpdateResponseSchema,
  type RockdevLineUpdateResponse,
  RockdevPhotoDeleteRequestSchema,
  RockdevPhotoDeleteResponseSchema,
  RockdevPhotoReadAuthorizationResponseSchema,
  RockdevPhotoUploadCompletionRequestSchema,
  RockdevPhotoUploadCompletionResponseSchema,
  RockdevPhotoUploadIntentRequestSchema,
  RockdevPhotoUploadIntentResponseSchema,
  RockdevPlaceMediaResponseSchema,
  RockdevPlaceMediaQueryV3Schema,
  RockdevTopoStartRequestSchema,
  RockdevTopoStartResponseSchema,
  type UploadGatewayRejectionReceipt,
  type RockdevProtectedUploadStatusV1,
  UuidSchema,
  type RockdevLineCreateRequest,
  type RockdevLineCreateResponse,
  type RockdevPhotoDeleteResponse,
  type RockdevPhotoReadAuthorizationResponse,
  type RockdevPhotoUploadCompletionResponse,
  type RockdevPhotoUploadIntentRequest,
  type RockdevPhotoUploadIntentResponse,
  type RockdevPlaceMediaResponse,
  type RockdevTopoStartRequest,
  type RockdevTopoStartResponse,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { AccessService } from "../access-service.js";
import type { DatabasePool } from "../database.js";

export interface RockdevMediaGateway {
  uploadStatus?(input:{uploadId:string}):Promise<RockdevProtectedUploadStatusV1>;
  resumeUpload?(input:{uploadId:string;sourceUploadId:string}):Promise<RockdevProtectedUploadStatusV1>;
  authorizeUpload(input: {
    uploadId: string;
    stagedObjectKey: string;
    expectedSha256: string;
    expectedByteSize: number;
    expectedMimeType: string;
    expectedWidth: number;
    expectedHeight: number;
    expiresAt: string;
  }): Promise<{
    uploadUrl: string;
    uploadMethod: "PUT";
    requiredHeaders: Record<string, string>;
  }>;
  finalizeUpload(input: {
    uploadId: string;
    stagedObjectKey: string;
  }): Promise<{
    objectKey: string;
    sha256: string;
    byteSize: number;
    mimeType: string;
    width: number;
    height: number;
    canonicalPixelSha256: string;
    pixelDecoderSha256: string;
    verifiedAt: string;
  }>;
  authorizeRead(input: {
    photoId: string;
    objectKey: string;
    sha256: string;
  }): Promise<{ url: string; expiresAt: string }>;
  authorizeComposite?(input: {
    photoId: string;
    revisionId: string;
    objectKey: string;
    sha256: string;
  }): Promise<{ url: string; expiresAt: string }>;
}

export type RockdevMediaGatewayRejectionCode =
  | "upload_not_finalizable"
  | "upload_bytes_rejected"
  | "image_decode_rejected"
  | "image_evidence_rejected"
  | "storage_not_found";

export class RockdevMediaGatewayRejection extends Error {
  constructor(
    readonly gatewayCode: RockdevMediaGatewayRejectionCode,
    readonly statusCode: number,
    readonly rejectionReceipt?: UploadGatewayRejectionReceipt,
    readonly rejectionReceiptSha256?: string,
  ) {
    super("Rockdev protected-media gateway rejected the request");
  }
}

type RockdevMediaPermission =
  | "rockdev.view"
  | "rockdev.boulder.add"
  | "rockdev.photo.add"
  | "rockdev.photo.delete-own-unfrozen"
  | "rockdev.topo.draw"
  | "rockdev.admin";

type MediaErrorCode =
  | "permission_denied"
  | "place_not_found"
  | "place_unavailable"
  | "boulder_not_found"
  | "boulder_unavailable"
  | "photo_not_found"
  | "photo_deleted"
  | "background_digest_mismatch"
  | "not_photo_uploader"
  | "photo_frozen"
  | "line_not_found"
  | "metadata_revision_conflict"
  | "layer_rename_pending"
  | "drawing_not_found"
  | "drawing_unavailable"
  | "idempotency_conflict"
  | "upload_not_found"
  | "upload_not_owned"
  | "upload_expired"
  | "upload_terminal"
  | "upload_verification_failed"
  | "media_gateway_unavailable"
  | "editor_conflict"
  | "editor_launch_expired"
  | "field_locked"
  | "archive_conflict";

export class RockdevPhotoPolicyError extends Error {
  constructor(
    readonly code: MediaErrorCode,
    message: string,
    readonly permission?: RockdevMediaPermission,
    readonly accessReason?: string,
  ) {
    super(message);
  }
}

interface PlaceMediaBoulderRow {
  id: string;
  parent_place_id: string;
  name: string;
  notes: string | null;
  source_kind: "DIRECT" | "MERGIN";
  created_at: Date;
  archived_at: Date | null;
}
interface PlaceCharacteristicRow {boulder_id:string;key:"TIDE_DEPENDENT";value_schema_version:number;payload:unknown;observed_at:Date;}

interface PhotoListRow {
  id: string;
  boulder_id: string;
  source_kind: "DIRECT" | "MERGIN";
  uploader_user_id: string;
  freeze_state: "AVAILABLE" | "FROZEN";
  canonical_pixel_sha256: string;
  captured_at: Date;
  blob_sha256: string;
  mime_type: string;
  width: number;
  height: number;
}

interface DrawingRow {
  id: string;
  photo_id: string;
  state: "PENDING_PROVISION" | "ACTIVE" | "ARCHIVED" | "FAILED";
  drawpile_session_ulid: string | null;
  export_freeze_state: "EDITABLE" | "FREEZING" | "FROZEN";
}

interface DrawingExportRow {
  drawing_document_id: string;
  export_job_id: string;
  state: "QUEUED" | "RUNNING" | "VERIFYING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
  requested_at: Date;
  failure_detail: string | null;
  png_artifact_id: string | null;
  source_receipted: boolean;
}

interface LineRow {
  id: string;
  drawing_document_id: string;
  stable_code: string;
  semantic_layer_id: string;
  drawpile_layer_id: string | null;
  label: string;
  problem_name: string | null;
  grade_system: string | null;
  grade_value: string | null;
  description: string | null;
  metadata_revision: string;
  pending_rename_id: string | null;
  state: "ACTIVE" | "WITHDRAWN";
}

interface ProblemCharacteristicRow {
  topo_line_id: string;
  key: "LANDING" | "HIGHBALL" | "TIDE_DEPENDENT";
  value_schema_version: 1;
  payload: unknown;
  observed_at: Date;
}

interface UploadIntentRow {
  id: string;
  boulder_id: string;
  uploader_user_id: string;
  mutation_id: string;
  request_sha256: string;
  original_file_name: string;
  staged_object_key: string;
  expected_sha256: string;
  expected_byte_size: string;
  expected_mime_type: string;
  expected_width: number;
  expected_height: number;
  captured_at: Date;
  state: "PENDING" | "COMPLETED" | "CANCELLED" | "EXPIRED";
  expires_at: Date;
  completed_at: Date | null;
  replacement_id?: string | null;
}

interface ProtectedPhotoRow {
  id: string;
  blob_id: string;
  uploader_user_id: string;
  freeze_state: "AVAILABLE" | "FROZEN";
  deleted_at: Date | null;
}

type UploadExpiryResolution =
  | { state: "COMPLETED"; response: RockdevPhotoUploadCompletionResponse }
  | { state: "EXPIRED" }
  | { state: "TERMINAL" }
  | { state: "NOT_EXPIRED" };

export class RockdevPhotoService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly access: AccessService,
    private readonly gateway?: RockdevMediaGateway,
    private readonly now: () => Date = () => new Date(),
    readonly climbing?:ClimbingNative,
  ) {}

  async listPlaceMedia(
    actorUserIdInput: string,
    placeIdInput: string,
    rawQuery:unknown={},
    options: { includeArchived?: boolean } = {},
  ): Promise<RockdevPlaceMediaResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const placeId = UuidSchema.parse(placeIdInput);
    const query=RockdevPlaceMediaQueryV3Schema.parse(rawQuery);
    await this.requirePermission(actorUserId, "rockdev.view");
    const ownerScope=this.climbing?await this.climbing.mediaPlaces(actorUserId,placeId,options.includeArchived===true):undefined;
    const scope = ownerScope?{rows:[{scope_kind:ownerScope.kind,available:ownerScope.available}]}:await this.pool.query<{
      scope_kind: "SECTOR" | "BOULDER";
      available: boolean;
    }>(`
      SELECT container.kind::text AS scope_kind,
             NOT rockdev.v2_place_has_blocked_ancestor(container.id) AS available
      FROM rockdev.development_place_containers AS container
      WHERE container.id = $1 AND container.kind = 'SECTOR'
        AND container.tombstoned_at IS NULL
        AND NOT rockdev.product_place_is_quarantined(container.id,NULL)
      UNION ALL
      SELECT 'BOULDER' AS scope_kind,
             boulder.archived_at IS NULL
               AND boulder.tombstoned_at IS NULL
               AND rockdev.lock_current_media_boulder(boulder.id) AS available
      FROM rockdev.media_boulders AS boulder
      WHERE boulder.id = $1 AND boulder.place_epoch = 2
        AND ($2::boolean OR boulder.archived_at IS NULL) AND boulder.tombstoned_at IS NULL
        AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
    `, [placeId, options.includeArchived === true]);
    const target = scope.rows[0];
    if (!target) {
      throw new RockdevPhotoPolicyError(
        "place_not_found",
        "place media is unavailable for this Sector or Boulder",
      );
    }
    const [boulders, decisions] = await Promise.all([
      this.pool.query<PlaceMediaBoulderRow>(`
        SELECT boulder.id, boulder.parent_place_id, boulder.name, boulder.notes,
               boulder.source_kind, boulder.created_at, boulder.archived_at
        FROM rockdev.media_boulders AS boulder
        WHERE boulder.place_epoch = 2
          AND boulder.tombstoned_at IS NULL
          AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
          AND ($4::boolean OR boulder.archived_at IS NULL)
          AND (
            CASE WHEN $5::uuid[] IS NOT NULL THEN boulder.id=ANY($5) ELSE
             ($2::text = 'SECTOR' AND boulder.parent_place_id = $1)
             OR ($2::text = 'BOULDER' AND boulder.id = $1) END
          )
          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements($3::jsonb) filter
            WHERE NOT EXISTS (SELECT 1 FROM rockdev.media_characteristics characteristic
              WHERE characteristic.boulder_id=boulder.id AND characteristic.status='ACTIVE'
                AND characteristic.key::text=filter->>'key'
                AND (NOT (filter ? 'usableAtHeightMetres') OR
                  characteristic.payload ? 'maximumUsableHeightMetres' AND
                  (characteristic.payload->>'maximumUsableHeightMetres')::double precision >=
                    (filter->>'usableAtHeightMetres')::double precision)))
          ORDER BY boulder.name, boulder.id
          LIMIT 2001
      `, [placeId, target.scope_kind,JSON.stringify(query.boulderCharacteristicFilters),
        options.includeArchived === true,ownerScope?.ids??null]),
      Promise.all([
        this.decision(actorUserId, "rockdev.boulder.add"),
        this.decision(actorUserId, "rockdev.photo.add"),
        this.decision(actorUserId, "rockdev.photo.delete-own-unfrozen"),
        this.decision(actorUserId, "rockdev.topo.draw"),
        this.decision(actorUserId, "rockdev.admin"),
      ]),
    ]);
    if (boulders.rows.length > 2_000) {
      throw new RockdevPhotoPolicyError(
        "place_unavailable",
        "place media exceeds the bounded response",
      );
    }
    const boulderIds = boulders.rows.map((row) => row.id);
    const boulderCharacteristics=boulderIds.length===0?{rows:[] as PlaceCharacteristicRow[]}:await this.pool.query<PlaceCharacteristicRow>(`
      SELECT boulder_id,key::text,value_schema_version,payload,observed_at FROM rockdev.media_characteristics
      WHERE boulder_id=ANY($1::uuid[]) AND status='ACTIVE' ORDER BY boulder_id,key`,[boulderIds]);
    const photos = boulderIds.length === 0
      ? { rows: [] as PhotoListRow[] }
      : await this.pool.query<PhotoListRow>(`
          SELECT photo.id, coalesce(binding.canonical_id,submission.boulder_id::text)::uuid boulder_id, submission.source_kind,
                 photo.uploader_user_id, photo.freeze_state,
                 photo.canonical_pixel_sha256, submission.captured_at,
                 blob.sha256 AS blob_sha256, blob.mime_type, blob.width, blob.height
          FROM rockdev.photo_submissions AS submission
          JOIN rockdev.climbing_media_bindings binding ON binding.id=submission.boulder_id
          JOIN rockdev.protected_photos AS photo ON photo.submission_id = submission.id
          JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
          LEFT JOIN rockdev.media_photo_orders photo_order ON photo_order.boulder_id=submission.boulder_id
          WHERE coalesce(binding.canonical_id,submission.boulder_id::text)::uuid = ANY($1::uuid[])
            AND submission.archived_at IS NULL
            AND photo.deleted_at IS NULL
            AND photo.publication_state = 'ACTIVE'
            AND blob.purged_at IS NULL
          ORDER BY array_position(photo_order.photo_ids,photo.id) NULLS LAST,submission.captured_at DESC,photo.id
        `, [boulderIds]);
    const photoIds = photos.rows.map((row) => row.id);
    const drawings = photoIds.length === 0
      ? { rows: [] as DrawingRow[] }
      : await this.pool.query<DrawingRow>(`
          SELECT id, photo_id, state, drawpile_session_ulid, export_freeze_state
          FROM rockdev.drawing_documents WHERE photo_id = ANY($1::uuid[])
        `, [photoIds]);
    const drawingIds = drawings.rows.map((row) => row.id);
    const lines = drawingIds.length === 0
      ? { rows: [] as LineRow[] }
      : await this.pool.query<LineRow>(`
          SELECT id, drawing_document_id, stable_code, semantic_layer_id,
                 drawpile_layer_id, label, problem_name, grade_system,
                 grade_value, description, state,
                 metadata_revision, pending_rename_id
          FROM rockdev.topo_lines line
          WHERE drawing_document_id = ANY($1::uuid[])
            AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements($2::jsonb) filter
              WHERE NOT EXISTS (SELECT 1 FROM rockdev.media_characteristics characteristic
                WHERE characteristic.topo_line_id=line.id AND characteristic.status='ACTIVE'
                  AND characteristic.key::text=filter->>'key'
                  AND (NOT (filter ? 'acceptedStars') OR (characteristic.payload->>'stars')::integer IN
                    (SELECT value::integer FROM jsonb_array_elements_text(filter->'acceptedStars') value))
                  AND (NOT (filter ? 'minimumKnownHeightMetres') OR characteristic.payload ? 'heightMetres' AND
                    (characteristic.payload->>'heightMetres')::double precision >= (filter->>'minimumKnownHeightMetres')::double precision)
                  AND (NOT (filter ? 'usableAtHeightMetres') OR characteristic.payload ? 'maximumUsableHeightMetres' AND
                    (characteristic.payload->>'maximumUsableHeightMetres')::double precision >= (filter->>'usableAtHeightMetres')::double precision)))
          ORDER BY stable_code, id
        `, [drawingIds,JSON.stringify(query.problemCharacteristicFilters)]);
    const lineIds = lines.rows.map(line => line.id);
    const characteristics = lineIds.length === 0 ? { rows: [] as ProblemCharacteristicRow[] }
      : await this.pool.query<ProblemCharacteristicRow>(`
          SELECT topo_line_id,key::text,value_schema_version,payload,observed_at
          FROM rockdev.media_characteristics
          WHERE topo_line_id=ANY($1::uuid[]) AND status='ACTIVE'
          ORDER BY topo_line_id,key`,[lineIds]);
    const exports = drawingIds.length === 0
      ? { rows: [] as DrawingExportRow[] }
      : await this.pool.query<DrawingExportRow>(`
          SELECT DISTINCT ON (job.drawing_document_id)
                 job.drawing_document_id, job.id AS export_job_id,
                 job.state, job.requested_at, job.failure_detail,
                 png.id AS png_artifact_id,
                 publication.source_receipt IS NOT NULL AS source_receipted
          FROM rockdev.drawing_export_jobs AS job
          LEFT JOIN rockdev.drawing_export_bundles AS bundle ON bundle.export_job_id = job.id
          LEFT JOIN rockdev.drawing_export_artifacts AS png
            ON png.bundle_id = bundle.id AND png.kind = 'PNG'
          LEFT JOIN rockdev.drawpile_export_source_publications AS publication
            ON publication.export_artifact_id = png.id
          WHERE job.drawing_document_id = ANY($1::uuid[])
          ORDER BY job.drawing_document_id, job.requested_at DESC, job.id DESC
        `, [drawingIds]);
    const [canAddBoulder, canAddPhoto, canDeleteOwn, canDrawTopo, isAdmin] = decisions;
    return RockdevPlaceMediaResponseSchema.parse({
      schemaVersion:3,
      contract:"topomare.rockdev.place-media.v3",
      placeId,
      scopeKind: target.scope_kind,
      acceptsNewBoulderMedia: target.available,
      boulders: boulders.rows.map((boulder) => ({
        id: boulder.id,
        parentPlaceId: boulder.parent_place_id,
        name: boulder.name,
        ...(boulder.notes ? { notes: boulder.notes } : {}),
        source: boulder.source_kind,
        createdAt: boulder.created_at.toISOString(),
        characteristics:boulderCharacteristics.rows.filter(value=>value.boulder_id===boulder.id).map(value=>
          CharacteristicReadValueSchema.parse({key:value.key,valueSchemaVersion:value.value_schema_version,value:value.payload,
            resolution:"DIRECT",sourceSubject:{kind:"PLACE",subjectId:boulder.id},observedAt:value.observed_at.toISOString()})),
        photos: photos.rows.filter((photo) => photo.boulder_id === boulder.id)
          .map((photo) => {
            const drawing = drawings.rows.find((row) => row.photo_id === photo.id);
            const drawingLines = drawing
              ? lines.rows.filter((line) => line.drawing_document_id === drawing.id)
              : [];
            const latestExport = drawing
              ? exports.rows.find((row) => row.drawing_document_id === drawing.id)
              : undefined;
            return {
              id: photo.id,
              source: photo.source_kind,
              blobSha256: photo.blob_sha256,
              canonicalPixelSha256: photo.canonical_pixel_sha256,
              mimeType: photo.mime_type,
              width: photo.width,
              height: photo.height,
              capturedAt: photo.captured_at.toISOString(),
              frozen: photo.freeze_state === "FROZEN",
              uploadedByCurrentUser: photo.uploader_user_id === actorUserId,
              canDelete: target.available && drawing === undefined && (isAdmin || (canDeleteOwn &&
                photo.uploader_user_id === actorUserId && photo.freeze_state === "AVAILABLE")),
              canStartTopo: canDrawTopo && target.available && drawing === undefined,
              ...(drawing ? {
                drawing: {
                  id: drawing.id,
                  state: drawing.state,
                  canRequestExport: canDrawTopo && target.available &&
                    drawing.state === "ACTIVE" &&
                    drawing.export_freeze_state === "EDITABLE" &&
                    drawingLines.some((line) => line.state === "ACTIVE") &&
                    drawingLines.filter((line) => line.state === "ACTIVE")
                      .every((line) => line.drawpile_layer_id !== null && line.pending_rename_id == null) &&
                    latestExport === undefined,
                  ...(latestExport ? {
                    latestExport: {
                      exportJobId: latestExport.export_job_id,
                      state: latestExport.state,
                      publicationState: latestExport.png_artifact_id === null
                        ? "NOT_READY" as const
                        : latestExport.source_receipted ? "RECEIPTED" as const : "PENDING" as const,
                      requestedAt: latestExport.requested_at.toISOString(),
                      ...(latestExport.state === "FAILED" ? {
                        failureCode: latestExport.failure_detail &&
                          /^[a-z0-9_]{1,80}$/u.test(latestExport.failure_detail)
                          ? latestExport.failure_detail : "unexpected_failure",
                      } : {}),
                    },
                  } : {}),
                  ...(drawing.drawpile_session_ulid
                    ? { drawpileSessionUlid: drawing.drawpile_session_ulid } : {}),
                  lines: drawingLines.map((line) => ({
                    id: line.id,
                    stableCode: line.stable_code,
                    semanticLayerId: line.semantic_layer_id,
                    ...(line.drawpile_layer_id
                      ? { drawpileLayerId: this.safeInteger(line.drawpile_layer_id, "Drawpile layer ID") }
                      : {}),
                    label: line.label,
                    problemName: line.problem_name,
                    ...(line.grade_system ? { gradeSystem: line.grade_system } : {}),
                    ...(line.grade_value ? { gradeValue: line.grade_value } : {}),
                    ...(line.description ? { description: line.description } : {}),
                    state: line.state,
                    characteristics: characteristics.rows.filter(value=>value.topo_line_id===line.id).map(value=>
                      CharacteristicReadValueSchema.parse({key:value.key,valueSchemaVersion:value.value_schema_version,
                        value:value.payload,resolution:"DIRECT",sourceSubject:{kind:"PROBLEM",subjectId:line.id},
                        observedAt:value.observed_at.toISOString()})),
                    metadataRevision: this.safeInteger(line.metadata_revision, "Metadata revision"),
                    renamePending: line.pending_rename_id != null,
                  })),
                },
              } : {}),
            };
          }),
      })),
      filters:{boulderCharacteristics:query.boulderCharacteristicFilters,
        problemCharacteristics:query.problemCharacteristicFilters},
      capabilities: {
        canAddBoulder: canAddBoulder && target.available && target.scope_kind === "SECTOR",
        canAddPhoto: canAddPhoto && target.available,
        canDrawTopo: canDrawTopo && target.available,
        isAdmin,
      },
    });
  }

  async createUploadIntent(
    actorUserIdInput: string,
    boulderIdInput: string,
    requestInput: RockdevPhotoUploadIntentRequest,
    replacementIdInput?: string,
  ): Promise<RockdevPhotoUploadIntentResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const boulderId = UuidSchema.parse(boulderIdInput);
    const request = RockdevPhotoUploadIntentRequestSchema.parse(requestInput);
    const replacementId = replacementIdInput ? UuidSchema.parse(replacementIdInput) : null;
    await this.requirePermission(actorUserId, "rockdev.photo.add");
    if(this.climbing)await this.climbing.record(actorUserId,boulderId);
    const gateway = this.requireGateway();
    const requestSha256 = this.requestDigest("PHOTO_UPLOAD_INTENT_CREATED", {
      boulderId,
      ...(replacementId ? { replacementId } : {}),
      ...request,
    });
    const client = await this.pool.connect();
    let intent: UploadIntentRow;
    let expired = false;
    try {
      await client.query("BEGIN");
      await this.lockMutation(client, actorUserId, request.mutationId);
      if (replacementId) {
        const replacement = (await client.query<{ boulder_id: string }>(`
          SELECT submission.boulder_id FROM rockdev.photo_replacements replacement
          JOIN rockdev.protected_photos photo ON photo.id=replacement.source_photo_id
          JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
          WHERE replacement.id=$1 AND replacement.actor_user_id=$2
            AND replacement.state='AWAITING_UPLOAD' FOR UPDATE OF replacement`,
        [replacementId, actorUserId])).rows[0];
        if (!replacement || replacement.boulder_id !== boulderId) throw new RockdevPhotoPolicyError(
          "upload_terminal", "Photo replacement is unavailable for this boulder");
      }
      const existing = await client.query<UploadIntentRow>(
        `
          SELECT id, boulder_id, uploader_user_id, mutation_id, request_sha256,
                 original_file_name, staged_object_key, expected_sha256,
                 expected_byte_size, expected_mime_type, expected_width,
                 expected_height, captured_at, state, expires_at, completed_at, replacement_id
          FROM rockdev.photo_upload_intents
          WHERE uploader_user_id = $1 AND mutation_id = $2
          FOR UPDATE
        `,
        [actorUserId, request.mutationId],
      );
      if (existing.rows[0]) {
        intent = existing.rows[0];
        if (intent.request_sha256 !== requestSha256) {
          throw new RockdevPhotoPolicyError(
            "idempotency_conflict",
            "Upload mutation ID was already used for a different request",
          );
        }
        if (intent.state !== "PENDING") {
          throw new RockdevPhotoPolicyError("upload_terminal", "Photo upload intent is already terminal");
        }
        if (this.uploadIntentExpired(intent)) {
          await this.recordUploadIntentExpired(client, intent, actorUserId);
          expired = true;
        } else {
          await this.assertCurrentPhotoTarget(client, boulderId);
        }
      } else {
        await this.assertCurrentPhotoTarget(client, boulderId);
        const uploadId = randomUUID();
        const expiresAt = new Date(this.now().getTime() + 15 * 60 * 1_000);
        const inserted = await client.query<UploadIntentRow>(
          `
            INSERT INTO rockdev.photo_upload_intents (
              id, boulder_id, uploader_user_id, mutation_id, request_sha256,
              original_file_name, staged_object_key, expected_sha256,
              expected_byte_size, expected_mime_type, expected_width,
              expected_height, captured_at, expires_at,replacement_id
            ) VALUES (
              $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14,$15
            )
            RETURNING id, boulder_id, uploader_user_id, mutation_id, request_sha256,
                      original_file_name, staged_object_key, expected_sha256,
                      expected_byte_size, expected_mime_type, expected_width,
                      expected_height, captured_at, state, expires_at, completed_at, replacement_id
          `,
          [
            uploadId,
            boulderId,
            actorUserId,
            request.mutationId,
            requestSha256,
            request.fileName,
            `staged/rockdev/${uploadId}`,
            request.sha256,
            request.byteSize,
            request.mimeType,
            request.width,
            request.height,
            request.capturedAt,
            expiresAt,
            replacementId,
          ],
        );
        intent = inserted.rows[0]!;
        await this.audit(client, actorUserId, "rockdev.photo.upload_intent.created", uploadId, {
          mutationId: request.mutationId,
          boulderId,
          expectedSha256: request.sha256,
          expectedByteSize: request.byteSize,
        });
        await this.enqueue(client, "rockdev.photo.upload_intent.created", uploadId, {
          uploadId,
          mutationId: request.mutationId,
          boulderId,
          actorUserId,
          stagedObjectKey: intent.staged_object_key,
          expectedSha256: request.sha256,
          expectedByteSize: request.byteSize,
          expiresAt: expiresAt.toISOString(),
        });
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }

    if (expired) {
      throw new RockdevPhotoPolicyError("upload_expired", "Photo upload intent has expired");
    }

    return this.gatewayCall(async () => {
      const authorized = await gateway.authorizeUpload({
        uploadId: intent.id,
        stagedObjectKey: intent.staged_object_key,
        expectedSha256: intent.expected_sha256,
        expectedByteSize: this.safeInteger(intent.expected_byte_size, "expected byte size"),
        expectedMimeType: intent.expected_mime_type,
        expectedWidth: intent.expected_width,
        expectedHeight: intent.expected_height,
        expiresAt: intent.expires_at.toISOString(),
      });
      return RockdevPhotoUploadIntentResponseSchema.parse({
        uploadId: intent.id,
        stagedObjectKey: intent.staged_object_key,
        uploadUrl: authorized.uploadUrl,
        uploadMethod: authorized.uploadMethod,
        requiredHeaders: authorized.requiredHeaders,
        expiresAt: intent.expires_at.toISOString(),
      });
    });
  }

  async completeUpload(
    actorUserIdInput: string,
    uploadIdInput: string,
    requestInput: unknown,
  ): Promise<RockdevPhotoUploadCompletionResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const uploadId = UuidSchema.parse(uploadIdInput);
    RockdevPhotoUploadCompletionRequestSchema.parse(requestInput);
    await this.requirePermission(actorUserId, "rockdev.photo.add");
    const gateway = this.requireGateway();
    const initial = await this.readUploadIntent(uploadId);
    this.assertUploadFinalizeEligible(initial, actorUserId);
    if(this.climbing)await this.climbing.record(actorUserId,initial.boulder_id);
    if (initial.state === "COMPLETED") return this.completedUploadResponse(initial);
    await this.assertCurrentPhotoTarget(this.pool, initial.boulder_id);

    let verified: Awaited<ReturnType<RockdevMediaGateway["finalizeUpload"]>>;
    try {
      verified = await gateway.finalizeUpload({
        uploadId,
        stagedObjectKey: initial.staged_object_key,
      });
    } catch (error) {
      if (
        error instanceof RockdevMediaGatewayRejection &&
        (error.gatewayCode === "upload_not_finalizable" ||
          error.gatewayCode === "storage_not_found") &&
        this.uploadIntentExpired(initial)
      ) {
        const resolution = await this.resolveExpiredUpload(actorUserId, uploadId);
        if (resolution.state === "COMPLETED") return resolution.response;
        if (resolution.state === "EXPIRED") {
          throw new RockdevPhotoPolicyError("upload_expired", "Photo upload intent has expired");
        }
        if (resolution.state === "TERMINAL") {
          throw new RockdevPhotoPolicyError(
            "upload_terminal",
            "Photo upload intent is already terminal",
          );
        }
      }
      if (
        error instanceof RockdevMediaGatewayRejection &&
        (error.gatewayCode === "upload_bytes_rejected" ||
          error.gatewayCode === "image_decode_rejected" ||
          error.gatewayCode === "image_evidence_rejected")
      ) {
        const completed = await this.recordUploadIntentRejected(
          actorUserId,
          uploadId,
          error.gatewayCode,
          error.rejectionReceipt,
          error.rejectionReceiptSha256,
        );
        if (completed) return completed;
        throw new RockdevPhotoPolicyError(
          "upload_verification_failed",
          "Protected-media gateway rejected the staged object",
        );
      }
      throw this.gatewayUnavailable();
    }
    this.assertVerifiedUpload(initial, verified);

    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const lockedResult = await client.query<UploadIntentRow>(
        `
          SELECT id, boulder_id, uploader_user_id, mutation_id, request_sha256,
                 original_file_name, staged_object_key, expected_sha256,
                 expected_byte_size, expected_mime_type, expected_width,
                 expected_height, captured_at, state, expires_at, completed_at, replacement_id
          FROM rockdev.photo_upload_intents
          WHERE id = $1
          FOR UPDATE
        `,
        [uploadId],
      );
      const intent = lockedResult.rows[0];
      if (!intent) throw new RockdevPhotoPolicyError("upload_not_found", "Photo upload was not found");
      this.assertUploadFinalizeEligible(intent, actorUserId);
      if (intent.state === "COMPLETED") {
        const response = await this.completedUploadResponse(intent, client);
        await client.query("COMMIT");
        return response;
      }

      await this.assertCurrentPhotoTarget(client, intent.boulder_id);

      const blobResult = await client.query<{
        id: string;
        object_key: string;
        sha256: string;
        byte_size: string;
        mime_type: string;
        width: number;
        height: number;
      }>(
        `
          SELECT id, object_key, sha256, byte_size, mime_type, width, height
          FROM rockdev.media_blobs
          WHERE sha256 = $1
          FOR UPDATE
        `,
        [verified.sha256],
      );
      let blobId: string;
      const existingBlob = blobResult.rows[0];
      if (existingBlob) {
        if (
          existingBlob.object_key !== verified.objectKey ||
          this.safeInteger(existingBlob.byte_size, "stored blob byte size") !== verified.byteSize ||
          existingBlob.mime_type !== verified.mimeType ||
          existingBlob.width !== verified.width ||
          existingBlob.height !== verified.height
        ) {
          throw new RockdevPhotoPolicyError(
            "upload_verification_failed",
            "Verified object conflicts with existing content-addressed media",
          );
        }
        blobId = existingBlob.id;
      } else {
        blobId = randomUUID();
        await client.query(
          `
            INSERT INTO rockdev.media_blobs (
              id, object_key, sha256, byte_size, mime_type, width, height, verified_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          `,
          [
            blobId,
            verified.objectKey,
            verified.sha256,
            verified.byteSize,
            verified.mimeType,
            verified.width,
            verified.height,
            verified.verifiedAt,
          ],
        );
      }

      const submissionId = randomUUID();
      const photoId = randomUUID();
      await client.query(
        `
          INSERT INTO rockdev.photo_submissions (
            id, boulder_id, submitted_sha256, uploader_user_id,
            captured_at, source_kind, upload_intent_id
          ) VALUES ($1, $2, $3, $4, $5, 'DIRECT', $6)
        `,
        [submissionId, intent.boulder_id, verified.sha256, actorUserId, intent.captured_at, uploadId],
      );
      await client.query(
        `
          INSERT INTO rockdev.protected_photos (
            id, submission_id, blob_id, uploader_user_id,
            canonical_pixel_sha256, pixel_decoder_sha256,replacement_id,publication_state
          ) VALUES ($1, $2, $3, $4, $5, $6,$7,$8)
        `,
        [
          photoId,
          submissionId,
          blobId,
          actorUserId,
          verified.canonicalPixelSha256,
          verified.pixelDecoderSha256,
          intent.replacement_id ?? null,
          intent.replacement_id ? "PENDING_REPLACEMENT" : "ACTIVE",
        ],
      );
      if (intent.replacement_id) {
        const changed = await client.query(`UPDATE rockdev.photo_replacements
          SET candidate_photo_id=$2,state='REDRAWING',updated_at=clock_timestamp()
          WHERE id=$1 AND actor_user_id=$3 AND state='AWAITING_UPLOAD' AND candidate_photo_id IS NULL`,
        [intent.replacement_id, photoId, actorUserId]);
        if (changed.rowCount !== 1) throw new RockdevPhotoPolicyError(
          "upload_terminal", "Photo replacement is no longer awaiting an upload");
      }
      const completed = await client.query<{ completed_at: Date }>(
        `
          UPDATE rockdev.photo_upload_intents
          SET state = 'COMPLETED', completed_at = clock_timestamp()
          WHERE id = $1
          RETURNING completed_at
        `,
        [uploadId],
      );
      const completedAt = completed.rows[0]?.completed_at;
      if (!completedAt) throw new Error("completed upload returned no completion timestamp");
      await this.audit(client, actorUserId, "rockdev.photo.direct.accepted", photoId, {
        uploadId,
        mutationId: intent.mutation_id,
        boulderId: intent.boulder_id,
        blobId,
        blobSha256: verified.sha256,
        canonicalPixelSha256: verified.canonicalPixelSha256,
        pixelDecoderSha256: verified.pixelDecoderSha256,
      });
      await this.enqueue(client, "rockdev.photo.direct.accepted", photoId, {
        photoId,
        uploadId,
        mutationId: intent.mutation_id,
        boulderId: intent.boulder_id,
        actorUserId,
        blobId,
        objectKey: verified.objectKey,
        blobSha256: verified.sha256,
        canonicalPixelSha256: verified.canonicalPixelSha256,
        pixelDecoderSha256: verified.pixelDecoderSha256,
      });
      await client.query("COMMIT");
      return RockdevPhotoUploadCompletionResponseSchema.parse({
        uploadId,
        photoId,
        blobSha256: verified.sha256,
        completedAt: completedAt.toISOString(),
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async authorizePhotoRead(
    actorUserIdInput: string,
    photoIdInput: string,
  ): Promise<RockdevPhotoReadAuthorizationResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const photoId = UuidSchema.parse(photoIdInput);
    await this.requirePermission(actorUserId, "rockdev.view");
    if(this.climbing)await this.climbing.photo(actorUserId,photoId);
    const gateway = this.requireGateway();
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query<{
        object_key: string;
        sha256: string;
      }>(
        `
          SELECT blob.object_key, blob.sha256
          FROM rockdev.protected_photos AS photo
          JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
          JOIN rockdev.media_boulders AS boulder ON boulder.id = submission.boulder_id
          LEFT JOIN rockdev.development_sites AS site ON site.id = boulder.site_id
          JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
          WHERE photo.id = $1
            AND photo.deleted_at IS NULL
            AND submission.archived_at IS NULL
            AND boulder.tombstoned_at IS NULL
            AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
            AND blob.purged_at IS NULL
            AND (
              (boulder.place_epoch = 1
                AND site.id IS NOT NULL
                AND site.archived_at IS NULL
                AND site.current_state <> 'BUSTED')
              OR
              (boulder.place_epoch = 2
                AND rockdev.lock_current_media_boulder(boulder.id))
            )
          FOR SHARE OF photo, submission, blob
        `,
        [photoId],
      );
      const row = result.rows[0];
      if (!row) {
        throw new RockdevPhotoPolicyError("photo_not_found", "Protected photo was not found");
      }
      const authorized = await gateway.authorizeRead({
        photoId,
        objectKey: row.object_key,
        sha256: row.sha256,
      });
      const response = RockdevPhotoReadAuthorizationResponseSchema.parse({
        url: authorized.url,
        expiresAt: authorized.expiresAt,
        sha256: row.sha256,
      });
      await this.audit(client, actorUserId, "rockdev.photo.read_authorization.issued", photoId, {
        blobSha256: row.sha256,
        expiresAt: response.expiresAt,
      });
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (error instanceof RockdevPhotoPolicyError) throw error;
      throw this.gatewayUnavailable();
    } finally {
      client.release();
    }
  }

  async startTopo(
    actorUserIdInput: string,
    photoIdInput: string,
    requestInput: RockdevTopoStartRequest,
  ): Promise<RockdevTopoStartResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const photoId = UuidSchema.parse(photoIdInput);
    const request = RockdevTopoStartRequestSchema.parse(requestInput);
    await this.requirePermission(actorUserId, "rockdev.topo.draw");
    if(this.climbing)await this.climbing.photo(actorUserId,photoId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const available = await client.query<{
        canonical_pixel_sha256: string;
        submission_archived_at: Date | null;
        deleted_at: Date | null;
        purged_at: Date | null;
        boulder_archived_at: Date | null;
        boulder_tombstoned_at: Date | null;
        place_epoch: number;
        v2_ancestor_blocked: boolean;
      }>(
        `
          SELECT photo.canonical_pixel_sha256, photo.deleted_at, blob.purged_at,
                 submission.archived_at AS submission_archived_at,
                 boulder.archived_at AS boulder_archived_at,
                 boulder.tombstoned_at AS boulder_tombstoned_at,
                 boulder.place_epoch,
                 NOT rockdev.lock_current_media_boulder(boulder.id) AS v2_ancestor_blocked
          FROM rockdev.protected_photos AS photo
          JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
          JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
          JOIN rockdev.media_boulders AS boulder ON boulder.id = submission.boulder_id
          WHERE photo.id = $1
            AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
          FOR UPDATE OF photo
        `,
        [photoId],
      );
      const targetPhoto = available.rows[0];
      if (!targetPhoto) {
        throw new RockdevPhotoPolicyError("photo_not_found", "Protected photo was not found");
      }
      if (targetPhoto.deleted_at) {
        throw new RockdevPhotoPolicyError("photo_deleted", "Deleted photo cannot start a topo");
      }
      if (
        targetPhoto.purged_at ||
        targetPhoto.submission_archived_at ||
        targetPhoto.boulder_archived_at ||
        targetPhoto.boulder_tombstoned_at ||
        targetPhoto.v2_ancestor_blocked ||
        targetPhoto.place_epoch !== 2
      ) {
        throw new RockdevPhotoPolicyError(
          "boulder_unavailable",
          "Retired or unavailable Boulders cannot start topo work",
        );
      }
      if (targetPhoto.canonical_pixel_sha256 !== request.expectedBackgroundPixelSha256) {
        throw new RockdevPhotoPolicyError(
          "background_digest_mismatch",
          "Protected background pixel digest changed after the photo was loaded",
        );
      }
      const existing = await client.query<{ id: string }>(
        "SELECT id FROM rockdev.drawing_documents WHERE photo_id = $1 FOR UPDATE",
        [photoId],
      );
      const created = existing.rows.length === 0;
      const started = await client.query<{ id: string }>(
        "SELECT rockdev.start_topo($1, $2, $3) AS id",
        [photoId, actorUserId, request.expectedBackgroundPixelSha256],
      );
      const drawingDocumentId = started.rows[0]?.id;
      if (!drawingDocumentId) throw new Error("topo start returned no drawing document ID");
      const document = await client.query<{
        id: string;
        photo_blob_sha256: string;
        background_pixel_sha256: string;
        provisioning_idempotency_key: string;
        bootstrap_contract: unknown;
        bootstrap_contract_sha256: string;
        state: "PENDING_PROVISION" | "ACTIVE" | "ARCHIVED" | "FAILED";
        drawpile_session_ulid: string | null;
      }>(
        `
          SELECT document.id, blob.sha256 AS photo_blob_sha256,
                 document.background_pixel_sha256,
                 document.provisioning_idempotency_key,
                 document.bootstrap_contract,
                 document.bootstrap_contract_sha256,
                 document.state,
                 document.drawpile_session_ulid
          FROM rockdev.drawing_documents AS document
          JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
          JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
          WHERE document.id = $1
        `,
        [drawingDocumentId],
      );
      const row = document.rows[0];
      if (!row) throw new Error("created drawing document could not be read");
      const response = RockdevTopoStartResponseSchema.parse({
        drawingDocumentId: row.id,
        created,
        photoBlobSha256: row.photo_blob_sha256,
        backgroundPixelSha256: row.background_pixel_sha256,
        provisioningIdempotencyKey: row.provisioning_idempotency_key,
        bootstrapContract: row.bootstrap_contract,
        bootstrapContractSha256: row.bootstrap_contract_sha256,
        state: row.state,
        ...(row.drawpile_session_ulid ? { drawpileSessionUlid: row.drawpile_session_ulid } : {}),
      });
      if (created) {
        await this.audit(client, actorUserId, "rockdev.topo.started", drawingDocumentId, {
          photoId,
          photoBlobSha256: row.photo_blob_sha256,
          backgroundPixelSha256: row.background_pixel_sha256,
          provisioningIdempotencyKey: row.provisioning_idempotency_key,
          bootstrapContractSha256: row.bootstrap_contract_sha256,
        });
      }
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async createLine(
    actorUserIdInput: string,
    drawingDocumentIdInput: string,
    requestInput: RockdevLineCreateRequest,
    options?:{draft:boolean;sourceProblemId?:string;expectedSourceRevision?:number},
  ): Promise<RockdevLineCreateResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const drawingDocumentId = UuidSchema.parse(drawingDocumentIdInput);
    const request = (options?.draft?RockdevDraftLineCreateRequestSchema:RockdevLineCreateRequestSchema).parse(requestInput);
    await this.requirePermission(actorUserId, "rockdev.topo.draw");
    const ownerPlace=this.climbing?await this.climbing.drawing(actorUserId,drawingDocumentId):undefined;
    const ownerProblem=this.climbing&&ownerPlace?(options?.sourceProblemId?
      await this.climbing.record(actorUserId,options.sourceProblemId):await this.climbing.createProblem(actorUserId,ownerPlace.id,request)):undefined;
    if(ownerProblem&&(ownerProblem.kind!=='PROBLEM'||ownerProblem.parentId!==ownerPlace?.id))
      throw new RockdevPhotoPolicyError('idempotency_conflict','The problem belongs to another place');
    const requestSha256 = this.requestDigest("TOPO_LINE_CREATED", {
      drawingDocumentId,
      ...(options?.sourceProblemId?{sourceProblemId:options.sourceProblemId,expectedSourceRevision:options.expectedSourceRevision,mutationId:request.mutationId}:request),
    });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      await this.lockMutation(client, actorUserId, request.mutationId);
      const replay = await client.query<{
        id: string;
        stable_code: string;
        semantic_layer_id: string;
        request_sha256: string;
      }>(
        `
          SELECT id, stable_code, semantic_layer_id, request_sha256
          FROM rockdev.topo_lines
          WHERE created_by = $1 AND mutation_id = $2
        `,
        [actorUserId, request.mutationId],
      );
      const existing = replay.rows[0];
      if (existing) {
        if (existing.request_sha256 !== requestSha256) {
          throw new RockdevPhotoPolicyError(
            "idempotency_conflict",
            "Topo line mutation ID was already used for a different request",
          );
        }
        await client.query("COMMIT");
        return RockdevLineCreateResponseSchema.parse({
          lineId: existing.id,
          stableCode: existing.stable_code,
          semanticLayerId: existing.semantic_layer_id,
          replayed: true,
        });
      }
      const document = await client.query<{
        state: "PENDING_PROVISION" | "ACTIVE" | "ARCHIVED" | "FAILED";
        photo_deleted_at: Date | null;
        submission_archived_at: Date | null;
        blob_purged_at: Date | null;
        boulder_archived_at: Date | null;
        boulder_tombstoned_at: Date | null;
        place_epoch: number;
        v2_ancestor_blocked: boolean;
      }>(
        `
          SELECT document.state,
                 photo.deleted_at AS photo_deleted_at,
                 submission.archived_at AS submission_archived_at,
                 blob.purged_at AS blob_purged_at,
                 boulder.archived_at AS boulder_archived_at,
                 boulder.tombstoned_at AS boulder_tombstoned_at,
                 boulder.place_epoch,
                 NOT rockdev.lock_current_media_boulder(boulder.id) AS v2_ancestor_blocked
          FROM rockdev.drawing_documents AS document
          JOIN rockdev.protected_photos AS photo ON photo.id = document.photo_id
          JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
          JOIN rockdev.photo_submissions AS submission ON submission.id = photo.submission_id
          JOIN rockdev.media_boulders AS boulder ON boulder.id = submission.boulder_id
          WHERE document.id = $1
          FOR UPDATE OF document, photo
        `,
        [drawingDocumentId],
      );
      const target = document.rows[0];
      if (!target) {
        throw new RockdevPhotoPolicyError("drawing_not_found", "Drawing document was not found");
      }
      if (
        (target.state !== "PENDING_PROVISION" && target.state !== "ACTIVE") ||
        target.photo_deleted_at !== null ||
        target.submission_archived_at !== null ||
        target.blob_purged_at !== null ||
        target.boulder_archived_at !== null ||
        target.boulder_tombstoned_at !== null ||
        target.v2_ancestor_blocked ||
        target.place_epoch !== 2
      ) {
        throw new RockdevPhotoPolicyError(
          "drawing_unavailable",
          "Unavailable, deleted, busted, or failed drawings cannot accept problems",
        );
      }
      if(options?.sourceProblemId&&!this.climbing){
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`rockdev:collaboration-structure:${options.sourceProblemId}`]);
        const source=(await client.query('SELECT revision,archived_at,drawing_document_id FROM rockdev.undrawn_problems WHERE id=$1 FOR UPDATE',[options.sourceProblemId])).rows[0];
        if(!source||source.archived_at||source.drawing_document_id||Number(source.revision)!==options.expectedSourceRevision)
          throw new RockdevPhotoPolicyError('idempotency_conflict','This problem changed or already has a drawing; refresh before attaching it');
      }
      if(options?.sourceProblemId&&this.climbing){
        // An owner problem has one active line. A retired photo leaves its line as history,
        // so the problem can be drawn again elsewhere, under a new line identity.
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`rockdev:collaboration-structure:${options.sourceProblemId}`]);
        if((await client.query(`SELECT 1 FROM rockdev.topo_lines line JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
            WHERE line.canonical_problem_id=$1 AND line.state='ACTIVE' AND line.archived_at IS NULL AND document.state<>'ARCHIVED'`,[options.sourceProblemId])).rowCount)
          throw new RockdevPhotoPolicyError('idempotency_conflict','This problem already has a drawing; refresh before attaching it');
      }
      const stableCode = (await client.query<{ stable_code: string }>(
        "SELECT 'R' || lpad(nextval('rockdev.topo_line_code_sequence')::text, 6, '0') AS stable_code",
      )).rows[0]?.stable_code;
      if (!stableCode) throw new Error("topo problem stable code allocation failed");
      const inserted = await client.query<{
        id: string;
        stable_code: string;
        semantic_layer_id: string;
      }>(
        `
          INSERT INTO rockdev.topo_lines (
            id,drawing_document_id, mutation_id, request_sha256, stable_code, label,
            problem_name, grade_system, grade_value, description,
            target_catalog_entity_id, base_catalog_version, created_by,canonical_problem_id
          ) VALUES (CASE WHEN EXISTS(SELECT 1 FROM rockdev.topo_lines taken WHERE taken.id=$12::uuid) THEN gen_random_uuid() ELSE coalesce($12::uuid,gen_random_uuid()) END,$1, $2, $3, $4, $4, $5, $6, $7, $8, $9, $10, $11,$13)
          RETURNING id, stable_code, semantic_layer_id
        `,
        [
          drawingDocumentId,
          request.mutationId,
          requestSha256,
          stableCode,
          request.problemName,
          request.gradeSystem ?? null,
          request.gradeValue ?? null,
          request.description ?? null,
          request.targetCatalogEntityId ?? null,
          request.baseCatalogVersion ?? null,
          actorUserId,options?.sourceProblemId??ownerProblem?.id??null,ownerProblem?.id??null,
        ],
      );
      const line = inserted.rows[0];
      if (!line) throw new Error("topo line insert returned no row");
      if(options?.sourceProblemId&&!this.climbing)await client.query(`UPDATE rockdev.undrawn_problems problem SET drawing_document_id=$2,
        boulder_id=(SELECT submission.boulder_id FROM rockdev.drawing_documents document JOIN rockdev.protected_photos photo ON photo.id=document.photo_id
          JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id WHERE document.id=$2),container_place_id=NULL,
        local_edit_at=clock_timestamp(),last_editor_id=$3,updated_at=clock_timestamp(),revision=revision+1 WHERE problem.id=$1`,[line.id,drawingDocumentId,actorUserId]);
      for (const characteristic of this.climbing?[]:request.characteristics) {
        await client.query(`INSERT INTO rockdev.subject_characteristics
          (topo_line_id,key,value_schema_version,payload,observer_user_id,observed_at,source)
          VALUES($1,$2,$3,$4::jsonb,$5,$6,'WEB')`,[line.id,characteristic.key,
          characteristic.valueSchemaVersion,JSON.stringify(characteristic.value),actorUserId,request.observedAt]);
      }
      await client.query(
        "SELECT rockdev.enqueue_subject_projection_v5('TOPO_LINE',$1,$2)",
        [line.id,actorUserId],
      );
      const response = RockdevLineCreateResponseSchema.parse({
        lineId: line.id,
        stableCode: line.stable_code,
        semanticLayerId: line.semantic_layer_id,
        replayed: false,
      });
      await this.audit(client, actorUserId, "rockdev.topo.line.created", line.id, {
        drawingDocumentId,
        mutationId: request.mutationId,
        stableCode: line.stable_code,
        semanticLayerId: line.semantic_layer_id,
      });
      await this.enqueue(client, "drawpile.route_layer.create", drawingDocumentId, {
        drawingDocumentId,
        lineId: line.id,
        stableCode: line.stable_code,
        semanticLayerId: line.semantic_layer_id,
        label: line.stable_code,
        layerName: line.stable_code,
        brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
        idempotencyKey: `drawpile-layer:${line.id}`,
      });
      if(!this.climbing)await reconcilePlaceGroups(client,actorUserId,request.mutationId);
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async updateLine(actorUserIdInput: string, lineIdInput: string, requestInput: unknown): Promise<RockdevLineUpdateResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const lineId = UuidSchema.parse(lineIdInput);
    const request = RockdevLineUpdateRequestSchema.parse(requestInput);
    await this.requirePermission(actorUserId, "rockdev.topo.draw");
    const requestSha256 = this.requestDigest("TOPO_LINE_UPDATED", { lineId, ...request });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await this.lockMutation(client, actorUserId, request.mutationId);
      const replay = (await client.query<{request_sha256:string;response_snapshot:unknown}>(`
        SELECT request_sha256, response_snapshot FROM rockdev.topo_line_metadata_mutations
        WHERE actor_user_id=$1 AND mutation_id=$2`, [actorUserId,request.mutationId])).rows[0];
      if (replay) {
        if (replay.request_sha256 !== requestSha256) throw new RockdevPhotoPolicyError("idempotency_conflict", "This edit ID was already used for different values");
        const response = RockdevLineUpdateResponseSchema.parse(replay.response_snapshot);
        await client.query("COMMIT");
        return {...response,replayed:true};
      }
      // Same document-first lock order as export; freezing and renaming cannot race.
      const document = (await client.query<DrawingRow & {
        photo_deleted_at:Date|null; submission_archived_at:Date|null; blob_purged_at:Date|null;
        boulder_archived_at:Date|null; boulder_tombstoned_at:Date|null; place_epoch:number; v2_ancestor_blocked:boolean;
      }>(`
        SELECT document.id, document.state, document.export_freeze_state,
          photo.deleted_at AS photo_deleted_at, submission.archived_at AS submission_archived_at,
          blob.purged_at AS blob_purged_at, boulder.archived_at AS boulder_archived_at,
          boulder.tombstoned_at AS boulder_tombstoned_at, boulder.place_epoch,
          NOT rockdev.lock_current_media_boulder(boulder.id) AS v2_ancestor_blocked
        FROM rockdev.drawing_documents AS document
        JOIN rockdev.protected_photos AS photo ON photo.id=document.photo_id
        JOIN rockdev.media_blobs AS blob ON blob.id=photo.blob_id
        JOIN rockdev.photo_submissions AS submission ON submission.id=photo.submission_id
        JOIN rockdev.media_boulders AS boulder ON boulder.id=submission.boulder_id
        WHERE document.id=(SELECT drawing_document_id FROM rockdev.topo_lines WHERE id=$1)
        FOR UPDATE OF document, photo`, [lineId])).rows[0];
      if (!document) throw new RockdevPhotoPolicyError("line_not_found", "Problem was not found");
      if (!["PENDING_PROVISION","ACTIVE"].includes(document.state) || document.photo_deleted_at !== null ||
          document.submission_archived_at !== null || document.blob_purged_at !== null ||
          document.boulder_archived_at !== null || document.boulder_tombstoned_at !== null ||
          document.place_epoch !== 2 || document.v2_ancestor_blocked) {
        throw new RockdevPhotoPolicyError("drawing_unavailable", "This problem's photo or place is unavailable");
      }
      const line = (await client.query<LineRow>("SELECT * FROM rockdev.topo_lines WHERE id=$1 FOR UPDATE", [lineId])).rows[0];
      if (!line || line.state !== "ACTIVE") throw new RockdevPhotoPolicyError("line_not_found", "Active problem was not found");
      const revision = this.safeInteger(line.metadata_revision, "Metadata revision");
      if (revision !== request.expectedRevision) throw new RockdevPhotoPolicyError("metadata_revision_conflict", "This problem changed. Reload its details before saving again.");
      await client.query(`UPDATE rockdev.topo_lines SET problem_name=$2,grade_system=$3,grade_value=$4,
        description=$5,metadata_revision=metadata_revision+1 WHERE id=$1`,
        [lineId,request.problemName,request.gradeValue === null ? null : "Font",
        request.gradeValue,request.description]);
      if (request.characteristics !== undefined) {
        await client.query(`DELETE FROM rockdev.media_characteristics
          WHERE topo_line_id=$1 AND key IN ('LANDING','HIGHBALL','TIDE_DEPENDENT')`, [lineId]);
        for (const characteristic of request.characteristics) {
          await client.query(`INSERT INTO rockdev.subject_characteristics
            (topo_line_id,key,value_schema_version,payload,observer_user_id,observed_at,source)
            VALUES($1,$2,$3,$4::jsonb,$5,clock_timestamp(),'WEB')`,
            [lineId,characteristic.key,characteristic.valueSchemaVersion,
              JSON.stringify(characteristic.value),actorUserId]);
        }
        await client.query("SELECT rockdev.enqueue_subject_projection_v5('TOPO_LINE',$1,$2)",
          [lineId,actorUserId]);
      }
      await client.query(`UPDATE rockdev.boulders AS boulder SET aggregate_revision=boulder.aggregate_revision+1
        FROM rockdev.photo_submissions AS submission
        JOIN rockdev.protected_photos AS photo ON photo.submission_id=submission.id
        JOIN rockdev.drawing_documents AS document ON document.photo_id=photo.id
        WHERE document.id=$1 AND boulder.id=submission.boulder_id`, [document.id]);
      const response = RockdevLineUpdateResponseSchema.parse({lineId,metadataRevision:revision+1,renamePending:false,replayed:false});
      await client.query(`INSERT INTO rockdev.topo_line_metadata_mutations
        (actor_user_id,mutation_id,line_id,request_sha256,response_snapshot) VALUES($1,$2,$3,$4,$5::jsonb)`,
        [actorUserId,request.mutationId,lineId,requestSha256,JSON.stringify(response)]);
      await this.audit(client,actorUserId,"rockdev.topo.line.updated",lineId,{drawingDocumentId:document.id,
        mutationId:request.mutationId,previousRevision:revision,metadataRevision:revision+1,
        problemName:request.problemName,gradeValue:request.gradeValue,description:request.description,
        ...(request.characteristics === undefined ? {} : {
          characteristicKeys: request.characteristics.map((value) => value.key) }),
        stableLayerTitle:line.stable_code});
      // Metadata changes are part of the same immutable drawing revision as pixels. If an
      // editor is present, its final disconnect queues the coalesced revision instead.
      await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        SELECT 'drawing.revision.reconcile',$1::uuid,jsonb_build_object(
          'drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,'reason','METADATA_CHANGED',
          'idempotencyKey','drawing-revision:'||$1::text||':metadata:'||$4::text||':'||$3::text)
        WHERE NOT EXISTS(SELECT 1 FROM rockdev.topo_editor_leases lease
          WHERE lease.drawing_document_id=$1::uuid AND lease.released_at IS NULL)
          AND NOT EXISTS(SELECT 1 FROM rockdev.outbox pending
            WHERE pending.topic='drawing.revision.reconcile' AND pending.aggregate_id=$1::uuid
              AND pending.delivered_at IS NULL)`,[document.id,actorUserId,revision+1,lineId]);
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async deletePhoto(inputValue: {
    photoId: string;
    actorUserId: string;
    reason: string;
  }): Promise<RockdevPhotoDeleteResponse> {
    const photoId = UuidSchema.parse(inputValue.photoId);
    const actorUserId = UuidSchema.parse(inputValue.actorUserId);
    const { reason } = RockdevPhotoDeleteRequestSchema.parse({ reason: inputValue.reason });
    if(this.climbing)await this.climbing.photo(actorUserId,photoId,true);
    const [adminDecision, ownDecision] = await Promise.all([
      this.access.check({
        userId: actorUserId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.admin",
      }),
      this.access.check({
        userId: actorUserId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.photo.delete-own-unfrozen",
      }),
    ]);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const photoResult = await client.query<ProtectedPhotoRow & { topo_evidence_exists: boolean }>(
        `
          SELECT photo.id, photo.blob_id, photo.uploader_user_id, photo.freeze_state, photo.deleted_at,
            EXISTS(SELECT 1 FROM rockdev.drawing_documents document WHERE document.photo_id=photo.id) topo_evidence_exists
          FROM rockdev.protected_photos photo WHERE photo.id = $1 FOR UPDATE
        `,
        [photoId],
      );
      const photo = photoResult.rows[0];
      if (!photo) {
        throw new RockdevPhotoPolicyError("photo_not_found", "Protected photo was not found");
      }
      const isAdmin = adminDecision.allowed;
      if (photo.topo_evidence_exists) {
        throw new RockdevPhotoPolicyError(
          "photo_frozen",
          "A photo referenced by retained topo evidence cannot be deleted",
        );
      }
      if (!isAdmin) {
        if (!ownDecision.allowed) {
          throw new RockdevPhotoPolicyError(
            "permission_denied",
            "Photo deletion permission is required",
            "rockdev.photo.delete-own-unfrozen",
            ownDecision.reason,
          );
        }
        if (photo.uploader_user_id !== actorUserId) {
          throw new RockdevPhotoPolicyError(
            "not_photo_uploader",
            "Only the uploader or a Rockdev administrator may delete this photo",
          );
        }
      }

      if (photo.deleted_at) {
        await client.query("COMMIT");
        return RockdevPhotoDeleteResponseSchema.parse({
          photoId: photo.id,
          blobId: photo.blob_id,
          created: false,
        });
      }

      await client.query(
        `
          UPDATE rockdev.protected_photos
          SET deleted_at = clock_timestamp(), deleted_by = $2, deletion_reason = $3
          WHERE id = $1
        `,
        [photo.id, actorUserId, reason],
      );
      await this.audit(client, actorUserId, "rockdev.photo.deleted", photo.id, {
        blobId: photo.blob_id,
        reason,
        adminOverride: isAdmin,
        topoEvidenceExists: false,
      });
      await this.enqueue(client, "rockdev.photo.deleted", photo.id, {
        photoId: photo.id,
        blobId: photo.blob_id,
        adminOverride: isAdmin,
      });
      const purgeable = await client.query<{ purgeable: boolean }>(
        "SELECT rockdev.media_blob_is_purgeable($1) AS purgeable",
        [photo.blob_id],
      );
      let purgeRequestId: string | undefined;
      if (purgeable.rows[0]?.purgeable) {
        const purge = await client.query<{ id: string }>(
          "SELECT rockdev.schedule_media_blob_purge($1, $2, $3) AS id",
          [photo.blob_id, actorUserId, `Photo ${photo.id} deleted: ${reason}`],
        );
        purgeRequestId = purge.rows[0]?.id;
      }
      await client.query("COMMIT");
      return RockdevPhotoDeleteResponseSchema.parse({
        photoId: photo.id,
        blobId: photo.blob_id,
        created: true,
        ...(purgeRequestId ? { purgeRequestId } : {}),
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async readUploadIntent(uploadId: string): Promise<UploadIntentRow> {
    const result = await this.pool.query<UploadIntentRow>(
      `
        SELECT id, boulder_id, uploader_user_id, mutation_id, request_sha256,
               original_file_name, staged_object_key, expected_sha256,
               expected_byte_size, expected_mime_type, expected_width,
               expected_height, captured_at, state, expires_at, completed_at, replacement_id
        FROM rockdev.photo_upload_intents
        WHERE id = $1
      `,
      [uploadId],
    );
    const intent = result.rows[0];
    if (!intent) throw new RockdevPhotoPolicyError("upload_not_found", "Photo upload was not found");
    return intent;
  }

  private uploadIntentExpired(intent: UploadIntentRow): boolean {
    return intent.expires_at.getTime() <= this.now().getTime();
  }

  private async recordUploadIntentRejected(
    actorUserId: string,
    uploadId: string,
    rejectionCode:
      | "upload_bytes_rejected"
      | "image_decode_rejected"
      | "image_evidence_rejected",
    rejectionReceipt: UploadGatewayRejectionReceipt | undefined,
    rejectionReceiptSha256: string | undefined,
  ): Promise<RockdevPhotoUploadCompletionResponse | undefined> {
    if (
      !rejectionReceipt ||
      !rejectionReceiptSha256 ||
      createHash("sha256").update(canonicalJson(rejectionReceipt), "utf8").digest("hex") !==
        rejectionReceiptSha256
    ) {
      throw this.gatewayUnavailable();
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query<UploadIntentRow & {
        gateway_rejection_code: string | null;
        gateway_rejection_receipt: UploadGatewayRejectionReceipt | null;
        gateway_rejection_receipt_sha256: string | null;
      }>(
        `
          SELECT id, boulder_id, uploader_user_id, mutation_id, request_sha256,
                 original_file_name, staged_object_key, expected_sha256,
                 expected_byte_size, expected_mime_type, expected_width,
                 expected_height, captured_at, state, expires_at, completed_at,
                 gateway_rejection_code, gateway_rejection_receipt,
                 gateway_rejection_receipt_sha256
          FROM rockdev.photo_upload_intents
          WHERE id = $1
          FOR UPDATE
        `,
        [uploadId],
      );
      const intent = locked.rows[0];
      if (!intent) {
        throw new RockdevPhotoPolicyError("upload_not_found", "Photo upload was not found");
      }
      if (intent.uploader_user_id !== actorUserId) {
        throw new RockdevPhotoPolicyError("upload_not_owned", "Photo upload belongs to another user");
      }
      if (intent.state === "COMPLETED") {
        const response = await this.completedUploadResponse(intent, client);
        await client.query("COMMIT");
        return response;
      }
      if (
        rejectionReceipt.uploadId !== intent.id ||
        rejectionReceipt.stagedObjectKey !== intent.staged_object_key ||
        rejectionReceipt.expectedSha256 !== intent.expected_sha256 ||
        rejectionReceipt.expectedByteSize !== this.safeInteger(
          intent.expected_byte_size,
          "expected byte size",
        ) ||
        rejectionReceipt.expectedMimeType !== intent.expected_mime_type ||
        rejectionReceipt.expectedWidth !== intent.expected_width ||
        rejectionReceipt.expectedHeight !== intent.expected_height ||
        rejectionReceipt.reason !== rejectionCode
      ) {
        throw this.gatewayUnavailable();
      }
      if (
        intent.state === "CANCELLED" &&
        intent.gateway_rejection_code === rejectionCode &&
        intent.gateway_rejection_receipt_sha256 === rejectionReceiptSha256 &&
        canonicalJson(intent.gateway_rejection_receipt) === canonicalJson(rejectionReceipt)
      ) {
        await client.query("COMMIT");
        return undefined;
      }
      if (intent.state !== "PENDING") {
        throw new RockdevPhotoPolicyError(
          "upload_terminal",
          "Photo upload intent is already terminal",
        );
      }
      const transitioned = await client.query(
        `
          UPDATE rockdev.photo_upload_intents
          SET state = 'CANCELLED', gateway_rejection_code = $2,
              gateway_rejection_receipt = $3::jsonb,
              gateway_rejection_receipt_sha256 = $4
          WHERE id = $1 AND state = 'PENDING'
          RETURNING id
        `,
        [uploadId, rejectionCode, JSON.stringify(rejectionReceipt), rejectionReceiptSha256],
      );
      if (transitioned.rowCount !== 1) {
        throw new Error("pending photo upload rejection transition did not update exactly one row");
      }
      const detail = {
        mutationId: intent.mutation_id,
        boulderId: intent.boulder_id,
        expectedSha256: intent.expected_sha256,
        rejectionCode,
        rejectionReceiptSha256,
        rejectionReceipt,
      };
      await this.audit(
        client,
        actorUserId,
        "rockdev.photo.upload_intent.rejected",
        intent.id,
        detail,
      );
      await this.enqueue(client, "rockdev.photo.upload_intent.rejected", intent.id, {
        uploadId: intent.id,
        actorUserId,
        ...detail,
      });
      await client.query("COMMIT");
      return undefined;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async recordUploadIntentExpired(
    client: PoolClient,
    intent: UploadIntentRow,
    actorUserId: string,
  ): Promise<void> {
    const transitioned = await client.query(
      `
        UPDATE rockdev.photo_upload_intents
        SET state = 'EXPIRED'
        WHERE id = $1 AND state = 'PENDING'
        RETURNING id
      `,
      [intent.id],
    );
    if (transitioned.rowCount !== 1) {
      throw new Error("pending photo upload expiry transition did not update exactly one row");
    }
    const detail = {
      mutationId: intent.mutation_id,
      boulderId: intent.boulder_id,
      expectedSha256: intent.expected_sha256,
      expiresAt: intent.expires_at.toISOString(),
    };
    await this.audit(
      client,
      actorUserId,
      "rockdev.photo.upload_intent.expired",
      intent.id,
      detail,
    );
    await this.enqueue(client, "rockdev.photo.upload_intent.expired", intent.id, {
      uploadId: intent.id,
      actorUserId,
      ...detail,
    });
  }

  private async resolveExpiredUpload(
    actorUserId: string,
    uploadId: string,
  ): Promise<UploadExpiryResolution> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const locked = await client.query<UploadIntentRow>(
        `
          SELECT id, boulder_id, uploader_user_id, mutation_id, request_sha256,
                 original_file_name, staged_object_key, expected_sha256,
                 expected_byte_size, expected_mime_type, expected_width,
                 expected_height, captured_at, state, expires_at, completed_at
          FROM rockdev.photo_upload_intents
          WHERE id = $1
          FOR UPDATE
        `,
        [uploadId],
      );
      const intent = locked.rows[0];
      if (!intent) {
        throw new RockdevPhotoPolicyError("upload_not_found", "Photo upload was not found");
      }
      if (intent.uploader_user_id !== actorUserId) {
        throw new RockdevPhotoPolicyError("upload_not_owned", "Photo upload belongs to another user");
      }

      let resolution: UploadExpiryResolution;
      if (intent.state === "COMPLETED") {
        resolution = {
          state: "COMPLETED",
          response: await this.completedUploadResponse(intent, client),
        };
      } else if (intent.state === "EXPIRED") {
        resolution = { state: "EXPIRED" };
      } else if (intent.state !== "PENDING") {
        resolution = { state: "TERMINAL" };
      } else if (!this.uploadIntentExpired(intent)) {
        resolution = { state: "NOT_EXPIRED" };
      } else {
        await this.recordUploadIntentExpired(client, intent, actorUserId);
        resolution = { state: "EXPIRED" };
      }
      await client.query("COMMIT");
      return resolution;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private assertUploadFinalizeEligible(intent: UploadIntentRow, actorUserId: string): void {
    if (intent.uploader_user_id !== actorUserId) {
      throw new RockdevPhotoPolicyError("upload_not_owned", "Photo upload belongs to another user");
    }
    if (intent.state === "COMPLETED") return;
    if (intent.state !== "PENDING") {
      throw new RockdevPhotoPolicyError("upload_terminal", "Photo upload intent is already terminal");
    }
  }

  private assertVerifiedUpload(
    intent: UploadIntentRow,
    verified: Awaited<ReturnType<RockdevMediaGateway["finalizeUpload"]>>,
  ): void {
    const expectedSize = this.safeInteger(intent.expected_byte_size, "expected byte size");
    const digestShape = /^[a-f0-9]{64}$/u;
    if (
      verified.sha256 !== intent.expected_sha256 ||
      verified.byteSize !== expectedSize ||
      verified.mimeType !== intent.expected_mime_type ||
      verified.width !== intent.expected_width ||
      verified.height !== intent.expected_height ||
      !digestShape.test(verified.canonicalPixelSha256) ||
      !digestShape.test(verified.pixelDecoderSha256) ||
      verified.objectKey !== `sha256/${verified.sha256.slice(0, 2)}/${verified.sha256}` ||
      !Number.isFinite(new Date(verified.verifiedAt).getTime()) ||
      new Date(verified.verifiedAt).getTime() > intent.expires_at.getTime()
    ) {
      throw new RockdevPhotoPolicyError(
        "upload_verification_failed",
        "Staged object does not match the immutable upload declaration",
      );
    }
  }

  private async completedUploadResponse(
    intent: UploadIntentRow,
    queryable: Pick<DatabasePool, "query"> = this.pool,
  ): Promise<RockdevPhotoUploadCompletionResponse> {
    const result = await queryable.query<{
      photo_id: string;
      blob_sha256: string;
      completed_at: Date;
    }>(
      `
        SELECT photo.id AS photo_id, blob.sha256 AS blob_sha256,
               intent.completed_at
        FROM rockdev.photo_upload_intents AS intent
        JOIN rockdev.photo_submissions AS submission ON submission.upload_intent_id = intent.id
        JOIN rockdev.protected_photos AS photo ON photo.submission_id = submission.id
        JOIN rockdev.media_blobs AS blob ON blob.id = photo.blob_id
        WHERE intent.id = $1 AND intent.state = 'COMPLETED'
      `,
      [intent.id],
    );
    const row = result.rows[0];
    if (!row) throw new Error("completed upload has no protected photo");
    return RockdevPhotoUploadCompletionResponseSchema.parse({
      uploadId: intent.id,
      photoId: row.photo_id,
      blobSha256: row.blob_sha256,
      completedAt: row.completed_at.toISOString(),
    });
  }

  private async assertCurrentPhotoTarget(queryable: Pick<DatabasePool, "query">, boulderId: string): Promise<void> {
    const result = await queryable.query<{ available: boolean }>(`
      SELECT rockdev.lock_current_media_boulder(boulder.id) AS available
      FROM rockdev.media_boulders AS boulder WHERE boulder.id = $1
        AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
    `, [boulderId]);
    if (!result.rows[0]) throw new RockdevPhotoPolicyError("boulder_not_found", "Boulder was not found");
    if (result.rows[0].available !== true) {
      throw new RockdevPhotoPolicyError("boulder_unavailable", "Retired or unavailable Boulders cannot accept photos");
    }
  }

  private async decision(actorUserId: string, permission: RockdevMediaPermission): Promise<boolean> {
    const decision = await this.access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: permission,
    });
    return decision.allowed;
  }

  private async requirePermission(actorUserId: string, permission: RockdevMediaPermission): Promise<void> {
    const decision = await this.access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: permission,
    });
    if (!decision.allowed) {
      throw new RockdevPhotoPolicyError(
        "permission_denied",
        `Permission ${permission} is required`,
        permission,
        decision.reason,
      );
    }
  }

  private requireGateway(): RockdevMediaGateway {
    if (!this.gateway) {
      throw new RockdevPhotoPolicyError(
        "media_gateway_unavailable",
        "Rockdev protected-media gateway is not configured",
      );
    }
    return this.gateway;
  }

  private async gatewayCall<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch {
      throw this.gatewayUnavailable();
    }
  }

  private gatewayUnavailable(): RockdevPhotoPolicyError {
    return new RockdevPhotoPolicyError(
      "media_gateway_unavailable",
      "Rockdev protected-media gateway could not complete the request",
    );
  }

  private requestDigest(kind: string, body: unknown): string {
    return createHash("sha256")
      .update(canonicalJson({ schemaVersion: 1, kind, body }))
      .digest("hex");
  }

  private async lockMutation(client: PoolClient, actorUserId: string, mutationId: string): Promise<void> {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`rockdev-media:${actorUserId}:${mutationId}`],
    );
  }

  private async audit(
    client: PoolClient,
    actorUserId: string,
    action: string,
    targetId: string,
    detail: unknown,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO rockdev.audit_events (actor_user_id, action, target_type, target_id, detail)
        VALUES ($1, $2, 'rockdev.media_workflow', $3, $4::jsonb)
      `,
      [actorUserId, action, targetId, JSON.stringify(detail)],
    );
  }

  private async enqueue(
    client: PoolClient,
    topic: string,
    aggregateId: string,
    payload: unknown,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
        VALUES ($1, $2, $3::jsonb)
      `,
      [topic, aggregateId, JSON.stringify(payload)],
    );
  }

  private safeInteger(value: string, label: string): number {
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed <= 0) {
      throw new Error(`${label} exceeds the safe integer range`);
    }
    return parsed;
  }
}
