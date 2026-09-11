import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  PLATFORM_PLACE_COMMAND_AUTHORITY_CONTRACT,
  PLATFORM_PLACE_COMMAND_AUTHORITY_PATH,
  PlatformPlaceCommandAuthorityRequestV1Schema,
  PlatformPlaceCommandAuthorityResponseV1Schema,
  RockdbServiceOriginSchema,
  canonicalJson,
  type PlatformPlaceCommandAuthorityRequestV1,
  type PlatformPlaceCommandAuthorityResponseV1,
} from "@topomare/rockdev-contracts";
import type { PlatformServiceTokenProvider } from "./platform-rockdev-authorization-provider.js";
import { PlaceCommandExecutionDenied, type PlaceCommandExecutionAuthority, type PlaceCommandPublicationAuthority } from "./rockdev/mergin-place-command-publisher.js";
import type { PlaceCommandApplicationAuthority, PlaceCommandReconciliationAuthority } from "./rockdev/mergin-place-command-reconciliation.js";
import { validatePlaceCommandPublication, type PlaceCommandPublicationInput } from "./rockdev/mergin-place-command-transport.js";

const TokenSchema = z.string().regex(/^[A-Za-z0-9._~-]{32,8192}$/u);
const MAX_RESPONSE_BYTES = 16_384;
export class PlatformPlaceCommandAuthorityError extends Error {
  constructor(readonly code: "provider_unavailable" | "provider_invalid" | "provider_stale" | "wrong_stage") {
    super("Platform command authority could not be verified");
    this.name = "PlatformPlaceCommandAuthorityError";
  }
}

export class HttpPlatformPlaceCommandAuthority implements PlaceCommandExecutionAuthority, PlaceCommandApplicationAuthority {
  private readonly origin: string;
  private readonly timeoutMs: number;

  constructor(private readonly options: {
    origin: string;
    stage: "PUBLICATION" | "RECONCILIATION";
    tokenProvider: PlatformServiceTokenProvider;
    timeoutMs?: number;
    fetchImplementation?: typeof fetch;
    now?: () => Date;
  }) {
    this.origin = RockdbServiceOriginSchema.parse(options.origin);
    this.timeoutMs = z.number().int().min(250).max(10_000).parse(options.timeoutMs ?? 5_000);
  }

  async authorizePublication(publication: PlaceCommandPublicationInput, signal: AbortSignal): Promise<PlaceCommandPublicationAuthority> {
    if (this.options.stage !== "PUBLICATION") throw new PlatformPlaceCommandAuthorityError("wrong_stage");
    const request = PlatformPlaceCommandAuthorityRequestV1Schema.parse({ ...this.binding(publication), stage: "PUBLICATION" });
    const response = await this.request(request, signal);
    if (!response.granted) throw new PlaceCommandExecutionDenied("Platform denied current command publication authority");
    if (response.stage !== "PUBLICATION") throw new PlatformPlaceCommandAuthorityError("provider_invalid");
    const { purpose: _purpose, ...credential } = response.credential;
    return { ...this.authority(response), credential };
  }

  async authorizeReconciliation(input: { publication: PlaceCommandPublicationInput; intakeSha256: string; sourceProjectVersion: number }, signal: AbortSignal): Promise<PlaceCommandReconciliationAuthority> {
    if (this.options.stage !== "RECONCILIATION") throw new PlatformPlaceCommandAuthorityError("wrong_stage");
    const request = PlatformPlaceCommandAuthorityRequestV1Schema.parse({ ...this.binding(input.publication), stage: "RECONCILIATION",
      intakeSha256: input.intakeSha256, sourceProjectVersion: input.sourceProjectVersion });
    const response = await this.request(request, signal);
    if (!response.granted) throw new PlaceCommandExecutionDenied("Platform denied current command application authority");
    if (response.stage !== "RECONCILIATION") throw new PlatformPlaceCommandAuthorityError("provider_invalid");
    return { ...this.authority(response), intakeSha256: response.intakeSha256, sourceProjectVersion: response.sourceProjectVersion };
  }

  private binding(input: PlaceCommandPublicationInput) {
    const publication = validatePlaceCommandPublication(input), { command } = publication;
    return { schemaVersion: 1, contract: PLATFORM_PLACE_COMMAND_AUTHORITY_CONTRACT, requestId: randomUUID(),
      commandId: command.commandId, actorUserId: command.actor.subject, projectId: command.source.projectId,
      placeId: command.placeId, placeKind: command.placeKind, sourceFeatureId: command.source.featureId,
      operation: command.request.operation, expectedSourceProjectVersion: command.request.expectedSourceProjectVersion,
      requestSha256: command.requestSha256, basisSha256: publication.basisSha256 };
  }

