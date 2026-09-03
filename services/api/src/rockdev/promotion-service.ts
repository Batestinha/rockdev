import { createHash, randomUUID } from "node:crypto";
import {
  CatalogProposalStateSchema,
  CatalogProposalEnvelopeV1Schema,
  CatalogVisibilitySchema,
  GeoJsonPointSchema,
  RockdevCatalogProposalRequestSchema,
  RockdevCatalogProposalResponseSchema,
  RockdevPromotionReadinessResponseSchema,
  RockdevPromotionSnapshotPayloadV1Schema,
  RockdevPromotionSnapshotRequestSchema,
  RockdevPromotionSnapshotResponseSchema,
  RockdevPromotionSnapshotStatusResponseSchema,
  RockdevPromotionSiteStatusResponseSchema,
  RockdevPlacePromotionV2RequestSchema,
  RockdevPlacePromotionSnapshotV2Schema,
  RockdevPlacePromotionSubmitRequestSchema,
  RockdevPlacePromotionSubmissionResponseSchema,
  RockdevPromotionPlaceSchema,
  UuidSchema,
  canonicalJson,
  type CatalogProposalEnvelopeV1,
  type RockdevCatalogProposalRequest,
  type RockdevCatalogProposalResponse,
  type RockdevPromotionReadinessResponse,
  type RockdevPromotionSnapshotPayloadV1,
  type RockdevPromotionSnapshotRequest,
  type RockdevPromotionSnapshotResponse,
  type RockdevPromotionSnapshotStatusResponse,
  type RockdevPromotionSiteStatusResponse,
  type RockdevPlacePromotionSnapshotV2,
  type RockdevPlacePromotionV2Request,
  type RockdevPlacePromotionSubmitRequest,
  type RockdevPlacePromotionSubmissionResponse,
  type RockdevPromotionPlace,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { AccessService } from "../access-service.js";
import type { DatabasePool } from "../database.js";
import {
  RockdevCatalogProposalConflictError,
  RockdevCatalogProposalUnavailableError,
  type RockdbRequestCredential,
  type RockdevCatalogProposalSubmitter,
} from "./catalog-proposal-boundary.js";

type Visibility = "PRIVATE" | "MEMBERS" | "PUBLIC";
type PromotionState = "READY_FOR_REVIEW" | "SUBMITTED" | "CHANGES_REQUESTED" | "PUBLISHED";

export type RockdevPromotionErrorCode =
  | "permission_denied"
  | "site_not_found"
  | "place_not_found"
  | "snapshot_not_found"
  | "snapshot_not_ready"
  | "snapshot_integrity_failed"
  | "snapshot_reviewer_mismatch"
  | "aggregate_revision_conflict"
  | "snapshot_review_mismatch"
  | "idempotency_conflict"
  | "rockdb_unavailable";

export class RockdevPromotionError extends Error {
  constructor(
    readonly code: RockdevPromotionErrorCode,
    message: string,
    readonly accessReason?: string,
  ) {
    super(message);
  }
}

interface SiteRow {
  id: string;
  area_id: string | null;
  name: string;
  location: unknown;
  current_state:
    | "POTENTIAL_UNVISITED"
    | "SCOUTED"
    | "BUSTED"
    | "DEVELOPMENT_STARTED"
    | "DEVELOPMENT_ADVANCED";
  aggregate_revision: string;
  source_kind: "DIRECT" | "MERGIN";
  source_project_id: string | null;
  source_feature_id: string | null;
  current_source_version: string | null;
  updated_at: Date;
  archived_at: Date | null;
}

interface AreaRow {
  id: string;
  parent_id: string | null;
  name: string;
  source_project_id: string;
  source_feature_id: string;
  current_source_version: string;
  updated_at: Date;
  archived_at: Date | null;
  depth: number;
  cycle: boolean;
}

interface BoulderRow {
  id: string;
  name: string;
  notes: string | null;
  source_kind: "DIRECT" | "MERGIN";
  source_project_id: string | null;
  source_feature_id: string | null;
  current_source_version: string | null;
  updated_at: Date;
}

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
}

interface LineRow {
  id: string;
  drawing_document_id: string;
  semantic_layer_id: string;
  drawpile_layer_id: string | null;
  label: string;
  problem_name: string;
  grade_system: string | null;
  grade_value: string | null;
  description: string | null;
  target_catalog_entity_id: string | null;
  base_catalog_version: number | null;
  state: "ACTIVE" | "WITHDRAWN";
}

interface ExportRow {
  id: string;
  drawing_document_id: string;
  manifest_sha256: string;
  bundle_sha256: string;
  background_pixel_sha256: string;
  verified_at: Date;
  usable: boolean;
}

interface ExportMappingRow {
  bundle_id: string;
  line_id: string;
  semantic_layer_id: string;
  drawpile_layer_id: string;
}

interface PromotionAggregate {
  site: SiteRow;
  areas: AreaRow[];
  boulders: BoulderRow[];
  photos: PhotoRow[];
  drawings: DrawingRow[];
  lines: LineRow[];
  exports: ExportRow[];
  mappings: ExportMappingRow[];
}

interface SnapshotRow {
  id: string;
  site_id: string;
  site_aggregate_revision: string;
  canonical_payload: unknown;
  payload_sha256: string;
  created_by: string;
  visibility: Visibility;
  created_at: Date;
}

interface SubmissionRow {
  proposal_id: string;
  submitted_at: Date;
  state: string;
}

interface PromotionV2ContainerRow {
  id: string;
  kind: "REGION" | "AREA" | "SECTOR";
  parent_id: string | null;
  depth: number;
  name: string;
  lifecycle: RockdevPromotionPlace["lifecycle"];
  label_point: unknown;
  footprint: unknown;
  footprint_mode: "AUTOMATIC" | "CURATED" | "PROVISIONAL";
  aggregate_revision: string;
  geometry_revision: string;
  source_kind: "DIRECT" | "MERGIN";
  updated_at: Date;
  tombstoned_at: Date | null;
}

interface PromotionV2BoulderRow {
  id: string;
  parent_place_id: string;
  depth: number;
  name: string;
  lifecycle: RockdevPromotionPlace["lifecycle"];
  location: unknown | null;
  position_source: "MANUAL" | "GPS" | "MERGIN" | "DETECTOR" | null;
  aggregate_revision: string;
  geometry_revision: string;
  creation_origin: "DIRECT" | "MERGIN" | "DETECTOR";
  updated_at: Date;
  archived_at: Date | null;
  tombstoned_at: Date | null;
}

interface PromotionV2Graph {
  selectedKind: "CONTAINER" | "BOULDER";
  selectedAggregateRevision: number;
  ancestors: Array<{ place: RockdevPromotionPlace; updatedAt: Date }>;
  subtree: Array<{ place: RockdevPromotionPlace; updatedAt: Date }>;
}

function safeInteger(value: string | number, label: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`${label} exceeds the supported integer range`);
  }
  return parsed;
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function sourceReference(
  kind: "area" | "site" | "boulder" | "photo",
  row: {
    id: string;
  },
): string {
  return `rockdev:${kind}:${row.id}`;
}

