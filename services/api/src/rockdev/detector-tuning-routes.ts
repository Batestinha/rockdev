import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z, ZodError } from "zod";
import { UuidSchema, RockdevTuningClaimRequestSchema, RockdevTuningTrainingPageRequestSchema,
  RockdevTuningHeartbeatRequestSchema, RockdevTuningReceiptImportRequestSchema } from "@topomare/rockdev-contracts";
import { RockdevDetectorTuningError, type RockdevDetectorTuningService } from "./detector-tuning-service.js";

export function registerDetectorTuningRoutes(input: {
  server: FastifyInstance; service: RockdevDetectorTuningService; token: string; enabled: boolean;
}): void {
  const expected = Buffer.from(`Bearer ${z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u).parse(input.token)}`);
  const authorized = (request: FastifyRequest, reply: FastifyReply): boolean => {
    reply.header("cache-control", "no-store");
    const supplied = Buffer.from(request.headers.authorization ?? "");
    if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) {
      void reply.code(401).send({ error: "invalid_tuning_credential" }); return false;
    }
    return true;
  };
  const failure = (error: unknown, reply: FastifyReply) => {
    if (error instanceof ZodError) return reply.code(400).send({ error: "invalid_tuning_request" });
    if (error instanceof RockdevDetectorTuningError) return reply.code(error.code.endsWith("not_found") ? 404 : 409).send({ error: error.code });
    throw error;
  };
  input.server.get("/internal/v1/rockdev/detector-tuning/source-work", async (request, reply) => {
    if (!authorized(request, reply)) return;
    try {
      z.object({}).strict().parse(request.query);
      if (!input.enabled) return reply.code(204).send();
      const work = await input.service.nextSourceWork();
      return work ?? reply.code(204).send();
    } catch (error) { return failure(error, reply); }
  });
  input.server.post("/internal/v1/rockdev/detector-tuning/source-coverage", { bodyLimit: 16 * 1_048_576 }, async (request, reply) => {
    if (!authorized(request, reply)) return;
    try {
      z.object({}).strict().parse(request.query);
      // Completion remains available when new claims are disabled. It only
      // preserves verified source evidence and never queues a tuning cycle.
      const body = z.object({ canonicalReceipt: z.string().min(1).max(12 * 1_048_576) }).strict().parse(request.body);
      const result = await input.service.importSourceCoverage(body.canonicalReceipt);
      return reply.code(result.replayed ? 200 : 201).send(result);
    } catch (error) { return failure(error, reply); }
  });
  input.server.post("/internal/v1/rockdev/detector-tuning/claims", { bodyLimit: 4_096 }, async (request, reply) => {
    if (!authorized(request, reply)) return;
    try {
      z.object({}).strict().parse(request.query);
      const body = RockdevTuningClaimRequestSchema.parse(request.body);
      if (!input.enabled) return reply.code(204).send();
      return await input.service.claim(body) ?? reply.code(204).send();
    } catch (error) { return failure(error, reply); }
  });
  input.server.get("/internal/v1/rockdev/detector-tuning/jobs/:jobId/training", async (request, reply) => {
    if (!authorized(request, reply)) return;
    try {
      const { jobId } = z.object({ jobId: UuidSchema }).strict().parse(request.params);
      return await input.service.trainingPage(jobId, RockdevTuningTrainingPageRequestSchema.parse(request.query));
    } catch (error) { return failure(error, reply); }
  });
  input.server.post("/internal/v1/rockdev/detector-tuning/jobs/:jobId/heartbeat", { bodyLimit: 4_096 }, async (request, reply) => {
    if (!authorized(request, reply)) return;
    try {
      z.object({}).strict().parse(request.query);
      const { jobId } = z.object({ jobId: UuidSchema }).strict().parse(request.params);
      return await input.service.heartbeat(jobId, RockdevTuningHeartbeatRequestSchema.parse(request.body));
    } catch (error) { return failure(error, reply); }
  });
  input.server.post("/internal/v1/rockdev/detector-tuning/jobs/:jobId/receipts", { bodyLimit: 32 * 1_048_576 }, async (request, reply) => {
    if (!authorized(request, reply)) return;
    try {
      z.object({}).strict().parse(request.query);
      const { jobId } = z.object({ jobId: UuidSchema }).strict().parse(request.params);
      const result = await input.service.importReceipt(jobId, RockdevTuningReceiptImportRequestSchema.parse(request.body));
      return reply.code(result.replayed ? 200 : 201).send(result);
    } catch (error) { return failure(error, reply); }
  });
}
