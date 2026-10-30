import { createHash, randomUUID } from "node:crypto";
import {
  canonicalPlatformRockdevAuthorizationDecisionV1,
  PLATFORM_ROCKDEV_AUTHORIZATION_CONTRACT,
  PLATFORM_ROCKDEV_AUTHORIZATION_ENDPOINT,
  PLATFORM_ROCKDEV_AUTHORIZATION_MAXIMUM_RESPONSE_BYTES,
  PlatformRockdevRequestCredentialV1Schema,
  PlatformRockdevAuthorizationRequestV1Schema,
  PlatformRockdevAuthorizationResponseV1Schema,
  RockdbServiceOriginSchema,
  type PlatformRockdevAuthorizationResponseV1,
  type PlatformRockdevSourceApprovalBindingV1,
  type RockdevPermissionKey,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import { withOperationDeadline } from "./operation-deadline.js";
import { platformOperationId } from "./platform-operation.js";

const ProviderTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,8192}$/u);
export type PlatformServiceTokenProvider = () => Promise<string>;
export type PlatformCredential = z.infer<typeof PlatformRockdevRequestCredentialV1Schema>;

export interface RockdevActor {
  topomareUserId: string;
  displayName: string;
  credentialKind: "BEARER" | "BROWSER_SESSION" | "MACHINE_DELEGATION";
  providerDecisionId: string;
  providerDecisionSha256: string;
}

export interface RockdevAuthorizationInput {
  credential: PlatformCredential;
  method: "GET" | "HEAD" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  permissionKey: RockdevPermissionKey;
  sourceApproval?: PlatformRockdevSourceApprovalBindingV1;
}

export class PlatformRockdevAuthorizationError extends Error {
  constructor(
    readonly code: "denied" | "provider_unavailable" | "provider_invalid" | "provider_stale",
    message: string,
    readonly deniedReason?: string,
    readonly upstream?: { status: number; operation: string; method: string; permissionKey: string },
  ) {
    super(message);
  }
}

export interface PlatformRockdevAuthorizationProvider {
  authorize(input: RockdevAuthorizationInput): Promise<RockdevActor>;
}

function decisionDigest(
  request: unknown,
  response: PlatformRockdevAuthorizationResponseV1,
): string {
  return createHash("sha256")
    .update(canonicalPlatformRockdevAuthorizationDecisionV1(
      PlatformRockdevAuthorizationRequestV1Schema.parse(request),
      response,
    ))
    .digest("hex");
}

async function boundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const length = response.headers.get("content-length");
  if (length && (
    !/^[1-9][0-9]*$/u.test(length) ||
    Number(length) > PLATFORM_ROCKDEV_AUTHORIZATION_MAXIMUM_RESPONSE_BYTES
  )) {
    throw new Error("response length is invalid");
  }
  const reader = response.body?.getReader();
  const cancelBody = () => { void reader?.cancel().catch(() => undefined); };
  signal.addEventListener("abort", cancelBody, { once: true });
  let bytes: Buffer;
  try {
    if (reader) {
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (true) {
        const chunk = await reader.read();
        signal.throwIfAborted();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > PLATFORM_ROCKDEV_AUTHORIZATION_MAXIMUM_RESPONSE_BYTES) {
          void reader.cancel().catch(() => undefined);
          throw new Error("response size is invalid");
        }
        chunks.push(chunk.value);
      }
      bytes = Buffer.concat(chunks);
    } else bytes = Buffer.from(await response.arrayBuffer());
    signal.throwIfAborted();
  } finally {
    signal.removeEventListener("abort", cancelBody);
    reader?.releaseLock();
  }
  if (
    bytes.length === 0 ||
    bytes.length > PLATFORM_ROCKDEV_AUTHORIZATION_MAXIMUM_RESPONSE_BYTES
  ) throw new Error("response size is invalid");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}

