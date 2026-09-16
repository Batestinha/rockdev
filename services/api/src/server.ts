import { nationalCoverageStatus } from "./rockdev/national-coverage-status.js";
import { Google3DLoadService } from "./rockdev/google-3d-load-service.js";
import { NationalRawAssetsService } from "./rockdev/national-raw-assets-service.js";
import { NationalAcquisitionService } from "./rockdev/national-acquisition-service.js";
import { DiscoveryService } from "./rockdev/discovery-service.js";
import { DiscoveryError } from "./rockdev/discovery-support.js";
import { DiscoveryEvidenceError } from "./rockdev/discovery-evidence-service.js";
import { GeographicSearchError } from "./rockdev/geographic-search-service.js";
import { registerDiscoveryRoutes } from "./rockdev/discovery-routes.js";
import {currentPlaceResponse} from "./rockdev/place-contract-version.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  RockdevLegacyArchiveQuerySchema, RockdevLegacyArchiveEvidenceQuerySchema,
  Google3DLoadRequestSchema,
  RockdevDrawpileIdentityQuerySchema,
  RockdevBootstrapV4Schema,
  RockdevCatalogEvidenceRequestV1Schema,
  RockdevDrawingExportRequestSchema,
  RockdevFieldAssignmentRevokeRequestSchema,
  RockdevPlaceFieldAssignmentCreateRequestSchema,
  RockdevPlaceAssignmentQuerySchema,
  RockdevLineCreateRequestSchema,
  RockdevOfflineSyncBatchV3Schema,
  RockdevOfflineSyncBatchV4Schema,
  RockdevBoulderCreateV3RequestSchema,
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
  RockdevPhotoDeleteRequestSchema,
  RockdevPhotoUploadCompletionRequestSchema,
  RockdevPhotoUploadIntentRequestSchema,
  NationalMapPackRequestSchema,
  RockdevTopoStartRequestSchema,
  UuidSchema,
  type RockdevPermissionKey,
  type RockdevMapCatalogV4,
  type PlatformRockdevSourceApprovalBindingV1,
} from "@topomare/rockdev-contracts";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import { AccessService } from "./access-service.js";
import type { DatabasePool } from "./database.js";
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
import { NationalMapPackService } from "./rockdev/national-map-pack-service.js";
import { RockdevMapPackError } from "./rockdev/map-pack-errors.js";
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
import { NationalTileCache, NationalTileError, NationalTileService } from "./rockdev/national-tile-service.js";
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
const OfflineWorkspaceQuerySchema = z.object({
  projectId: z.string().trim().min(1).max(255).optional(),
}).strict();
const CoverageViewportQuerySchema = z.object({
  west: z.coerce.number().min(-180).max(180),
  south: z.coerce.number().min(-90).max(90),
  east: z.coerce.number().min(-180).max(180),
  north: z.coerce.number().min(-90).max(90),
}).strict().superRefine((query, context) => {
  if (query.west >= query.east || query.south >= query.north) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "coverage viewport is inverted" });
  }
  if (query.east - query.west > 5 || query.north - query.south > 5) {
    context.addIssue({ code: z.ZodIssueCode.custom, message: "coverage viewport exceeds its bound" });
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
  mapCatalog?: RockdevMapCatalogV4;
  nationalMap?: { cacheRoot: string; archiveRoot: string };
  discoveryWorker?: { token: string; imageDigest: string };
  dgtAgentImageDigest?: string;
  featureFlags?: {
    spatialEpoch: boolean;
    dgtAcquisition: boolean;
    discovery: boolean;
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
  const discovery = new DiscoveryService(input.pool,input.discoveryWorker?{imageDigest:input.discoveryWorker.imageDigest}:{});
  const nationalAcquisition = new NationalAcquisitionService(input.pool);
  const nationalRawAssets = new NationalRawAssetsService(input.pool,input.dgtAgentImageDigest);
  const nationalCatalog=input.mapCatalog;
  const nationalTiles=nationalCatalog&&input.nationalMap?new NationalTileService(nationalCatalog,
    new NationalTileCache(input.pool,input.nationalMap.cacheRoot),{archiveRoot:input.nationalMap.archiveRoot,
      health:async(source,failure)=>{await input.pool.query(`INSERT INTO rockdev.national_provider_health
        (source_id,source_version,last_success_at,last_failure_at,failure_code,retry_after,consecutive_failures)
        VALUES($1,$2,CASE WHEN $3::text IS NULL THEN clock_timestamp() END,CASE WHEN $3::text IS NOT NULL THEN clock_timestamp() END,
          $3,CASE WHEN $3::text IS NOT NULL THEN clock_timestamp()+interval '1 minute' END,CASE WHEN $3::text IS NULL THEN 0 ELSE 1 END)
        ON CONFLICT(source_id) DO UPDATE SET source_version=$2,failure_code=$3,retry_after=EXCLUDED.retry_after,
          last_success_at=coalesce(EXCLUDED.last_success_at,rockdev.national_provider_health.last_success_at),
          last_failure_at=coalesce(EXCLUDED.last_failure_at,rockdev.national_provider_health.last_failure_at),
          consecutive_failures=CASE WHEN $3::text IS NULL THEN 0 ELSE rockdev.national_provider_health.consecutive_failures+1 END`,
        [source.sourceId,source.sourceVersion,failure]);}}):undefined;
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
  const nationalMapPacks = new NationalMapPackService(input.pool, input.mapCatalog);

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
    if(error instanceof ZodError)return reply.code(400).send({error:"invalid_request",issues:error.issues});
    if(error instanceof DiscoveryError||error instanceof DiscoveryEvidenceError||error instanceof GeographicSearchError)
      return reply.code(error.code.endsWith("_missing")||error.code.endsWith("_not_found")?404:error.code.endsWith("_unavailable")?503:409)
        .send({error:error.code,message:error.message});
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
    if (error instanceof RockdevMapPackError) {
      const status = error.code === "map_pack_not_found" ? 404
        : error.code === "source_unavailable" ? 503
        : error.code === "map_pack_capacity" ? 429
          : 409;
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
    throw error;
  };

  const google3DLoads = new Google3DLoadService(input.pool);
  server.post("/v1/rockdev/maps/google-3d/loads", { bodyLimit: 1024 }, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async actor => {
      Google3DLoadRequestSchema.parse(request.body);
      try {
        const allowance = await google3DLoads.reserve(actor.topomareUserId);
        return reply.code(allowance.allowed ? 201 : 429).send(allowance);
      } catch (error) {
        server.log.error(error, "Google 3D admission check failed");
        return reply.code(503).send({ error: "google_3d_limit_unavailable" });
      }
    }));

  server.get("/health/live", async () => ({ status: "ok" }));
  server.get("/health/ready", async (_request, reply) => {
    const result = await input.pool.query<{ ready: boolean }>(`
      SELECT to_regclass('rockdev.development_sites') IS NOT NULL
         AND to_regclass('rockdev.promotion_snapshots') IS NOT NULL
         AND to_regclass('rockdev.mergin_browser_session_handoffs') IS NOT NULL
         AND to_regclass('rockdev.geospatial_source_releases') IS NOT NULL
         AND to_regclass('rockdev.discovery_effective_candidates') IS NOT NULL
         AND to_regclass('rockdev.discovery_sources') IS NOT NULL
         AND to_regclass('rockdev.detector_evidence_retention_ledger') IS NOT NULL
         AND to_regclass('rockdev.discovery_model_activations') IS NOT NULL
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

  server.get("/v4/rockdev/workspace-bootstrap", async (request, reply) =>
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
      return RockdevBootstrapV4Schema.parse({
        schemaVersion: 4, contract: "topomare.rockdev.bootstrap.v4",
        epochs: { hierarchy: state.hierarchy_epoch, activeClients: state.client_epoch },
        formats: { workspace: 7, sync: 4, mapCatalog: 4, mapPack: 4 },
        capabilities,
      });
    }));

  server.get("/v4/rockdev/map-catalog", async(request,reply)=>authorized(request,reply,"rockdev.view",async()=>{
    if(!input.featureFlags?.spatialEpoch || !nationalCatalog) return reply.code(503).send({error:"map_catalog_unavailable"});
    return nationalCatalog;
  }));
  server.get("/v4/rockdev/map-tiles/:sourceId/:revision/:z/:x/:y.png",async(request,reply)=>authorized(request,reply,"rockdev.view",async()=>{
    if(!input.featureFlags?.spatialEpoch || !nationalTiles) return reply.code(503).send({error:"national_tiles_unavailable"});
    try {
      const p=z.object({sourceId:z.string().regex(/^[A-Za-z0-9._-]{1,240}$/u),revision:z.string().regex(/^[A-Za-z0-9._-]{1,240}$/u),
        z:z.coerce.number().int().min(0).max(24),x:z.coerce.number().int().nonnegative(),y:z.coerce.number().int().nonnegative()}).strict().parse(request.params);
      if(p.x>=2**p.z||p.y>=2**p.z)return reply.code(400).send({error:"invalid_tile_coordinates"});
      const tile=await nationalTiles.browserTile(p.sourceId,p.revision,p.z,p.x,p.y);
      return reply.header("cache-control",tile.complete?"private, max-age=86400":"private, no-store")
        .header("x-rockdev-imagery",tile.complete?"complete":"partial").type("image/png").send(tile.bytes);
    }catch(error){if(error instanceof NationalTileError)return reply.code(error.status).header("retry-after","60").send({error:error.code});return domainError(error,reply);}
  }));
  server.get("/v4/rockdev/coverage",async(request,reply)=>authorized(request,reply,"rockdev.view",async()=>{
    if(!nationalCatalog)return reply.code(503).send({error:"map_catalog_unavailable"});
    const [controls,health]=await Promise.all([
      input.pool.query("SELECT territory,paused,priority FROM rockdev.national_processing_control ORDER BY territory"),
      input.pool.query("SELECT source_id,last_success_at,last_failure_at,failure_code,retry_after FROM rockdev.national_provider_health ORDER BY source_id LIMIT 10000")]);
    return {schemaVersion:4,contract:"topomare.rockdev.coverage.v4",catalogVersion:nationalCatalog.catalogVersion,
      coverage:nationalCatalog.coverage,controls:controls.rows,health:health.rows};
  }));
  server.get("/v4/rockdev/coverage/status",async(request,reply)=>authorized(request,reply,"rockdev.view",async()=>{
    if(!input.featureFlags?.spatialEpoch||!nationalCatalog)return reply.code(503).send({error:"map_catalog_unavailable"});
    try {
      const query=z.object({west:z.coerce.number().min(-180).max(180),south:z.coerce.number().min(-90).max(90),
        east:z.coerce.number().min(-180).max(180),north:z.coerce.number().min(-90).max(90)}).strict().partial().parse(request.query);
      const hasBounds=Object.keys(query).length>0;
      const viewport=hasBounds?CoverageViewportQuerySchema.parse(query):undefined;
      return reply.header('cache-control','private, no-store').send(await nationalCoverageStatus(input.pool,nationalCatalog.catalogVersion,viewport));
    }catch(e){return domainError(e,reply);}
  }));
  server.put("/v4/rockdev/coverage/processing/:territory",async(request,reply)=>authorized(request,reply,"rockdev.admin",async(actor)=>{
    try {
      const {territory}=z.object({territory:z.enum(["MAINLAND","MADEIRA","AZORES"])}).strict().parse(request.params);
      const command=z.object({paused:z.boolean(),priority:z.number().int().min(0).max(100)}).strict().parse(request.body);
      const result=await input.pool.query(`WITH event AS (INSERT INTO rockdev.national_processing_control_events
        (id,territory,actor_user_id,paused,priority) VALUES(gen_random_uuid(),$1,$2,$3,$4) RETURNING territory)
        UPDATE rockdev.national_processing_control SET paused=$3,priority=$4,updated_at=clock_timestamp(),updated_by=$2
        WHERE territory=(SELECT territory FROM event) RETURNING territory,paused,priority`,[territory,actor.topomareUserId,command.paused,command.priority]);
      return result.rows[0];
    }catch(error){return domainError(error,reply);}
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
        if(input.featureFlags?.discovery)await nationalAcquisition.advance();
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

  server.post("/v4/rockdev/map-packs", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        const result=await nationalMapPacks.create(actor.topomareUserId,NationalMapPackRequestSchema.parse(request.body));
        return reply.code(result.replayed?200:202).send(result.pack);
      } catch(error) {return domainError(error,reply);}
    }));
  server.get("/v4/rockdev/map-packs/:packId", async (request,reply) =>
    authorized(request,reply,"rockdev.view",async(actor)=>{
      const {packId}=z.object({packId:UuidSchema}).strict().parse(request.params);
      try{return await nationalMapPacks.read(actor.topomareUserId,packId);}catch(error){return domainError(error,reply);}
    }));
  server.get("/v4/rockdev/map-packs/:packId/file", async (request,reply) =>
    authorized(request,reply,"rockdev.view",async(actor)=>{
      const {packId}=z.object({packId:UuidSchema}).strict().parse(request.params);
      try {
        const pack=await nationalMapPacks.read(actor.topomareUserId,packId);
        if(pack.state!=="READY"||!pack.fileName)throw new RockdevMapPackError("map_pack_not_ready","The map download is not ready");
        return reply.header("content-disposition",`attachment; filename="${pack.fileName}"`)
          .header("x-accel-redirect",`/internal-rockdev-map-packs/${pack.fileName}`)
          .type("application/vnd.topomare.rockdev-map-pack").send();
      } catch(error){return domainError(error,reply);}
    }));

  registerDiscoveryRoutes({server,pool:input.pool,places,authorize:authorized,domainError,
    service:discovery,mediaGateway:input.rockdevMediaGateway,
    serviceAuthorized:request=>Boolean(input.discoveryWorker&&tokenMatches(request.headers.authorization,input.discoveryWorker.token))});

  for(const action of ["claim","evictions","removed","reacquired","failed"] as const) server.post(`/internal/v1/rockdev/dgt-raw-assets/${action}`,async(request,reply)=>
    authorized(request,reply,"rockdev.dgt.worker",async()=>{
      try{if(action==="evictions") {const b=z.object({recoverOnly:z.boolean()}).strict().parse(request.body);return await nationalRawAssets.evict(b.recoverOnly);}
      if(action==="claim") {
        z.object({}).strict().parse(request.body);
        return await nationalRawAssets.claim()??reply.code(204).send();
      }
      if(action==="removed")return await nationalRawAssets.removed(request.body);
      if(action==="reacquired")return await nationalRawAssets.reacquired(request.body);
      return await nationalRawAssets.failed(request.body);
    }catch(e){return domainError(e,reply);}
  }));
  server.get("/v5/rockdev/detector/acquisition",async(request,reply)=>authorized(request,reply,"rockdev.admin",async()=>{
    try{return await nationalAcquisition.status();}catch(e){return domainError(e,reply);}
  }));
  server.post("/v5/rockdev/detector/acquisition",async(request,reply)=>authorized(request,reply,"rockdev.admin",async actor=>{
    if(!input.featureFlags?.discovery)return reply.code(503).send({error:"discovery_disabled"});
    try{return await nationalAcquisition.start(actor.topomareUserId,request.body);}catch(e){return domainError(e,reply);}
  }));
  server.post("/v5/rockdev/detector/acquisition/retry",async(request,reply)=>authorized(request,reply,"rockdev.admin",async actor=>{
    if(!input.featureFlags?.discovery)return reply.code(503).send({error:"discovery_disabled"});
    try{return await nationalAcquisition.retry(actor.topomareUserId,z.object({planId:UuidSchema}).strict().parse(request.body).planId);}catch(e){return domainError(e,reply);}
  }));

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

  for (const placeApiVersion of [2,3] as const) {
  server.get(`/v${placeApiVersion}/rockdev/places`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        const query = RockdevPlaceTreeQuerySchema.parse(request.query);
        return currentPlaceResponse(placeApiVersion,await places.tree(
          actor.topomareUserId,
          {
            maximumDepth: query.maximumDepth,
            includeArchived: query.includeArchived,
            limit: query.limit,
            ...(query.rootPlaceId ? { rootPlaceId: query.rootPlaceId } : {}),
          },
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  for (const [name,mode] of [["children","CHILDREN"],["search","SEARCH"]] as const) {
    server.get(`/v${placeApiVersion}/rockdev/places/${name}`, async (request, reply) =>
      authorized(request,reply,"rockdev.view",async actor=>{
        if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({error:"spatial_epoch_disabled"});
        try { return await places.browse(actor.topomareUserId,mode,request.query); }
        catch(error) { return domainError(error,reply); }
      }));
  }

  server.get(`/v${placeApiVersion}/rockdev/places/viewport`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        return currentPlaceResponse(placeApiVersion,await places.viewport(
          actor.topomareUserId,
          RockdevPlaceViewportQuerySchema.parse(request.query),
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.get(`/v${placeApiVersion}/rockdev/places/parent-candidates`, async (request, reply) =>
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

  server.get(`/v${placeApiVersion}/rockdev/places/:placeId`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      reply.header("cache-control", "no-store");
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
        return currentPlaceResponse(placeApiVersion,await places.detail(actor.topomareUserId, params.placeId));
      } catch (error) { return domainError(error, reply); }
    }));

  server.get(`/v${placeApiVersion}/rockdev/places/:placeId/mergin-commands`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      reply.header("cache-control", "no-store");
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
        return await placeCommands.list(actor.topomareUserId, params.placeId, RockdevPlaceMerginCommandListQuerySchema.parse(request.query));
      } catch (error) { return domainError(error, reply); }
    }));

  server.get(`/v${placeApiVersion}/rockdev/places/:placeId/mergin-commands/:commandId`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      reply.header("cache-control", "no-store");
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        const params = PlaceCommandParamsSchema.parse(request.params);
        return await placeCommands.get(actor.topomareUserId, params.placeId, params.commandId);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v${placeApiVersion}/rockdev/places/regions`, async (request, reply) =>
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

  server.post(`/v${placeApiVersion}/rockdev/places/point-proposals`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        const proposal=RockdevPointPlaceProposalRequestSchema.parse(request.body);
        if(placeApiVersion===2&&proposal.kind!=="REGION"&&(proposal.parentPlaceId===null||("nationalCandidateId" in proposal&&proposal.nationalCandidateId)))
          return reply.code(409).send({error:"client_upgrade_required",message:"This place creation requires the v3 client"});
        const result = await places.createPointProposal(actor.topomareUserId,proposal);
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v${placeApiVersion}/rockdev/place-geometry-previews`, async (request, reply) =>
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

  server.post(`/v${placeApiVersion}/rockdev/place-geometry-previews/:previewId/confirmations`, async (request, reply) =>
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

  server.post(`/v${placeApiVersion}/rockdev/places/:parentPlaceId/boulders`, async (request, reply) =>
    authorized(request, reply, "rockdev.boulder.add", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = ParentPlaceParamsSchema.parse(request.params) as { parentPlaceId: string };
      const body = RockdevBoulderCreateV3RequestSchema.parse(request.body);
      if (body.parentPlaceId !== params.parentPlaceId) {
        return reply.code(400).send({ error: "parent_place_id_mismatch" });
      }
      try {
        const result = await places.createBoulder(actor.topomareUserId, body);
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v${placeApiVersion}/rockdev/places/:placeId/position`, async (request, reply) =>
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

  server.patch(`/v${placeApiVersion}/rockdev/places/:placeId/geometry`, async (request, reply) =>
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

  server.post(`/v${placeApiVersion}/rockdev/places/:placeId/transitions`, async (request, reply) =>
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

  server.patch(`/v${placeApiVersion}/rockdev/places/:placeId/name`, async (request, reply) =>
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

  server.delete(`/v${placeApiVersion}/rockdev/places/:placeId`, async (request, reply) =>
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

  server.get(`/v${placeApiVersion}/rockdev/places/:placeId/media`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try { return await photos.listPlaceMedia(actor.topomareUserId, params.placeId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.get(`/v${placeApiVersion}/rockdev/places/:placeId/field-projections`, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = PlaceParamsSchema.parse(request.params) as { placeId: string };
      try { return await fieldProjections.list(actor.topomareUserId, params.placeId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v${placeApiVersion}/rockdev/places/:placeId/field-projections/retries`, async (request, reply) =>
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

  }

  server.post("/v3/rockdev/places/boulders", async (request,reply)=>
    authorized(request,reply,"rockdev.boulder.add",async actor=>{
      if(!input.featureFlags?.spatialEpoch)return reply.code(503).send({error:"spatial_epoch_disabled"});
      try {
        const result=await places.createBoulder(actor.topomareUserId,RockdevBoulderCreateV3RequestSchema.parse(request.body));
        return reply.code(result.replayed?200:201).send(result);
      } catch(error){return domainError(error,reply);}
    }));

  for(const version of [2,3] as const) {
  server.post(`/v${version}/rockdev/place-promotion-snapshots`, async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      try {
        return reply.code(201).send(await promotions.createPlaceSnapshot(
          actor.topomareUserId,
          RockdevPlacePromotionV2RequestSchema.parse(request.body),version,
        ));
      } catch (error) { return domainError(error, reply); }
    }));

  server.get(`/v${version}/rockdev/place-promotion-snapshots/:snapshotId`, async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) {
        return reply.code(503).send({ error: "spatial_epoch_disabled" });
      }
      const params = SnapshotParamsSchema.parse(request.params) as { snapshotId: string };
      try { return await promotions.readPlaceSnapshot(actor.topomareUserId, params.snapshotId,version); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post(`/v${version}/rockdev/place-promotion-snapshots/:snapshotId/catalog-submission`, async (request, reply) =>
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
          rockdbCredential(credential),version,
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));






  }

  server.get("/v4/rockdev/offline/workspace", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      const query = OfflineWorkspaceQuerySchema.parse(request.query);
      try { return await offline.nationalWorkspaceManifest(actor.topomareUserId, query.projectId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.get("/v4/rockdev/offline/field-project", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try { return await offline.currentNationalFieldProject(actor.topomareUserId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v4/rockdev/offline/batches", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!input.featureFlags?.spatialEpoch) return reply.code(503).send({ error: "spatial_epoch_disabled" });
      try {
        const result = await offline.submitBatchV4(actor.topomareUserId, RockdevOfflineSyncBatchV4Schema.parse(request.body));
        return reply.code(result.replayed ? 200 : 202).send(result);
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