function selectedExports(aggregate: PromotionAggregate): Map<string, ExportRow> {
  const selected = new Map<string, ExportRow>();
  for (const candidate of aggregate.exports) {
    if (candidate.usable && !selected.has(candidate.drawing_document_id)) {
      selected.set(candidate.drawing_document_id, candidate);
    }
  }
  return selected;
}

function analyze(aggregate: PromotionAggregate): RockdevPromotionReadinessResponse["blockers"] {
  const blockers: RockdevPromotionReadinessResponse["blockers"] = [];
  const add = (
    code: RockdevPromotionReadinessResponse["blockers"][number]["code"],
    detail: string,
    entityId?: string,
  ) => blockers.push({ code, detail, ...(entityId ? { entityId } : {}) });

  if (aggregate.site.current_state === "BUSTED") {
    add("SITE_BUSTED", "Busted locations cannot be proposed to the catalog", aggregate.site.id);
  } else if (
    aggregate.site.current_state !== "DEVELOPMENT_STARTED" &&
    aggregate.site.current_state !== "DEVELOPMENT_ADVANCED"
  ) {
    add(
      "SITE_STATE_NOT_DEVELOPMENT",
      "The location must be in development before curator review",
      aggregate.site.id,
    );
  }
  if (aggregate.boulders.length === 0) {
    add("NO_BOULDERS", "At least one active boulder is required", aggregate.site.id);
  }
  if (
    aggregate.areas.some((area) => area.cycle || area.archived_at !== null) ||
    (aggregate.areas.length > 0 && aggregate.areas[0]?.parent_id !== null) ||
    (aggregate.site.area_id !== null &&
      aggregate.areas.at(-1)?.id !== aggregate.site.area_id)
  ) {
    add(
      "INVALID_HIERARCHY",
      "The Rockdev area ancestry is cyclic, archived, or incomplete",
      aggregate.site.id,
    );
  }

  const drawingByPhoto = new Map(aggregate.drawings.map((drawing) => [drawing.photo_id, drawing]));
  const exportByDrawing = selectedExports(aggregate);
  const acceptedPhotos = aggregate.photos.filter(
    (photo) =>
      photo.protected_photo_id !== null &&
      photo.blob_id !== null &&
      photo.deleted_at === null &&
      photo.purged_at === null,
  );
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
    const lines = aggregate.lines.filter(
      (line) => line.drawing_document_id === drawing.id && line.state === "ACTIVE",
    );
    if (
      lines.length === 0 ||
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
    if (!selected) {
      add(
        "TOPO_EXPORT_UNVERIFIED",
        "The drawing has no sealed export that passed replay, ACL, background, and one-line-per-layer checks",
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

  const activeLines = aggregate.lines.filter((line) => line.state === "ACTIVE").length;
  const estimatedChanges =
    aggregate.areas.length + aggregate.boulders.length + activeLines +
    exportByDrawing.size + 1;
  const estimatedProvenance =
    aggregate.areas.length + aggregate.boulders.length + acceptedPhotos.length +
    exportByDrawing.size + 1;
  if (estimatedChanges > 1_000 || estimatedProvenance > 1_000) {
    add(
      "PROPOSAL_TOO_LARGE",
      "The immutable catalog proposal contract permits at most 1,000 changes and 1,000 provenance entries",
      aggregate.site.id,
    );
  }
  return blockers;
}

export function derivePromotionSnapshot(input: {
  snapshotId: string;
  actorUserId: string;
  visibility: Visibility;
  aggregate: PromotionAggregate;
}): RockdevPromotionSnapshotPayloadV1 {
  const snapshotId = UuidSchema.parse(input.snapshotId);
  const actorUserId = UuidSchema.parse(input.actorUserId);
  const visibility = CatalogVisibilitySchema.parse(input.visibility);
  const blockers = analyze(input.aggregate);
  if (blockers.length > 0) {
    throw new RockdevPromotionError(
      "snapshot_not_ready",
      "Rockdev aggregate has unresolved promotion blockers",
    );
  }

  const { site, areas, boulders, photos, drawings, lines } = input.aggregate;
  const aggregateRevision = safeInteger(site.aggregate_revision, "site aggregate revision");
  const exportByDrawing = selectedExports(input.aggregate);
  const changes: CatalogProposalEnvelopeV1["changes"] = [];
  let previousAreaId: string | undefined;
  for (const area of areas) {
    changes.push({
      entityKind: "PLACE",
      localRef: `area:${area.id}`,
      placeKind: "AREA",
      ...(previousAreaId
        ? { parent: { kind: "SOURCE", localRef: `area:${previousAreaId}` } }
        : {}),
      name: area.name,
      aliases: [],
      visibility,
    });
    previousAreaId = area.id;
  }
  changes.push({
    entityKind: "PLACE",
    localRef: `site:${site.id}`,
    placeKind: "CRAG",
    ...(previousAreaId
      ? { parent: { kind: "SOURCE", localRef: `area:${previousAreaId}` } }
      : {}),
    name: site.name,
    aliases: [],
    location: GeoJsonPointSchema.parse(site.location),
    visibility,
  });

  for (const boulder of boulders) {
    changes.push({
      entityKind: "PLACE",
      localRef: `boulder:${boulder.id}`,
      placeKind: "BOULDER",
      parent: { kind: "SOURCE", localRef: `site:${site.id}` },
      name: boulder.name,
      aliases: [],
      visibility,
    });
  }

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
      boulder: { kind: "SOURCE", localRef: `boulder:${photo.boulder_id}` },
      name: line.problem_name,
      ...(line.grade_system ? { gradeSystem: line.grade_system } : {}),
      ...(line.grade_value ? { gradeValue: line.grade_value } : {}),
      ...(line.description ? { description: line.description } : {}),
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
      localRef: `drawing:${drawing.id}:topo`,
      photoBlobSha256: photo.blob_sha256!,
      backgroundPixelSha256: photo.canonical_pixel_sha256!,
      exportBundleSha256: selected.bundle_sha256,
      drawingDocumentId: drawing.id,
      drawingExportBundleId: selected.id,
      visibility,
      lines: drawingLines.map((line) => ({
        problem: { kind: "SOURCE", localRef: `line:${line.id}:problem` },
        layerId: line.semantic_layer_id,
        label: line.label,
      })),
    });
  }

  const acceptedPhotos = photos.filter(
    (photo) =>
      photo.protected_photo_id !== null &&
      photo.blob_id !== null &&
      photo.blob_sha256 !== null &&
      photo.canonical_pixel_sha256 !== null &&
      photo.deleted_at === null &&
      photo.purged_at === null,
  );
  const provenance: CatalogProposalEnvelopeV1["provenance"] = [
    {
      kind: "FIELD_OBSERVATION",
      reference: sourceReference("site", { id: site.id }),
      observedAt: site.updated_at.toISOString(),
    },
    ...areas.map((area) => ({
      kind: "FIELD_OBSERVATION" as const,
      reference: sourceReference("area", { id: area.id }),
      observedAt: area.updated_at.toISOString(),
    })),
    ...boulders.map((boulder) => ({
      kind: "FIELD_OBSERVATION" as const,
      reference: sourceReference("boulder", { id: boulder.id }),
      observedAt: boulder.updated_at.toISOString(),
    })),
    ...acceptedPhotos.map((photo) => ({
      kind: "FIELD_OBSERVATION" as const,
      reference: sourceReference("photo", { id: photo.submission_id }),
      observedAt: photo.captured_at.toISOString(),
    })),
    ...[...exportByDrawing.values()].map((bundle) => ({
      kind: "DRAWING_EXPORT" as const,
      reference: `rockdev-export:${bundle.id}:${bundle.bundle_sha256}`,
      observedAt: bundle.verified_at.toISOString(),
    })),
  ];
  const envelope: CatalogProposalEnvelopeV1 = {
    schemaVersion: 1,
    sourceSystem: "ROCKDEV",
    sourceRecordId: `site:${site.id}`,
    sourceVersion: `aggregate:${aggregateRevision}:visibility:${visibility}`,
    idempotencyKey: `rockdev-promotion:${snapshotId}`,
    submittedByUserId: actorUserId,
    changes,
    provenance,
  };

  return RockdevPromotionSnapshotPayloadV1Schema.parse({
    schemaVersion: 1,
    kind: "ROCKDEV_CATALOG_PROMOTION",
    snapshotId,
    siteId: site.id,
    aggregateRevision,
    visibility,
    reviewedByUserId: actorUserId,
    evidence: {
      areaIds: areas.map((area) => area.id),
      boulders: boulders.map((boulder) => ({
        id: boulder.id,
        photoIds: acceptedPhotos
          .filter((photo) => photo.boulder_id === boulder.id)
          .map((photo) => photo.protected_photo_id!),
      })),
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
    },
    envelope,
  });
}

