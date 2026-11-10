import { DrawpileRevisionRefusedError } from "./command-agent.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { DrawingRevisionRequestSchema } from "@topomare/rockdev-contracts";
import Fastify, { LogController, type FastifyInstance, type FastifyRequest } from "fastify";
import { ZodError } from "zod";
import type { DrawingRevisionProducerService } from "./revision-producer.js";
import { DrawpileExportVerificationError } from "./verifier.js";

export function createDrawingRevisionProducerServer(input: {
  serviceToken: string;
  producer: Pick<DrawingRevisionProducerService, "reconcile">;
  requestTimeoutMs: number;
}): FastifyInstance {
  const server = Fastify({
    logger: false,
    bodyLimit: 2_097_152,
    logController: new LogController({ disableRequestLogging: true }),
    requestTimeout: input.requestTimeoutMs,
  });
  server.addHook("onSend", async (_request, reply, payload) => {
    reply.header("cache-control", "no-store");
    reply.header("content-security-policy", "default-src 'none'");
    reply.header("referrer-policy", "no-referrer");
    reply.header("x-content-type-options", "nosniff");
    return payload;
  });
  server.get("/healthz", async () => ({ status: "ready" }));
  server.post("/v1/drawing-revisions/reconcile", {
    onRequest: authorize(input.serviceToken),
  }, async (request, reply) => {
    if (request.headers["content-type"] !== "application/json") {
      return reply.code(415).send({ error: "unsupported_media_type" });
    }
    const revision = DrawingRevisionRequestSchema.parse(request.body);
    if (request.headers["idempotency-key"] !== revision.idempotencyKey) {
      return reply.code(409).send({ error: "idempotency_conflict" });
    }
    return reply.send(await input.producer.reconcile(revision));
  });
  server.setErrorHandler(async (error, _request, reply) => {
    if ((error as { statusCode?: unknown }).statusCode === 401) {
      reply.header("www-authenticate", "Bearer");
      return reply.code(401).send({ error: "unauthorized" });
    }
    if (error instanceof ZodError) return reply.code(400).send({ error: "invalid_request" });
    const drawing = (_request.body as { drawingDocumentId?: unknown } | undefined)?.drawingDocumentId;
    if (error instanceof DrawpileRevisionRefusedError) {
      process.stderr.write(JSON.stringify({ event: "drawing_revision_refused", step: error.step, code: error.code,
        drawingDocumentId: error.drawingDocumentId }) + "\n");
      return reply.code(422).send({ error: "revision_refused", code: error.code });
    }
    process.stderr.write(JSON.stringify({ event: "drawing_revision_producer_failure",
      error: error instanceof Error ? error.message : "unknown_error",
      ...(typeof drawing === "string" ? { drawingDocumentId: drawing } : {}),
      // The verifier's message is generic; its code names the check that failed.
      ...(error instanceof DrawpileExportVerificationError ? { failureCode: error.failureCode } : {}),
      ...(error instanceof Error && !error.message ? { errorName: error.name } : {}) }) + "\n");
    return reply.code(503).send({ error: "revision_producer_unavailable" });
  });
  return server;
}

function authorize(token: string): (request: FastifyRequest) => Promise<void> {
  const expected = createHash("sha256").update(`Bearer ${token}`).digest();
  return async (request) => {
    const actual = createHash("sha256")
      .update(typeof request.headers.authorization === "string" ? request.headers.authorization : "")
      .digest();
    if (!timingSafeEqual(actual, expected)) {
      const error = new Error("unauthorized") as Error & { statusCode: number };
      error.statusCode = 401;
      throw error;
    }
  };
}
