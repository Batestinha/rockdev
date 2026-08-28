import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  DrawpileExportSourceProducerError,
  type DrawpileExportSourceProducer,
} from "./drawpile-export-source-producer.js";

const PathSchema = z
  .object({
    exportArtifactId: z.string().regex(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    ),
  })
  .strict();
const ServiceTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,512}$/u);

export interface DrawpileExportSourceRouteOptions {
  server: FastifyInstance;
  producer: Pick<DrawpileExportSourceProducer, "publish">;
  serviceToken: string;
  maximumPngBytes: number;
}

export function registerDrawpileExportSourceRoutes(
  input: DrawpileExportSourceRouteOptions,
): void {
  const serviceToken = ServiceTokenSchema.parse(input.serviceToken);
  if (
    !Number.isSafeInteger(input.maximumPngBytes) ||
    input.maximumPngBytes < 1_024 ||
    input.maximumPngBytes > 1_073_741_824
  ) {
    throw new Error("Drawpile export source maximum PNG size is invalid");
  }
  if (!input.server.hasContentTypeParser("image/png")) {
    input.server.addContentTypeParser(
      "image/png",
      { parseAs: "buffer", bodyLimit: input.maximumPngBytes },
      (_request, body, done) => done(null, body),
    );
  }

  input.server.put("/internal/v1/drawpile-export-source/:exportArtifactId", {
    bodyLimit: input.maximumPngBytes,
    onRequest: async (request, reply) => {
      if (!tokenMatches(request, serviceToken)) {
        return reply.code(401).send({ error: "service_authentication_required" });
      }
    },
  }, async (request, reply) => {
    reply.header("cache-control", "no-store");
    const path = PathSchema.parse(request.params);
    const declaredLength = request.headers["content-length"];
    if (
      request.headers["content-type"] !== "image/png" ||
      typeof declaredLength !== "string" ||
      !/^[1-9][0-9]*$/u.test(declaredLength) ||
      !Buffer.isBuffer(request.body) ||
      Number(declaredLength) !== request.body.length
    ) {
      return reply.code(422).send({ error: "source_bytes_rejected" });
    }
    try {
      const receipt = await input.producer.publish(path.exportArtifactId, request.body);
      return reply.code(200).send(receipt);
    } catch (error) {
      if (!(error instanceof DrawpileExportSourceProducerError)) throw error;
      const status = error.code === "artifact_not_found" ? 404
        : error.code === "source_bytes_conflict" ||
            error.code === "artifact_not_publishable" ||
            error.code === "publication_conflict" ||
            error.code === "gateway_binding_rejected" ? 409
          : 503;
      return reply.code(status).send({ error: error.code });
    }
  });
}

function tokenMatches(request: FastifyRequest, expectedToken: string): boolean {
  const authorization = request.headers.authorization;
  if (!authorization?.startsWith("Bearer ")) return false;
  const actual = Buffer.from(authorization.slice(7), "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
