import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  RockdevBoulderCreateRequestSchema,
  RockdevCatalogEvidenceRequestV1Schema,
  RockdevCatalogProposalRequestSchema,
  RockdevDrawingExportRequestSchema,
  RockdevDetectorActivationRequestSchema,
  RockdevDetectorCandidateKindSchema,
  RockdevDetectorCandidateReviewV2RequestSchema,
  RockdevDetectorCandidateReviewRequestSchema,
  RockdevDetectorCandidateStatusSchema,
  RockdevDetectorCandidateAdjudicationRequestSchema,
  RockdevDetectorContinuationRequestSchema,
  RockdevDetectorCorrectionRequestSchema,
  RockdevDetectorEvidenceCompletionRequestSchema,
  RockdevDetectorEvidenceIntentRequestSchema,
  RockdevDetectorFeatureBatchSchema,
  RockdevDetectorJobEventSchema,
  RockdevDetectorModelPublicationSchema,
  RockdevDetectorRunImportV1Schema,
  RockdevDetectorRunImportV2Schema,
  RockdevDetectorSourceApprovalV2RequestSchema,
  RockdevDetectorSourceApprovalRequestSchema,
  RockdevDetectorSourceRegistrationSchema,
  RockdevFieldAssignmentCreateRequestSchema,
  RockdevFieldAssignmentRevokeRequestSchema,
  RockdevLineCreateRequestSchema,
  RockdevOfflineSyncBatchV1Schema,
  RockdevPhotoDeleteRequestSchema,
  RockdevPhotoUploadCompletionRequestSchema,
  RockdevPhotoUploadIntentRequestSchema,
  RockdevPortableMapPackCreateRequestSchema,
  RockdevPromotionSnapshotRequestSchema,
  RockdevSiteCreateRequestSchema,
  RockdevSiteStateSchema,
  RockdevSiteTransitionRequestSchema,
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
  RockdevDetectorError,
  RockdevDetectorService,
} from "./rockdev/detector-service.js";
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
  type RockdevOfflineMapSource,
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
import {
  RockdevSiteService,
  RockdevSiteWorkflowError,
} from "./rockdev/site-service.js";

