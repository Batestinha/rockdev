import {problemNumbers} from './problem-numbers.js';
import {catalogTopoPresentation} from './catalog-topo-presentation.js';
import {RockdevPreviewAuthorizationV2Schema} from '@topomare/rockdev-contracts';
import { createHash } from "node:crypto";
import {
  canonicalJson,
  RockdevArchiveRequestSchema,
  RockdevArchiveResponseSchema,
  RockdevEditorDoneRequestSchema,
  RockdevEditorDoneResponseSchema,
  RockdevEditorLaunchRequestSchema,
  RockdevEditorLaunchResponseSchema,
  RockdevEditorLeaseStatusSchema,
  RockdevEditorPresentationSchema,
  RockdevPlaceMediaResponseV4Schema,
  RockdevPlaceMediaResponseV5Schema,type RockdevPlaceMediaResponseV5,
  rockdevProblemDrawingStatus,rockdevProblemComplete,RockdevProblemCreateRequestV3Schema,
  RockdevTopoStartResponseV2Schema,
  RockdevPreviewAuthorizationResponseSchema,
  RockdevProblemCreateRequestV2Schema,
  RockdevProblemMutationResponseV2Schema,
  RockdevProblemUpdateRequestV2Schema,
  rockdevProblemPresentationName,
  UuidSchema,
  type RockdevArchiveRequest,
  type RockdevPlaceMediaQueryV4,
  type RockdevPlaceMediaResponseV4,
  type RockdevProblemCreateRequestV2,
  type RockdevProblemUpdateRequestV2,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import type { DatabasePool } from "../database.js";
import { RockdevPhotoPolicyError, RockdevPhotoService, type RockdevMediaGateway } from "./photo-service.js";
import { reconcilePlaceGroups } from "./place-grouping.js";
import {verifiedProblemPixelCounts} from './topo-completion.js';

type ArchiveTarget = "PROBLEM" | "TOPO";
type ArchiveOperation = "ARCHIVE" | "RESTORE";

interface RevisionRow {
  id: string;
  drawing_document_id: string;
  revision_number: string;
  rendered_object_key: string;
  rendered_png_sha256: string;
  rendered_png_byte_size: string;
  verification_result: unknown;
  created_at: Date;
  verified_at: Date;
}

interface DrawingPresentationRow {
  drawing_document_id: string;
  archived_at: Date | null;
  archive_reason: string | null;
  latest_verified_revision_id: string | null;
  revision_pending: boolean;
  catalog_state: "ACTIVE" | "REPLACING" | "PAUSED_CONFLICT" | "DISCONNECTED" | null;
  catalog_link_id: string | null;
}

interface LinePresentationRow {
  canonical_problem_id:string|null;
  climb_kind:'PROBLEM'|'ROUTE'|'PITCH'|null;
  topo_line_id: string;
  line_color: string;
  description: string | null;
  archived_at: Date | null;
  archive_reason: string | null;
  active_lease_name: string | null;
  launch_pending: boolean;
  catalog_problem_entity_id: string | null;
}

function requestDigest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

function safeInteger(value: string | number, label: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${label} exceeds the JavaScript integer bound`);
  return parsed;
}


function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

const DrawpileEditorConnectionSnapshotSchema = z.array(z.object({
  connectionId: z.string().min(1).max(255),
  launchId: UuidSchema,
  leaseId: UuidSchema,
  drawingDocumentId: UuidSchema,
  problemId: UuidSchema,
  sequence: z.number().int().nonnegative().safe(),
}).strict()).max(1_000).superRefine((connections, context) => {
  if (new Set(connections.map((connection) => connection.connectionId)).size !== connections.length ||
      new Set(connections.map((connection) => connection.leaseId)).size !== connections.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "editor activity snapshot contains duplicate bindings" });
  }
});

const StoredEditorPresetSchema = RockdevEditorLaunchResponseSchema.shape.preset.extend({
  canvasWidth: z.number().int().positive(),
  canvasHeight: z.number().int().positive(),
}).strict();

function nextEditorPreset(currentWidth: number, canvasWidth: number, canvasHeight: number) {
  const widthPixels = Math.round(currentWidth * 1.25);
  return StoredEditorPresetSchema.parse({
    // Keep the retained launch contract readable by already-open clients.
      // Native gesture v3 carries the contributor color; the editor opens in blue.
      color: "#ff334e", opacity: 1, widthPixels,
    dashPaintWidths: 3,
    dashGapWidths: (currentWidth * 3) / widthPixels,
    eraserWidthMultiplier: 2, canvasWidth, canvasHeight,
  });
}

export class RockdevTopoWorkflowService {
  readonly #editorOrigin?: string;

  constructor(
    private readonly pool: DatabasePool,
    private readonly photos: RockdevPhotoService,
    private readonly gateway?: RockdevMediaGateway,
    editorOrigin?: string,
    private readonly now: () => Date = () => new Date(),
  ) {
    if (editorOrigin !== undefined) {
      const parsed = new URL(editorOrigin);
      if (parsed.protocol !== "https:" || parsed.origin !== editorOrigin) {
        throw new Error("Drawpile editor origin must be a canonical HTTPS origin");
      }
      this.#editorOrigin = parsed.origin;
    }
  }

  async listPlaceMedia(actorUserId:string,placeId:string,query:RockdevPlaceMediaQueryV4,version?:4):Promise<RockdevPlaceMediaResponseV4>;
  async listPlaceMedia(actorUserId:string,placeId:string,query:RockdevPlaceMediaQueryV4,version:5):Promise<RockdevPlaceMediaResponseV5>;
  async listPlaceMedia(
    actorUserIdInput: string,
    placeIdInput: string,
    query: RockdevPlaceMediaQueryV4,
    version:4|5=4,
  ): Promise<RockdevPlaceMediaResponseV4|RockdevPlaceMediaResponseV5> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const placeId = UuidSchema.parse(placeIdInput);
    const legacy = await this.photos.listPlaceMedia(actorUserId, placeId, {
      boulderCharacteristicFilters: query.boulderCharacteristicFilters,
      problemCharacteristicFilters: query.problemCharacteristicFilters,
    }, { includeArchived: query.includeArchived });
    const drawings = legacy.boulders.flatMap((boulder) => boulder.photos)
      .flatMap((photo) => photo.drawing ? [photo.drawing] : []);
    const drawingIds = drawings.map((drawing) => drawing.id);
    const lineIds = drawings.flatMap((drawing) => drawing.lines.map((line) => line.id));
    const [drawingPresentation, linePresentation, revisions] = await Promise.all([
      drawingIds.length === 0 ? { rows: [] as DrawingPresentationRow[] } : this.pool.query<DrawingPresentationRow>(`
        SELECT document.id drawing_document_id,document.archived_at,document.archive_reason,
          document.latest_verified_revision_id,
          EXISTS(SELECT 1 FROM rockdev.outbox pending WHERE pending.aggregate_id=document.id
            AND pending.topic='drawing.revision.reconcile' AND pending.delivered_at IS NULL AND pending.settled_at IS NULL) revision_pending,
          link.state catalog_state,link.catalog_link_id
        FROM rockdev.drawing_documents document
        LEFT JOIN rockdev.managed_catalog_links link ON link.drawing_document_id=document.id
        WHERE document.id=ANY($1::uuid[])
      `, [drawingIds]),
      lineIds.length === 0 ? { rows: [] as LinePresentationRow[] } : this.pool.query<LinePresentationRow>(`
        SELECT line.id topo_line_id,line.canonical_problem_id,core.record->>'kind' climb_kind,line.description,line.line_color,coalesce(line.archived_at,line.climbing_archived_at) archived_at,line.archive_reason,
          lease.actor_display_name active_lease_name,
          EXISTS(SELECT 1 FROM rockdev.topo_editor_launches launch
            WHERE launch.topo_line_id=line.id AND launch.consumed_at IS NULL
              AND launch.cancelled_at IS NULL AND launch.expires_at>clock_timestamp()) launch_pending,
          mapping.catalog_problem_entity_id
        FROM rockdev.topo_lines line
        LEFT JOIN rockdev.climbing_cache core ON core.id=line.canonical_problem_id
        LEFT JOIN LATERAL (
          SELECT actor_display_name FROM rockdev.topo_editor_leases active
          WHERE active.topo_line_id=line.id AND active.released_at IS NULL
          ORDER BY active.acquired_at DESC LIMIT 1
        ) lease ON true
        LEFT JOIN rockdev.managed_catalog_problem_mappings mapping ON mapping.topo_line_id=line.id
        WHERE line.id=ANY($1::uuid[])
      `, [lineIds]),
      drawingIds.length === 0 ? { rows: [] as RevisionRow[] } : this.pool.query<RevisionRow>(`
        SELECT revision.id,revision.drawing_document_id,revision.revision_number,
          revision.rendered_object_key,revision.rendered_png_sha256,revision.rendered_png_byte_size,
          revision.verification_result,
          revision.created_at,revision.verified_at
        FROM rockdev.drawing_documents document
        JOIN rockdev.presented_drawing_revisions presented ON presented.drawing_document_id=document.id
        JOIN rockdev.drawing_revisions revision ON revision.id=presented.revision_id
        WHERE document.id=ANY($1::uuid[])
      `, [drawingIds]),
    ]);
    const drawingById = new Map(drawingPresentation.rows.map((row) => [row.drawing_document_id, row]));
    const lineById = new Map(linePresentation.rows.map((row) => [row.topo_line_id, row]));
    const revisionByDrawing = new Map(revisions.rows.map((row) => [row.drawing_document_id, row]));
    const boulderNumbers=lineIds.length?(await this.pool.query<{problem_id:string;number:number}>(
      'SELECT problem_id,number FROM rockdev.current_problem_numbers WHERE problem_id=ANY($1::uuid[])',[lineIds])).rows:[];
    const displayedNumbers=new Map(boulderNumbers.map(row=>[row.problem_id,row.number]));
    // Guide originals shown read-only until their cleaned photo replaces them (user, 2026-11-09).
    const photoIds=legacy.boulders.flatMap(boulder=>boulder.photos.map(photo=>photo.id));
    const provisionalPhotos=new Set(photoIds.length?(await this.pool.query<{photo_id:string}>(
      'SELECT DISTINCT photo_id FROM rockdev.source_topo_imports WHERE provisional AND photo_id=ANY($1::uuid[])',[photoIds])).rows.map(row=>row.photo_id):[]);
    const displayedLabels=new Map((lineIds.length?(await this.pool.query<{problem_id:string;label:string}>(
      'SELECT problem_id,label FROM rockdev.current_problem_labels WHERE problem_id=ANY($1::uuid[])',[lineIds])).rows:[]).map(row=>[row.problem_id,row.label]));
    const catalogState = (row: DrawingPresentationRow | undefined) => row?.catalog_state === "PAUSED_CONFLICT"
      ? "ATTENTION_REQUIRED" as const
      : row?.catalog_state === "DISCONNECTED" ? "DISCONNECTED" as const
        : row?.catalog_state === "ACTIVE" ? "LINKED" as const : "NOT_LINKED" as const;

    const body={
      schemaVersion: version,
      contract: `topomare.rockdev.place-media.v${version}`,
      placeId,
      scopeKind: legacy.scopeKind,
      acceptsNewBoulderMedia: legacy.acceptsNewBoulderMedia,
      boulders: legacy.boulders.map((boulder) => {
        const archivedTopoCount = boulder.photos.filter((photo) => photo.drawing?.lines.some((line) =>
          line.state === "ACTIVE" && lineById.get(line.id)?.archived_at)).length;
        return {
          id: boulder.id,
          parentPlaceId: boulder.parentPlaceId,
          name: boulder.name,
          ...(boulder.notes ? { notes: boulder.notes } : {}),
          source: boulder.source,
          createdAt: boulder.createdAt,
          characteristics: "characteristics" in boulder ? boulder.characteristics : [],
          archivedTopoCount,
          photos: boulder.photos.map((photo) => {
            const drawing = photo.drawing;
            const presentation = drawing ? drawingById.get(drawing.id) : undefined;
            const revision = drawing ? revisionByDrawing.get(drawing.id) : undefined;
            const numbers=displayedNumbers;
            const linePixels = revision ? verifiedProblemPixelCounts(revision.verification_result) : undefined;
            const anyHumanEditor = drawing?.lines.some((line) => lineById.get(line.id)?.active_lease_name) ?? false;
            const statusFor=(lineId:string)=>rockdevProblemDrawingStatus({pending:Boolean(presentation?.revision_pending||anyHumanEditor||lineById.get(lineId)?.launch_pending),
              ...(revision?{revision:{revisionId:revision.id,revisionNumber:safeInteger(revision.revision_number,'drawing revision'),
                renderedPngSha256:revision.rendered_png_sha256,verifiedAt:revision.verified_at.toISOString()}}:{}),
              ...(linePixels&&Object.hasOwn(linePixels,lineId)?{visiblePixels:linePixels[lineId]!}:{})});
            const provisional=provisionalPhotos.has(photo.id);
            const canDraw=legacy.capabilities.canDrawTopo&&!provisional;
            const commonCapabilities = {
              canAddProblem: canDraw && drawing?.state === "ACTIVE" && !anyHumanEditor,
              canEditProblem: legacy.capabilities.canDrawTopo,
              canOpenEditor: canDraw && drawing?.state === "ACTIVE" &&
                drawing.lines.some((line) => line.state === "ACTIVE" && !lineById.get(line.id)?.archived_at),
              canArchiveProblem: legacy.capabilities.canDrawTopo && !anyHumanEditor,
              canRestoreProblem: legacy.capabilities.canDrawTopo && !anyHumanEditor,
              canArchiveTopo: canDraw && !anyHumanEditor,
              canRestoreTopo: canDraw && !anyHumanEditor,
              canSubmitToCatalog: legacy.capabilities.isAdmin && catalogState(presentation) === "NOT_LINKED",
            };
            return {
              id: photo.id,
              source: photo.source,
              capturedAt: photo.capturedAt,
              uploadedByCurrentUser: photo.uploadedByCurrentUser,
              canDelete: photo.canDelete && drawing === undefined,
              canStartTopo: photo.canStartTopo,
              canAddProblem: canDraw && (drawing
                ? drawing.state === "ACTIVE" && !anyHumanEditor
                : photo.canStartTopo),
              ...(version===5&&provisional?{provisional:true}:{}),
              hasTopo: drawing?.lines.some((line) => line.state === "ACTIVE" &&
                !lineById.get(line.id)?.archived_at) ?? false,
              previewKind: revision ? "COMPOSITE" as const : "PHOTO" as const,
              ...(revision ? { currentPreviewRevisionId: revision.id } : {}),
              ...(drawing ? {
                drawing: {
                  id: drawing.id,
                  state: drawing.state,
                  archiveState: presentation?.archived_at ? "ARCHIVED" as const : "ACTIVE" as const,
                  ...(presentation?.archived_at ? {
                    archivedAt: presentation.archived_at.toISOString(),
                    archiveReason: presentation.archive_reason ?? "Archived",
                  } : {}),
                  previewUpdating: presentation?.revision_pending ?? false,
                  ...(revision ? { latestVerifiedRevision: {
                    revisionId: revision.id,
                    revisionNumber: safeInteger(revision.revision_number, "drawing revision"),
                    renderedPngSha256: revision.rendered_png_sha256,
                    verifiedAt: revision.verified_at.toISOString(),
                    createdAt: revision.created_at.toISOString(),
                  } } : {}),
                  archivedProblemCount: drawing.lines.filter((line) => lineById.get(line.id)?.archived_at).length,
                  ...(version===5?{
                    completedProblemCount:drawing.lines.filter(l=>l.state==='ACTIVE'&&!lineById.get(l.id)?.archived_at&&rockdevProblemComplete(l.description??'',statusFor(l.id))).length,
                    draftProblemCount:drawing.lines.filter(l=>l.state==='ACTIVE'&&!lineById.get(l.id)?.archived_at&&!rockdevProblemComplete(l.description??'',statusFor(l.id))).length,
                  }:{}),
                  catalogState: catalogState(presentation),
                  problems: drawing.lines.filter((line) => line.state === "ACTIVE" && (version===5||Boolean(line.description?.trim())) && (query.includeArchived || !lineById.get(line.id)?.archived_at))
                    .map((line) => {
                      const state = lineById.get(line.id);
                      return {
                        id: line.id,
                        ...(version===5&&state?.canonical_problem_id&&state.climb_kind?{climb:{id:state.canonical_problem_id,kind:state.climb_kind}}:{}),
                        stableCode: line.stableCode,
                        problemName: line.problemName,
                        lineColor: state?.line_color ?? "#ff00e3",
                        ...(version===5?{number:numbers.get(line.id),...(displayedLabels.has(line.id)?{label:displayedLabels.get(line.id)!}:{})}:{}),
                        presentationName: rockdevProblemPresentationName(line.problemName, line.stableCode,version===5?numbers.get(line.id):undefined),
                        ...(line.gradeSystem ? { gradeSystem: line.gradeSystem } : {}),
                        ...(line.gradeValue ? { gradeValue: line.gradeValue } : {}),
                        description: version===5 ? state?.description ?? "" : line.description ?? "",
                        ...(version===5?{drawingStatus:statusFor(line.id),complete:rockdevProblemComplete(line.description??'',statusFor(line.id))}:
                          linePixels && Object.hasOwn(linePixels, line.id)
                          ? { lineDrawn: linePixels[line.id]! > 0 } : {}),
                        characteristics: line.characteristics,
                        metadataRevision: line.metadataRevision,
                        archiveState: state?.archived_at ? "ARCHIVED" as const : "ACTIVE" as const,
                        ...(state?.archived_at ? {
                          archivedAt: state.archived_at.toISOString(),
                          archiveReason: state.archive_reason ?? "Archived",
                        } : {}),
                        layerReady: line.drawpileLayerId !== undefined,
                        editorLease: state?.active_lease_name
                          ? { state: "HELD" as const, editorDisplayName: state.active_lease_name }
                          : state?.launch_pending ? { state: "PREPARING" as const } : { state: "AVAILABLE" as const },
                        catalogState: state?.catalog_problem_entity_id ? catalogState(presentation) : "NOT_LINKED" as const,
                        capabilities: commonCapabilities,
                      };
                    }),
                  capabilities: commonCapabilities,
                },
              } : {}),
            };
          }),
        };
      }),
      capabilities: {
        canAddBoulder: legacy.capabilities.canAddBoulder,
        canAddPhoto: legacy.capabilities.canAddPhoto,
        canDrawTopo: legacy.capabilities.canDrawTopo,
        canCurateCatalog: legacy.capabilities.isAdmin,
      },
    };
    return version===5?RockdevPlaceMediaResponseV5Schema.parse(body):RockdevPlaceMediaResponseV4Schema.parse(body);
  }

  async startTopo(actorUserIdInput: string, photoIdInput: string) {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const photoId = UuidSchema.parse(photoIdInput);
    const photo = (await this.pool.query<{ canonical_pixel_sha256: string }>(`
      SELECT canonical_pixel_sha256 FROM rockdev.protected_photos WHERE id=$1
    `, [photoId])).rows[0];
    if (!photo) throw new RockdevPhotoPolicyError("photo_not_found", "Protected photo was not found");
    return RockdevTopoStartResponseV2Schema.parse(await this.photos.startTopo(actorUserId, photoId, {
      expectedBackgroundPixelSha256: photo.canonical_pixel_sha256,
    }));
  }

  async createProblem(actorUserId: string, drawingDocumentId: string, input: RockdevProblemCreateRequestV2,draft=false) {
    const request = (draft?RockdevProblemCreateRequestV3Schema:RockdevProblemCreateRequestV2Schema).parse(input);
    const result = await this.photos.createLine(actorUserId, drawingDocumentId, request,{draft});
    const metadata = (await this.pool.query<{ problem_name: string | null; metadata_revision: string }>(
      "SELECT problem_name,metadata_revision FROM rockdev.topo_lines WHERE id=$1",
      [result.lineId],
    )).rows[0];
    if (!metadata) throw new Error("created topo problem could not be read");
    return RockdevProblemMutationResponseV2Schema.parse({
      problemId: result.lineId,
      stableCode: result.stableCode,
      presentationName: rockdevProblemPresentationName(metadata.problem_name, result.stableCode,await this.numberForProblem(result.lineId)),
      metadataRevision: safeInteger(metadata.metadata_revision, "metadata revision"),
      replayed: result.replayed,
    });
  }

  async createProblemOnPhoto(actorUserId: string, photoId: string, input: RockdevProblemCreateRequestV2,draft=false) {
    const request = (draft?RockdevProblemCreateRequestV3Schema:RockdevProblemCreateRequestV2Schema).parse(input);
    const drawing = await this.startTopo(actorUserId, photoId);
    return this.createProblem(actorUserId, drawing.drawingDocumentId, request,draft);
  }

  async attachSourceProblem(actor:string,problemId:string,photoId:string,mutationId:string,expectedRevision:number){
    if(this.photos.climbing){
      const problem=await this.photos.climbing.record(actor,problemId);
      if(problem.revision!==expectedRevision)throw new RockdevPhotoPolicyError('idempotency_conflict','The climb changed; reload before attaching it');
      const drawing=await this.startTopo(actor,photoId);
      return this.photos.createLine(actor,drawing.drawingDocumentId,{mutationId,problemName:problem.name||null,
        description:problem.description,...(problem.grade?.system==='Font'?{gradeSystem:'Font' as const,gradeValue:problem.grade.value}:{}),
        observedAt:new Date().toISOString(),characteristics:[]},{draft:true,sourceProblemId:problemId,expectedSourceRevision:problem.revision});
    }
    const problem=(await this.pool.query('SELECT * FROM rockdev.undrawn_problems WHERE id=$1',[problemId])).rows[0];
    if(!problem)throw new RockdevPhotoPolicyError('line_not_found','Problem was not found');
    const drawing=await this.startTopo(actor,photoId);
    return this.photos.createLine(actor,drawing.drawingDocumentId,{mutationId,problemName:problem.name||null,
      description:problem.description,...(problem.grade?{gradeSystem:'Font',gradeValue:problem.grade}:{}),observedAt:new Date().toISOString(),characteristics:[]},
      {draft:true,sourceProblemId:problemId,expectedSourceRevision:expectedRevision});
  }

  async updateProblem(actorUserId: string, problemId: string, input: RockdevProblemUpdateRequestV2) {
    const request = RockdevProblemUpdateRequestV2Schema.parse(input);
    const result = await this.photos.updateLine(actorUserId, problemId, request);
    const line = (await this.pool.query<{ stable_code: string; problem_name: string | null }>(
      "SELECT stable_code,problem_name FROM rockdev.topo_lines WHERE id=$1",
      [problemId],
    )).rows[0];
    if (!line) throw new RockdevPhotoPolicyError("line_not_found", "Problem was not found");
    return RockdevProblemMutationResponseV2Schema.parse({
      problemId,
      stableCode: line.stable_code,
      presentationName: rockdevProblemPresentationName(line.problem_name, line.stable_code,await this.numberForProblem(problemId)),
      metadataRevision: result.metadataRevision,
      replayed: result.replayed,
    });
  }

  async launchEditor(actor: { userId: string; displayName: string }, problemIdInput: string, input: unknown) {
    const actorUserId = UuidSchema.parse(actor.userId);
    const problemId = UuidSchema.parse(problemIdInput);
    const request = RockdevEditorLaunchRequestSchema.parse(input);
    if(this.photos.climbing)await this.photos.climbing.line(actorUserId,problemId);
    if (!this.#editorOrigin) throw new RockdevPhotoPolicyError("drawing_unavailable", "Scoped drawing editor is not configured");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`UPDATE rockdev.topo_editor_leases lease SET released_at=clock_timestamp(),release_reason='EXPIRED'
        FROM rockdev.topo_editor_launches launch WHERE lease.launch_id=launch.id AND lease.released_at IS NULL
          AND lease.websocket_connection_id IS NULL AND launch.expires_at<=clock_timestamp()`);
      await client.query(`UPDATE rockdev.topo_editor_leases SET released_at=clock_timestamp(),
        disconnected_at=coalesce(disconnected_at,clock_timestamp()),release_reason='WATCHDOG'
        WHERE released_at IS NULL AND websocket_connection_id IS NOT NULL
          AND watchdog_expires_at<=clock_timestamp()`);
      const existing = (await client.query<{ id: string; expires_at: Date; drawing_document_id: string; stable_code: string;
        drawpile_session_ulid: string; drawpile_layer_id: string; preset: unknown }>(`
        SELECT launch.id,launch.expires_at,line.drawing_document_id,line.stable_code,
          document.drawpile_session_ulid,line.drawpile_layer_id,launch.preset
        FROM rockdev.topo_editor_launches launch
        JOIN rockdev.topo_lines line ON line.id=launch.topo_line_id
        JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
        WHERE launch.actor_user_id=$1 AND launch.mutation_id=$2
      `, [actorUserId, request.mutationId])).rows[0];
      if (existing) {
        await client.query("COMMIT");
        return this.launchResponse(existing, problemId);
      }
      const target = (await client.query<{ drawing_document_id: string; stable_code: string; drawpile_session_ulid: string | null;
        drawpile_layer_id: string | null; width: number; canvas_width: number; canvas_height: number;
        archived_at: Date | null; document_state: string }>(`
        SELECT line.drawing_document_id,line.stable_code,line.drawpile_layer_id,line.archived_at,
          document.drawpile_session_ulid,document.state document_state,
          round(1.25 * greatest(8,least(20,round(least(blob.width,blob.height)*0.005))))::integer width,
          blob.width::integer canvas_width,blob.height::integer canvas_height
        FROM rockdev.topo_lines line
        JOIN rockdev.drawing_documents document ON document.id=line.drawing_document_id
        JOIN rockdev.media_blobs blob ON blob.id=document.background_blob_id
        WHERE line.id=$1 AND line.state='ACTIVE' FOR UPDATE OF line,document
      `, [problemId])).rows[0];
      if (!target) throw new RockdevPhotoPolicyError("line_not_found", "Problem was not found");
      const importing = await client.query(`SELECT 1 FROM rockdev.source_topo_import_lines line
        LEFT JOIN rockdev.topo_line_contributions contribution ON contribution.id=line.contribution_id
        WHERE line.line_id=$1 AND (line.contribution_id IS NULL OR contribution.state IN ('RECEIVED','LAYER_PENDING'))`, [problemId]);
      if (importing.rowCount) throw new RockdevPhotoPolicyError("drawing_unavailable", "This line is still being imported from its source");
      // A guide's original topo, printed lines and all, stands in read-only until its cleaned photo replaces it.
      if ((await client.query(`SELECT 1 FROM rockdev.drawing_documents document JOIN rockdev.source_topo_imports import
          ON import.photo_id=document.photo_id AND import.provisional WHERE document.id=$1 LIMIT 1`,[target.drawing_document_id])).rowCount)
        throw new RockdevPhotoPolicyError("drawing_unavailable", "This is the guide's original topo. Drawing opens once its cleaned photo arrives");
      if (target.archived_at || target.document_state !== "ACTIVE" || !target.drawpile_session_ulid || !target.drawpile_layer_id) {
        throw new RockdevPhotoPolicyError("drawing_unavailable", "Problem layer is not ready for editing");
      }
      // The live session of an archived photo may already be closed (migration 399).
      if ((await client.query(`SELECT 1 FROM rockdev.drawpile_session_retirements
          WHERE drawing_document_id=$1 AND state IN ('CLAIMED','RETIRED')`, [target.drawing_document_id])).rowCount)
        throw new RockdevPhotoPolicyError("drawing_unavailable",
          "This photo was archived and its live drawing session was closed; its drawings are kept but can no longer be edited");
      const preset = nextEditorPreset(target.width, target.canvas_width, target.canvas_height);
      const launch = (await client.query<{ id: string; expires_at: Date }>(`
        INSERT INTO rockdev.topo_editor_launches(actor_user_id,actor_display_name,drawing_document_id,
          topo_line_id,mutation_id,allowed_operation,preset,issued_at,expires_at)
        VALUES($1,$2,$3,$4,$5,'ROUTE_GESTURE_V1',$6::jsonb,
          statement_timestamp(),statement_timestamp()+interval '2 minutes')
        RETURNING id,expires_at
      `, [actorUserId, actor.displayName, target.drawing_document_id, problemId, request.mutationId,
        JSON.stringify(preset)])).rows[0]!;
      await client.query(`INSERT INTO rockdev.topo_editor_leases(launch_id,drawing_document_id,topo_line_id,
        actor_user_id,actor_display_name) VALUES($1,$2,$3,$4,$5)`,
      [launch.id, target.drawing_document_id, problemId, actorUserId, actor.displayName]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'drawpile.scoped_editor.launch_issued','topo.problem',$2,$3::jsonb)`,
      [actorUserId, problemId, JSON.stringify({ launchId: launch.id, drawingDocumentId: target.drawing_document_id,
        stableCode: target.stable_code, expiresAt: launch.expires_at.toISOString() })]);
      await client.query("COMMIT");
      return this.launchResponse({ id: launch.id, expires_at: launch.expires_at,
        drawing_document_id: target.drawing_document_id, stable_code: target.stable_code,
        drawpile_session_ulid: target.drawpile_session_ulid, drawpile_layer_id: target.drawpile_layer_id,
        preset }, problemId);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      if (isUniqueViolation(error)) {
        const holder = (await this.pool.query<{ actor_display_name: string; expires_at: Date }>(`
          SELECT lease.actor_display_name,coalesce(lease.watchdog_expires_at,launch.expires_at) expires_at
          FROM rockdev.topo_editor_leases lease JOIN rockdev.topo_editor_launches launch ON launch.id=lease.launch_id
          WHERE lease.topo_line_id=$1 AND lease.released_at IS NULL ORDER BY lease.acquired_at DESC LIMIT 1
        `, [problemId])).rows[0];
        throw new RockdevPhotoPolicyError("editor_conflict",
          holder ? `${holder.actor_display_name} is editing this problem. Retry after ${holder.expires_at.toISOString()}.`
            : "This problem is already being edited");
      }
      throw error;
    } finally { client.release(); }
  }

  private async numberForProblem(problemId:string):Promise<number|undefined>{
    return (await this.pool.query<{number:number}>('SELECT number FROM rockdev.current_problem_numbers WHERE problem_id=$1',[problemId])).rows[0]?.number;
  }

  async editorPresentation(actorUserIdInput: string, launchIdInput: string,version:1|2=1) {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const launchId = UuidSchema.parse(launchIdInput);
    const rows = await this.pool.query<{ target_problem_id: string; problem_id: string;
      drawpile_layer_id: string; stable_code: string; problem_name: string | null; line_color:string; stroke_width:number; verification_result:unknown }>(`
      SELECT launch.topo_line_id target_problem_id,line.id problem_id,
        line.drawpile_layer_id,line.stable_code,line.problem_name,line.line_color,(launch.preset->>'widthPixels')::int stroke_width,revision.verification_result
      FROM rockdev.topo_editor_launches launch
      JOIN rockdev.topo_lines line ON line.drawing_document_id=launch.drawing_document_id
      JOIN rockdev.drawing_documents document ON document.id=launch.drawing_document_id
      LEFT JOIN rockdev.drawing_revisions revision ON revision.id=document.latest_verified_revision_id
      WHERE launch.id=$1 AND launch.actor_user_id=$2 AND launch.cancelled_at IS NULL
        AND (launch.expires_at>clock_timestamp() OR EXISTS(SELECT 1 FROM rockdev.topo_editor_leases lease
          WHERE lease.launch_id=launch.id AND lease.actor_user_id=$2 AND lease.released_at IS NULL
            AND lease.watchdog_expires_at>clock_timestamp())) AND line.state='ACTIVE'
        AND line.archived_at IS NULL
        AND line.drawpile_layer_id IS NOT NULL
      ORDER BY line.stable_code
    `, [launchId, actorUserId]);
    if (rows.rows.length === 0 || !rows.rows.some((row) => row.problem_id === row.target_problem_id)) {
      throw new RockdevPhotoPolicyError("editor_launch_expired", "Editor launch is no longer active");
    }
    if(this.photos.climbing)await this.photos.climbing.line(actorUserId,rows.rows[0]!.target_problem_id);
    const numbers=problemNumbers(rows.rows.map(row=>({id:row.problem_id,stableCode:row.stable_code})),rows.rows[0]?.verification_result);
    const numbering=(await this.pool.query(`SELECT n.boulder_id,n.revision,n.number_offset FROM rockdev.working_photo_numbering n
      JOIN rockdev.topo_editor_launches launch ON launch.drawing_document_id=n.drawing_document_id WHERE launch.id=$1`,[launchId])).rows[0];
    // Normalize the retained local order before applying today's boulder offset.
    const ordered=[...numbers].sort((a,b)=>a[1]-b[1]);
    if(numbering)ordered.forEach(([id],index)=>numbers.set(id,numbering.number_offset+index+1));
    return RockdevEditorPresentationSchema.parse({
      ...(version===2&&numbering?{schemaVersion:2,contract:'topomare.rockdev.editor-presentation.v2',
        numbering:{boulderId:numbering.boulder_id,revision:Number(numbering.revision),offset:numbering.number_offset}}:
        {schemaVersion:1,contract:'topomare.rockdev.editor-presentation.v1'}),
      launchId, targetProblemId: rows.rows[0]!.target_problem_id,
      strokeWidthPixels:rows.rows[0]!.stroke_width,
      layers: rows.rows.map((row) => ({
        problemId: row.problem_id, layerId: Number(row.drawpile_layer_id),
        stableCode: row.stable_code, lineColor:row.line_color,
        number:numbers.get(row.problem_id),named:Boolean(row.problem_name?.trim()),
        presentationName: rockdevProblemPresentationName(row.problem_name, row.stable_code,numbers.get(row.problem_id)),
      })),
    });
  }

  async editorStatus(problemIdInput: string,actorUserId?:string) {
    const problemId = UuidSchema.parse(problemIdInput);
    if(this.photos.climbing){if(!actorUserId)throw new RockdevPhotoPolicyError('permission_denied','Authorization is required');
      await this.photos.climbing.line(actorUserId,problemId);}
    const row = (await this.pool.query<{ actor_display_name: string | null; connected_at: Date | null;
      disconnected_at: Date | null; retry_at: Date | null; reconciling: boolean }>(`
      SELECT lease.actor_display_name,lease.connected_at,lease.disconnected_at,
        coalesce(lease.watchdog_expires_at,launch.expires_at) retry_at,
        EXISTS(SELECT 1 FROM rockdev.outbox pending WHERE pending.aggregate_id=line.drawing_document_id
          AND pending.topic='drawing.revision.reconcile' AND pending.delivered_at IS NULL AND pending.settled_at IS NULL) reconciling
      FROM rockdev.topo_lines line
      LEFT JOIN rockdev.topo_editor_leases lease ON lease.topo_line_id=line.id AND lease.released_at IS NULL
      LEFT JOIN rockdev.topo_editor_launches launch ON launch.id=lease.launch_id
      WHERE line.id=$1 ORDER BY lease.acquired_at DESC LIMIT 1
    `, [problemId])).rows[0];
    if (!row) throw new RockdevPhotoPolicyError("line_not_found", "Problem was not found");
    return RockdevEditorLeaseStatusSchema.parse({
      problemId,
      state: row.actor_display_name ? row.connected_at ? "ACTIVE" : "PENDING" : row.reconciling ? "RECONCILING" : "AVAILABLE",
      ...(row.actor_display_name ? { editorDisplayName: row.actor_display_name } : {}),
      ...(row.retry_at ? { retryAt: row.retry_at.toISOString() } : {}),
    });
  }

  async done(actorUserIdInput: string, problemIdInput: string, input: unknown) {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const problemId = UuidSchema.parse(problemIdInput);
    const request = RockdevEditorDoneRequestSchema.parse(input);
    if(this.photos.climbing)await this.photos.climbing.line(actorUserId,problemId,true);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const lease = (await client.query<{ drawing_document_id: string; connected_at: Date | null;
        released_at: Date | null; release_reason: string | null }>(`
        SELECT lease.drawing_document_id,lease.connected_at,lease.released_at,lease.release_reason
        FROM rockdev.topo_editor_leases lease
        JOIN rockdev.topo_editor_launches launch ON launch.id=lease.launch_id
        WHERE launch.id=$1 AND lease.topo_line_id=$2
          AND lease.actor_user_id=$3
        FOR UPDATE OF lease,launch
      `, [request.launchId, problemId, actorUserId])).rows[0];
      if (!lease) throw new RockdevPhotoPolicyError("editor_launch_expired", "Editor launch is no longer active");
      if (lease.released_at) {
        if (!['DONE','DISCONNECT'].includes(lease.release_reason??''))
          throw new RockdevPhotoPolicyError("editor_launch_expired", "Editor launch is no longer active");
        // The native disconnect snapshot can release the exact lease before
        // the modal's acknowledgement reaches us. Its revision is already
        // queued; acknowledging that release must not enqueue it again.
        await client.query("COMMIT");
        return RockdevEditorDoneResponseSchema.parse({problemId,released:true,revisionRequested:false});
      }
      if (lease.connected_at) {
        // Done is a close request. Only an authoritative socket snapshot (or
        // the watchdog) may release a connected human editor.
        await client.query(`UPDATE rockdev.topo_editor_leases SET done_requested_at=clock_timestamp(),
          watchdog_expires_at=least(coalesce(watchdog_expires_at,clock_timestamp()+interval '90 seconds'),
            clock_timestamp()+interval '90 seconds') WHERE launch_id=$1`, [request.launchId]);
        await client.query("COMMIT");
        return RockdevEditorDoneResponseSchema.parse({ problemId, released: false, revisionRequested: false });
      }
      await client.query(`UPDATE rockdev.topo_editor_leases SET released_at=clock_timestamp(),release_reason='DONE'
        WHERE launch_id=$1 AND released_at IS NULL`, [request.launchId]);
      // A Drawpile login can complete before the next native socket snapshot.
      // Consumed launches cannot also be cancelled; the released lease blocks
      // further use while preserving the immutable authentication receipt.
      await client.query(`UPDATE rockdev.topo_editor_launches SET cancelled_at=clock_timestamp()
        WHERE id=$1 AND consumed_at IS NULL`, [request.launchId]);
      const remaining = await client.query("SELECT 1 FROM rockdev.topo_editor_leases WHERE drawing_document_id=$1 AND released_at IS NULL LIMIT 1",
        [lease.drawing_document_id]);
      const revisionRequested = remaining.rows.length === 0;
      if (revisionRequested) {
        await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload) VALUES(
          'drawing.revision.reconcile',$1::uuid,jsonb_build_object('drawingDocumentId',$1::uuid,'requestedBy',$2::uuid,
            'reason','LAST_HUMAN_EDITOR_LEFT','idempotencyKey','drawing-revision:'||$1::text||':editor-done:'||gen_random_uuid()::text))`,
        [lease.drawing_document_id, actorUserId]);
      }
      await client.query("COMMIT");
      return RockdevEditorDoneResponseSchema.parse({ problemId, released: true, revisionRequested });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  /** Reconciles one complete native-server socket snapshot. Empty is authoritative. */
  async reconcileEditorActivity(input: unknown): Promise<{ connected: number; released: number; revisionsRequested: number }> {
    const connections = DrawpileEditorConnectionSnapshotSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      for (const connection of connections) {
        const bound = await client.query(`UPDATE rockdev.topo_editor_leases lease SET
          websocket_connection_id=$1,connected_at=coalesce(connected_at,clock_timestamp()),
          disconnected_at=NULL,last_activity_at=clock_timestamp(),activity_sequence=greatest(lease.activity_sequence,$6),
          watchdog_expires_at=clock_timestamp()+interval '90 seconds'
          FROM rockdev.topo_editor_launches launch
          WHERE lease.id=$2 AND lease.launch_id=$3 AND lease.drawing_document_id=$4
            AND lease.topo_line_id=$5 AND launch.id=lease.launch_id
            AND launch.consumed_at IS NOT NULL AND launch.cancelled_at IS NULL
            AND lease.released_at IS NULL
            AND (lease.websocket_connection_id IS NULL OR lease.websocket_connection_id=$1)
          RETURNING lease.id`, [connection.connectionId,connection.leaseId,connection.launchId,
          connection.drawingDocumentId,connection.problemId,connection.sequence]);
        if (bound.rows.length !== 1) throw new RockdevPhotoPolicyError("editor_conflict",
          "Native editor activity did not match its admitted lease");
      }
      const activeIds = connections.map((connection) => connection.connectionId);
      const released = await client.query<{ drawing_document_id: string; actor_user_id: string; topo_line_id: string; release_reason: string }>(`
        UPDATE rockdev.topo_editor_leases lease SET
          disconnected_at=coalesce(disconnected_at,clock_timestamp()),released_at=clock_timestamp(),
          release_reason=CASE WHEN watchdog_expires_at<=clock_timestamp() THEN 'WATCHDOG' ELSE 'DISCONNECT' END
        WHERE lease.released_at IS NULL AND lease.websocket_connection_id IS NOT NULL
          AND (lease.watchdog_expires_at<=clock_timestamp()
            OR NOT (lease.websocket_connection_id=ANY($1::text[])))
        RETURNING drawing_document_id,actor_user_id,topo_line_id,release_reason
      `, [activeIds]);
      await client.query(`UPDATE rockdev.topo_editor_leases lease SET released_at=clock_timestamp(),release_reason='EXPIRED'
        FROM rockdev.topo_editor_launches launch
        WHERE lease.launch_id=launch.id AND lease.released_at IS NULL
          AND lease.websocket_connection_id IS NULL AND launch.expires_at<=clock_timestamp()`);
      let revisionsRequested = 0;
      for (const release of released.rows) {
        const queued = await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
          SELECT 'drawing.revision.reconcile',$1::uuid,jsonb_build_object('drawingDocumentId',$1::uuid,
            'requestedBy',$2::uuid,'reason',CASE WHEN $3='WATCHDOG' THEN 'WATCHDOG_RELEASE' ELSE 'LAST_HUMAN_EDITOR_LEFT' END,
            'idempotencyKey','drawing-revision:'||$1::text||':disconnect:'||gen_random_uuid()::text)
          WHERE NOT EXISTS(SELECT 1 FROM rockdev.topo_editor_leases active
            WHERE active.drawing_document_id=$1::uuid AND active.released_at IS NULL)
            AND NOT EXISTS(SELECT 1 FROM rockdev.outbox pending WHERE pending.topic='drawing.revision.reconcile'
              AND pending.aggregate_id=$1::uuid AND pending.delivered_at IS NULL AND pending.settled_at IS NULL)
          RETURNING id`, [release.drawing_document_id,release.actor_user_id,release.release_reason]);
        revisionsRequested += queued.rows.length;
        await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
          VALUES($1,'drawpile.scoped_editor.disconnected','topo.problem',$2,$3::jsonb)`,
        [release.actor_user_id,release.topo_line_id,JSON.stringify({ reason: release.release_reason })]);
      }
      await client.query("COMMIT");
      return { connected: connections.length,released: released.rows.length,revisionsRequested };
    } catch (error) { await client.query("ROLLBACK").catch(() => undefined); throw error; }
    finally { client.release(); }
  }

  async archiveProblem(actorUserId: string, problemId: string, input: RockdevArchiveRequest) {
    return this.mutateArchive(actorUserId, "PROBLEM", problemId, "ARCHIVE", input);
  }
  async restoreProblem(actorUserId: string, problemId: string, input: RockdevArchiveRequest) {
    return this.mutateArchive(actorUserId, "PROBLEM", problemId, "RESTORE", input);
  }
  async archiveTopo(actorUserId: string, drawingId: string, input: RockdevArchiveRequest) {
    return this.mutateArchive(actorUserId, "TOPO", drawingId, "ARCHIVE", input);
  }
  async restoreTopo(actorUserId: string, drawingId: string, input: RockdevArchiveRequest) {
    return this.mutateArchive(actorUserId, "TOPO", drawingId, "RESTORE", input);
  }

  async authorizePreview(actorUserIdInput: string, photoIdInput: string) {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const photoId = UuidSchema.parse(photoIdInput);
    // A composite preview is protected by the same photo and place read policy
    // as the original. Archived places remain readable, but deleted media does not.
    const photoAuthorization = await this.photos.authorizePhotoRead(actorUserId, photoId);
    const revision = (await this.pool.query<RevisionRow>(`
      SELECT revision.id,revision.drawing_document_id,revision.revision_number,
        revision.rendered_object_key,revision.rendered_png_sha256,revision.rendered_png_byte_size,
        revision.created_at,revision.verified_at
      FROM rockdev.drawing_documents document
      JOIN rockdev.presented_drawing_revisions presented ON presented.drawing_document_id=document.id
      JOIN rockdev.drawing_revisions revision ON revision.id=presented.revision_id
      WHERE document.photo_id=$1 AND document.state<>'ARCHIVED' AND revision.verified
    `, [photoId])).rows[0];
    if (!revision) {
      return RockdevPreviewAuthorizationResponseSchema.parse({
        photoId,
        previewKind: "PHOTO",
        sha256: photoAuthorization.sha256,
        url: photoAuthorization.url,
        expiresAt: photoAuthorization.expiresAt,
      });
    }
    if (!this.gateway) throw new RockdevPhotoPolicyError("media_gateway_unavailable", "Protected preview service is unavailable");
    const authorization = this.gateway.authorizeComposite
      ? await this.gateway.authorizeComposite({ photoId, revisionId: revision.id,
        objectKey: revision.rendered_object_key, sha256: revision.rendered_png_sha256 })
      : await this.gateway.authorizeRead({ photoId, objectKey: revision.rendered_object_key,
        sha256: revision.rendered_png_sha256 });
    return RockdevPreviewAuthorizationResponseSchema.parse({
      photoId,
      previewKind: "COMPOSITE",
      revisionId: revision.id,
      sha256: revision.rendered_png_sha256,
      ...authorization,
    });
  }

  async authorizePreviewWithPresentation(actor:string,photoId:string){
    const authorization=await this.authorizePreview(actor,photoId);
    if(authorization.previewKind!=='COMPOSITE')return authorization;
    const revision=(await this.pool.query(`SELECT revision.drawing_document_id id,$2::uuid photo_id,revision.id revision_id,
      revision.rendered_png_sha256 sha256,revision.verification_result FROM rockdev.drawing_revisions revision
      JOIN rockdev.drawing_documents document ON document.id=revision.drawing_document_id
      WHERE revision.id=$1 AND document.photo_id=$2 AND revision.verified`,[authorization.revisionId,photoId])).rows[0];
    const lines=revision?(await this.pool.query('SELECT id,problem_name,stable_code,grade_value,grade_system FROM rockdev.topo_lines WHERE drawing_document_id=$1 ORDER BY id LIMIT 1001',[revision.id])).rows:[];
    const presentation=revision?catalogTopoPresentation(revision as Parameters<typeof catalogTopoPresentation>[0],lines as Parameters<typeof catalogTopoPresentation>[1]):undefined;
    return RockdevPreviewAuthorizationV2Schema.parse({...authorization,...(presentation?{presentation}:{})});
  }

  private launchResponse(row: { id: string; expires_at: Date; drawing_document_id: string; stable_code: string;
    drawpile_session_ulid: string; drawpile_layer_id: string; preset: unknown }, problemId: string) {
    const { canvasWidth: _canvasWidth, canvasHeight: _canvasHeight, ...preset } =
      StoredEditorPresetSchema.parse(row.preset);
    const url = new URL("/drawpile/", this.#editorOrigin);
    url.searchParams.set("session", row.drawpile_session_ulid.toLocaleLowerCase());
    url.searchParams.set("launch", row.id);
    url.searchParams.set("problem", problemId);
    url.searchParams.set("code", row.stable_code);
    url.searchParams.set("layer", String(row.drawpile_layer_id));
    return RockdevEditorLaunchResponseSchema.parse({
      launchId: row.id,
      problemId,
      drawingDocumentId: row.drawing_document_id,
      expiresAt: row.expires_at.toISOString(),
      editorUrl: url.href,
      preset,
    });
  }

  private async mutateArchive(
    actorUserIdInput: string,
    targetKind: ArchiveTarget,
    targetIdInput: string,
    operation: ArchiveOperation,
    input: RockdevArchiveRequest,
  ) {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const targetId = UuidSchema.parse(targetIdInput);
    const request = RockdevArchiveRequestSchema.parse(input);
    const digest = requestDigest({ targetKind, targetId, operation, ...request });
    const ownerTarget=this.photos.climbing?(targetKind==='PROBLEM'?await this.photos.climbing.line(actorUserId,targetId,true):
      await this.photos.climbing.drawing(actorUserId,targetId,true)):undefined;
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      const replay = (await client.query<{ request_sha256: string; response_snapshot: unknown }>(`
        SELECT request_sha256,response_snapshot FROM rockdev.topo_lifecycle_mutations
        WHERE actor_user_id=$1 AND mutation_id=$2
      `, [actorUserId, request.mutationId])).rows[0];
      if (replay) {
        if (replay.request_sha256 !== digest) throw new RockdevPhotoPolicyError("idempotency_conflict", "Lifecycle mutation ID was reused");
        await client.query("COMMIT");
        return RockdevArchiveResponseSchema.parse({ ...(replay.response_snapshot as object), replayed: true });
      }
      const drawingId = targetKind === "TOPO" ? targetId : (await client.query<{ drawing_document_id: string }>(
        "SELECT drawing_document_id FROM rockdev.topo_lines WHERE id=$1 FOR UPDATE", [targetId])).rows[0]?.drawing_document_id;
      if (!drawingId) throw new RockdevPhotoPolicyError(targetKind === "TOPO" ? "drawing_not_found" : "line_not_found", "Archive target was not found");
      if (targetKind === "TOPO") {
        // Problem creation locks this row before insertion. Keep that lock while
        // enumerating children so a new focused problem cannot escape the check.
        const drawing = await client.query("SELECT 1 FROM rockdev.drawing_documents WHERE id=$1 FOR UPDATE", [drawingId]);
        if (!drawing.rowCount) throw new RockdevPhotoPolicyError("drawing_not_found", "Topo was not found");
      }
      const affectedProblems = targetKind === "PROBLEM" ? [targetId] :
        (await client.query<{id:string}>("SELECT id FROM rockdev.topo_lines WHERE drawing_document_id=$1 ORDER BY id",
          [drawingId])).rows.map(row=>row.id);
      for(const problemId of affectedProblems) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [`rockdev:collaboration-structure:${problemId}`]);
      }
      if(affectedProblems.length) {
        const focused=await client.query(`SELECT 1 FROM rockdev.collaboration_field_leases
          WHERE record_kind='PROBLEM' AND record_id=ANY($1::uuid[])
            AND expires_at>clock_timestamp() LIMIT 1`,[affectedProblems]);
        if(focused.rowCount)throw new RockdevPhotoPolicyError("field_locked",
          "Wait for focused problem fields before changing this topo");
      }
      const connected = await client.query(`SELECT 1 FROM rockdev.topo_editor_leases lease
        JOIN rockdev.topo_editor_launches launch ON launch.id=lease.launch_id
        WHERE lease.drawing_document_id=$1 AND lease.released_at IS NULL
          AND (lease.connected_at IS NOT NULL OR launch.consumed_at IS NOT NULL) LIMIT 1`, [drawingId]);
      if (connected.rows.length > 0) throw new RockdevPhotoPolicyError("archive_conflict", "Archive and restore wait until every human editor leaves this topo");
      const pendingScope = targetKind === "TOPO"
        ? "lease.drawing_document_id=$1"
        : "lease.topo_line_id=$1";
      await client.query(`WITH cancelled AS (
          UPDATE rockdev.topo_editor_leases lease SET released_at=clock_timestamp(),
            disconnected_at=coalesce(disconnected_at,clock_timestamp()),release_reason='CANCELLED'
          FROM rockdev.topo_editor_launches launch
          WHERE lease.launch_id=launch.id AND ${pendingScope} AND lease.released_at IS NULL
            AND lease.websocket_connection_id IS NULL AND launch.consumed_at IS NULL
          RETURNING lease.launch_id
        ) UPDATE rockdev.topo_editor_launches launch SET cancelled_at=clock_timestamp()
          FROM cancelled WHERE launch.id=cancelled.launch_id`, [targetId]);
      let revision: number;
      let changed=false;
      const ownerRecord=ownerTarget&&targetKind==='PROBLEM'?await this.photos.climbing!.problemLifecycle(actorUserId,ownerTarget.id,request,operation):undefined;
      if (targetKind === "PROBLEM") {
        const row = (await client.query<{ lifecycle_revision: string; archived_at: Date | null }>(
          "SELECT lifecycle_revision,archived_at FROM rockdev.topo_lines WHERE id=$1 FOR UPDATE", [targetId])).rows[0];
        if (!row) throw new RockdevPhotoPolicyError("line_not_found", "Problem was not found");
        if(!ownerRecord&&request.expectedLifecycleRevision!==undefined&&Number(row.lifecycle_revision)!==request.expectedLifecycleRevision)
          throw new RockdevPhotoPolicyError("metadata_revision_conflict","Problem archive state changed since it was saved");
        if (operation === "ARCHIVE" && !row.archived_at) {
          await client.query(`UPDATE rockdev.topo_lines SET archived_at=clock_timestamp(),archived_by=$2,
            archive_reason=$3,lifecycle_revision=lifecycle_revision+1,archived_by_topo=false WHERE id=$1`,
          [targetId, actorUserId, request.reason]);
          changed=true;
        } else if (operation === "RESTORE" && row.archived_at) {
          const drawing=(await client.query<{state:string}>("SELECT state::text FROM rockdev.drawing_documents WHERE id=$1 FOR UPDATE",[drawingId])).rows[0];
          if(drawing?.state==="ARCHIVED") {
            await client.query(`UPDATE rockdev.drawing_documents SET state=pre_archive_state,pre_archive_state=NULL,
              archived_at=NULL,archived_by=NULL,archive_reason=NULL,restored_at=clock_timestamp(),
              lifecycle_revision=lifecycle_revision+1 WHERE id=$1`, [drawingId]);
          }
          await client.query(`UPDATE rockdev.topo_lines SET archived_at=NULL,archived_by=NULL,archive_reason=NULL,
            archived_by_topo=false,lifecycle_revision=lifecycle_revision+1 WHERE id=$1`, [targetId]);
          changed=true;
        }
        revision = ownerRecord?.revision??safeInteger(row.lifecycle_revision, "problem lifecycle revision") + (changed?1:0);
      } else {
        const row = (await client.query<{ lifecycle_revision: string; state: string; archived_at: Date | null }>(
          "SELECT lifecycle_revision,state::text,archived_at FROM rockdev.drawing_documents WHERE id=$1 FOR UPDATE", [targetId])).rows[0];
        if (!row) throw new RockdevPhotoPolicyError("drawing_not_found", "Topo was not found");
        if(request.expectedLifecycleRevision!==undefined&&Number(row.lifecycle_revision)!==request.expectedLifecycleRevision)
          throw new RockdevPhotoPolicyError("metadata_revision_conflict","Topo archive state changed since it was saved");
        if (operation === "ARCHIVE" && row.state !== "ARCHIVED") {
          await client.query(`UPDATE rockdev.topo_lines SET archived_at=clock_timestamp(),archived_by=$2,
            archive_reason=$3,archived_by_topo=true,lifecycle_revision=lifecycle_revision+1
            WHERE drawing_document_id=$1 AND state='ACTIVE' AND archived_at IS NULL`, [targetId, actorUserId, request.reason]);
          await client.query(`UPDATE rockdev.drawing_documents SET pre_archive_state=state,state='ARCHIVED',
            archived_at=clock_timestamp(),archived_by=$2,archive_reason=$3,lifecycle_revision=lifecycle_revision+1 WHERE id=$1`,
          [targetId, actorUserId, request.reason]);
          changed=true;
        } else if (operation === "RESTORE" && row.state === "ARCHIVED") {
          await client.query(`UPDATE rockdev.topo_lines SET archived_at=NULL,archived_by=NULL,archive_reason=NULL,
            archived_by_topo=false,lifecycle_revision=lifecycle_revision+1
            WHERE drawing_document_id=$1 AND archived_by_topo`, [targetId]);
          await client.query(`UPDATE rockdev.drawing_documents SET state=pre_archive_state,pre_archive_state=NULL,
            archived_at=NULL,archived_by=NULL,archive_reason=NULL,restored_at=clock_timestamp(),
            lifecycle_revision=lifecycle_revision+1 WHERE id=$1`, [targetId]);
          changed=true;
        }
        revision = safeInteger(row.lifecycle_revision, "topo lifecycle revision") + (changed?1:0);
      }
      const archiveState = operation === "ARCHIVE" ? "ARCHIVED" : "ACTIVE";
      const response = RockdevArchiveResponseSchema.parse({ targetId, targetKind, archiveState,
        lifecycleRevision: revision, replayed: false });
      await client.query(`INSERT INTO rockdev.topo_lifecycle_mutations(actor_user_id,mutation_id,target_kind,
        target_id,operation,request_sha256,response_snapshot) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)`,
      [actorUserId, request.mutationId, targetKind, targetId, operation, digest, JSON.stringify(response)]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,$2,$3,$4,$5::jsonb)`, [actorUserId,
        `rockdev.topo.${targetKind.toLocaleLowerCase()}.${operation.toLocaleLowerCase()}`,
        targetKind === "TOPO" ? "drawing.document" : "topo.problem", targetId,
        JSON.stringify({ reason: request.reason, lifecycleRevision: revision })]);
      if(changed&&!this.photos.climbing)await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        SELECT 'catalog.managed_revision',link.id,jsonb_build_object('managedLinkId',link.id,
          'drawingDocumentId',link.drawing_document_id,'operation',$2::text,'targetKind',$3::text,'targetId',$4::uuid,
          'idempotencyKey','managed-lifecycle:'||$5::text)
        FROM rockdev.managed_catalog_links link WHERE link.drawing_document_id=$1 AND link.state='ACTIVE'`,
      [drawingId, operation === "ARCHIVE" ? "RETIRE" : "REACTIVATE", targetKind, targetId, request.mutationId]);
      if(changed)await client.query(`INSERT INTO rockdev.outbox(topic,aggregate_id,payload)
        SELECT 'drawing.revision.reconcile',$1::uuid,jsonb_build_object('drawingDocumentId',$1::uuid,
          'requestedBy',$2::uuid,'reason','LIFECYCLE_CHANGED',
          'idempotencyKey','drawing-revision:'||$1::text||':lifecycle:'||$3::text)
        WHERE NOT EXISTS(SELECT 1 FROM rockdev.outbox pending
          WHERE pending.topic='drawing.revision.reconcile' AND pending.aggregate_id=$1
            AND pending.delivered_at IS NULL AND pending.settled_at IS NULL)`, [drawingId,actorUserId,request.mutationId]);
      if(changed&&!this.photos.climbing)await reconcilePlaceGroups(client,actorUserId,request.mutationId);
      await client.query("COMMIT");
      if(ownerRecord)await this.photos.climbing!.refresh(ownerRecord);
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }
}
