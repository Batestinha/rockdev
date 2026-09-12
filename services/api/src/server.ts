import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  RockdevLegacyArchiveQuerySchema, RockdevLegacyArchiveEvidenceQuerySchema,
  RockdevDrawpileIdentityQuerySchema,
  RockdevBootstrapV3Schema,
  RockdevCatalogEvidenceRequestV1Schema,
  RockdevDrawingExportRequestSchema,
  RockdevDetectorMapCandidateKindSchema,
  RockdevDetectorCandidateReviewV3RequestSchema,
  RockdevDetectorCandidateStatusSchema,
  RockdevDetectorAutoCreationRequestSchema,
  RockdevDetectorEvidenceCompletionRequestSchema,
  RockdevDetectorEvidenceIntentRequestSchema,
  RockdevDetectorModelPublicationSchema,
  RockdevDetectorSourceApprovalV2RequestSchema,
  RockdevFieldAssignmentRevokeRequestSchema,
  RockdevPlaceFieldAssignmentCreateRequestSchema,
  RockdevPlaceAssignmentQuerySchema,
  RockdevLineCreateRequestSchema,
  RockdevOfflineSyncBatchV3Schema,
  RockdevBoulderCreateV2RequestSchema,
  RockdevContainerGeometryPreviewRequestSchema,
  RockdevGeometryPreviewConfirmationRequestSchema,
  RockdevPlaceDeleteRequestSchema,
  RockdevPlaceGeometryUpdateRequestSchema,
  RockdevPlaceMerginCommandListQuerySchema,
  RockdevPlaceRenameRequestSchema,
  RockdevRegionCreateV2RequestSchema,
  RockdevPlaceTransitionV2RequestSchema,
  RockdevBoulderPositionRequestSchema,
  RockdevPlaceTreeQuerySchema,
  RockdevPlaceViewportQuerySchema,
  RockdevParentCandidateQuerySchema,
  RockdevPointPlaceProposalRequestSchema,
  RockdevFieldProjectionRetryRequestSchema,
  RockdevPlacePromotionV2RequestSchema,
  RockdevPlacePromotionSubmitRequestSchema,
  RockdevDgtCredentialValidationRequestSchema,
  RockdevDgtCollectionPolicyCreateRequestSchema,
  RockdevDgtMainlandBoundaryCreateRequestSchema,
  RockdevDgtPreviewCreateRequestSchema,
  RockdevDgtPreviewConfirmationRequestSchema,
  RockdevDgtJobMutationRequestSchema,
  RockdevDgtAgentSnapshotSubmissionSchema,
  RockdevDgtCredentialValidationResponseSchema,
  RockdevDgtPreviewSchema,
  RockdevDgtAgentJobEventSchema,
  RockdevDgtClaimHeartbeatRequestSchema,
  RockdevDgtCredentialBindingEvidenceSchema,
  RockdevDgtItemValidationEvidenceSchema,
  RockdevDgtPublicationIntentSchema,
  RockdevDgtRetentionEventSchema,
  RockdevDgtWorkerQuerySchema,
  RockdevDgtAcquisitionReceiptV2Schema,
  RockdevDetectorGenerationProfileCreateRequestSchema,
  RockdevDetectorGenerationActivationRequestSchema,
  RockdevDetectorShadowRunRequestSchema,
  RockdevDetectorRunCreateRequestSchema,
  RockdevDetectorGenerationJobEventSchema,
  RockdevDetectorRunV4Schema,
  RockdevTuningPolicyRequestSchema,
  RockdevTuningHistoryQuerySchema,
  RockdevDetectorSourceV2RegistrationRequestSchema,
  RockdevDetectorTrainingSnapshotV2CreateRequestSchema,
  RockdevManualBoulderFeatureEvidenceSchema,
  RockdevLnegPrepareRequestSchema,
  RockdevLnegHistoryQuerySchema,
  RockdevLnegContextFeatureBatchImportSchema,
  RockdevLnegContextSourceRegistrationRequestSchema,
  RockdevLnegCurrentPublicationSchema,
  RockdevPhotoDeleteRequestSchema,
  RockdevPhotoUploadCompletionRequestSchema,
  RockdevPhotoUploadIntentRequestSchema,
  RockdevPortableMapPackCreateV2RequestSchema,
  RockdevTopoStartRequestSchema,
  UuidSchema,
  type RockdevPermissionKey,
  type RockdevMapCatalog,
  type PlatformRockdevSourceApprovalBindingV1,
} from "@topomare/rockdev-contracts";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import { AccessService } from "./access-service.js";
import type { DatabasePool } from "./database.js";
import {
  RockdevOperationalDetectorError,
  RockdevOperationalDetectorService,
} from "./rockdev/operational-detector-service.js";
import {
  DrawpileExternalAuthError,
  type DrawpileExternalAuthService,
} from "./drawpile-auth-service.js";
import {
  PlatformRockdevAuthorizationError,
  type PlatformCredential,
  type RockdevActor,
} from "./platform-rockdev-authorization-provider.js";
import {
  RockdevDrawingExportError,
  RockdevDrawingExportService,
} from "./rockdev/drawing-export-service.js";
import {
  RockdevCatalogEvidenceError,
  RockdevCatalogEvidenceService,
} from "./rockdev/catalog-evidence-service.js";
import { registerDrawpileExportSourceRoutes } from "./rockdev/drawpile-export-source-routes.js";
import type { DrawpileExportSourceProducer } from "./rockdev/drawpile-export-source-producer.js";
import type {
  RockdbRequestCredential,
  RockdevCatalogProposalSubmitter,
} from "./rockdev/catalog-proposal-boundary.js";
import {
  MerginBrowserSessionError,
  type MerginBrowserSessionService,
} from "./rockdev/mergin-browser-session-service.js";
import {
  RockdevOfflineFieldError,
  RockdevOfflineFieldService,
} from "./rockdev/offline-field-service.js";
import { RockdevMapPackError, RockdevMapPackService } from "./rockdev/map-pack-service.js";
import {
  RockdevPhotoPolicyError,
  RockdevPhotoService,
  type RockdevMediaGateway,
} from "./rockdev/photo-service.js";
import {
  RockdevPromotionError,
  RockdevPromotionService,
} from "./rockdev/promotion-service.js";
import { RockdevPlaceError, RockdevPlaceService } from "./rockdev/place-service.js";
import { RockdevPlaceCommandError, RockdevPlaceCommandService } from "./rockdev/place-command-service.js";
import {
  RockdevFieldProjectionError,
  RockdevFieldProjectionService,
} from "./rockdev/field-projection-service.js";
import {
  RockdevDgtAcquisitionError,
  RockdevDgtAcquisitionService,
} from "./rockdev/dgt-acquisition-service.js";
import {
  RockdevDetectorGenerationError,
  RockdevDetectorGenerationService,
} from "./rockdev/detector-generation-service.js";
import { RockdevDetectorTuningService, RockdevDetectorTuningError } from "./rockdev/detector-tuning-service.js";
import { RockdevDetectorReleaseService } from "./rockdev/detector-release-service.js";
import { RockdevDetectorAdministrationService } from "./rockdev/detector-administration-service.js";
import { RockdevDetectorAreaQuerySchema, RockdevDetectorSourcesV3QuerySchema, RockdevDetectorRunsV3QuerySchema, RockdevDetectorModelsV3QuerySchema, RockdevDetectorSnapshotsV3QuerySchema } from "@topomare/rockdev-contracts";
import { registerDetectorTuningRoutes } from "./rockdev/detector-tuning-routes.js";
import {
  RockdevLnegShadowError,
  RockdevLnegShadowService,
} from "./rockdev/lneg-shadow-service.js";
import { RockdevLegacyArchiveError, RockdevLegacyArchiveService } from "./rockdev/legacy-archive-service.js";