export class HttpPlatformRockdevAuthorizationProvider
implements PlatformRockdevAuthorizationProvider {
  readonly #origin: string;
  readonly #tokenProvider: PlatformServiceTokenProvider;

  constructor(
    origin: string,
    token: string | PlatformServiceTokenProvider,
    private readonly timeoutMs = 5_000,
    private readonly maximumEvidenceTtlMs = 300_000,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.#origin = RockdbServiceOriginSchema.parse(origin);
    this.#tokenProvider = typeof token === "string"
      ? async () => ProviderTokenSchema.parse(token)
      : token;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30_000) {
      throw new Error("platform provider timeout must be from 250 to 30000 milliseconds");
    }
    if (
      !Number.isInteger(maximumEvidenceTtlMs) ||
      maximumEvidenceTtlMs < 1_000 ||
      maximumEvidenceTtlMs > 300_000
    ) {
      throw new Error("platform evidence TTL bound must be from 1000 to 300000 milliseconds");
    }
  }

  async authorize(input: RockdevAuthorizationInput): Promise<RockdevActor> {
    const request = PlatformRockdevAuthorizationRequestV1Schema.parse({
      schemaVersion: 1,
      contract: PLATFORM_ROCKDEV_AUTHORIZATION_CONTRACT,
      requestId: randomUUID(),
      ...input,
    });
    let providerResult:
      | { kind: "available"; response: Response; body: unknown }
      | { kind: "invalid" | "unavailable"; response: Response };
    try {
      providerResult = await withOperationDeadline(this.timeoutMs, async (signal) => {
        const token = ProviderTokenSchema.parse(await this.#tokenProvider());
        signal.throwIfAborted();
        const response = await this.fetchImplementation(
          `${this.#origin}${PLATFORM_ROCKDEV_AUTHORIZATION_ENDPOINT}`,
          {
            method: "POST",
            redirect: "error",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
              accept: "application/json",
            },
            body: JSON.stringify(request),
            signal,
          },
        );
        signal.throwIfAborted();
        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined);
          return { kind: response.status >= 500 || [408, 429].includes(response.status)
            ? "unavailable" : "invalid", response };
        }
        if (response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "application/json") {
          void response.body?.cancel().catch(() => undefined);
          return { kind: "invalid", response };
        }
        try {
          return { kind: "available", response, body: await boundedJson(response, signal) };
        } catch (error) {
          if (signal.aborted) throw error;
          return { kind: "invalid", response };
        }
      });
    } catch {
      throw new PlatformRockdevAuthorizationError(
        "provider_unavailable",
        "platform authorization provider could not be reached",
      );
    }
    if (providerResult.kind !== "available") {
      throw new PlatformRockdevAuthorizationError(
        providerResult.kind === "invalid" ? "provider_invalid" : "provider_unavailable",
        providerResult.kind === "invalid" ? "platform authorization response does not match Rockdev v1"
          : "platform authorization provider is unavailable",
        undefined,
        { status: providerResult.response.status, operation: platformOperationId(request.method, request.path),
          method: request.method, permissionKey: request.permissionKey },
      );
    }
    let parsed: PlatformRockdevAuthorizationResponseV1;
    try {
      parsed = PlatformRockdevAuthorizationResponseV1Schema.parse(providerResult.body);
    } catch {
      throw new PlatformRockdevAuthorizationError(
        "provider_invalid",
        "platform authorization response does not match Rockdev v1",
      );
    }
    if (
      parsed.requestId !== request.requestId ||
      parsed.evidence.decisionSha256 !== decisionDigest(request, parsed) ||
      (parsed.allowed && parsed.actor.credentialKind !== request.credential.kind)
    ) {
      throw new PlatformRockdevAuthorizationError(
        "provider_invalid",
        "platform authorization response is not request-bound",
      );
    }
    const now = this.now().getTime();
    const issuedAt = Date.parse(parsed.evidence.issuedAt);
    const expiresAt = Date.parse(parsed.evidence.expiresAt);
    if (
      issuedAt > now + 30_000 ||
      expiresAt <= now ||
      expiresAt - issuedAt > this.maximumEvidenceTtlMs
    ) {
      throw new PlatformRockdevAuthorizationError(
        "provider_stale",
        "platform authorization evidence is stale",
      );
    }
    if (!parsed.allowed) {
      throw new PlatformRockdevAuthorizationError(
        "denied",
        "platform denied the Rockdev permission",
        parsed.reason,
      );
    }
    return {
      ...parsed.actor,
      providerDecisionId: parsed.evidence.decisionId,
      providerDecisionSha256: parsed.evidence.decisionSha256,
    };
  }
}