const IdParamsSchema = (key: string) => z.object({ [key]: UuidSchema }).strict();
const SiteParamsSchema = IdParamsSchema("siteId");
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
const OfflineWorkspaceQuerySchema = z.object({
  projectId: z.string().trim().min(1).max(255).default("rockdev-field"),
}).strict();
const DetectionProvenanceQuerySchema = z.object({
  siteIds: z.string().trim().min(1).max(7_399),
}).strict().transform((query, context) => {
  const values = query.siteIds.split(",");
  if (values.length > 200 || new Set(values).size !== values.length) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["siteIds"],
      message: "siteIds must contain at most 200 unique UUIDs",
    });
    return z.NEVER;
  }
  const parsed = z.array(UuidSchema).safeParse(values);
  if (!parsed.success) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["siteIds"],
      message: "siteIds must be a comma-separated UUID list",
    });
    return z.NEVER;
  }
  return parsed.data;
});
const DetectorCandidateQuerySchema = z.object({
  west: z.coerce.number().min(-180).max(180),
  south: z.coerce.number().min(-90).max(90),
  east: z.coerce.number().min(-180).max(180),
  north: z.coerce.number().min(-90).max(90),
  kind: RockdevDetectorCandidateKindSchema.optional(),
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

const SiteListQuerySchema = z
  .object({
    q: z.string().trim().max(240).default(""),
    state: RockdevSiteStateSchema.optional(),
    west: z.coerce.number().min(-180).max(180).optional(),
    south: z.coerce.number().min(-90).max(90).optional(),
    east: z.coerce.number().min(-180).max(180).optional(),
    north: z.coerce.number().min(-90).max(90).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict()
  .superRefine((query, context) => {
    const count = [query.west, query.south, query.east, query.north]
      .filter((value) => value !== undefined).length;
    if (count !== 0 && count !== 4) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "all map bounds are required" });
    }
    if (query.west !== undefined && query.east !== undefined && query.west >= query.east) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["east"], message: "east must exceed west" });
    }
    if (query.south !== undefined && query.north !== undefined && query.south >= query.north) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["north"], message: "north must exceed south" });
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
  offlineMapSource?: RockdevOfflineMapSource;
  mapCatalog?: RockdevMapCatalog;
  detectorImport?: { token: string; subjectUserId: string };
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
  const sites = new RockdevSiteService(input.pool, input.access);
  const photos = new RockdevPhotoService(input.pool, input.access, input.rockdevMediaGateway);
  const promotions = new RockdevPromotionService(input.pool, input.access, input.catalogProposals);
  const drawingExports = new RockdevDrawingExportService(input.pool);
  const evidence = new RockdevCatalogEvidenceService(
    input.pool,
    input.catalogEvidenceTtlMs ?? 60_000,
  );
  const offline = new RockdevOfflineFieldService(
    input.pool,
    input.access,
    input.offlineMapSource,
    input.mapCatalog,
  );
  const detector = input.detectorImport
    ? new RockdevDetectorService(input.pool, input.detectorImport.subjectUserId)
    : undefined;
  const operationalDetector = input.detectorImport
    ? new RockdevOperationalDetectorService(
        input.pool,
        input.detectorImport.subjectUserId,
        input.rockdevMediaGateway,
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
    if (error instanceof RockdevSiteWorkflowError) {
      const status = error.code === "permission_denied" ? 403
        : error.code === "site_not_found" ? 404
          : error.code === "invalid_transition" ? 400 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevPhotoPolicyError) {
      const status = error.code === "permission_denied" || error.code === "not_photo_uploader" ||
        error.code === "photo_frozen" || error.code === "upload_not_owned" ? 403
        : error.code.endsWith("_not_found") ? 404
          : error.code === "media_gateway_unavailable" ? 503 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevPromotionError) {
      const status = error.code === "permission_denied" ? 403
        : error.code === "site_not_found" || error.code === "snapshot_not_found" ? 404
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
          : error.code === "account_unavailable" || error.code === "project_unavailable" ? 503
            : error.code === "object_integrity_mismatch" ? 422 : 409;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof RockdevDetectorError) {
      const status = error.code.endsWith("_not_found") ? 404
        : error.code === "manifest_integrity_mismatch" ? 422 : 409;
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
    throw error;
  };

  server.get("/health/live", async () => ({ status: "ok" }));
  server.get("/health/ready", async (_request, reply) => {
    const result = await input.pool.query<{ ready: boolean }>(`
      SELECT to_regclass('rockdev.development_sites') IS NOT NULL
         AND to_regclass('rockdev.promotion_snapshots') IS NOT NULL
         AND to_regclass('rockdev.mergin_browser_session_handoffs') IS NOT NULL
         AND to_regclass('rockdev.geospatial_source_releases') IS NOT NULL
         AND to_regclass('rockdev.detector_runs') IS NOT NULL
         AND to_regclass('rockdev.detector_source_registrations') IS NOT NULL
         AND to_regclass('rockdev.detector_evidence_retention_ledger') IS NOT NULL
         AND to_regclass('rockdev.detector_job_publications') IS NOT NULL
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

  server.get("/v1/rockdev/map-catalog", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async () => {
      if (!input.mapCatalog) {
        return reply.code(503).send({ error: "map_catalog_unavailable" });
      }
      return input.mapCatalog;
    }));

  server.post("/v1/rockdev/map-packs", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      try {
        const result = await mapPacks.create(
          actor.topomareUserId,
          RockdevPortableMapPackCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 202).send(result.pack);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/map-packs/:packId", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const params = z.object({ packId: UuidSchema }).strict().parse(request.params);
      try { return await mapPacks.read(actor.topomareUserId, params.packId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/map-packs/:packId/file", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const params = z.object({ packId: UuidSchema }).strict().parse(request.params);
      try {
        const file = await mapPacks.authorizeFile(actor.topomareUserId, params.packId);
        reply
          .header("content-disposition", `attachment; filename=\"${file.fileName}\"`)
          .header("x-accel-redirect", `/internal-rockdev-map-packs/${file.fileName}`)
          .type("application/vnd.pmtiles");
        return reply.send();
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/detection-provenance", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async () => {
      if (!detector) return reply.code(503).send({ error: "detector_unavailable" });
      try {
        return await detector.provenance(DetectionProvenanceQuerySchema.parse(request.query));
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/detector-status", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async () => {
      if (!operationalDetector) {
        return reply.code(503).send({ error: "detector_unavailable" });
      }
      try { return await operationalDetector.status(); }
      catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/detector-candidates", async (request, reply) =>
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

  server.post("/v1/rockdev/detector-candidates/:candidateId/evidence-uploads", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!operationalDetector) {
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

  server.post("/v1/rockdev/detector-evidence-uploads/:uploadId/complete", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!operationalDetector) {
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

  server.post("/v2/rockdev/detector-reviews", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!operationalDetector) {
        return reply.code(503).send({ error: "detector_unavailable" });
      }
      try {
        const result = await operationalDetector.reviewCandidate(
          actor.topomareUserId,
          RockdevDetectorCandidateReviewV2RequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/detector-sources", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async () => {
      if (!operationalDetector) {
        return reply.code(503).send({ error: "detector_unavailable" });
      }
      try { return await operationalDetector.listSources(); }
      catch (error) { return domainError(error, reply); }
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

  server.post("/v1/rockdev/detector-corrections", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!operationalDetector) {
        return reply.code(503).send({ error: "detector_unavailable" });
      }
      try {
        const result = await operationalDetector.correctLabel(
          actor.topomareUserId,
          RockdevDetectorCorrectionRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/detector-activations", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!detector) return reply.code(503).send({ error: "detector_unavailable" });
      try {
        const result = await detector.activate(
          actor.topomareUserId,
          RockdevDetectorActivationRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/detector-source-approvals", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!detector) return reply.code(503).send({ error: "detector_unavailable" });
      try {
        const result = await detector.approveSource(
          actor.topomareUserId,
          RockdevDetectorSourceApprovalRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/detector-runs/:runId/continuations", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!detector) return reply.code(503).send({ error: "detector_unavailable" });
      const params = z.object({ runId: UuidSchema }).strict().parse(request.params);
      try {
        return await detector.continueRun(
          actor.topomareUserId,
          params.runId,
          RockdevDetectorContinuationRequestSchema.parse(request.body),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/detector-reviews", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!detector) return reply.code(503).send({ error: "detector_unavailable" });
      try {
        const result = await detector.reviewCandidate(
          actor.topomareUserId,
          RockdevDetectorCandidateReviewRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/detector-review-queue", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      if (!detector) return reply.code(503).send({ error: "detector_unavailable" });
      const query = z.object({ limit: z.coerce.number().int().min(1).max(100).default(25) })
        .strict().parse(request.query);
      try { return await detector.reviewQueue(actor.topomareUserId, query.limit); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/detector-adjudications", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      if (!detector) return reply.code(503).send({ error: "detector_unavailable" });
      try {
        const result = await detector.adjudicateCandidate(
          actor.topomareUserId,
          RockdevDetectorCandidateAdjudicationRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/internal/v1/rockdev/detector-sources", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport || !operationalDetector) {
      return reply.code(503).send({ error: "detector_unavailable" });
    }
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    try {
      const result = await operationalDetector.registerSource(
        RockdevDetectorSourceRegistrationSchema.parse(request.body),
      );
      return reply.code(result.replayed ? 200 : 201).send(result);
    } catch (error) { return domainError(error, reply); }
  });

  server.post("/internal/v1/rockdev/detector-feature-batches", {
    bodyLimit: 8_388_608,
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport || !operationalDetector) {
      return reply.code(503).send({ error: "detector_unavailable" });
    }
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    try {
      const result = await operationalDetector.importFeatureBatch(
        RockdevDetectorFeatureBatchSchema.parse(request.body),
      );
      return reply.code(result.replayed ? 200 : 202).send(result);
    } catch (error) { return domainError(error, reply); }
  });

  server.post("/internal/v1/rockdev/detector-job-events", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport || !operationalDetector) {
      return reply.code(503).send({ error: "detector_unavailable" });
    }
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    try {
      const result = await operationalDetector.recordJobEvent(
        RockdevDetectorJobEventSchema.parse(request.body),
      );
      return reply.code(result.replayed ? 200 : 201).send(result);
    } catch (error) { return domainError(error, reply); }
  });

  server.get("/internal/v1/rockdev/detector-training-snapshots/latest", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport || !operationalDetector) {
      return reply.code(503).send({ error: "detector_unavailable" });
    }
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    try {
      const snapshot = await operationalDetector.latestTrainingSnapshot();
      return snapshot ?? reply.code(404).send({ error: "snapshot_not_found" });
    } catch (error) { return domainError(error, reply); }
  });

  server.get("/internal/v1/rockdev/detector-training-snapshots/:snapshotId", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport || !operationalDetector) {
      return reply.code(503).send({ error: "detector_unavailable" });
    }
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    const params = z.object({ snapshotId: UuidSchema }).strict().parse(request.params);
    const query = z.object({ cursor: z.coerce.number().int().min(0).default(0) })
      .strict().parse(request.query);
    try {
      return await operationalDetector.trainingSnapshot(params.snapshotId, query.cursor);
    } catch (error) { return domainError(error, reply); }
  });

  server.get("/internal/v1/rockdev/detector-jobs/next", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport || !operationalDetector) {
      return reply.code(503).send({ error: "detector_unavailable" });
    }
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    try {
      const publication = await operationalDetector.nextPublishedJob();
      return publication ?? reply.code(204).send();
    } catch (error) { return domainError(error, reply); }
  });

  server.get("/internal/v1/rockdev/detector-rollout-evidence", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport || !operationalDetector) {
      return reply.code(503).send({ error: "detector_unavailable" });
    }
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    try { return await operationalDetector.rolloutEvidence(); }
    catch (error) { return domainError(error, reply); }
  });

  server.post("/internal/v1/rockdev/detector-models", async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport || !operationalDetector) {
      return reply.code(503).send({ error: "detector_unavailable" });
    }
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    try {
      const result = await operationalDetector.publishModel(
        RockdevDetectorModelPublicationSchema.parse(request.body),
      );
      return reply.code(result.replayed ? 200 : 201).send(result);
    } catch (error) { return domainError(error, reply); }
  });

  server.post("/internal/v1/rockdev/detector-runs", {
    bodyLimit: 16_777_216,
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    if (!input.detectorImport || !detector) {
      return reply.code(503).send({ error: "detector_unavailable" });
    }
    if (!tokenMatches(request.headers.authorization, input.detectorImport.token)) {
      return reply.code(401).send({ error: "invalid_service_credential" });
    }
    try {
      const version = z.object({ schemaVersion: z.number().int() }).passthrough()
        .parse(request.body).schemaVersion;
      const result = await detector.importRun(
        version === 2
          ? RockdevDetectorRunImportV2Schema.parse(request.body)
          : RockdevDetectorRunImportV1Schema.parse(request.body),
      );
      return reply.code(result.replayed ? 200 : 202).send(result);
    } catch (error) { return domainError(error, reply); }
  });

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

  server.get("/v1/rockdev/sites", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const query = SiteListQuerySchema.parse(request.query);
      try {
        return await sites.list(actor.topomareUserId, {
          query: query.q,
          ...(query.state ? { state: query.state } : {}),
          ...(query.west !== undefined ? {
            bounds: { west: query.west, south: query.south!, east: query.east!, north: query.north! },
          } : {}),
          limit: query.limit,
          offset: query.offset,
        });
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/offline/workspace", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const query = OfflineWorkspaceQuerySchema.parse(request.query);
      try { return await offline.workspaceManifest(actor.topomareUserId, query.projectId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.get("/v2/rockdev/offline/workspace", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const query = OfflineWorkspaceQuerySchema.parse(request.query);
      try { return await offline.workspaceManifestV2(actor.topomareUserId, query.projectId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/offline/batches", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      try {
        const result = await offline.submitBatch(
          actor.topomareUserId,
          RockdevOfflineSyncBatchV1Schema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 202).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.put("/v1/rockdev/offline/batches/:batchId/objects/:objectId", {
    bodyLimit: 33_554_432,
  }, async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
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

  server.get("/v1/rockdev/offline/batches/:batchId", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const params = OfflineBatchParamsSchema.parse(request.params) as { batchId: string };
      try { return await offline.status(actor.topomareUserId, params.batchId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/field-assignments", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      try {
        const result = await offline.createAssignment(
          actor.topomareUserId,
          RockdevFieldAssignmentCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/field-assignments/:assignmentId/revoke", async (request, reply) =>
    authorized(request, reply, "rockdev.admin", async (actor) => {
      const params = FieldAssignmentParamsSchema.parse(request.params) as { assignmentId: string };
      try {
        return await offline.revokeAssignment(
          actor.topomareUserId,
          params.assignmentId,
          RockdevFieldAssignmentRevokeRequestSchema.parse(request.body),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/sites", async (request, reply) =>
    authorized(request, reply, "rockdev.location.create", async (actor) => {
      try {
        const result = await sites.create(
          actor.topomareUserId,
          RockdevSiteCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/sites/:siteId/transitions", async (request, reply) =>
    authorized(request, reply, "rockdev.location.transition", async (actor) => {
      const params = SiteParamsSchema.parse(request.params) as { siteId: string };
      try {
        return await sites.transition(
          actor.topomareUserId,
          params.siteId,
          RockdevSiteTransitionRequestSchema.parse(request.body),
        );
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/sites/:siteId/media", async (request, reply) =>
    authorized(request, reply, "rockdev.view", async (actor) => {
      const params = SiteParamsSchema.parse(request.params) as { siteId: string };
      try { return await photos.listSiteMedia(actor.topomareUserId, params.siteId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/sites/:siteId/boulders", async (request, reply) =>
    authorized(request, reply, "rockdev.boulder.add", async (actor) => {
      const params = SiteParamsSchema.parse(request.params) as { siteId: string };
      try {
        const result = await photos.createBoulder(
          actor.topomareUserId,
          params.siteId,
          RockdevBoulderCreateRequestSchema.parse(request.body),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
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

  server.get("/v1/rockdev/sites/:siteId/promotion-readiness", async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor) => {
      const params = SiteParamsSchema.parse(request.params) as { siteId: string };
      try { return await promotions.readiness(actor.topomareUserId, params.siteId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/sites/:siteId/promotion-status", async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor) => {
      const params = SiteParamsSchema.parse(request.params) as { siteId: string };
      try { return await promotions.latestStatus(actor.topomareUserId, params.siteId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/sites/:siteId/promotion-snapshots", async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor) => {
      const params = SiteParamsSchema.parse(request.params) as { siteId: string };
      try {
        const result = await promotions.createSnapshot(
          actor.topomareUserId,
          params.siteId,
          RockdevPromotionSnapshotRequestSchema.parse(request.body),
        );
        return reply.code(result.created ? 201 : 200).send(result);
      } catch (error) { return domainError(error, reply); }
    }));

  server.get("/v1/rockdev/promotion-snapshots/:snapshotId", async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor) => {
      const params = SnapshotParamsSchema.parse(request.params) as { snapshotId: string };
      try { return await promotions.status(actor.topomareUserId, params.snapshotId); }
      catch (error) { return domainError(error, reply); }
    }));

  server.post("/v1/rockdev/promotion-snapshots/:snapshotId/catalog-submission", async (request, reply) =>
    authorized(request, reply, "rockdev.curate", async (actor, credential) => {
      const params = SnapshotParamsSchema.parse(request.params) as { snapshotId: string };
      try {
        const result = await promotions.submitSnapshot(
          actor.topomareUserId,
          params.snapshotId,
          RockdevCatalogProposalRequestSchema.parse(request.body),
          rockdbCredential(credential),
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      } catch (error) { return domainError(error, reply); }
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
    server.post("/v1/rockdev/drawpile-identities/:userId", async (request, reply) =>
      authorized(request, reply, "rockdev.admin", async (actor, credential) => {
        if (credential.kind !== "BROWSER_SESSION") {
          return reply.code(403).send({ error: "browser_session_required" });
        }
        const params = DrawpileIdentityParamsSchema.parse(request.params) as { userId: string };
        const result = await input.drawpileExternalAuth!.provisionIdentity(
          params.userId,
          actor.topomareUserId,
        );
        return reply.code(result.replayed ? 200 : 201).send(result);
      }));
  }

  return server;
}