const IdParamsSchema = (key: string) => z.object({ [key]: UuidSchema }).strict();
const BoulderParamsSchema = IdParamsSchema("boulderId");
const PhotoParamsSchema = IdParamsSchema("photoId");
const UploadParamsSchema = IdParamsSchema("uploadId");
const DrawingParamsSchema = IdParamsSchema("drawingDocumentId");
const SnapshotParamsSchema = IdParamsSchema("snapshotId");
const ProposalParamsSchema = IdParamsSchema("proposalId");
const ExportJobParamsSchema = IdParamsSchema("exportJobId");
const DrawpileIdentityParamsSchema = IdParamsSchema("userId");
const OfflineBatchParamsSchema = IdParamsSchema("batchId");
const OfflineObjectParamsSchema = z.object({ batchId: UuidSchema, objectId: UuidSchema }).strict();
const FieldAssignmentParamsSchema = IdParamsSchema("assignmentId");
const PlaceParamsSchema = IdParamsSchema("placeId");
const PlaceCommandParamsSchema = z.object({ placeId: UuidSchema, commandId: UuidSchema }).strict();
const ParentPlaceParamsSchema = IdParamsSchema("parentPlaceId");
const PreviewParamsSchema = IdParamsSchema("previewId");
const DgtValidationParamsSchema = IdParamsSchema("validationId");
const DgtJobParamsSchema = IdParamsSchema("jobId");
const DetectorGenerationProfileParamsSchema = IdParamsSchema("profileId");
const OfflineWorkspaceQuerySchema = z.object({
  projectId: z.string().trim().min(1).max(255).optional(),
}).strict();
const DetectorCandidateQuerySchema = z.object({
  west: z.coerce.number().min(-180).max(180),
  south: z.coerce.number().min(-90).max(90),
  east: z.coerce.number().min(-180).max(180),
  north: z.coerce.number().min(-90).max(90),
  kind: RockdevDetectorMapCandidateKindSchema.optional(),
  minimumScore: z.coerce.number().min(0).max(1).optional(),
  status: RockdevDetectorCandidateStatusSchema.optional(),
  limit: z.coerce.number().int().min(1).max(1_000).default(500),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
}).strict().superRefine((query, context) => {
  if (query.west >= query.east || query.south >= query.north) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "detector viewport is inverted" });
  }
  if (query.east - query.west > 5 || query.north - query.south > 5) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "detector viewport exceeds its bound" });
  }
});

function credentialFromRequest(request: FastifyRequest): PlatformCredential | undefined {
  const machineDelegation = request.headers["x-topomare-machine-delegation"];
  const authorization = request.headers.authorization;
  const cookie = request.headers.cookie;
  if (machineDelegation !== undefined) {
    if (typeof machineDelegation !== "string" || authorization || cookie) return undefined;
    return { kind: "MACHINE_DELEGATION", authorization: machineDelegation };
  }
  if (authorization) return { kind: "BEARER", authorization };
  const host = request.headers.host;
  if (!cookie || !host) return undefined;
  const origin = request.headers.origin;
  const csrf = request.headers["x-topomare-csrf"];
  return {
    kind: "BROWSER_SESSION",
    cookie,
    host,
    ...(typeof origin === "string" ? { origin } : {}),
    ...(typeof csrf === "string" ? { csrf } : {}),
  };
}

function rockdbCredential(credential: PlatformCredential): RockdbRequestCredential {
  if (credential.kind === "MACHINE_DELEGATION") {
    throw new Error("machine delegation cannot cross the RockDB boundary");
  }
  return credential.kind === "BEARER"
    ? { authorization: credential.authorization }
    : {
        cookie: credential.cookie,
        host: credential.host,
        ...(credential.origin ? { origin: credential.origin } : {}),
        ...(credential.csrf ? { csrf: credential.csrf } : {}),
      };
}

