import {
  CatalogManagedLinkCreateRequestSchema,
  CatalogManagedPublicationResponseSchema,
  CatalogManagedRevisionRequestSchema,
  CatalogPhotoReplacementRequestSchema,
  CatalogPhotoReplacementReceiptSchema,
  RockdbServiceOriginSchema,
  type CatalogManagedLinkCreateRequest,
  type CatalogManagedPublicationResponse,
  type CatalogManagedRevisionRequest,
  type CatalogPhotoReplacementRequest,
  type CatalogPhotoReplacementReceipt,
} from "@topomare/rockdev-contracts";
import type { RockdbRequestCredential } from "./catalog-proposal-boundary.js";

export class ManagedCatalogUnavailableError extends Error {}
export class ManagedCatalogDisconnectedError extends Error {}
export class ManagedCatalogConflictError extends Error {
  constructor(readonly response?: CatalogManagedPublicationResponse) {
    super("managed Catalog publication conflicted with an independent Catalog version");
  }
}

export interface ManagedCatalogBoundary {
  createLink(input: CatalogManagedLinkCreateRequest, credential: RockdbRequestCredential): Promise<CatalogManagedPublicationResponse>;
  publishRevision(input: CatalogManagedRevisionRequest): Promise<CatalogManagedPublicationResponse>;
  replacePhoto?(input: CatalogPhotoReplacementRequest,
    credential: RockdbRequestCredential): Promise<CatalogPhotoReplacementReceipt>;
}

function credentialHeaders(credential: RockdbRequestCredential): Record<string, string> {
  const headers: Record<string, string> = { accept: "application/json", "content-type": "application/json", "cache-control": "no-store" };
  if (credential.authorization) headers.authorization = credential.authorization;
  else {
    if (!credential.cookie || !credential.host) throw new Error("RockDB browser credential is incomplete");
    headers.cookie = credential.cookie;
    headers.host = credential.host;
    if (credential.origin) headers.origin = credential.origin;
    if (credential.csrf) headers["x-topomare-csrf"] = credential.csrf;
  }
  return headers;
}

async function boundedJson(response: Response): Promise<unknown> {
  if (response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "application/json") {
    await response.body?.cancel().catch(() => undefined);
    throw new ManagedCatalogUnavailableError("RockDB managed-publication response is not JSON");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new ManagedCatalogUnavailableError("RockDB managed-publication response is empty");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 131_072) throw new ManagedCatalogUnavailableError("RockDB managed-publication response exceeds its bound");
      chunks.push(part.value);
    }
    if (size === 0) throw new ManagedCatalogUnavailableError("RockDB managed-publication response is empty");
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks, size)));
  } catch (error) {
    if (error instanceof ManagedCatalogUnavailableError) throw error;
    throw new ManagedCatalogUnavailableError("RockDB managed-publication response is invalid");
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export class HttpManagedCatalogBoundary implements ManagedCatalogBoundary {
  readonly #origin: string;

  constructor(
    origin: string,
    private readonly serviceToken: () => Promise<string>,
    private readonly timeoutMs = 10_000,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#origin = RockdbServiceOriginSchema.parse(origin);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30_000) throw new Error("RockDB managed-publication timeout is invalid");
  }

  async createLink(inputValue: CatalogManagedLinkCreateRequest, credential: RockdbRequestCredential) {
    const input = CatalogManagedLinkCreateRequestSchema.parse(inputValue);
    return this.request("/v1/catalog/managed-links", input, credentialHeaders(credential));
  }

  async publishRevision(inputValue: CatalogManagedRevisionRequest) {
    const input = CatalogManagedRevisionRequestSchema.parse(inputValue);
    const token = await this.serviceToken();
    if (!/^[!-~]{32,4096}$/u.test(token)) throw new ManagedCatalogUnavailableError("RockDB managed-publication credential is invalid");
    return this.request(`/v1/catalog/managed-links/${encodeURIComponent(input.linkId)}/revisions`, input, {
      accept: "application/json", "content-type": "application/json", "cache-control": "no-store", authorization: `Bearer ${token}`,
    });
  }

  async replacePhoto(inputValue: CatalogPhotoReplacementRequest,credential: RockdbRequestCredential) {
    const input=CatalogPhotoReplacementRequestSchema.parse(inputValue);
    let response:Response;
    try{response=await this.fetchImplementation(
      `${this.#origin}/v4/catalog/managed-links/${encodeURIComponent(input.linkId)}/photo-replacements`,{
        method:"POST",redirect:"error",headers:credentialHeaders(credential),
        body:JSON.stringify(input),signal:AbortSignal.timeout(this.timeoutMs),
      });}catch{throw new ManagedCatalogUnavailableError("RockDB photo replacement request failed");}
    if(response.status===409){await response.body?.cancel().catch(()=>undefined);
      throw new ManagedCatalogConflictError();}
    if(!response.ok){await response.body?.cancel().catch(()=>undefined);
      throw new ManagedCatalogUnavailableError(`RockDB photo replacement returned ${response.status}`);}
    try{return CatalogPhotoReplacementReceiptSchema.parse(await boundedJson(response));}
    catch(error){if(error instanceof ManagedCatalogUnavailableError)throw error;
      throw new ManagedCatalogUnavailableError("RockDB photo replacement receipt violated its contract");}
  }

  private async request(path: string, body: unknown, headers: Record<string, string>) {
    let response: Response;
    try {
      response = await this.fetchImplementation(`${this.#origin}${path}`, {
        method: "POST", redirect: "error", headers, body: JSON.stringify(body), signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new ManagedCatalogUnavailableError("RockDB managed-publication request failed");
    }
    if (response.status === 409) {
      let conflict: CatalogManagedPublicationResponse | undefined;
      try { conflict = CatalogManagedPublicationResponseSchema.parse(await boundedJson(response)); } catch { /* status remains authoritative */ }
      throw new ManagedCatalogConflictError(conflict);
    }
    if (response.status === 410) {
      await response.body?.cancel().catch(() => undefined);
      throw new ManagedCatalogDisconnectedError("managed Catalog link was disconnected by a curator");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new ManagedCatalogUnavailableError(`RockDB managed-publication request returned ${response.status}`);
    }
    try { return CatalogManagedPublicationResponseSchema.parse(await boundedJson(response)); }
    catch (error) {
      if (error instanceof ManagedCatalogUnavailableError) throw error;
      throw new ManagedCatalogUnavailableError("RockDB managed-publication response violated its contract");
    }
  }
}
