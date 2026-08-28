import { createHmac, timingSafeEqual } from "node:crypto";
import { DrawpileLayerIdSchema, Sha256Schema, UuidSchema } from "@topomare/rockdev-contracts";
import Fastify, { LogController, type FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { RecordingProviderConfig } from "./recording-provider-config.js";

const MAXIMUM_RECORDING_BYTES = 33_554_432;
const AUTHORIZATION_TTL_MS = 120_000;
const RequestSchema = z.object({
  schemaVersion: z.literal(1),
  contributionId: UuidSchema,
  sha256: Sha256Schema,
  byteSize: z.number().int().min(1).max(MAXIMUM_RECORDING_BYTES),
}).strict();
const AuthorizationParametersSchema = z.object({ contributionId: UuidSchema }).strict();
const ReadParametersSchema = z.object({ sha256: Sha256Schema }).strict();
const ReadQuerySchema = z.object({
  contributionId: UuidSchema,
  byteSize: z.coerce.number().int().min(1).max(MAXIMUM_RECORDING_BYTES),
  expiresAt: z.string().datetime({ offset: true }),
  cap: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
}).strict();

interface RecordingRow {
  contribution_id: string;
  sha256: string;
  byte_size: string;
  mime_type: string;
  bytes: Buffer;
  drawpile_layer_id: string | null;
}

export function createRecordingProviderServer(input: {
  config: Pick<RecordingProviderConfig,
    "serviceToken" | "capabilityHmac" | "tlsKey" | "tlsCertificate" | "publicOrigin">;
  pool: Pool;
  now?: () => number;
}): FastifyInstance {
  const now = input.now ?? Date.now;
  const server = Fastify({
    logger: false,
    logController: new LogController({ disableRequestLogging: true }),
    bodyLimit: 16_384,
    requestTimeout: 30_000,
    https: { key: input.config.tlsKey, cert: input.config.tlsCertificate, minVersion: "TLSv1.3" },
  });
  server.server.maxConnections = 32;
  server.addHook("onSend", async (_request, reply, payload) => {
    reply.header("cache-control", "no-store");
    reply.header("x-content-type-options", "nosniff");
    reply.header("content-security-policy", "default-src 'none'");
    return payload;
  });

  server.get("/healthz", async (_request, reply) => {
    try {
      const role = await input.pool.query<{ role: string }>("SELECT current_user AS role");
      return role.rows[0]?.role === "rockdev_recording_provider"
        ? reply.code(200).send({ status: "ready" })
        : reply.code(503).send({ status: "not_ready" });
    } catch {
      return reply.code(503).send({ status: "not_ready" });
    }
  });

  server.post("/v1/contributions/:contributionId/read-authorizations", async (request, reply) => {
    if (!matchesToken(request.headers.authorization, input.config.serviceToken)) {
      return reply.code(401).send({ error: "unauthorized" });
    }
    const parameters = AuthorizationParametersSchema.safeParse(request.params);
    const body = RequestSchema.safeParse(request.body);
    if (!parameters.success || !body.success ||
        parameters.data.contributionId !== body.data.contributionId) {
      return reply.code(400).send({ error: "invalid_request" });
    }
    const row = await findRecording(input.pool, body.data.contributionId);
    if (!row || row.sha256 !== body.data.sha256 || Number(row.byte_size) !== body.data.byteSize) {
      return reply.code(404).send({ error: "recording_not_found" });
    }
    const expiresAt = new Date(now() + AUTHORIZATION_TTL_MS).toISOString();
    const cap = capability(input.config.capabilityHmac, {
      contributionId: row.contribution_id,
      sha256: row.sha256,
      byteSize: Number(row.byte_size),
      expiresAt,
    });
    const url = new URL(`/v1/recordings/${row.sha256}`, input.config.publicOrigin);
    url.searchParams.set("contributionId", row.contribution_id);
    url.searchParams.set("byteSize", row.byte_size);
    url.searchParams.set("expiresAt", expiresAt);
    url.searchParams.set("cap", cap);
    return reply.code(200).send({
      schemaVersion: 1,
      contributionId: row.contribution_id,
      sha256: row.sha256,
      byteSize: Number(row.byte_size),
      url: url.toString(),
      expiresAt,
    });
  });

  server.get("/v1/recordings/:sha256", async (request, reply) => {
    const parameters = ReadParametersSchema.safeParse(request.params);
    const query = ReadQuerySchema.safeParse(request.query);
    if (!parameters.success || !query.success) {
      return reply.code(400).send({ error: "invalid_request" });
    }
    const expires = Date.parse(query.data.expiresAt);
    if (!Number.isFinite(expires) || expires <= now() || expires > now() + AUTHORIZATION_TTL_MS) {
      return reply.code(410).send({ error: "authorization_expired" });
    }
    const expected = capability(input.config.capabilityHmac, {
      contributionId: query.data.contributionId,
      sha256: parameters.data.sha256,
      byteSize: query.data.byteSize,
      expiresAt: query.data.expiresAt,
    });
    if (!safeEqual(query.data.cap, expected)) {
      return reply.code(404).send({ error: "recording_not_found" });
    }
    const row = await findRecording(input.pool, query.data.contributionId);
    if (!row || row.sha256 !== parameters.data.sha256 ||
        Number(row.byte_size) !== query.data.byteSize || row.bytes.length !== query.data.byteSize) {
      return reply.code(404).send({ error: "recording_not_found" });
    }
    reply.header("content-type", "application/x-drawpile-recording");
    reply.header("content-length", String(row.bytes.length));
    return reply.code(200).send(row.bytes);
  });
  return server;
}

async function findRecording(pool: Pool, contributionId: string): Promise<RecordingRow | undefined> {
  const result = await pool.query<RecordingRow>(`
    SELECT object.contribution_id,
           object.sha256, object.byte_size::text, object.mime_type, object.bytes,
           object.drawpile_layer_id::text
    FROM rockdev.recording_provider_objects AS object
    WHERE object.contribution_id = $1
  `, [UuidSchema.parse(contributionId)]);
  const row = result.rows[0];
  if (!row || !Buffer.isBuffer(row.bytes) || row.drawpile_layer_id !== null ||
      !Sha256Schema.safeParse(row.sha256).success ||
      !DrawpileLayerIdSchema.nullable().safeParse(
        row.drawpile_layer_id === null ? null : Number(row.drawpile_layer_id),
      ).success) return undefined;
  return row;
}

function capability(key: Buffer, input: {
  contributionId: string; sha256: string; byteSize: number; expiresAt: string;
}): string {
  return createHmac("sha256", key).update(
    `ROCKDEV_RECORDING_READ_V1\n${input.contributionId}\n${input.sha256}\n` +
      `${input.byteSize}\n${input.expiresAt}\n`,
    "utf8",
  ).digest("base64url");
}

function matchesToken(header: string | undefined, expected: string): boolean {
  return typeof header === "string" && header.startsWith("Bearer ") &&
    safeEqual(header.slice(7), expected);
}

function safeEqual(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left, "utf8");
  const rightBytes = Buffer.from(right, "utf8");
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}
