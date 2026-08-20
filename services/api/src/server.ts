import { timingSafeEqual } from "node:crypto";
import {
  RockdevBoulderCreateRequestSchema,
  RockdevCatalogEvidenceRequestV1Schema,
  RockdevCatalogProposalRequestSchema,
  RockdevLineCreateRequestSchema,
  RockdevPhotoDeleteRequestSchema,
  RockdevPhotoUploadCompletionRequestSchema,
  RockdevPhotoUploadIntentRequestSchema,
  RockdevPromotionSnapshotRequestSchema,
  RockdevSiteCreateRequestSchema,
  RockdevSiteStateSchema,
  RockdevSiteTransitionRequestSchema,
  RockdevTopoStartRequestSchema,
  UuidSchema,
  type RockdevPermissionKey,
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
  RockdevCatalogEvidenceError,
  RockdevCatalogEvidenceService,
} from "./rockdev/catalog-evidence-service.js";
import type {
  RockdbRequestCredential,
  RockdevCatalogProposalSubmitter,
} from "./rockdev/catalog-proposal-boundary.js";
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
  const authorization = request.headers.authorization;
  if (authorization) return { kind: "BEARER", authorization };
  const cookie = request.headers.cookie;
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
}) {
  const server = Fastify({ logger: true, trustProxy: false, bodyLimit: 2_097_152 });
  const sites = new RockdevSiteService(input.pool, input.access);
  const photos = new RockdevPhotoService(input.pool, input.access, input.rockdevMediaGateway);
  const promotions = new RockdevPromotionService(input.pool, input.access, input.catalogProposals);
  const evidence = new RockdevCatalogEvidenceService(
    input.pool,
    input.catalogEvidenceTtlMs ?? 60_000,
  );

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

  const authorized = async <T>(
    request: FastifyRequest,
    reply: FastifyReply,
    permissionKey: RockdevPermissionKey,
    operation: (actor: RockdevActor, credential: PlatformCredential) => Promise<T>,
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
    throw error;
  };

  server.get("/health/live", async () => ({ status: "ok" }));
  server.get("/health/ready", async (_request, reply) => {
    const result = await input.pool.query<{ ready: boolean }>(`
      SELECT to_regclass('rockdev.development_sites') IS NOT NULL
         AND to_regclass('rockdev.promotion_snapshots') IS NOT NULL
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
      authorized(request, reply, "rockdev.topo.draw", async (actor) => {
        try { return await input.drawpileExternalAuth!.identity(actor.topomareUserId); }
        catch (error) {
          if (error instanceof DrawpileExternalAuthError) {
            return reply.code(error.code === "access_denied" ? 403 : 503).send({ error: error.code });
          }
          throw error;
        }
      }));
    server.post("/v1/drawpile/auth", async (request, reply) =>
      authorized(request, reply, "rockdev.topo.draw", async (actor) => {
        try { return await input.drawpileExternalAuth!.authenticate(actor.topomareUserId, request.body); }
        catch (error) {
          if (error instanceof DrawpileExternalAuthError) {
            return reply.code(error.code === "invalid_request" ? 400 :
              error.code === "access_denied" ? 403 : 503).send({ error: error.code });
          }
          throw error;
        }
      }));
  }

  return server;
}
