import { z } from "zod";
import { withOperationDeadline } from "./operation-deadline.js";

const JwtSchema = z.string().regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/u).min(32).max(8_192);
const ClientIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/u);
const OAuthResponseSchema = z.object({
  access_token: JwtSchema,
  token_type: z.string().transform((value) => value.toLowerCase()).pipe(z.literal("bearer")),
  expires_in: z.number().int().min(30).max(86_400),
}).passthrough();
const JwtHeaderSchema = z.object({ alg: z.literal("RS256") }).passthrough();
const JwtPayloadSchema = z.object({
  iss: z.string().url(),
  aud: z.union([z.string(), z.array(z.string()).min(1)]),
  exp: z.number().int().positive(),
  iat: z.number().int().positive(),
  nbf: z.number().int().positive().optional(),
  azp: z.string().optional(),
  client_id: z.string().optional(),
}).passthrough();

function exactSecureUrl(value: string, label: string): string {
  const url = new URL(value);
  const privateHttp = url.protocol === "http:" && (
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname.toLowerCase()) ||
    /^[a-z][a-z0-9-]{0,62}$/u.test(url.hostname)
  );
  if (
    (url.protocol !== "https:" && !privateHttp) ||
    url.username || url.password || url.search || url.hash ||
    value !== url.toString().replace(/\/$/u, "")
  ) {
    throw new Error(`${label} must be one exact credential-free HTTPS URL`);
  }
  return value;
}

function decodeJwtPart(value: string): unknown {
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw new Error("JWT uses non-canonical base64url");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

async function boundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
  if (contentType !== "application/json") throw new Error("OAuth response is not JSON");
  const length = response.headers.get("content-length");
  if (length && (!/^[1-9][0-9]*$/u.test(length) || Number(length) > 65_536)) {
    throw new Error("OAuth response length is invalid");
  }
  const cancelBody = () => {
    void response.body?.cancel(signal.reason).catch(() => undefined);
  };
  signal.addEventListener("abort", cancelBody, { once: true });
  let body: Buffer;
  try {
    body = Buffer.from(await response.arrayBuffer());
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", cancelBody);
  }
  if (body.length === 0 || body.length > 65_536) throw new Error("OAuth response size is invalid");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
}

export interface PlatformServiceTokenProviderOptions {
  issuer: string;
  clientId: string;
  readClientSecret: () => Promise<string>;
  timeoutMs?: number;
  maximumCacheMs?: number;
  fetchImplementation?: typeof fetch;
  now?: () => Date;
}

export class PlatformClientCredentialsTokenProvider {
  readonly #issuer: string;
  readonly #tokenEndpoint: string;
  readonly #clientId: string;
  readonly #readClientSecret: () => Promise<string>;
  readonly #timeoutMs: number;
  readonly #maximumCacheMs: number;
  readonly #fetch: typeof fetch;
  readonly #now: () => Date;
  #cached: { token: string; refreshAt: number } | undefined;
  #inflight: Promise<string> | undefined;

  constructor(options: PlatformServiceTokenProviderOptions) {
    this.#issuer = exactSecureUrl(options.issuer, "Platform OIDC issuer");
    this.#tokenEndpoint = exactSecureUrl(
      `${this.#issuer}/protocol/openid-connect/token`,
      "derived Platform OIDC token endpoint",
    );
    this.#clientId = ClientIdSchema.parse(options.clientId);
    this.#readClientSecret = options.readClientSecret;
    this.#timeoutMs = options.timeoutMs ?? 5_000;
    this.#maximumCacheMs = options.maximumCacheMs ?? 300_000;
    this.#fetch = options.fetchImplementation ?? fetch;
    this.#now = options.now ?? (() => new Date());
    if (!Number.isInteger(this.#timeoutMs) || this.#timeoutMs < 250 || this.#timeoutMs > 30_000) {
      throw new Error("Platform OAuth timeout must be from 250 to 30000 milliseconds");
    }
    if (!Number.isInteger(this.#maximumCacheMs) || this.#maximumCacheMs < 5_000 || this.#maximumCacheMs > 300_000) {
      throw new Error("Platform OAuth cache bound must be from 5000 to 300000 milliseconds");
    }
  }

  async token(): Promise<string> {
    const now = this.#now().getTime();
    if (this.#cached && now < this.#cached.refreshAt) return this.#cached.token;
    this.#inflight ??= this.#refresh().finally(() => { this.#inflight = undefined; });
    return this.#inflight;
  }

  async #refresh(): Promise<string> {
    return withOperationDeadline(this.#timeoutMs, async (signal) => {
      const secret = z.string().regex(/^[A-Za-z0-9._~-]{32,4096}$/u).parse(
        await this.#readClientSecret(),
      );
      signal.throwIfAborted();
      const body = new URLSearchParams({
        grant_type: "client_credentials",
        client_id: this.#clientId,
        client_secret: secret,
        audience: "topomare-api",
      });
      const response = await this.#fetch(this.#tokenEndpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          accept: "application/json",
          "content-type": "application/x-www-form-urlencoded",
        },
        body,
        signal,
      });
      signal.throwIfAborted();
      if (!response.ok) throw new Error(`Platform OAuth returned ${response.status}`);
      const oauth = OAuthResponseSchema.parse(await boundedJson(response, signal));
      const parts = oauth.access_token.split(".");
      if (parts.length !== 3 || !parts[0] || !parts[1]) throw new Error("Platform OAuth token is invalid");
      JwtHeaderSchema.parse(decodeJwtPart(parts[0]));
      const claims = JwtPayloadSchema.parse(decodeJwtPart(parts[1]));
      const audience = typeof claims.aud === "string" ? [claims.aud] : claims.aud;
      if (claims.iss !== this.#issuer || audience.length !== 1 || audience[0] !== "topomare-api") {
        throw new Error("Platform OAuth token issuer or audience is invalid");
      }
      if (
        (claims.azp !== undefined && claims.azp !== this.#clientId) ||
        (claims.client_id !== undefined && claims.client_id !== this.#clientId) ||
        (claims.azp === undefined && claims.client_id === undefined)
      ) {
        throw new Error("Platform OAuth token client binding is invalid");
      }
      const now = this.#now().getTime();
      if (
        claims.iat * 1_000 > now + 30_000 ||
        (claims.nbf !== undefined && claims.nbf * 1_000 > now + 30_000) ||
        claims.exp * 1_000 <= now + 30_000
      ) {
        throw new Error("Platform OAuth token lifetime is invalid");
      }
      const declaredExpiry = now + oauth.expires_in * 1_000;
      const refreshAt = Math.min(claims.exp * 1_000, declaredExpiry, now + this.#maximumCacheMs) - 30_000;
      if (refreshAt <= now) throw new Error("Platform OAuth token refresh window is empty");
      signal.throwIfAborted();
      this.#cached = { token: oauth.access_token, refreshAt };
      return oauth.access_token;
    });
  }
}