  private authority(response: PlatformPlaceCommandAuthorityResponseV1) {
    return { commandId: response.commandId, actorUserId: response.actorUserId, projectId: response.projectId,
      requestSha256: response.requestSha256, basisSha256: response.basisSha256, decisionId: response.decisionId,
      issuedAt: response.issuedAt, expiresAt: response.expiresAt, permissions: response.permissions };
  }

  private async request(request: PlatformPlaceCommandAuthorityRequestV1, callerSignal: AbortSignal): Promise<PlatformPlaceCommandAuthorityResponseV1> {
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(this.timeoutMs)]);
    let abort = () => undefined as void;
    const aborted = new Promise<never>((_resolve, reject) => {
      abort = () => reject(new PlatformPlaceCommandAuthorityError("provider_unavailable"));
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
    try {
      return await Promise.race([this.exchange(request, signal), aborted]);
    } catch (error) {
      if (error instanceof PlatformPlaceCommandAuthorityError) throw error;
      // Never include an upstream exception or response body that may carry a credential.
      throw new PlatformPlaceCommandAuthorityError("provider_unavailable");
    } finally {
      signal.removeEventListener("abort", abort);
    }
  }

  private async exchange(request: PlatformPlaceCommandAuthorityRequestV1, signal: AbortSignal): Promise<PlatformPlaceCommandAuthorityResponseV1> {
    signal.throwIfAborted();
    const token = TokenSchema.parse(await this.options.tokenProvider());
    signal.throwIfAborted();
    const response = await (this.options.fetchImplementation ?? fetch)(`${this.origin}${PLATFORM_PLACE_COMMAND_AUTHORITY_PATH}`, {
      method: "POST", redirect: "error", signal,
      headers: { authorization: `Bearer ${token}`, accept: "application/json", "content-type": "application/json", "cache-control": "no-store" },
      body: JSON.stringify(request),
    });
    if (response.status !== 200 || response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "application/json" ||
      !response.headers.get("cache-control")?.split(",").some(value => value.trim().toLowerCase() === "no-store")) {
      void response.body?.cancel().catch(() => undefined);
      throw new PlatformPlaceCommandAuthorityError("provider_unavailable");
    }
    const parsed = PlatformPlaceCommandAuthorityResponseV1Schema.safeParse(await this.readJson(response, signal));
    if (!parsed.success) throw new PlatformPlaceCommandAuthorityError("provider_invalid");
    const result = parsed.data;
    const echoed = Object.fromEntries(Object.keys(request).map(key => [key, (result as unknown as Record<string, unknown>)[key]]));
    if (canonicalJson(echoed) !== canonicalJson(request)) throw new PlatformPlaceCommandAuthorityError("provider_invalid");
    const now = (this.options.now?.() ?? new Date()).getTime(), issued = Date.parse(result.issuedAt), expires = Date.parse(result.expiresAt);
    if (issued > now + 30_000 || expires <= now + 5_000) throw new PlatformPlaceCommandAuthorityError("provider_stale");
    return result;
  }

  private async readJson(response: Response, signal: AbortSignal): Promise<unknown> {
    const length = response.headers.get("content-length");
    if (!response.body || (length !== null && (!/^[1-9][0-9]*$/u.test(length) || Number(length) > MAX_RESPONSE_BYTES))) {
      void response.body?.cancel().catch(() => undefined);
      throw new PlatformPlaceCommandAuthorityError("provider_invalid");
    }
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    const cancel = () => { void reader.cancel().catch(() => undefined); };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      while (true) {
        signal.throwIfAborted();
        const chunk = await reader.read();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > MAX_RESPONSE_BYTES) throw new PlatformPlaceCommandAuthorityError("provider_invalid");
        chunks.push(chunk.value);
      }
      if (size === 0) throw new PlatformPlaceCommandAuthorityError("provider_invalid");
      return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
    } catch (error) {
      if (error instanceof PlatformPlaceCommandAuthorityError) throw error;
      throw new PlatformPlaceCommandAuthorityError(signal.aborted ? "provider_unavailable" : "provider_invalid");
    } finally {
      signal.removeEventListener("abort", cancel);
      cancel();
      reader.releaseLock();
    }
  }
}