function tokenMatches(header: string | undefined, token: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const actual = Buffer.from(header.slice(7));
  const expected = Buffer.from(token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createServer(input: {
  pool: DatabasePool;
  access: AccessService;
  catalogProposals: RockdevCatalogProposalSubmitter;
  catalogEvidenceToken: string;
  catalogEvidenceTtlMs?: number;
  rockdevMediaGateway?: RockdevMediaGateway;
  drawpileExternalAuth?: DrawpileExternalAuthService;
  merginBrowserSession?: MerginBrowserSessionService;
  drawpileExportSource?: {
    producer: DrawpileExportSourceProducer;
    serviceToken: string;
    maximumPngBytes: number;
  };
  mapCatalog?: RockdevMapCatalog;
  detectorImport?: { token: string; subjectUserId: string };
  detectorTuning?: { token: string; imageDigest: string };
  featureFlags?: {
    spatialEpoch: boolean;
    dgtAcquisition: boolean;
    detectorGeneration: boolean;
    detectorTuning?: boolean;
    lnegExperiment: boolean;
    merginPlaceCommands?: boolean;
  };
}) {
  const server = Fastify({ logger: true, trustProxy: false, bodyLimit: 2_097_152 });
  server.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string", bodyLimit: 512 },
    (_request, body, done) => done(null, body),
  );
  server.addContentTypeParser(
    "application/octet-stream",
    { parseAs: "buffer", bodyLimit: 33_554_432 },
    (_request, body, done) => done(null, body),
  );
  const placeCommands = new RockdevPlaceCommandService(input.pool, input.access, {
    enabled: input.featureFlags?.merginPlaceCommands === true,
  });
  const places = new RockdevPlaceService(input.pool, input.access, placeCommands);
  const fieldProjections = new RockdevFieldProjectionService(input.pool, input.access);
  const dgtAcquisition = new RockdevDgtAcquisitionService(input.pool);
  const detectorGeneration = new RockdevDetectorGenerationService(input.pool);
  if (input.detectorTuning && [input.catalogEvidenceToken, input.detectorImport?.token,
      input.drawpileExportSource?.serviceToken].includes(input.detectorTuning.token)) {
    throw new Error("detector tuning must have an independent credential");
  }
  const detectorTuning = input.detectorTuning ? new RockdevDetectorTuningService(input.pool, input.detectorTuning) : undefined;
  if (detectorTuning && input.detectorTuning) registerDetectorTuningRoutes({ server, service: detectorTuning,
    token: input.detectorTuning.token, enabled: input.featureFlags?.detectorTuning === true &&
      input.featureFlags.spatialEpoch && input.featureFlags.detectorGeneration });
  const lnegShadow = new RockdevLnegShadowService(input.pool);
  const photos = new RockdevPhotoService(input.pool, input.access, input.rockdevMediaGateway);
  const legacyArchive = new RockdevLegacyArchiveService(input.pool, input.rockdevMediaGateway);
  const promotions = new RockdevPromotionService(input.pool, input.access, input.catalogProposals);
  const drawingExports = new RockdevDrawingExportService(input.pool);
  const evidence = new RockdevCatalogEvidenceService(
    input.pool,
    input.catalogEvidenceTtlMs ?? 60_000,
  );
  const offline = new RockdevOfflineFieldService(
    input.pool,
    input.access,
    input.mapCatalog,
  );
  const detectorRelease = new RockdevDetectorReleaseService(input.pool);
  const detectorAdministration = new RockdevDetectorAdministrationService(input.pool);
  const operationalDetector = input.detectorImport
    ? new RockdevOperationalDetectorService(
        input.pool,
        input.detectorImport.subjectUserId,
        input.rockdevMediaGateway,
        undefined,
        input.featureFlags?.lnegExperiment === true,
        input.featureFlags?.detectorGeneration === true,
      )
    : undefined;
  const mapPacks = new RockdevMapPackService(input.pool, input.mapCatalog);

  server.addHook("onSend", async (_request, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    return payload;
  });
  server.setErrorHandler((error, _request, reply) => {
    if (error instanceof ZodError) {
      return reply.code(400).send({ error: "invalid_request", issues: error.issues });
    }
    server.log.error(error);
    return reply.code(500).send({ error: "internal_error" });
  });
  if (input.drawpileExportSource) {
    registerDrawpileExportSourceRoutes({
      server,
      producer: input.drawpileExportSource.producer,
      serviceToken: input.drawpileExportSource.serviceToken,
      maximumPngBytes: input.drawpileExportSource.maximumPngBytes,
    });
  }

  const authorized = async <T>(
    request: FastifyRequest,
    reply: FastifyReply,
    permissionKey: RockdevPermissionKey,
    operation: (actor: RockdevActor, credential: PlatformCredential) => Promise<T>,
    sourceApproval?: PlatformRockdevSourceApprovalBindingV1,
  ): Promise<T | FastifyReply> => {
    reply.header("cache-control", "no-store");
    const credential = credentialFromRequest(request);
    if (!credential) return reply.code(401).send({ error: "authentication_required" });
    if (
      !["GET", "HEAD", "OPTIONS"].includes(request.method) &&
      credential.kind === "BROWSER_SESSION" &&
      (!credential.origin || !credential.csrf)
    ) {
      return reply.code(403).send({ error: "csrf_evidence_required" });
    }
    try {
      return await input.access.runAuthorized(
        {
          credential,
          method: request.method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
          path: request.url,
          permissionKey,
          ...(sourceApproval ? { sourceApproval } : {}),
        },
        (actor) => operation(actor, credential),
      );
    } catch (error) {
      if (!(error instanceof PlatformRockdevAuthorizationError)) throw error;
      if (error.code === "denied") {
        return reply.code(error.deniedReason === "UNAUTHENTICATED" ? 401 : 403).send({
          error: "permission_denied",
          ...(error.deniedReason ? { reason: error.deniedReason } : {}),
        });
      }
      return reply.code(503).send({ error: error.code });
    }
  };

  const domainError = (error: unknown, reply: FastifyReply): FastifyReply => {
    if (error instanceof RockdevLegacyArchiveError) {
      return reply.code(error.code === "invalid_cursor" ? 400 : error.code === "archive_integrity_error" ? 500
        : error.code === "media_gateway_unavailable" ? 503 : 404).send({ error: error.code });
    }
    if (error instanceof RockdevPhotoPolicyError) {
      const status = error.code === "permission_denied" || error.code === "not_photo_uploader" ||
        error.code === "photo_frozen" || error.code === "upload_not_owned" ? 403
        : error.code.endsWith("_not_found") ? 404
          : error.code === "media_gateway_unavailable" ? 503 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevFieldProjectionError) {
      const status = error.code === "permission_denied" ? 403
        : error.code.endsWith("_not_found") ? 404 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevPromotionError) {
      const status = error.code === "permission_denied" ? 403
        : error.code === "place_not_found" ||
          error.code === "snapshot_not_found" ? 404
          : error.code === "rockdb_unavailable" ? 503 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevDrawingExportError) {
      const status = error.code.endsWith("_not_found") ? 404 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevOfflineFieldError) {
      const status = error.code === "permission_denied" ? 403
        : error.code.endsWith("_not_found") ? 404
          : error.code === "invalid_cursor" || error.code === "invalid_assignment_expiry" ? 400
          : error.code === "account_unavailable" || error.code === "project_unavailable" ? 503
            : error.code === "object_integrity_mismatch" ? 422 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevOperationalDetectorError) {
      const status = error.code.endsWith("_not_found") ? 404
        : error.code === "evidence_gateway_unavailable" ? 503
          : error.code.endsWith("_mismatch") || error.code.endsWith("_verification_failed")
            ? 422 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevMapPackError) {
      const status = error.code === "map_pack_not_found" ? 404
        : error.code === "map_pack_unavailable" ? 503
          : error.code === "map_pack_not_ready" ? 409 : 400;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevPlaceCommandError) {
      const status = ["permission_denied", "mergin_assignment_required", "relocation_requires_curator"].includes(error.code) ? 403
        : error.code.endsWith("_not_found") ? 404
          : error.code === "command_workflows_unavailable" ? 503
            : ["invalid_geometry", "geometry_scope_too_large"].includes(error.code) ? 422
              : ["invalid_cursor", "invalid_place_kind", "command_preconditions_required"].includes(error.code) ? 400 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevPlaceError) {
      const status = error.code === "permission_denied" || error.code === "relocation_requires_curator" ? 403
        : error.code.endsWith("_not_found") ? 404
          : ["invalid_parent","invalid_place_kind","invalid_geometry"].includes(error.code) ? 400 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevDgtAcquisitionError) {
      const status = error.code.endsWith("_not_found") ? 404
        : error.code.endsWith("_unavailable") ? 503
          : error.code.startsWith("invalid_") ? 400
            : error.code.endsWith("_mismatch") ? 422 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevDetectorTuningError) {
      return reply.code(error.code.endsWith("_not_found") ? 404 : 409).send({ error: error.code });
    }
    if (error instanceof RockdevDetectorGenerationError) {
      const status = error.code.endsWith("_not_found") ? 404
        : error.code.endsWith("_required") || error.code.endsWith("_unapproved") ? 409
          : error.code.endsWith("_mismatch") ? 422 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevLnegShadowError) {
      const status = error.code.endsWith("_not_found") ? 404
        : error.code.endsWith("_mismatch") ? 422 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    throw error;
  };

  server.get("/health/live", async () => ({ status: "ok" }));
  server.get("/health/ready", async (_request, reply) => {
    const result = await input.pool.query<{ ready: boolean }>(`
      SELECT to_regclass('rockdev.development_sites') IS NOT NULL
         AND to_regclass('rockdev.promotion_snapshots') IS NOT NULL
         AND to_regclass('rockdev.mergin_browser_session_handoffs') IS NOT NULL
         AND to_regclass('rockdev.geospatial_source_releases') IS NOT NULL
         AND to_regclass('rockdev.detector_runs_v4') IS NOT NULL
         AND to_regclass('rockdev.detector_source_registrations_v2') IS NOT NULL
         AND to_regclass('rockdev.detector_evidence_retention_ledger') IS NOT NULL
         AND to_regclass('rockdev.detector_model_activations_v4') IS NOT NULL
         AND NOT EXISTS (
           SELECT 1
           FROM pg_namespace
           WHERE nspname IN ('iam', 'catalog', 'audit', 'platform')
         ) AS ready
    `).catch(() => ({ rows: [] }));
    return result.rows[0]?.ready
      ? { status: "ready" }
      : reply.code(503).send({ status: "not_ready" });
  });

  server.get("/v3/rockdev/workspace-bootstrap", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const result = await input.pool.query<{ hierarchy_epoch: 1 | 2; client_epoch: 1 | 2 }>(`
        SELECT coalesce((SELECT epoch FROM rockdev.hierarchy_epoch_cutovers WHERE epoch = 2), 1) AS hierarchy_epoch,
               coalesce((SELECT client_epoch FROM rockdev.active_client_retirements WHERE client_epoch = 2), 1) AS client_epoch
      `).catch(() => null);
      const state = result?.rows[0];
      if (!state) return reply.code(503).send({ error: "workspace_epochs_unavailable" });
      const enabled = input.featureFlags?.spatialEpoch === true && state.hierarchy_epoch === 2 && state.client_epoch === 2;
      const permissions = {
        canCreate: "rockdev.location.create", canTransition: "rockdev.location.transition",
        canCurate: "rockdev.curate", canAdmin: "rockdev.admin", canAddBoulder: "rockdev.boulder.add",
        canAddPhoto: "rockdev.photo.add", canDeleteOwnUnfrozenPhoto: "rockdev.photo.delete-own-unfrozen", canDrawTopo: "rockdev.topo.draw",
      } as const;
      const capabilities = Object.fromEntries(await Promise.all(Object.entries(permissions).map(async ([key, permissionKey]) => {
        const decision = await input.access.check({ userId: actor.topomareUserId, applicationKey: "rockdev", permissionKey });
        return [key, decision.allowed && (key === "canAdmin" || enabled)];
      })));
      return RockdevBootstrapV3Schema.parse({
        schemaVersion: 3, contract: "topomare.rockdev.bootstrap.v3",
        epochs: { hierarchy: state.hierarchy_epoch, activeClients: state.client_epoch },
        formats: { workspace: 6, sync: 3, mapCatalog: 3, mapPack: 2 },
        capabilities,
      });
    }));

  server.get("/v3/rockdev/map-catalog", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async () => {
      if (!input.featureFlags?.spatialEpoch || input.mapCatalog?.schemaVersion !== 3) {
        return reply.code(503).send({ error: "map_catalog_unavailable" });
      }
      return input.mapCatalog;
    }));

  server.get("/v1/rockdev/dgt-acquisition/configuration", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => {
      const configuration = await dgtAcquisition.configuration();
      return { ...configuration, enabled: input.featureFlags?.dgtAcquisition === true };
    }));

  server.post("/v1/rockdev/dgt-acquisition/configuration/policies", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      try {
        const result = await dgtAcquisition.addCollectionPolicy(
          actor.topomareUserId,
          RockdevDgtCollectionPolicyCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/dgt-acquisition/configuration/mainland-boundaries", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      try {
        const result = await dgtAcquisition.addMainlandBoundary(
          actor.topomareUserId,
          RockdevDgtMainlandBoundaryCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/dgt-acquisition/credential-validations", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.dgtAcquisition) {
        return reply.code(503).send({ error: "dgt_acquisition_disabled" });
      }
      try {
        const result = await dgtAcquisition.requestCredentialValidation(
          actor.topomareUserId,
          RockdevDgtCredentialValidationRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 202).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/dgt-acquisition/credential-validations/:validationId", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      const params = DgtValidationParamsSchema.parse(request.params) as { validationId: string };
      try {
        return await dgtAcquisition.credentialValidation(actor.topomareUserId, params.validationId);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/dgt-acquisition/previews", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.dgtAcquisition) {
        return reply.code(503).send({ error: "dgt_acquisition_disabled" });
      }
      try {
        const result = await dgtAcquisition.requestPreview(
          actor.topomareUserId,
          RockdevDgtPreviewCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 202).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/dgt-acquisition/previews/:previewId", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      const params = PreviewParamsSchema.parse(request.params) as { previewId: string };
      try { return await dgtAcquisition.preview(actor.topomareUserId, params.previewId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/dgt-acquisition/previews/:previewId/confirmations", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.dgtAcquisition) {
        return reply.code(503).send({ error: "dgt_acquisition_disabled" });
      }
      const params = PreviewParamsSchema.parse(request.params) as { previewId: string };
      try {
        const result = await dgtAcquisition.confirm(
          actor.topomareUserId,
          params.previewId,
          RockdevDgtPreviewConfirmationRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 202).send(result.job);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/dgt-acquisition/history", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      const query = z.object({
        limit: z.coerce.number().int().min(1).max(200).default(50),
        offset: z.coerce.number().int().min(0).max(100_000).default(0),
      }).strict().parse(request.query);
      try { return await dgtAcquisition.history(actor.topomareUserId, query.limit, query.offset); }
      catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/dgt-acquisition/jobs/:jobId", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      const params = DgtJobParamsSchema.parse(request.params) as { jobId: string };
      try { return await dgtAcquisition.readJob(actor.topomareUserId, params.jobId); }
      catch (error) { return domainError(error, reply); }
    }));

  for (const operation of ["cancel", "resume"] as const) {
    server.post(`/v1/rockdev/dgt-acquisition/jobs/:jobId/${operation}`, async (request, reply) =>
      authorized(request, reply, "rockdev.admin", async (actor) => {
        if (!input.featureFlags?.dgtAcquisition && operation === "resume") {
          return reply.code(503).send({ error: "dgt_acquisition_disabled" });
        }
        const params = DgtJobParamsSchema.parse(request.params) as { jobId: string };
        try {
          return await dgtAcquisition.mutateJob(
            actor.topomareUserId,
            params.jobId,
            operation === "cancel" ? "CANCEL" : "RESUME",
            RockdevDgtJobMutationRequestSchema.parse(request.body),
          );
        } catch (error) { return domainError(error, reply); }
      }));
  }

  server.get("/v1/rockdev/dgt-acquisition/jobs/:jobId/receipt", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      const params = DgtJobParamsSchema.parse(request.params) as { jobId: string };
      try {
        const receipt = await dgtAcquisition.receipt(actor.topomareUserId, params.jobId);
        return reply
          .header("content-disposition", `attachment; filename="dgt-acquisition-${params.jobId}.receipt.json"`)
          .type("application/json")
          .send(receipt);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-catalog-snapshots", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        const result = await dgtAcquisition.submitCatalogSnapshot(
          RockdevDgtAgentSnapshotSubmissionSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/internal/v1/rockdev/dgt-work/next-validation", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        const work = await dgtAcquisition.nextCredentialValidation();
        return work ?? reply.code(204).send();
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/internal/v1/rockdev/dgt-work/next-preview", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        const work = await dgtAcquisition.nextPreviewRequest();
        return work ?? reply.code(204).send();
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/internal/v1/rockdev/dgt-work/next-acquisition", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        const query = RockdevDgtWorkerQuerySchema.parse(request.query);
        const work = await dgtAcquisition.nextAcquisitionJob(query.workerInstanceId);
        return work ?? reply.code(204).send();
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/internal/v1/rockdev/dgt-work/next-retention", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        const work = await dgtAcquisition.nextRetentionWork();
        return work ?? reply.code(204).send();
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-credential-validations", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return await dgtAcquisition.completeCredentialValidation(
          RockdevDgtCredentialValidationResponseSchema.parse(request.body),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-previews/:previewId/completion", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      const params = PreviewParamsSchema.parse(request.params) as { previewId: string };
      const body = RockdevDgtPreviewSchema.parse(request.body);
      if (params.previewId !== body.previewId) {
        return reply.code(400).send({ error: "preview_id_mismatch" });
      }
      try { return await dgtAcquisition.completePreview(body); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-job-events", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return reply.code(201).send(await dgtAcquisition.recordAgentJobEvent(
          RockdevDgtAgentJobEventSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-claim-heartbeats", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        const result = await dgtAcquisition.heartbeatClaim(
          RockdevDgtClaimHeartbeatRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-item-validations", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return reply.code(201).send(await dgtAcquisition.recordItemValidation(
          RockdevDgtItemValidationEvidenceSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-credential-bindings", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return reply.code(201).send(await dgtAcquisition.recordCredentialBinding(
          RockdevDgtCredentialBindingEvidenceSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-publication-intents", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return reply.code(201).send(await dgtAcquisition.recordPublicationIntent(
          RockdevDgtPublicationIntentSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-retention-events", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return reply.code(201).send(await dgtAcquisition.recordRetentionEvent(
          RockdevDgtRetentionEventSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/dgt-receipts", async (request, reply) =>
    authorized(request, reply, "rockdev.dgt.worker", async () => {
      try {
        return reply.code(201).send(await dgtAcquisition.publishReceipt(
          RockdevDgtAcquisitionReceiptV2Schema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/map-packs", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        const result = await mapPacks.createV2(
          actor.topomareUserId,
          RockdevPortableMapPackCreateV2RequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 202).send(result.pack);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v2/rockdev/map-packs/:packId", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = z.object({ packId: UuidSchema }).strict().parse(request.params);
      try { return await mapPacks.readV2(actor.topomareUserId, params.packId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.get("/v2/rockdev/map-packs/:packId/file", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = z.object({ packId: UuidSchema }).strict().parse(request.params);
      try {
        const file = await mapPacks.authorizeFileV2(actor.topomareUserId, params.packId);
        reply
          .header("content-disposition", `attachment; filename="${file.fileName}"`)
          .header("x-accel-redirect", `/internal-rockdev-map-packs/${file.fileName}`)
          .type("application/vnd.topomare.rockdev-map-pack");
        return reply.send();
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v3/rockdev/detector/status", async (request, reply) => authorized(request,reply,"rockdev.view",async()=>{
    if (!input.featureFlags?.detectorGeneration || !input.featureFlags.spatialEpoch) return reply.code(503).send({error:"detector_generation_disabled"});
    const query = RockdevDetectorAreaQuerySchema.parse(request.query);
    try { return await detectorAdministration.status(query.areaPlaceId); } catch(error) { return domainError(error,reply); }
  }));
  server.get("/v3/rockdev/detector/sources", async (request, reply) => authorized(request,reply,"rockdev.admin",async()=>{
    if (!input.featureFlags?.detectorGeneration || !input.featureFlags.spatialEpoch) return reply.code(503).send({error:"detector_generation_disabled"});
    try { return await detectorAdministration.sources(RockdevDetectorSourcesV3QuerySchema.parse(request.query)); } catch(error) { return domainError(error,reply); }
  }));
  server.get("/v3/rockdev/detector/runs", async (request, reply) => authorized(request,reply,"rockdev.admin",async()=>{
    if (!input.featureFlags?.detectorGeneration || !input.featureFlags.spatialEpoch) return reply.code(503).send({error:"detector_generation_disabled"});
    try { return await detectorAdministration.runs(RockdevDetectorRunsV3QuerySchema.parse(request.query)); } catch(error) { return domainError(error,reply); }
  }));
  server.get("/v3/rockdev/detector/models", async (request, reply) => authorized(request,reply,"rockdev.admin",async()=>{
    if (!input.featureFlags?.detectorGeneration || !input.featureFlags.spatialEpoch) return reply.code(503).send({error:"detector_generation_disabled"});
    try { return await detectorAdministration.models(RockdevDetectorModelsV3QuerySchema.parse(request.query)); } catch(error) { return domainError(error,reply); }
  }));

  server.get("/v3/rockdev/detector/training-snapshots", async (request, reply) => authorized(request,reply,"rockdev.admin",async()=>{
    if (!input.featureFlags?.detectorGeneration || !input.featureFlags.spatialEpoch) return reply.code(503).send({error:"detector_generation_disabled"});
    try { return await detectorAdministration.snapshots(RockdevDetectorSnapshotsV3QuerySchema.parse(request.query)); } catch(error) { return domainError(error,reply); }
  }));

  server.get("/v3/rockdev/detector/candidates", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async () => {
      if (!operationalDetector) {
        return reply.code(503).send({ error: "detector_unavailable" });
      }
      try {
        const query = DetectorCandidateQuerySchema.parse(request.query);
        return await operationalDetector.candidates({
          west: query.west,
          south: query.south,
          east: query.east,
          north: query.north,
          limit: query.limit,
          offset: query.offset,
          ...(query.kind ? { kind: query.kind } : {}),
          ...(query.minimumScore === undefined ? {} : { minimumScore: query.minimumScore }),
          ...(query.status ? { status: query.status } : {}),
        });
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v3/rockdev/detector/candidates/:candidateId/evidence-uploads", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!operationalDetector || !input.featureFlags?.detectorGeneration || !input.featureFlags.spatialEpoch) {
        return reply.code(503).send({ error: "detector_unavailable" });
      }
      const params = z.object({ candidateId: UuidSchema }).strict().parse(request.params);
      try {
        const result = await operationalDetector.createEvidenceIntent(
          actor.topomareUserId,
          params.candidateId,
          RockdevDetectorEvidenceIntentRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v3/rockdev/detector/evidence-uploads/:uploadId/complete", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!operationalDetector || !input.featureFlags?.detectorGeneration || !input.featureFlags.spatialEpoch) {
        return reply.code(503).send({ error: "detector_unavailable" });
      }
      const params = UploadParamsSchema.parse(request.params) as { uploadId: string };
      try {
        return await operationalDetector.completeEvidence(
          actor.topomareUserId,
          params.uploadId,
          RockdevDetectorEvidenceCompletionRequestSchema.parse(request.body),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v3/rockdev/detector/reviews", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!operationalDetector || !input.featureFlags?.detectorGeneration || !input.featureFlags.spatialEpoch) {
        return reply.code(503).send({ error: "detector_unavailable" });
      }
      try {
        const result = await operationalDetector.reviewCandidate(
          actor.topomareUserId,
          RockdevDetectorCandidateReviewV3RequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/detector-source-approvals", async (request, reply) => {
    const approvalRequest = RockdevDetectorSourceApprovalV2RequestSchema.parse(request.body);
    return authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!operationalDetector) {
        return reply.code(503).send({ error: "detector_unavailable" });
      }
      try {
        const result = await operationalDetector.approveRegisteredSource(
          actor.topomareUserId,
          approvalRequest,
          {
            credentialKind: actor.credentialKind,
            providerDecisionId: actor.providerDecisionId,
            providerDecisionSha256: actor.providerDecisionSha256,
          },
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }, {
      sourceReleaseId: approvalRequest.sourceReleaseId,
      manifestSha256: approvalRequest.manifestSha256,
      reasonSha256: createHash("sha256").update(approvalRequest.reason).digest("hex"),
    });
  });

  server.post("/v3/rockdev/detector/runs/:runId/continuations", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.detectorGeneration || !input.featureFlags.spatialEpoch) return reply.code(503).send({ error: "detector_generation_disabled" });
      const params = z.object({ runId: UuidSchema }).strict().parse(request.params);
      try {
        return await detectorGeneration.continueAutomaticRun(actor.topomareUserId,params.runId,
          RockdevDetectorAutoCreationRequestSchema.parse(request.body));
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v3/rockdev/detector/generation-profiles/:profileId/tuning-status", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => {
      if (!input.featureFlags?.detectorTuning || !input.featureFlags.spatialEpoch || !input.featureFlags.detectorGeneration || !detectorTuning) {
        return reply.code(503).send({ error: "detector_tuning_disabled" });
      }
      const { profileId } = z.object({ profileId: UuidSchema }).strict().parse(request.params);
      z.object({}).strict().parse(request.query);
      try { return await detectorTuning.status(profileId); } catch (error) { return domainError(error, reply); }
    }));
  server.get("/v3/rockdev/detector/generation-profiles/:profileId/tuning-history", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => {
      if (!input.featureFlags?.detectorTuning || !input.featureFlags.spatialEpoch || !input.featureFlags.detectorGeneration || !detectorTuning) {
        return reply.code(503).send({ error: "detector_tuning_disabled" });
      }
      const { profileId } = z.object({ profileId: UuidSchema }).strict().parse(request.params);
      try { return await detectorTuning.history(profileId, RockdevTuningHistoryQuerySchema.parse(request.query)); }
      catch (error) { return domainError(error, reply); }
    }));
  server.post("/v3/rockdev/detector/generation-profiles/:profileId/tuning-policy-revisions", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async actor => {
      if (!input.featureFlags?.detectorTuning || !input.featureFlags.spatialEpoch || !input.featureFlags.detectorGeneration || !detectorTuning) {
        return reply.code(503).send({ error: "detector_tuning_disabled" });
      }
      const { profileId } = z.object({ profileId: UuidSchema }).strict().parse(request.params);
      try {
        z.object({}).strict().parse(request.query);
        const result = await detectorTuning.setPolicy(actor.topomareUserId, profileId, RockdevTuningPolicyRequestSchema.parse(request.body));
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v3/rockdev/detector/generation-profiles", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => {
      if (!input.featureFlags?.detectorGeneration) {
        return reply.code(503).send({ error: "detector_generation_disabled" });
      }
      const query = z.object({ areaPlaceId: UuidSchema.optional() }).strict().parse(request.query);
      try { return await detectorGeneration.list(query.areaPlaceId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v3/rockdev/detector/sources", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.detectorGeneration) {
        return reply.code(503).send({ error: "detector_generation_disabled" });
      }
      try {
        const result = await detectorGeneration.registerSourceV2(
          actor.topomareUserId,
          RockdevDetectorSourceV2RegistrationRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v3/rockdev/detector/generation-profiles", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.detectorGeneration) {
        return reply.code(503).send({ error: "detector_generation_disabled" });
      }
      try {
        const result = await detectorGeneration.create(
          actor.topomareUserId,
          RockdevDetectorGenerationProfileCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v3/rockdev/detector/generation-profiles/:profileId", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => {
      if (!input.featureFlags?.detectorGeneration) {
        return reply.code(503).send({ error: "detector_generation_disabled" });
      }
      const params = DetectorGenerationProfileParamsSchema.parse(request.params) as { profileId: string };
      try { return await detectorGeneration.read(params.profileId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post(
    "/v3/rockdev/detector/generation-profiles/:profileId/shadow-runs",
    async (request, reply) => authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.detectorGeneration) {
        return reply.code(503).send({ error: "detector_generation_disabled" });
      }
      const params = DetectorGenerationProfileParamsSchema.parse(request.params) as { profileId: string };
      const body = RockdevDetectorShadowRunRequestSchema.parse(request.body);
      try {
        const profile = await detectorGeneration.read(params.profileId);
        const result = await detectorGeneration.createJob(actor.topomareUserId, {
          mutationId: body.mutationId,
          areaPlaceId: profile.areaPlaceId,
          mode: "SHADOW",
          profileId: profile.profileId,
        }, { reason: body.reason });
        return reply.code(result.replayed ? 200 : 202).send(result);
      } catch (error) { return domainError(error, reply); }
    }),
  );

  server.post(
    "/v3/rockdev/detector/generation-profiles/:profileId/activations",
    async (request, reply) => authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.detectorGeneration) {
        return reply.code(503).send({ error: "detector_generation_disabled" });
      }
      const params = DetectorGenerationProfileParamsSchema.parse(request.params) as { profileId: string };
      try {
        const result = await detectorGeneration.activate(
          actor.topomareUserId,
          params.profileId,
          RockdevDetectorGenerationActivationRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }),
  );

  server.post("/v3/rockdev/detector/runs", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.detectorGeneration) {
        return reply.code(503).send({ error: "detector_generation_disabled" });
      }
      try {
        const result = await detectorGeneration.createJob(
          actor.topomareUserId,
          RockdevDetectorRunCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 202).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v3/rockdev/detector/training-snapshots", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.detectorGeneration) {
        return reply.code(503).send({ error: "detector_generation_disabled" });
      }
      try {
        const result = await detectorGeneration.freezeTrainingSnapshotV2(
          actor.topomareUserId,
          RockdevDetectorTrainingSnapshotV2CreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v3/rockdev/detector/lneg-context-sources", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.lnegExperiment) {
        return reply.code(503).send({ error: "lneg_experiment_disabled" });
      }
      try {
        const result = await lnegShadow.registerContextSource(
          actor.topomareUserId,
          RockdevLnegContextSourceRegistrationRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v3/rockdev/detector/lneg-context-feature-batches", {
    bodyLimit: 256 * 1_048_576,
  }, async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => {
      if (!input.featureFlags?.lnegExperiment) {
        return reply.code(503).send({ error: "lneg_experiment_disabled" });
      }
      try {
        const result = await lnegShadow.importFeatureBatch(
          RockdevLnegContextFeatureBatchImportSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v3/rockdev/detector/lneg-status", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => ({ enabled: input.featureFlags?.lnegExperiment ?? false })));

  server.get("/v3/rockdev/detector/lneg-training-inputs", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => {
      if (!input.featureFlags?.lnegExperiment) return reply.code(503).send({ error: "lneg_experiment_disabled" });
      try { return await lnegShadow.listInputs(RockdevLnegHistoryQuerySchema.parse(request.query)); }
      catch (error) { return domainError(error, reply); }
    }));
  server.get("/v3/rockdev/detector/lneg-context-feature-batches", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => {
      if (!input.featureFlags?.lnegExperiment) return reply.code(503).send({ error: "lneg_experiment_disabled" });
      try { return await lnegShadow.listContexts(RockdevLnegHistoryQuerySchema.parse(request.query)); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v3/rockdev/detector/lneg-training-inputs", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.lnegExperiment) return reply.code(503).send({ error: "lneg_experiment_disabled" });
      try {
        const result = await lnegShadow.prepareExperiment(actor.topomareUserId,RockdevLnegPrepareRequestSchema.parse(request.body));
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v3/rockdev/detector/lneg-training-inputs/:experimentId", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => {
      if (!input.featureFlags?.lnegExperiment) return reply.code(503).send({ error: "lneg_experiment_disabled" });
      try {
        const { experimentId } = z.object({ experimentId: UuidSchema }).strict().parse(request.params);
        return await lnegShadow.preparedInput(experimentId);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v3/rockdev/detector/lneg-training-inputs/:experimentId/run", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.lnegExperiment) return reply.code(503).send({ error: "lneg_experiment_disabled" });
      try {
        const { experimentId } = z.object({ experimentId: UuidSchema }).strict().parse(request.params);
        z.object({}).strict().parse(request.body);
        const result = await lnegShadow.runExperiment(actor.topomareUserId,experimentId);
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v3/rockdev/detector/lneg-shadow-experiments", { bodyLimit: 64 * 1_048_576 }, async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.lnegExperiment) return reply.code(503).send({ error: "lneg_experiment_disabled" });
      try {
        const result = await lnegShadow.publishExperiment(actor.topomareUserId,RockdevLnegCurrentPublicationSchema.parse(request.body));
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v3/rockdev/detector/lneg-shadow-experiments/:experimentId", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => {
      if (!input.featureFlags?.lnegExperiment) return reply.code(503).send({ error: "lneg_experiment_disabled" });
      try {
        const { experimentId } = z.object({ experimentId: UuidSchema }).strict().parse(request.params);
        return await lnegShadow.publication(experimentId);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v3/rockdev/detector/lneg-shadow-experiments", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => {
      if (!input.featureFlags?.lnegExperiment) return reply.code(503).send({ error: "lneg_experiment_disabled" });
      try { return await lnegShadow.listExperiments(RockdevLnegHistoryQuerySchema.parse(request.query)); }
      catch (error) { return domainError(error, reply); }
    }));

  server.get("/internal/v1/rockdev/detector-generation-jobs/next", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport) return reply.code(503).send({ error: "detector_unavailable" });
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    if (!input.featureFlags?.detectorGeneration) return reply.code(204).send();
    try {
      const job = await detectorGeneration.nextJob();
      return job ?? reply.code(204).send();
    } catch (error) { return domainError(error, reply); }
  });

  server.get("/internal/v1/rockdev/manual-boulder-feature-work/next", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport) return reply.code(503).send({ error: "detector_unavailable" });
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    if (!input.featureFlags?.detectorGeneration) return reply.code(204).send();
    try {
      const work = await detectorGeneration.nextManualBoulderWork();
      return work ?? reply.code(204).send();
    } catch (error) { return domainError(error, reply); }
  });

  server.post("/internal/v1/rockdev/manual-boulder-feature-evidence", {
    bodyLimit: 1_048_576,
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport) return reply.code(503).send({ error: "detector_unavailable" });
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    if (!input.featureFlags?.detectorGeneration) {
      return reply.code(503).send({ error: "detector_generation_disabled" });
    }
    try {
      const result = await detectorGeneration.importManualBoulderEvidence(
        RockdevManualBoulderFeatureEvidenceSchema.parse(request.body),
      );
      return reply.code(result.replayed ? 200 : 201).send(result);
    } catch (error) { return domainError(error, reply); }
  });

  server.post("/internal/v1/rockdev/detector-generation-job-events", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport) return reply.code(503).send({ error: "detector_unavailable" });
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    if (!input.featureFlags?.detectorGeneration) {
      return reply.code(503).send({ error: "detector_generation_disabled" });
    }
    try {
      const result = await detectorGeneration.recordJobEvent(
        RockdevDetectorGenerationJobEventSchema.parse(request.body),
      );
      return reply.code(result.replayed ? 200 : 201).send(result);
    } catch (error) { return domainError(error, reply); }
  });

  server.post("/internal/v1/rockdev/detector-generation-runs", {
    bodyLimit: 64 * 1_048_576,
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport) return reply.code(503).send({ error: "detector_unavailable" });
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    if (!input.featureFlags?.detectorGeneration) {
      return reply.code(503).send({ error: "detector_generation_disabled" });
    }
    try {
      const result = await detectorGeneration.importRun(RockdevDetectorRunV4Schema.parse(request.body));
      return reply.code(result.replayed ? 200 : 202).send(result);
    } catch (error) { return domainError(error, reply); }
  });

  server.get("/internal/v2/rockdev/detector-training-snapshots/latest", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport) return reply.code(503).send({ error: "detector_unavailable" });
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    if (!input.featureFlags?.detectorGeneration) {
      return reply.code(503).send({ error: "detector_generation_disabled" });
    }
    try {
      const snapshot = await detectorGeneration.latestTrainingSnapshotV2();
      return snapshot ?? reply.code(404).send({ error: "snapshot_not_found" });
    } catch (error) { return domainError(error, reply); }
  });

  server.get("/internal/v2/rockdev/detector-training-snapshots/:snapshotId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport) return reply.code(503).send({ error: "detector_unavailable" });
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    if (!input.featureFlags?.detectorGeneration) {
      return reply.code(503).send({ error: "detector_generation_disabled" });
    }
    const params = z.object({ snapshotId: UuidSchema }).strict().parse(request.params);
    const query = z.object({ cursor: z.coerce.number().int().min(0).default(0) })
      .strict().parse(request.query);
    try {
      return await detectorGeneration.trainingSnapshotV2(params.snapshotId, query.cursor);
    } catch (error) { return domainError(error, reply); }
  });

  server.post("/internal/v3/rockdev/detector-rollout-evidence", { bodyLimit:65_536 }, async (request,reply) => {
    reply.header("cache-control","no-store");
    if (!input.detectorImport || !tokenMatches(request.headers.authorization,input.detectorImport.token)) {
      return reply.code(401).send({error:"invalid_service_credential"});
    }
    if (!input.featureFlags?.spatialEpoch || !input.featureFlags.detectorGeneration) {
      return reply.code(503).send({error:"detector_generation_disabled"});
    }
    try { return await detectorRelease.evidence(RockdevDetectorSourceV2RegistrationRequestSchema.parse(request.body)); }
    catch (error) { return domainError(error,reply); }
  });

  server.post("/internal/v2/rockdev/detector-models", { bodyLimit: 4_194_304 }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport || !operationalDetector) {
      return reply.code(503).send({ error: "detector_unavailable" });
    }
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    if (!input.featureFlags?.detectorGeneration || !input.featureFlags.spatialEpoch) {
      return reply.code(503).send({ error: "detector_generation_disabled" });
    }
    try {
      const result = await operationalDetector.publishModel(
        RockdevDetectorModelPublicationSchema.parse(request.body),
      );
      return reply.code(result.replayed ? 200 : 201).send(result);
    } catch (error) { return domainError(error, reply); }
  });

  const archiveRead = <T>(request: FastifyRequest, reply: FastifyReply, operation: (actor: RockdevActor) => Promise<T>) =>
    authorized(request, reply, "rockdev.admin", async actor => {
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try { return await operation(actor); } catch (error) { return domainError(error, reply); }
    });
  server.get("/v2/rockdev/legacy-archive", async (request, reply) => archiveRead(request,reply,()=>legacyArchive.overview()));
  server.get("/v2/rockdev/legacy-archive/retirements", async (request, reply) => archiveRead(request,reply,
    ()=>legacyArchive.list(RockdevLegacyArchiveQuerySchema.parse(request.query))));
  server.get("/v2/rockdev/legacy-archive/retirements/:retirementId", async (request, reply) => archiveRead(request,reply,
    ()=>legacyArchive.retirement(IdParamsSchema("retirementId").parse(request.params).retirementId!)));
  server.get("/v2/rockdev/legacy-archive/evidence", async (request, reply) => archiveRead(request,reply,
    ()=>legacyArchive.evidence(RockdevLegacyArchiveEvidenceQuerySchema.parse(request.query))));
  server.get("/v2/rockdev/legacy-archive/retirements/:retirementId/photos/:photoId/read-authorization", async (request, reply) => archiveRead(request,reply,actor=>{
    const params=z.object({retirementId:UuidSchema,photoId:UuidSchema}).strict().parse(request.params);
    return legacyArchive.authorizePhotoRead(actor.topomareUserId,params.retirementId,params.photoId);
  }));

  server.get("/v1/rockdev/mergin-browser-session", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const bridge = input.merginBrowserSession;
      if (!bridge) return reply.code(503).send({ error: "mergin_browser_session_unavailable" });
      try {
        const code = await bridge.issue(actor);
        const nonce = randomBytes(24).toString("base64");
        reply
          .header("cache-control", "no-store")
          .header("content-security-policy", [
            "default-src 'none'",
            `script-src 'nonce-${nonce}'`,
            `form-action ${bridge.consumeUrl}`,
            "base-uri 'none'",
            "frame-ancestors 'none'",
          ].join("; "))
          .header("permissions-policy", "camera=(), microphone=(), geolocation=()")
          .type("text/html; charset=utf-8");
        return reply.send([
          "<!doctype html><html><head><meta charset=\"utf-8\"><title>Opening Mergin</title></head>",
          "<body><p>Opening the Mergin field project…</p>",
          `<form method=\"post\" action=\"${bridge.consumeUrl}\">`,
          `<input type=\"hidden\" name=\"code\" value=\"${code}\">`,
          "<noscript><button type=\"submit\">Continue to Mergin</button></noscript></form>",
          `<script nonce=\"${nonce}\">document.forms[0].submit()</script></body></html>`,
        ].join(""));
      } catch (error) {
        if (!(error instanceof MerginBrowserSessionError)) throw error;
        return reply.code(error.code === "account_unavailable" ? 403 : 503).send({
          error: error.code,
          message: error.message,
        });
      }
    }));

  server.post("/internal/v1/rockdev/mergin-browser-session/consume", async (request, reply) => {
    const bridge = input.merginBrowserSession;
    if (!bridge) return reply.code(503).send({ error: "mergin_browser_session_unavailable" });
    if (request.headers.host !== bridge.publicHost || typeof request.body !== "string") {
      return reply.code(400).send({ error: "invalid_handoff_request" });
    }
    const form = new URLSearchParams(request.body);
    if ([...form.keys()].length !== 1 || form.getAll("code").length !== 1) {
      return reply.code(400).send({ error: "invalid_handoff_request" });
    }
    try {
      const result = await bridge.consume(form.get("code") ?? "");
      return reply
        .code(303)
        .header("cache-control", "no-store")
        .header("set-cookie", `session=${result.sessionCookie}; Path=/; Secure; HttpOnly; SameSite=Lax`)
        .header("location", result.projectUrl)
        .send();
    } catch (error) {
      if (!(error instanceof MerginBrowserSessionError)) throw error;
      const status = error.code === "handoff_invalid_or_expired" ? 410 : 503;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
  });

  server.post("/internal/v1/catalog-evidence/:proposalId", {
    onRequest: async (request, reply) => {
      if (!tokenMatches(request.headers.authorization, input.catalogEvidenceToken)) {
        return reply.code(401).send({ error: "service_authentication_required" });
      }
    },
  }, async (request, reply) => {
    const params = ProposalParamsSchema.parse(request.params) as { proposalId: string };
    const body = RockdevCatalogEvidenceRequestV1Schema.parse(request.body);
    try {
      return await evidence.load(params.proposalId, body);
    } catch (error) {
      if (!(error instanceof RockdevCatalogEvidenceError)) throw error;
      return reply.code(error.code === "not_found" ? 404 : 409).send({
        error: error.code,
        message: error.message,
      });
    }
  });

  server.get("/v2/rockdev/places", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        const query = RockdevPlaceTreeQuerySchema.parse(request.query);
        return await places.tree(
          actor.topomareUserId,
          {
            maximumDepth: query.maximumDepth,
            includeArchived: query.includeArchived,
            limit: query.limit,
            ...(query.rootPlaceId ? { rootPlaceId: query.rootPlaceId } : {}),
          },
        );
      } catch (error) { return domainError(error, reply); }
    }));

  for (const [name,mode] of [["children","CHILDREN"],["search","SEARCH"]] as const) {
    server.get(`/v2/rockdev/places/${name}`, async (request, reply) =>
      authorized(request,reply,"rockdev.view",async actor=>{
        if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({error:"spatial_epoch_disabled"});
        try { return await places.browse(actor.topomareUserId,mode,request.query); }
        catch(error) { return domainError(error,reply); }
      }));
  }

  server.get("/v2/rockdev/places/viewport", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        return await places.viewport(
          actor.topomareUserId,
          RockdevPlaceViewportQuerySchema.parse(request.query),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v2/rockdev/places/parent-candidates", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        return await places.parentCandidates(
          actor.topomareUserId,
          RockdevParentCandidateQuerySchema.parse(request.query),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v2/rockdev/places/:placeId", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      reply.header("cache-control", "no-store");
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
        return await places.detail(actor.topomareUserId, params.placeId);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v2/rockdev/places/:placeId/mergin-commands", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      reply.header("cache-control", "no-store");
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
        return await placeCommands.list(actor.topomareUserId, params.placeId, RockdevPlaceMerginCommandListQuerySchema.parse(request.query));
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v2/rockdev/places/:placeId/mergin-commands/:commandId", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      reply.header("cache-control", "no-store");
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        const params = PlaceCommandParamsSchema.parse(request.params);
        return await placeCommands.get(actor.topomareUserId, params.placeId, params.commandId);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/places/regions", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        const result = await places.createRegion(
          actor.topomareUserId,
          RockdevRegionCreateV2RequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/places/point-proposals", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        const result = await places.createPointProposal(
          actor.topomareUserId,
          RockdevPointPlaceProposalRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/place-geometry-previews", async (request, reply) =>
    authorized(request, reply, "rockdev.location.create", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        return reply.code(201).send(await places.previewContainer(
          actor.topomareUserId,
          RockdevContainerGeometryPreviewRequestSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/place-geometry-previews/:previewId/confirmations", async (request, reply) =>
    authorized(request, reply, "rockdev.location.create", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PreviewParamsSchema.parse(request.params) as { previewId: string };
      const body = RockdevGeometryPreviewConfirmationRequestSchema.parse(request.body);
      if (body.previewId !== params.previewId) {
        return reply.code(400).send({ error: "preview_id_mismatch" });
      }
      try {
        const result = await places.confirmContainer(actor.topomareUserId, body);
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/places/:parentPlaceId/boulders", async (request, reply) =>
    authorized(request, reply, "rockdev.boulder.add", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = ParentPlaceParamsSchema.parse(request.params) as { parentPlaceId: string };
      const body = RockdevBoulderCreateV2RequestSchema.parse(request.body);
      if (body.parentPlaceId !== params.parentPlaceId) {
        return reply.code(400).send({ error: "parent_place_id_mismatch" });
      }
      try {
        const result = await places.createBoulder(actor.topomareUserId, body);
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/places/:placeId/position", async (request, reply) =>
    authorized(request, reply, "rockdev.boulder.add", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try {
        const result = await places.positionBoulder(
          actor.topomareUserId,
          params.placeId,
          RockdevBoulderPositionRequestSchema.parse(request.body),
        );
        return reply.code("command" in result ? 202 : result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.patch("/v2/rockdev/places/:placeId/geometry", async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try {
        const result = await places.updateGeometry(
          actor.topomareUserId,
          params.placeId,
          RockdevPlaceGeometryUpdateRequestSchema.parse(request.body),
        );
        return reply.code("command" in result ? 202 : result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/places/:placeId/transitions", async (request, reply) =>
    authorized(request, reply, "rockdev.location.transition", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try {
        const result = await places.transition(
          actor.topomareUserId,
          params.placeId,
          RockdevPlaceTransitionV2RequestSchema.parse(request.body),
        );
        return reply.code("command" in result ? 202 : result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.patch("/v2/rockdev/places/:placeId/name", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try {
        const result = await places.rename(
          actor.topomareUserId,
          params.placeId,
          RockdevPlaceRenameRequestSchema.parse(request.body),
        );
        return reply.code("command" in result ? 202 : result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.delete("/v2/rockdev/places/:placeId", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try {
        return await places.delete(
          actor.topomareUserId,
          params.placeId,
          RockdevPlaceDeleteRequestSchema.parse(request.body),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v2/rockdev/places/:placeId/media", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try { return await photos.listPlaceMedia(actor.topomareUserId, params.placeId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.get("/v2/rockdev/places/:placeId/field-projections", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try { return await fieldProjections.list(actor.topomareUserId, params.placeId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/places/:placeId/field-projections/retries", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try {
        const result = await fieldProjections.retry(
          actor.topomareUserId,
          params.placeId,
          RockdevFieldProjectionRetryRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 202).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/place-promotion-snapshots", async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        return reply.code(201).send(await promotions.createPlaceSnapshot(
          actor.topomareUserId,
          RockdevPlacePromotionV2RequestSchema.parse(request.body),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v2/rockdev/place-promotion-snapshots/:snapshotId", async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = SnapshotParamsSchema.parse(request.params) as { snapshotId: string };
      try { return await promotions.readPlaceSnapshot(actor.topomareUserId, params.snapshotId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/place-promotion-snapshots/:snapshotId/catalog-submission", async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor, credential) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = SnapshotParamsSchema.parse(request.params) as { snapshotId: string };
      try {
        const result = await promotions.submitPlaceSnapshot(
          actor.topomareUserId,
          params.snapshotId,
          RockdevPlacePromotionSubmitRequestSchema.parse(request.body),
          rockdbCredential(credential),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));






  server.get("/v3/rockdev/offline/workspace", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      const query = OfflineWorkspaceQuerySchema.parse(request.query);
      try { return await offline.workspaceManifest(actor.topomareUserId, query.projectId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.get("/v3/rockdev/offline/field-project", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try { return await offline.currentFieldProject(actor.topomareUserId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v3/rockdev/offline/batches", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        const result = await offline.submitBatchV3(
          actor.topomareUserId,
          RockdevOfflineSyncBatchV3Schema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 202).send(result);
      } catch (error) { return domainError(error, reply); }
    }));




  server.put("/v3/rockdev/offline/batches/:batchId/objects/:objectId", {
    bodyLimit: 33_554_432,
  }, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = OfflineObjectParamsSchema.parse(request.params) as {
        batchId: string;
        objectId: string;
      };
      if (!Buffer.isBuffer(request.body)) {
        return reply.code(415).send({ error: "binary_body_required" });
      }
      try {
        return await offline.uploadObject(
          actor.topomareUserId,
          params.batchId,
          params.objectId,
          request.body,
        );
      } catch (error) { return domainError(error, reply); }
    }));



  server.get("/v3/rockdev/offline/batches/:batchId", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = OfflineBatchParamsSchema.parse(request.params) as { batchId: string };
      try { return await offline.status(actor.topomareUserId, params.batchId); }
      catch (error) { return domainError(error, reply); }
    }));



  server.get("/v2/rockdev/place-field-assignments", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        return await offline.listPlaceAssignments(actor.topomareUserId,
          RockdevPlaceAssignmentQuerySchema.parse(request.query));
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/place-field-assignments", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        const result = await offline.createPlaceAssignment(
          actor.topomareUserId,
          RockdevPlaceFieldAssignmentCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v2/rockdev/place-field-assignments/:assignmentId/revoke", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = FieldAssignmentParamsSchema.parse(request.params) as { assignmentId: string };
      try {
        return await offline.revokePlaceAssignment(
          actor.topomareUserId,
          params.assignmentId,
          RockdevFieldAssignmentRevokeRequestSchema.parse(request.body),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/boulders/:boulderId/photo-uploads", async (request, reply) =>
    authorized(request, reply, "rockdev.photo.add", async (actor) => {
      const params = BoulderParamsSchema.parse(request.params) as { boulderId: string };
      try {
        const result = await photos.createUploadIntent(
          actor.topomareUserId,
          params.boulderId,
          RockdevPhotoUploadIntentRequestSchema.parse(request.body),
        );
        return reply.code(201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/photo-uploads/:uploadId/complete", async (request, reply) =>
    authorized(request, reply, "rockdev.photo.add", async (actor) => {
      const params = UploadParamsSchema.parse(request.params) as { uploadId: string };
      try {
        return await photos.completeUpload(
          actor.topomareUserId,
          params.uploadId,
          RockdevPhotoUploadCompletionRequestSchema.parse(request.body),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/photos/:photoId/read-authorization", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const params = PhotoParamsSchema.parse(request.params) as { photoId: string };
      try { return await photos.authorizePhotoRead(actor.topomareUserId, params.photoId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.delete("/v1/rockdev/photos/:photoId", async (request, reply) =>
    authorized(request, reply, "rockdev.photo.delete-own-unfrozen", async (actor) => {
      const params = PhotoParamsSchema.parse(request.params) as { photoId: string };
      const body = RockdevPhotoDeleteRequestSchema.parse(request.body);
      try {
        return await photos.deletePhoto({
          photoId: params.photoId,
          actorUserId: actor.topomareUserId,
          reason: body.reason,
        });
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/photos/:photoId/topo", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor) => {
      const params = PhotoParamsSchema.parse(request.params) as { photoId: string };
      try {
        const result = await photos.startTopo(
          actor.topomareUserId,
          params.photoId,
          RockdevTopoStartRequestSchema.parse(request.body),
        );
        return reply.code(result.created ? 201 : 200).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/drawing-documents/:drawingDocumentId/lines", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor) => {
      const params = DrawingParamsSchema.parse(request.params) as { drawingDocumentId: string };
      try {
        const result = await photos.createLine(
          actor.topomareUserId,
          params.drawingDocumentId,
          RockdevLineCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/drawing-documents/:drawingDocumentId/exports", async (request, reply) =>
    authorized(request, reply, "rockdev.topo.draw", async (actor) => {
      const params = DrawingParamsSchema.parse(request.params) as { drawingDocumentId: string };
      try {
        const result = await drawingExports.request(
          actor.topomareUserId,
          params.drawingDocumentId,
          RockdevDrawingExportRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/drawing-export-jobs/:exportJobId", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async () => {
      const params = ExportJobParamsSchema.parse(request.params) as { exportJobId: string };
      try { return await drawingExports.status(params.exportJobId); }
      catch (error) { return domainError(error, reply); }
    }));

  if (input.drawpileExternalAuth) {
    server.get("/v1/drawpile/auth/contract", async () => input.drawpileExternalAuth!.publicContract());
    server.get("/v1/drawpile/identity", async (request, reply) =>
      authorized(request, reply, "rockdev.topo.draw", async (actor, credential) => {
        if (credential.kind !== "BROWSER_SESSION") {
          return reply.code(403).send({ error: "browser_session_required" });
        }
        try { return await input.drawpileExternalAuth!.identity(actor.topomareUserId); }
        catch (error) {
          if (error instanceof DrawpileExternalAuthError) {
            return reply.code(error.code === "access_denied" ? 403 : 503).send({ error: error.code });
          }
          throw error;
        }
      }));
    server.post("/v1/drawpile/auth", async (request, reply) =>
      authorized(request, reply, "rockdev.topo.draw", async (actor, credential) => {
        if (credential.kind !== "BROWSER_SESSION") {
          return reply.code(403).send({ error: "browser_session_required" });
        }
        try { return await input.drawpileExternalAuth!.authenticate(actor.topomareUserId, request.body); }
        catch (error) {
          if (error instanceof DrawpileExternalAuthError) {
            return reply.code(error.code === "invalid_request" ? 400 :
              error.code === "access_denied" ? 403 : 503).send({ error: error.code });
          }
          throw error;
        }
      }));
    server.get("/v1/rockdev/drawpile-identities", async (request, reply) =>
      authorized(request, reply, "rockdev.admin", async (_actor, credential) => {
        if (credential.kind !== "BROWSER_SESSION") {
          return reply.code(403).send({ error: "browser_session_required" });
        }
        try { return await input.drawpileExternalAuth!.listIdentities(RockdevDrawpileIdentityQuerySchema.parse(request.query)); }
        catch (error) {
          if (error instanceof DrawpileExternalAuthError) return reply.code(400).send({ error: error.code });
          throw error;
        }
      }));
    server.post("/v1/rockdev/drawpile-identities/:userId", async (request, reply) =>
      authorized(request, reply, "rockdev.admin", async (actor, credential) => {
        if (credential.kind !== "BROWSER_SESSION") {
          return reply.code(403).send({ error: "browser_session_required" });
        }
        const params = DrawpileIdentityParamsSchema.parse(request.params) as { userId: string };
        z.object({}).strict().parse(request.body ?? {});
        const result = await input.drawpileExternalAuth!.provisionIdentity(
          params.userId,
          actor.topomareUserId,
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      }));
  }

  return server;
}
