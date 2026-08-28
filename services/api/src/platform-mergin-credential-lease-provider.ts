import { randomUUID } from "node:crypto";
import {
  PLATFORM_MERGIN_CREDENTIAL_LEASE_CONTRACT,
  PLATFORM_MERGIN_CREDENTIAL_LEASE_ENDPOINT,
  PlatformMerginCredentialLeaseRequestV1Schema,
  PlatformMerginCredentialLeaseResponseV1Schema,
  RockdbServiceOriginSchema,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import type { PlatformServiceTokenProvider } from "./platform-rockdev-authorization-provider.js";

const ProviderTokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,8192}$/u);
const MAXIMUM_RESPONSE_BYTES = 16_384;

export interface MerginCredentialLease {
  leaseId: string;
  actorUserId: string;
  projectId: string;
  login: string;
  password: string;
  expiresAt: string;
}

export class PlatformMerginCredentialLeaseError extends Error {
  constructor(
    readonly code: "denied" | "provider_unavailable" | "provider_invalid" | "provider_stale",
    message: string,
  ) {
    super(message);
  }
}

export interface MerginCredentialLeaseProvider {
  lease(actorUserId: string, projectId: string): Promise<MerginCredentialLease>;
}

export class HttpPlatformMerginCredentialLeaseProvider
implements MerginCredentialLeaseProvider {
  readonly #origin: string;
  readonly #tokenProvider: PlatformServiceTokenProvider;

  constructor(
    origin: string,
    token: string | PlatformServiceTokenProvider,
    private readonly timeoutMs = 5_000,
    private readonly fetchImplementation: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.#origin = RockdbServiceOriginSchema.parse(origin);
    this.#tokenProvider = typeof token === "string"
      ? async () => ProviderTokenSchema.parse(token)
      : token;
  }

  async lease(actorUserId: string, projectId: string): Promise<MerginCredentialLease> {
    const request = PlatformMerginCredentialLeaseRequestV1Schema.parse({
      schemaVersion: 1,
      contract: PLATFORM_MERGIN_CREDENTIAL_LEASE_CONTRACT,
      requestId: randomUUID(),
      actorUserId,
      projectId,
      purpose: "ROCKDEV_OFFLINE_SYNC",
      requestedTtlSeconds: 120,
    });
    let response: Response;
    try {
      const token = ProviderTokenSchema.parse(await this.#tokenProvider());
      response = await this.fetchImplementation(
        `${this.#origin}${PLATFORM_MERGIN_CREDENTIAL_LEASE_ENDPOINT}`,
        {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch {
      throw new PlatformMerginCredentialLeaseError(
        "provider_unavailable",
        "Platform Mergin credential lease provider could not be reached",
      );
    }
    if (
      !response.ok ||
      response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "application/json"
    ) {
      throw new PlatformMerginCredentialLeaseError(
        "provider_unavailable",
        `Platform Mergin credential lease provider returned ${response.status}`,
      );
    }
    let parsed;
    try {
      const declared = response.headers.get("content-length");
      if (declared && (!/^[1-9][0-9]*$/u.test(declared) || Number(declared) > MAXIMUM_RESPONSE_BYTES)) {
        throw new Error("invalid response length");
      }
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length < 1 || bytes.length > MAXIMUM_RESPONSE_BYTES) {
        throw new Error("invalid response size");
      }
      parsed = PlatformMerginCredentialLeaseResponseV1Schema.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      );
    } catch {
      throw new PlatformMerginCredentialLeaseError(
        "provider_invalid",
        "Platform Mergin credential lease response is invalid",
      );
    }
    if (parsed.requestId !== request.requestId) {
      throw new PlatformMerginCredentialLeaseError(
        "provider_invalid",
        "Platform Mergin credential lease is not request-bound",
      );
    }
    if (!parsed.granted) {
      throw new PlatformMerginCredentialLeaseError(
        "denied",
        "Platform denied the Mergin credential lease",
      );
    }
    if (parsed.actorUserId !== actorUserId || parsed.projectId !== projectId) {
      throw new PlatformMerginCredentialLeaseError(
        "provider_invalid",
        "Platform Mergin credential lease belongs to another actor or project",
      );
    }
    const now = this.now().getTime();
    const issued = Date.parse(parsed.issuedAt);
    const expires = Date.parse(parsed.expiresAt);
    if (issued > now + 30_000 || expires <= now || expires - issued > 120_000) {
      throw new PlatformMerginCredentialLeaseError(
        "provider_stale",
        "Platform Mergin credential lease lifetime is invalid",
      );
    }
    return {
      leaseId: parsed.leaseId,
      actorUserId,
      projectId,
      login: parsed.login,
      password: parsed.password,
      expiresAt: parsed.expiresAt,
    };
  }
}