export class RockdevPromotionService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly access: AccessService,
    private readonly catalogProposals: RockdevCatalogProposalSubmitter,
  ) {}

  async createPlaceSnapshot(
    actorUserIdInput: string,
    requestInput: RockdevPlacePromotionV2Request,
  ): Promise<RockdevPlacePromotionSnapshotV2> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const request = RockdevPlacePromotionV2RequestSchema.parse(requestInput);
    await this.requireCurate(actorUserId);
    const requestSha256 = digest(request);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const replay = await client.query<{
        request_sha256: string;
        canonical_payload: unknown;
        snapshot_sha256: string;
      }>(`
        SELECT request_sha256, canonical_payload, snapshot_sha256
        FROM rockdev.place_promotion_snapshots_v2
        WHERE actor_user_id = $1 AND mutation_id = $2
      `, [actorUserId, request.mutationId]);
      if (replay.rows[0]) {
        if (replay.rows[0].request_sha256 !== requestSha256 ||
            digest(replay.rows[0].canonical_payload) !== replay.rows[0].snapshot_sha256) {
          throw new RockdevPromotionError(
            "idempotency_conflict",
            "place promotion mutation ID already binds different work",
          );
        }
        const response = RockdevPlacePromotionSnapshotV2Schema.parse({
          ...(replay.rows[0].canonical_payload as object),
          snapshotSha256: replay.rows[0].snapshot_sha256,
        });
        await client.query("COMMIT");
        return response;
      }

      const graph = await this.loadPlacePromotionGraph(client, request.selectedPlaceId, true);
      if (graph.selectedAggregateRevision !== request.expectedAggregateRevision) {
        throw new RockdevPromotionError(
          "aggregate_revision_conflict",
          "selected place changed after promotion review",
        );
      }
      const ordered = [...graph.ancestors, ...graph.subtree];
      if (ordered.length > 80) {
        throw new RockdevPromotionError(
          "snapshot_not_ready",
          "selected place subtree exceeds the Catalog proposal limit of 80 places",
        );
      }
      const included = new Set(ordered.map((entry) => entry.place.placeId));
      const changes: CatalogProposalEnvelopeV1["changes"] = ordered.map(({ place }) => ({
        entityKind: "PLACE" as const,
        localRef: `place:${place.placeId}`,
        placeKind: place.kind,
        ...(place.parentPlaceId && included.has(place.parentPlaceId)
          ? { parent: { kind: "SOURCE" as const, localRef: `place:${place.parentPlaceId}` } }
          : {}),
        name: place.name,
        aliases: [],
        ...(place.kind === "BOULDER" && place.location ? { location: place.location } : {}),
        visibility: request.visibility,
      }));
      const snapshotId = randomUUID();
      const envelope = CatalogProposalEnvelopeV1Schema.parse({
        schemaVersion: 1,
        sourceSystem: "ROCKDEV",
        sourceRecordId: `place:${request.selectedPlaceId}`,
        sourceVersion: `aggregate:${request.expectedAggregateRevision}:snapshot:${snapshotId}`,
        idempotencyKey: `rockdev-place-promotion:${snapshotId}`,
        submittedByUserId: actorUserId,
        changes,
        provenance: ordered.map(({ place, updatedAt }) => ({
          kind: "FIELD_OBSERVATION" as const,
          reference: `rockdev:place:${place.placeId}:geometry:${place.geometryRevision}`,
          observedAt: updatedAt.toISOString(),
        })),
      });
      const sealedAt = new Date().toISOString();
      const canonicalPayload = {
        schemaVersion: 2 as const,
        contract: "topomare.rockdev.place-promotion.v2" as const,
        snapshotId,
        selectedPlaceId: request.selectedPlaceId,
        visibility: request.visibility,
        ancestorChain: graph.ancestors.map((entry) => entry.place),
        subtree: graph.subtree.map((entry) => entry.place),
        envelope,
        sealedAt,
      };
      const snapshotSha256 = digest(canonicalPayload);
      const response = RockdevPlacePromotionSnapshotV2Schema.parse({
        ...canonicalPayload,
        snapshotSha256,
      });
      await client.query(`
        INSERT INTO rockdev.place_promotion_snapshots_v2 (
          id, mutation_id, selected_container_place_id, selected_boulder_id,
          actor_user_id, request_sha256, selected_aggregate_revision,
          canonical_payload, snapshot_sha256, sealed_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)
      `, [snapshotId, request.mutationId,
        graph.selectedKind === "CONTAINER" ? request.selectedPlaceId : null,
        graph.selectedKind === "BOULDER" ? request.selectedPlaceId : null,
        actorUserId, requestSha256, request.expectedAggregateRevision,
        canonicalJson(canonicalPayload), snapshotSha256, sealedAt]);
      for (const [ordinal, entry] of ordered.entries()) {
        const memberKind = entry.place.placeId === request.selectedPlaceId
          ? "SELECTED"
          : ordinal < graph.ancestors.length ? "ANCESTOR" : "DESCENDANT";
        await client.query(`
          INSERT INTO rockdev.place_promotion_snapshot_members_v2 (
            snapshot_id, ordinal, member_kind, container_place_id, boulder_id,
            aggregate_revision, geometry_revision, member_sha256
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        `, [snapshotId, ordinal, memberKind,
          entry.place.kind === "BOULDER" ? null : entry.place.placeId,
          entry.place.kind === "BOULDER" ? entry.place.placeId : null,
          entry.place.aggregateRevision, entry.place.geometryRevision,
          digest(entry.place)]);
      }
      await this.audit(client, actorUserId, "rockdev.place_promotion.snapshot.created", snapshotId, {
        selectedPlaceId: request.selectedPlaceId,
        snapshotSha256,
        memberCount: ordered.length,
      });
      await this.enqueue(client, "rockdev.place_promotion.snapshot.created", snapshotId, {
        snapshotId,
        selectedPlaceId: request.selectedPlaceId,
        snapshotSha256,
      });
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async readPlaceSnapshot(
    actorUserIdInput: string,
    snapshotIdInput: string,
  ): Promise<RockdevPlacePromotionSnapshotV2> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const snapshotId = UuidSchema.parse(snapshotIdInput);
    await this.requireCurate(actorUserId);
    const result = await this.pool.query<{
      canonical_payload: unknown;
      snapshot_sha256: string;
    }>(`
      SELECT canonical_payload, snapshot_sha256
      FROM rockdev.place_promotion_snapshots_v2
      WHERE id = $1
    `, [snapshotId]);
    const row = result.rows[0];
    if (!row || digest(row.canonical_payload) !== row.snapshot_sha256) {
      throw new RockdevPromotionError("snapshot_not_found", "place promotion snapshot was not found");
    }
    return RockdevPlacePromotionSnapshotV2Schema.parse({
      ...(row.canonical_payload as object),
      snapshotSha256: row.snapshot_sha256,
    });
  }

  async submitPlaceSnapshot(
    actorUserIdInput: string,
    snapshotIdInput: string,
    requestInput: RockdevPlacePromotionSubmitRequest,
    credential: RockdbRequestCredential = {},
  ): Promise<RockdevPlacePromotionSubmissionResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const snapshotId = UuidSchema.parse(snapshotIdInput);
    const request = RockdevPlacePromotionSubmitRequestSchema.parse(requestInput);
    await this.requireCurate(actorUserId);
    const requestSha256 = digest({ snapshotId, request });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const result = await client.query<{
        actor_user_id: string;
        selected_aggregate_revision: string;
        canonical_payload: unknown;
        snapshot_sha256: string;
      }>(`
        SELECT actor_user_id, selected_aggregate_revision,
               canonical_payload, snapshot_sha256
        FROM rockdev.place_promotion_snapshots_v2
        WHERE id = $1 FOR UPDATE
      `, [snapshotId]);
      const row = result.rows[0];
      if (!row || digest(row.canonical_payload) !== row.snapshot_sha256) {
        throw new RockdevPromotionError("snapshot_not_found", "place promotion snapshot was not found");
      }
      if (row.actor_user_id !== actorUserId) {
        throw new RockdevPromotionError(
          "snapshot_reviewer_mismatch",
          "only the curator who sealed this place snapshot may submit it",
        );
      }
      if (row.snapshot_sha256 !== request.expectedSnapshotSha256 ||
          Number(row.selected_aggregate_revision) !== request.expectedAggregateRevision) {
        throw new RockdevPromotionError(
          "snapshot_review_mismatch",
          "submission must echo the exact reviewed place snapshot",
        );
      }
      const snapshot = RockdevPlacePromotionSnapshotV2Schema.parse({
        ...(row.canonical_payload as object),
        snapshotSha256: row.snapshot_sha256,
      });
      const stale = await client.query<{ stale: boolean }>(`
        SELECT EXISTS (
          SELECT 1
          FROM rockdev.place_promotion_snapshot_members_v2 member
          LEFT JOIN rockdev.development_place_containers container
            ON container.id = member.container_place_id
          LEFT JOIN rockdev.boulders boulder ON boulder.id = member.boulder_id
          WHERE member.snapshot_id = $1
            AND (
              coalesce(container.aggregate_revision, boulder.aggregate_revision) IS DISTINCT FROM member.aggregate_revision
              OR coalesce(container.geometry_revision, boulder.geometry_revision) IS DISTINCT FROM member.geometry_revision
              OR container.tombstoned_at IS NOT NULL
              OR boulder.tombstoned_at IS NOT NULL
              OR boulder.archived_at IS NOT NULL
            )
        ) AS stale
      `, [snapshotId]);
      if (stale.rows[0]?.stale !== false) {
        throw new RockdevPromotionError(
          "aggregate_revision_conflict",
          "a place in the sealed subtree changed before Catalog submission",
        );
      }
      const existing = await client.query<{ proposal_id: string; submitted_at: Date }>(`
        SELECT proposal_id, submitted_at
        FROM rockdev.place_catalog_submissions_v2
        WHERE snapshot_id = $1
      `, [snapshotId]);
      if (existing.rows[0]) {
        await client.query("COMMIT");
        return RockdevPlacePromotionSubmissionResponseSchema.parse({
          snapshotId,
          snapshotSha256: row.snapshot_sha256,
          catalogProposalId: existing.rows[0].proposal_id,
          catalogState: "SUBMITTED",
          submittedAt: existing.rows[0].submitted_at.toISOString(),
          replayed: true,
        });
      }
      let stored;
      try {
        stored = await this.catalogProposals.submitSealedPlaceSnapshot(
          client,
          snapshotId,
          digest(snapshot.envelope),
          credential,
        );
      } catch (error) {
        if (error instanceof RockdevCatalogProposalConflictError) {
          throw new RockdevPromotionError("idempotency_conflict", "Catalog proposal identity conflicts");
        }
        if (error instanceof RockdevCatalogProposalUnavailableError) {
          throw new RockdevPromotionError("rockdb_unavailable", "RockDB proposal submission is unavailable");
        }
        throw error;
      }
      if (CatalogProposalStateSchema.parse(stored.state) !== "SUBMITTED") {
        throw new RockdevPromotionError(
          "idempotency_conflict",
          "Catalog proposal already advanced without a place submission receipt",
        );
      }
      const submittedAt = new Date();
      const responseBinding = {
        snapshotId,
        proposalId: stored.id,
        catalogState: stored.state,
        submittedAt: submittedAt.toISOString(),
      };
      await client.query(`
        INSERT INTO rockdev.place_catalog_submissions_v2 (
          id, snapshot_id, request_id, proposal_id, request_sha256,
          response_sha256, rockdb_endpoint_version, submitted_by, submitted_at
        ) VALUES ($1,$2,$3,$4,$5,$6,'v1',$7,$8)
      `, [randomUUID(), snapshotId, request.mutationId, stored.id, requestSha256,
        digest(responseBinding), actorUserId, submittedAt]);
      await this.audit(client, actorUserId, "rockdev.place_promotion.catalog.submitted", snapshotId, {
        snapshotId,
        snapshotSha256: row.snapshot_sha256,
        catalogProposalId: stored.id,
      });
      await this.enqueue(client, "rockdev.place_promotion.catalog.submitted", snapshotId, responseBinding);
      await client.query("COMMIT");
      return RockdevPlacePromotionSubmissionResponseSchema.parse({
        snapshotId,
        snapshotSha256: row.snapshot_sha256,
        catalogProposalId: stored.id,
        catalogState: "SUBMITTED",
        submittedAt: submittedAt.toISOString(),
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async readiness(
    actorUserIdInput: string,
    siteIdInput: string,
  ): Promise<RockdevPromotionReadinessResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const siteId = UuidSchema.parse(siteIdInput);
    await this.requireCurate(actorUserId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const aggregate = await this.loadAggregate(client, siteId, false);
      const blockers = analyze(aggregate);
      await client.query("COMMIT");
      return RockdevPromotionReadinessResponseSchema.parse({
        siteId,
        aggregateRevision: safeInteger(
          aggregate.site.aggregate_revision,
          "site aggregate revision",
        ),
        ready: blockers.length === 0,
        blockers,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async createSnapshot(
    actorUserIdInput: string,
    siteIdInput: string,
    requestInput: RockdevPromotionSnapshotRequest,
  ): Promise<RockdevPromotionSnapshotResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const siteId = UuidSchema.parse(siteIdInput);
    const request = RockdevPromotionSnapshotRequestSchema.parse(requestInput);
    await this.requireCurate(actorUserId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const aggregate = await this.loadAggregate(client, siteId, true);
      const revision = safeInteger(aggregate.site.aggregate_revision, "site aggregate revision");
      if (revision !== request.expectedAggregateRevision) {
        throw new RockdevPromotionError(
          "aggregate_revision_conflict",
          "Rockdev content changed after curator readiness review",
        );
      }
      const existing = await client.query<SnapshotRow>(
        `
          SELECT id, site_id, site_aggregate_revision, canonical_payload,
                 payload_sha256, created_by, visibility, created_at
          FROM rockdev.promotion_snapshots
          WHERE site_id = $1
            AND site_aggregate_revision = $2
            AND visibility = $3
          FOR UPDATE
        `,
        [siteId, revision, request.visibility],
      );
      if (existing.rows[0]) {
        const replay = this.parseSnapshot(existing.rows[0]);
        if (replay.reviewedByUserId !== actorUserId) {
          throw new RockdevPromotionError(
            "snapshot_reviewer_mismatch",
            "This aggregate revision and visibility were reviewed by another curator",
          );
        }
        await client.query("COMMIT");
        return this.snapshotResponse(replay, existing.rows[0].payload_sha256, false);
      }

      const blockers = analyze(aggregate);
      if (blockers.length > 0) {
        throw new RockdevPromotionError(
          "snapshot_not_ready",
          "Rockdev aggregate has unresolved promotion blockers",
        );
      }
      const snapshotId = randomUUID();
      const snapshot = derivePromotionSnapshot({
        snapshotId,
        actorUserId,
        visibility: request.visibility,
        aggregate,
      });
      const payloadSha256 = digest(snapshot);
      await client.query(
        `
          INSERT INTO rockdev.promotion_snapshots (
            id, site_id, site_aggregate_revision, canonical_payload,
            payload_sha256, created_by, visibility
          ) VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
        `,
        [
          snapshotId,
          siteId,
          revision,
          canonicalJson(snapshot),
          payloadSha256,
          actorUserId,
          request.visibility,
        ],
      );
      for (const blobId of new Set(snapshot.evidence.photos.map((photo) => photo.blobId))) {
        await client.query(
          `
            INSERT INTO rockdev.promotion_snapshot_blobs (snapshot_id, blob_id)
            VALUES ($1, $2)
          `,
          [snapshotId, blobId],
        );
      }
      for (const bundle of snapshot.evidence.exports) {
        await client.query(
          `
            INSERT INTO rockdev.promotion_snapshot_exports (
              snapshot_id, drawing_export_bundle_id
            ) VALUES ($1, $2)
          `,
          [snapshotId, bundle.id],
        );
      }
      await client.query(
        `
          INSERT INTO rockdev.promotion_state_events (
            snapshot_id, from_state, to_state, actor_user_id
          ) VALUES ($1, NULL, 'READY_FOR_REVIEW', $2)
        `,
        [snapshotId, actorUserId],
      );
      await client.query(
        "UPDATE rockdev.development_sites SET promotion_state = 'READY_FOR_REVIEW' WHERE id = $1",
        [siteId],
      );
      await this.audit(client, actorUserId, "rockdev.promotion.snapshot.created", snapshotId, {
        siteId,
        aggregateRevision: revision,
        visibility: request.visibility,
        payloadSha256,
      });
      await this.enqueue(client, "rockdev.promotion.snapshot.created", snapshotId, {
        snapshotId,
        siteId,
        aggregateRevision: revision,
        visibility: request.visibility,
        payloadSha256,
      });
      await client.query("COMMIT");
      return this.snapshotResponse(snapshot, payloadSha256, true);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async submitSnapshot(
    actorUserIdInput: string,
    snapshotIdInput: string,
    requestInput: RockdevCatalogProposalRequest,
    credential: RockdbRequestCredential = {},
  ): Promise<RockdevCatalogProposalResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const snapshotId = UuidSchema.parse(snapshotIdInput);
    const request = RockdevCatalogProposalRequestSchema.parse(requestInput);
    await this.requireCurate(actorUserId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const snapshotResult = await client.query<SnapshotRow & { current_revision: string }>(
        `
          SELECT snapshot.id, snapshot.site_id, snapshot.site_aggregate_revision,
                 snapshot.canonical_payload, snapshot.payload_sha256,
                 snapshot.created_by, snapshot.visibility, snapshot.created_at,
                 site.aggregate_revision AS current_revision
          FROM rockdev.promotion_snapshots AS snapshot
          JOIN rockdev.development_sites AS site ON site.id = snapshot.site_id
          WHERE snapshot.id = $1
          FOR UPDATE OF snapshot, site
        `,
        [snapshotId],
      );
      const row = snapshotResult.rows[0];
      if (!row) {
        throw new RockdevPromotionError("snapshot_not_found", "Promotion snapshot was not found");
      }
      const snapshot = this.parseSnapshot(row);
      if (snapshot.reviewedByUserId !== actorUserId || row.created_by !== actorUserId) {
        throw new RockdevPromotionError(
          "snapshot_reviewer_mismatch",
          "Only the curator who reviewed this immutable snapshot may submit it",
        );
      }
      if (
        row.payload_sha256 !== request.expectedSnapshotSha256 ||
        snapshot.aggregateRevision !== request.expectedAggregateRevision ||
        snapshot.visibility !== request.visibility
      ) {
        throw new RockdevPromotionError(
          "snapshot_review_mismatch",
          "Submission must echo the exact reviewed snapshot digest, revision, and visibility",
        );
      }

      const existing = await this.readSubmission(client, snapshotId);
      if (existing) {
        await client.query("COMMIT");
        return this.submissionResponse(snapshot, row.payload_sha256, existing, true);
      }
      if (safeInteger(row.current_revision, "site aggregate revision") !== snapshot.aggregateRevision) {
        throw new RockdevPromotionError(
          "aggregate_revision_conflict",
          "Rockdev content changed after the immutable snapshot was reviewed",
        );
      }

      let stored;
      try {
        stored = await this.catalogProposals.submitSealedSnapshot(
          client,
          snapshotId,
          digest(snapshot.envelope),
          credential,
        );
      } catch (error) {
        if (error instanceof RockdevCatalogProposalConflictError) {
          throw new RockdevPromotionError(
            "idempotency_conflict",
            "Catalog proposal identity conflicts with another payload",
          );
        }
        if (error instanceof RockdevCatalogProposalUnavailableError) {
          throw new RockdevPromotionError(
            "rockdb_unavailable",
            "RockDB proposal submission is unavailable",
          );
        }
        throw error;
      }
      const catalogState = CatalogProposalStateSchema.parse(stored.state);
      if (catalogState !== "SUBMITTED") {
        throw new RockdevPromotionError(
          "idempotency_conflict",
          "Catalog proposal already advanced without a Rockdev submission receipt",
        );
      }
      await client.query(
        `
          INSERT INTO rockdev.catalog_submissions (
            snapshot_id, proposal_id, submitted_by
          ) VALUES ($1, $2, $3)
        `,
        [snapshotId, stored.id, actorUserId],
      );
      await client.query(
        `
          INSERT INTO rockdev.promotion_state_events (
            snapshot_id, from_state, to_state, catalog_proposal_id, actor_user_id
          ) VALUES ($1, 'READY_FOR_REVIEW', 'SUBMITTED', $2, $3)
        `,
        [snapshotId, stored.id, actorUserId],
      );
      await client.query(
        "UPDATE rockdev.development_sites SET promotion_state = 'SUBMITTED' WHERE id = $1",
        [snapshot.siteId],
      );
      await this.audit(client, actorUserId, "rockdev.promotion.catalog.submitted", snapshotId, {
        siteId: snapshot.siteId,
        catalogProposalId: stored.id,
        snapshotSha256: row.payload_sha256,
        aggregateRevision: snapshot.aggregateRevision,
        visibility: snapshot.visibility,
      });
      await this.enqueue(client, "rockdev.promotion.catalog.submitted", snapshotId, {
        snapshotId,
        siteId: snapshot.siteId,
        catalogProposalId: stored.id,
        snapshotSha256: row.payload_sha256,
        aggregateRevision: snapshot.aggregateRevision,
        visibility: snapshot.visibility,
      });
      await client.query("COMMIT");
      return RockdevCatalogProposalResponseSchema.parse({
        snapshotId,
        snapshotSha256: row.payload_sha256,
        aggregateRevision: snapshot.aggregateRevision,
        catalogProposalId: stored.id,
        idempotencyKey: snapshot.envelope.idempotencyKey,
        catalogState,
        promotionState: "SUBMITTED",
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async status(
    actorUserIdInput: string,
    snapshotIdInput: string,
  ): Promise<RockdevPromotionSnapshotStatusResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const snapshotId = UuidSchema.parse(snapshotIdInput);
    await this.requireCurate(actorUserId);
    const result = await this.pool.query<SnapshotRow & {
      latest_state: PromotionState;
      proposal_id: string | null;
      submitted_at: Date | null;
    }>(
      `
        SELECT snapshot.id, snapshot.site_id, snapshot.site_aggregate_revision,
               snapshot.canonical_payload, snapshot.payload_sha256,
               snapshot.created_by, snapshot.visibility, snapshot.created_at,
               latest.to_state AS latest_state,
               submission.proposal_id,
               submission.submitted_at
        FROM rockdev.promotion_snapshots AS snapshot
        JOIN LATERAL (
          SELECT event.to_state
          FROM rockdev.promotion_state_events AS event
          WHERE event.snapshot_id = snapshot.id
          ORDER BY event.id DESC
          LIMIT 1
        ) AS latest ON true
        LEFT JOIN rockdev.catalog_submissions AS submission
          ON submission.snapshot_id = snapshot.id
        WHERE snapshot.id = $1
      `,
      [snapshotId],
    );
    const row = result.rows[0];
    if (!row) {
      throw new RockdevPromotionError("snapshot_not_found", "Promotion snapshot was not found");
    }
    const snapshot = this.parseSnapshot(row);
    const proposalState = row.proposal_id ? "SUBMITTED" as const : undefined;
    const promotionState: PromotionState = row.latest_state;
    return RockdevPromotionSnapshotStatusResponseSchema.parse({
      snapshotId,
      siteId: snapshot.siteId,
      snapshotSha256: row.payload_sha256,
      aggregateRevision: snapshot.aggregateRevision,
      visibility: snapshot.visibility,
      reviewedByUserId: snapshot.reviewedByUserId,
      promotionState,
      createdAt: row.created_at.toISOString(),
      ...(row.proposal_id && proposalState && row.submitted_at
        ? {
            catalogProposal: {
              id: row.proposal_id,
              state: proposalState,
              submittedAt: row.submitted_at.toISOString(),
              publishedEntityIds: [],
            },
          }
        : {}),
    });
  }

  async latestStatus(
    actorUserIdInput: string,
    siteIdInput: string,
  ): Promise<RockdevPromotionSiteStatusResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const siteId = UuidSchema.parse(siteIdInput);
    await this.requireCurate(actorUserId);
    const result = await this.pool.query<{ id: string }>(
      `
        SELECT id
        FROM rockdev.promotion_snapshots
        WHERE site_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      `,
      [siteId],
    );
    const latest = result.rows[0];
    return RockdevPromotionSiteStatusResponseSchema.parse({
      ...(latest
        ? { latestSnapshot: await this.status(actorUserId, latest.id) }
        : {}),
    });
  }

  private async loadPlacePromotionGraph(
    client: PoolClient,
    selectedPlaceId: string,
    lockSelected: boolean,
  ): Promise<PromotionV2Graph> {
    const containerResult = await client.query<PromotionV2ContainerRow>(`
      SELECT place.id, place.kind::text, place.parent_id, place.depth, place.name,
             place.lifecycle::text, ST_AsGeoJSON(place.label_point)::jsonb AS label_point,
             ST_AsGeoJSON(place.footprint)::jsonb AS footprint,
             place.footprint_mode::text, place.aggregate_revision,
             place.geometry_revision, place.source_kind, place.updated_at,
             place.tombstoned_at
      FROM rockdev.development_place_containers place
      WHERE place.id = $1
      ${lockSelected ? "FOR UPDATE" : ""}
    `, [selectedPlaceId]);
    const selectedContainer = containerResult.rows[0];
    let selectedBoulder: PromotionV2BoulderRow | undefined;
    if (!selectedContainer) {
      selectedBoulder = (await client.query<PromotionV2BoulderRow>(`
        SELECT boulder.id, boulder.parent_place_id, parent.depth + 1 AS depth,
               boulder.name, parent.lifecycle::text AS lifecycle,
               CASE WHEN boulder.location IS NULL THEN NULL
                 ELSE ST_AsGeoJSON(boulder.location)::jsonb END AS location,
               boulder.position_source, boulder.aggregate_revision,
               boulder.geometry_revision, boulder.creation_origin,
               boulder.updated_at, boulder.archived_at, boulder.tombstoned_at
        FROM rockdev.boulders boulder
        JOIN rockdev.development_place_containers parent ON parent.id = boulder.parent_place_id
        WHERE boulder.id = $1 AND boulder.place_epoch = 2
        ${lockSelected ? "FOR UPDATE OF boulder" : ""}
      `, [selectedPlaceId])).rows[0];
    }
    if ((!selectedContainer || selectedContainer.tombstoned_at) &&
        (!selectedBoulder || selectedBoulder.tombstoned_at || selectedBoulder.archived_at)) {
      throw new RockdevPromotionError("place_not_found", "active v2 place was not found");
    }

    const ancestorStartId = selectedContainer?.parent_id ?? selectedBoulder!.parent_place_id;
    const ancestors = ancestorStartId ? await client.query<PromotionV2ContainerRow>(`
      WITH RECURSIVE chain AS (
        SELECT place.id
        FROM rockdev.development_place_containers place
        WHERE place.id = $1
        UNION ALL
        SELECT parent.id
        FROM rockdev.development_place_containers child
        JOIN chain ON chain.id = child.id
        JOIN rockdev.development_place_containers parent ON parent.id = child.parent_id
      )
      SELECT place.id, place.kind::text, place.parent_id, place.depth, place.name,
             place.lifecycle::text, ST_AsGeoJSON(place.label_point)::jsonb AS label_point,
             ST_AsGeoJSON(place.footprint)::jsonb AS footprint,
             place.footprint_mode::text, place.aggregate_revision,
             place.geometry_revision, place.source_kind, place.updated_at,
             place.tombstoned_at
      FROM rockdev.development_place_containers place
      JOIN chain ON chain.id = place.id
      ORDER BY place.depth, place.id
    `, [ancestorStartId]) : { rows: [] as PromotionV2ContainerRow[] };

    let subtreeContainers: PromotionV2ContainerRow[] = [];
    let subtreeBoulders: PromotionV2BoulderRow[] = [];
    if (selectedContainer) {
      subtreeContainers = (await client.query<PromotionV2ContainerRow>(`
        WITH RECURSIVE subtree AS (
          SELECT place.id
          FROM rockdev.development_place_containers place
          WHERE place.id = $1 AND place.tombstoned_at IS NULL
          UNION ALL
          SELECT child.id
          FROM rockdev.development_place_containers child
          JOIN subtree parent ON child.parent_id = parent.id
          WHERE child.tombstoned_at IS NULL
        )
        SELECT place.id, place.kind::text, place.parent_id, place.depth, place.name,
               place.lifecycle::text, ST_AsGeoJSON(place.label_point)::jsonb AS label_point,
               ST_AsGeoJSON(place.footprint)::jsonb AS footprint,
               place.footprint_mode::text, place.aggregate_revision,
               place.geometry_revision, place.source_kind, place.updated_at,
               place.tombstoned_at
        FROM rockdev.development_place_containers place
        JOIN subtree ON subtree.id = place.id
        ORDER BY place.depth, place.name, place.id
      `, [selectedPlaceId])).rows;
      subtreeBoulders = (await client.query<PromotionV2BoulderRow>(`
        WITH RECURSIVE subtree AS (
          SELECT place.id
          FROM rockdev.development_place_containers place
          WHERE place.id = $1 AND place.tombstoned_at IS NULL
          UNION ALL
          SELECT child.id
          FROM rockdev.development_place_containers child
          JOIN subtree parent ON child.parent_id = parent.id
          WHERE child.tombstoned_at IS NULL
        )
        SELECT boulder.id, boulder.parent_place_id, parent.depth + 1 AS depth,
               boulder.name, parent.lifecycle::text AS lifecycle,
               CASE WHEN boulder.location IS NULL THEN NULL
                 ELSE ST_AsGeoJSON(boulder.location)::jsonb END AS location,
               boulder.position_source, boulder.aggregate_revision,
               boulder.geometry_revision, boulder.creation_origin,
               boulder.updated_at, boulder.archived_at, boulder.tombstoned_at
        FROM rockdev.boulders boulder
        JOIN subtree ON subtree.id = boulder.parent_place_id
        JOIN rockdev.development_place_containers parent ON parent.id = boulder.parent_place_id
        WHERE boulder.place_epoch = 2
          AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
        ORDER BY parent.depth, boulder.name, boulder.id
      `, [selectedPlaceId])).rows;
    } else {
      subtreeBoulders = [selectedBoulder!];
    }
    const allContainers = [...ancestors.rows, ...subtreeContainers];
    if (allContainers.some((place) => place.tombstoned_at ||
        !["DEVELOPMENT_STARTED", "DEVELOPMENT_ADVANCED"].includes(place.lifecycle))) {
      throw new RockdevPromotionError(
        "snapshot_not_ready",
        "every active container in the ancestor chain and selected subtree must be development-ready",
      );
    }
    const ancestorEntries = ancestors.rows.map((row) => ({
      place: this.promotionContainer(row),
      updatedAt: row.updated_at,
    }));
    const subtreeEntries = [
      ...subtreeContainers.map((row) => ({
        place: this.promotionContainer(row),
        updatedAt: row.updated_at,
      })),
      ...subtreeBoulders.map((row) => ({
        place: this.promotionBoulder(row),
        updatedAt: row.updated_at,
      })),
    ];
    return {
      selectedKind: selectedContainer ? "CONTAINER" : "BOULDER",
      selectedAggregateRevision: Number(
        selectedContainer?.aggregate_revision ?? selectedBoulder!.aggregate_revision,
      ),
      ancestors: ancestorEntries,
      subtree: subtreeEntries,
    };
  }

  private promotionContainer(row: PromotionV2ContainerRow): RockdevPromotionPlace {
    return RockdevPromotionPlaceSchema.parse({
      placeId: row.id,
      kind: row.kind,
      name: row.name,
      parentPlaceId: row.parent_id,
      depth: Number(row.depth),
      lifecycle: row.lifecycle,
      source: row.source_kind,
      aggregateRevision: safeInteger(row.aggregate_revision, "place aggregate revision"),
      geometryRevision: safeInteger(row.geometry_revision, "place geometry revision"),
      labelPoint: GeoJsonPointSchema.parse(row.label_point),
      footprint: row.footprint,
      footprintMode: row.footprint_mode,
    });
  }

  private promotionBoulder(row: PromotionV2BoulderRow): RockdevPromotionPlace {
    return RockdevPromotionPlaceSchema.parse({
      placeId: row.id,
      kind: "BOULDER",
      name: row.name,
      parentPlaceId: row.parent_place_id,
      depth: Number(row.depth),
      lifecycle: row.lifecycle,
      source: row.creation_origin,
      aggregateRevision: safeInteger(row.aggregate_revision, "Boulder aggregate revision"),
      geometryRevision: safeInteger(row.geometry_revision, "Boulder geometry revision"),
      location: row.location === null ? null : GeoJsonPointSchema.parse(row.location),
      positionSource: row.position_source,
    });
  }

  private async loadAggregate(
    client: PoolClient,
    siteId: string,
    lockSite: boolean,
  ): Promise<PromotionAggregate> {
    const siteResult = await client.query<SiteRow>(
      `
        SELECT site.id, site.area_id, site.name,
               ST_AsGeoJSON(site.location)::jsonb AS location,
               site.current_state, site.aggregate_revision, site.source_kind,
               site.source_project_id, site.source_feature_id,
               site.current_source_version, site.updated_at, site.archived_at
        FROM rockdev.development_sites AS site
        WHERE site.id = $1
        ${lockSite ? "FOR UPDATE" : ""}
      `,
      [siteId],
    );
    const site = siteResult.rows[0];
    if (!site || site.archived_at) {
      throw new RockdevPromotionError("site_not_found", "Rockdev site was not found");
    }

    const areas = site.area_id
      ? await client.query<AreaRow>(
          `
            WITH RECURSIVE ancestors AS (
              SELECT area.id, area.parent_id, area.name, area.source_project_id,
                     area.source_feature_id, area.current_source_version,
                     area.updated_at, area.archived_at, 0 AS depth,
                     ARRAY[area.id]::uuid[] AS path, false AS cycle
              FROM rockdev.areas AS area
              WHERE area.id = $1

              UNION ALL

              SELECT parent.id, parent.parent_id, parent.name,
                     parent.source_project_id, parent.source_feature_id,
                     parent.current_source_version, parent.updated_at,
                     parent.archived_at, child.depth + 1,
                     child.path || parent.id,
                     parent.id = ANY(child.path)
              FROM ancestors AS child
              JOIN rockdev.areas AS parent ON parent.id = child.parent_id
              WHERE NOT child.cycle AND child.depth < 99
            )
            SELECT id, parent_id, name, source_project_id, source_feature_id,
                   current_source_version, updated_at, archived_at, depth, cycle
            FROM ancestors
            ORDER BY depth DESC
          `,
          [site.area_id],
        )
      : { rows: [] as AreaRow[] };
    const boulders = await client.query<BoulderRow>(
      `
        SELECT id, name, notes, source_kind, source_project_id,
               source_feature_id, current_source_version, updated_at
        FROM rockdev.boulders
        WHERE site_id = $1 AND archived_at IS NULL
        ORDER BY id
      `,
      [siteId],
    );
    const boulderIds = boulders.rows.map((boulder) => boulder.id);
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
            ORDER BY submission.id
          `,
          [boulderIds],
        );
    const photoIds = photos.rows.flatMap((photo) =>
      photo.protected_photo_id ? [photo.protected_photo_id] : [],
    );
    const drawings = photoIds.length === 0
      ? { rows: [] as DrawingRow[] }
      : await client.query<DrawingRow>(
          `
            SELECT id, photo_id, state
            FROM rockdev.drawing_documents
            WHERE photo_id = ANY($1::uuid[])
            ORDER BY id
          `,
          [photoIds],
        );
    const drawingIds = drawings.rows.map((drawing) => drawing.id);
    const lines = drawingIds.length === 0
      ? { rows: [] as LineRow[] }
      : await client.query<LineRow>(
          `
            SELECT id, drawing_document_id, semantic_layer_id,
                   drawpile_layer_id, label, problem_name, grade_system,
                   grade_value, description, target_catalog_entity_id,
                   base_catalog_version, state
            FROM rockdev.topo_lines
            WHERE drawing_document_id = ANY($1::uuid[])
            ORDER BY id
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
                   rockdev.export_bundle_is_promotion_usable(bundle.id) AS usable
            FROM rockdev.drawing_export_bundles AS bundle
            WHERE bundle.drawing_document_id = ANY($1::uuid[])
            ORDER BY bundle.drawing_document_id, bundle.verified_at DESC, bundle.id DESC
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
            ORDER BY bundle_id, line_id
          `,
          [exportIds],
        );
    return {
      site,
      areas: areas.rows,
      boulders: boulders.rows,
      photos: photos.rows,
      drawings: drawings.rows,
      lines: lines.rows,
      exports: exports.rows,
      mappings: mappings.rows,
    };
  }

  private parseSnapshot(row: SnapshotRow): RockdevPromotionSnapshotPayloadV1 {
    const snapshot = RockdevPromotionSnapshotPayloadV1Schema.parse(row.canonical_payload);
    if (
      snapshot.snapshotId !== row.id ||
      snapshot.siteId !== row.site_id ||
      snapshot.aggregateRevision !== safeInteger(row.site_aggregate_revision, "snapshot revision") ||
      snapshot.visibility !== row.visibility ||
      snapshot.reviewedByUserId !== row.created_by ||
      digest(snapshot) !== row.payload_sha256
    ) {
      throw new RockdevPromotionError(
        "snapshot_integrity_failed",
        "Immutable promotion snapshot metadata or digest does not match its payload",
      );
    }
    return snapshot;
  }

  private snapshotResponse(
    snapshot: RockdevPromotionSnapshotPayloadV1,
    snapshotSha256: string,
    created: boolean,
  ): RockdevPromotionSnapshotResponse {
    return RockdevPromotionSnapshotResponseSchema.parse({
      snapshotId: snapshot.snapshotId,
      snapshotSha256,
      aggregateRevision: snapshot.aggregateRevision,
      visibility: snapshot.visibility,
      promotionState: "READY_FOR_REVIEW",
      counts: {
        areas: snapshot.evidence.areaIds.length,
        boulders: snapshot.evidence.boulders.length,
        photos: snapshot.evidence.photos.length,
        topos: snapshot.evidence.exports.length,
        lines: snapshot.evidence.exports.reduce(
          (total, bundle) => total + bundle.lineIds.length,
          0,
        ),
        proposalChanges: snapshot.envelope.changes.length,
      },
      created,
    });
  }

  private async readSubmission(
    client: PoolClient,
    snapshotId: string,
  ): Promise<SubmissionRow | undefined> {
    const result = await client.query<SubmissionRow>(
      `
        SELECT submission.proposal_id, submission.submitted_at,
               'SUBMITTED'::text AS state
        FROM rockdev.catalog_submissions AS submission
        WHERE submission.snapshot_id = $1
      `,
      [snapshotId],
    );
    return result.rows[0];
  }

  private submissionResponse(
    snapshot: RockdevPromotionSnapshotPayloadV1,
    snapshotSha256: string,
    submission: SubmissionRow,
    replayed: boolean,
  ): RockdevCatalogProposalResponse {
    return RockdevCatalogProposalResponseSchema.parse({
      snapshotId: snapshot.snapshotId,
      snapshotSha256,
      aggregateRevision: snapshot.aggregateRevision,
      catalogProposalId: submission.proposal_id,
      idempotencyKey: snapshot.envelope.idempotencyKey,
      catalogState: CatalogProposalStateSchema.parse(submission.state),
      promotionState: "SUBMITTED",
      replayed,
    });
  }

  private async requireCurate(actorUserId: string): Promise<void> {
    const decision = await this.access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: "rockdev.curate",
    });
    if (!decision.allowed) {
      throw new RockdevPromotionError(
        "permission_denied",
        "Permission rockdev.curate is required",
        decision.reason,
      );
    }
  }

  private async audit(
    client: PoolClient,
    actorUserId: string,
    action: string,
    snapshotId: string,
    detail: object,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO rockdev.audit_events (
          actor_user_id, action, target_type, target_id, detail
        ) VALUES ($1, $2, 'rockdev.promotion_snapshot', $3, $4::jsonb)
      `,
      [actorUserId, action, snapshotId, JSON.stringify(detail)],
    );
  }

  private async enqueue(
    client: PoolClient,
    topic:
      | "rockdev.promotion.snapshot.created"
      | "rockdev.promotion.catalog.submitted"
      | "rockdev.place_promotion.snapshot.created"
      | "rockdev.place_promotion.catalog.submitted",
    snapshotId: string,
    payload: object,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
        VALUES ($1, $2, $3::jsonb)
      `,
      [topic, snapshotId, JSON.stringify(payload)],
    );
  }
}
