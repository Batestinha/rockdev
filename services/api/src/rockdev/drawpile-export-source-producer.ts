import { createHash } from "node:crypto";
import {
  canonicalJson,
  DrawpileExportSourcePublicationV1Schema,
  MediaGatewayControlOriginSchema,
  SourceImageReceiptV1Schema,
  SourceImageWriteRequestV1Schema,
  UuidSchema,
  type DrawpileExportSourcePublicationV1,
  type SourceImageReceiptV1,
  type SourceImageWriteRequestV1,
} from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";
import { ZodError } from "zod";

const MAXIMUM_RECEIPT_BYTES = 65_536;
const ServiceTokenPattern = /^[A-Za-z0-9._~-]{32,512}$/u;

export type DrawpileExportSourceProducerErrorCode =
  | "artifact_not_found"
  | "artifact_not_publishable"
  | "source_bytes_conflict"
  | "publication_conflict"
  | "database_contract_mismatch"
  | "database_unavailable"
  | "gateway_binding_rejected"
  | "gateway_contract_mismatch"
  | "gateway_unavailable";

export class DrawpileExportSourceProducerError extends Error {
  constructor(readonly code: DrawpileExportSourceProducerErrorCode) {
    super("Drawpile export source publication failed");
  }
}

export interface DrawpileExportSourcePublicationDatabase {
  prepare(exportArtifactId: string): Promise<DrawpileExportSourcePublicationV1>;
  bindReceipt(
    exportArtifactId: string,
    receipt: SourceImageReceiptV1,
  ): Promise<DrawpileExportSourcePublicationV1>;
}

export interface DrawpileExportSourceGateway {
  reconcile(request: SourceImageWriteRequestV1): Promise<SourceImageReceiptV1 | undefined>;
  publish(
    request: SourceImageWriteRequestV1,
    bytes: Buffer,
  ): Promise<SourceImageReceiptV1>;
}

export class PostgresDrawpileExportSourcePublicationDatabase
implements DrawpileExportSourcePublicationDatabase {
  constructor(private readonly pool: Pick<DatabasePool, "query">) {}

  async prepare(exportArtifactIdInput: string): Promise<DrawpileExportSourcePublicationV1> {
    const exportArtifactId = UuidSchema.parse(exportArtifactIdInput);
    try {
      const result = await this.pool.query<{ publication: unknown }>(
        `
          SELECT rockdev.prepare_drawpile_export_source_publication($1::uuid)
            AS publication
        `,
        [exportArtifactId],
      );
      const publication = DrawpileExportSourcePublicationV1Schema.parse(
        result.rows[0]?.publication,
      );
      assertPublicationIntegrity(publication);
      return publication;
    } catch (error) {
      if (error instanceof DrawpileExportSourceProducerError) throw error;
      throw classifyDatabaseError(error, "prepare");
    }
  }

  async bindReceipt(
    exportArtifactIdInput: string,
    receiptInput: SourceImageReceiptV1,
  ): Promise<DrawpileExportSourcePublicationV1> {
    const exportArtifactId = UuidSchema.parse(exportArtifactIdInput);
    const receipt = SourceImageReceiptV1Schema.parse(receiptInput);
    try {
      const result = await this.pool.query<{ publication: unknown }>(
        `
          SELECT rockdev.bind_drawpile_export_source_receipt($1::uuid, $2::jsonb)
            AS publication
        `,
        [exportArtifactId, canonicalJson(receipt)],
      );
      const publication = DrawpileExportSourcePublicationV1Schema.parse(
        result.rows[0]?.publication,
      );
      assertPublicationIntegrity(publication);
      if (
        publication.sourceReceipt === null ||
        canonicalJson(publication.sourceReceipt) !== canonicalJson(receipt)
      ) {
        throw new DrawpileExportSourceProducerError("publication_conflict");
      }
      return publication;
    } catch (error) {
      if (error instanceof DrawpileExportSourceProducerError) throw error;
      throw classifyDatabaseError(error, "bind");
    }
  }
}

export class HttpDrawpileExportSourceGateway implements DrawpileExportSourceGateway {
  readonly #origin: string;
  readonly #authorization: string;

  constructor(
    originInput: string,
    serviceToken: string,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#origin = MediaGatewayControlOriginSchema.parse(originInput);
    if (!ServiceTokenPattern.test(serviceToken)) {
      throw new Error("Drawpile export source gateway token is invalid");
    }
    this.#authorization = `Bearer ${serviceToken}`;
    if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 120_000) {
      throw new Error("Drawpile export source gateway timeout is invalid");
    }
  }

  async reconcile(
    requestInput: SourceImageWriteRequestV1,
  ): Promise<SourceImageReceiptV1 | undefined> {
    const request = exactDrawpileRequest(requestInput);
    let response: Response;
    try {
      response = await this.fetchImplementation(
        `${this.#origin}/v1/source-images/drawpile-export/${encodeURIComponent(request.requestId)}/reconcile`,
        {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: this.#authorization,
            accept: "application/json",
            "x-topomare-source-request": encodeCanonicalHeader(request),
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch {
      throw new DrawpileExportSourceProducerError("gateway_unavailable");
    }
    if (response.status === 404) {
      await response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new DrawpileExportSourceProducerError(
        isBindingRejection(response.status)
          ? "gateway_binding_rejected"
          : "gateway_unavailable",
      );
    }
    return parseGatewayReceipt(response, request);
  }

  async publish(
    requestInput: SourceImageWriteRequestV1,
    bytesInput: Buffer,
  ): Promise<SourceImageReceiptV1> {
    const request = exactDrawpileRequest(requestInput);
    const bytes = Buffer.from(bytesInput);
    assertBytesMatchRequest(bytes, request);
    let response: Response;
    try {
      response = await this.fetchImplementation(
        `${this.#origin}/v1/source-images/drawpile-export/${encodeURIComponent(request.requestId)}`,
        {
          method: "PUT",
          redirect: "error",
          headers: {
            authorization: this.#authorization,
            "content-type": "application/octet-stream",
            "content-length": String(bytes.length),
            accept: "application/json",
            "x-topomare-source-request": encodeCanonicalHeader(request),
          },
          body: bytes,
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
    } catch {
      throw new DrawpileExportSourceProducerError("gateway_unavailable");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new DrawpileExportSourceProducerError(
        isBindingRejection(response.status)
          ? "gateway_binding_rejected"
          : "gateway_unavailable",
      );
    }
    return parseGatewayReceipt(response, request);
  }
}

export class DrawpileExportSourceProducer {
  constructor(
    private readonly database: DrawpileExportSourcePublicationDatabase,
    private readonly gateway: DrawpileExportSourceGateway,
  ) {}

  async publish(
    exportArtifactIdInput: string,
    bytesInput: Buffer,
  ): Promise<SourceImageReceiptV1> {
    const exportArtifactId = UuidSchema.parse(exportArtifactIdInput);
    const bytes = Buffer.from(bytesInput);
    const publication = await this.database.prepare(exportArtifactId);
    const request = exactDrawpileRequest(publication.sourceRequest);
    assertBytesMatchRequest(bytes, request);

    let receipt = await this.gateway.reconcile(request);
    if (publication.sourceReceipt !== null) {
      assertReceiptMatchesRequest(publication.sourceReceipt, request);
      if (
        receipt === undefined ||
        canonicalJson(receipt) !== canonicalJson(publication.sourceReceipt)
      ) {
        throw new DrawpileExportSourceProducerError("gateway_contract_mismatch");
      }
    } else if (receipt === undefined) {
      receipt = await this.gateway.publish(request, bytes);
    }
    if (receipt === undefined) {
      throw new DrawpileExportSourceProducerError("gateway_contract_mismatch");
    }
    assertReceiptMatchesRequest(receipt, request);
    const bound = await this.database.bindReceipt(exportArtifactId, receipt);
    if (
      bound.sourceReceipt === null ||
      canonicalJson(bound.sourceReceipt) !== canonicalJson(receipt)
    ) {
      throw new DrawpileExportSourceProducerError("publication_conflict");
    }
    return receipt;
  }
}

function classifyDatabaseError(
  error: unknown,
  phase: "prepare" | "bind",
): DrawpileExportSourceProducerError {
  const code = typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
  if (code === "P0002") {
    return new DrawpileExportSourceProducerError("artifact_not_found");
  }
  if (code === "23514") {
    return new DrawpileExportSourceProducerError(
      phase === "prepare" ? "artifact_not_publishable" : "publication_conflict",
    );
  }
  return new DrawpileExportSourceProducerError(
    code === "23505" ? "publication_conflict"
      : error instanceof ZodError ? "database_contract_mismatch"
        : "database_unavailable",
  );
}

function exactDrawpileRequest(
  input: SourceImageWriteRequestV1,
): SourceImageWriteRequestV1 {
  const request = SourceImageWriteRequestV1Schema.parse(input);
  if (
    request.authority !== "DRAWPILE_EXPORT_WRITE" ||
    request.sourceBinding.kind !== "DRAWPILE_EXPORT" ||
    request.requestId !== request.sourceBinding.exportArtifactId
  ) {
    throw new DrawpileExportSourceProducerError("publication_conflict");
  }
  return request;
}

function assertPublicationIntegrity(
  publication: DrawpileExportSourcePublicationV1,
): void {
  const request = exactDrawpileRequest(publication.sourceRequest);
  if (request.requestId !== publication.exportArtifactId) {
    throw new DrawpileExportSourceProducerError("publication_conflict");
  }
  const receipt = publication.sourceReceipt;
  if (receipt === null) return;
  try {
    assertReceiptMatchesRequest(receipt, request);
  } catch {
    throw new DrawpileExportSourceProducerError("publication_conflict");
  }
}

function assertBytesMatchRequest(bytes: Buffer, request: SourceImageWriteRequestV1): void {
  if (
    bytes.length <= 0 ||
    bytes.length !== request.expectedByteSize ||
    sha256(bytes) !== request.expectedSha256
  ) {
    throw new DrawpileExportSourceProducerError("source_bytes_conflict");
  }
}

function assertReceiptMatchesRequest(
  receiptInput: SourceImageReceiptV1,
  request: SourceImageWriteRequestV1,
): void {
  const receipt = SourceImageReceiptV1Schema.parse(receiptInput);
  const { receiptSha256: _receiptSha256, ...body } = receipt;
  if (
    receipt.authority !== "DRAWPILE_EXPORT_WRITE" ||
    receipt.requestId !== request.requestId ||
    receipt.requestSha256 !== sha256(canonicalJson(request)) ||
    receipt.sourceBindingSha256 !== sha256(canonicalJson(request.sourceBinding)) ||
    receipt.object.objectKey !==
      `sha256/${request.expectedSha256.slice(0, 2)}/${request.expectedSha256}` ||
    receipt.object.sha256 !== request.expectedSha256 ||
    receipt.object.byteSize !== request.expectedByteSize ||
    receipt.object.mimeType !== "image/png" ||
    receipt.receiptSha256 !== sha256(canonicalJson(body))
  ) {
    throw new DrawpileExportSourceProducerError("gateway_contract_mismatch");
  }
}

async function parseGatewayReceipt(
  response: Response,
  request: SourceImageWriteRequestV1,
): Promise<SourceImageReceiptV1> {
  try {
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (contentType !== "application/json") throw new Error("invalid content type");
    const bytes = await readBoundedResponse(response, MAXIMUM_RECEIPT_BYTES);
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    ) as unknown;
    const receipt = SourceImageReceiptV1Schema.parse(value);
    assertReceiptMatchesRequest(receipt, request);
    return receipt;
  } catch (error) {
    if (error instanceof DrawpileExportSourceProducerError) throw error;
    throw new DrawpileExportSourceProducerError("gateway_contract_mismatch");
  }
}

async function readBoundedResponse(
  response: Response,
  maximumBytes: number,
): Promise<Uint8Array> {
  const declared = response.headers.get("content-length");
  if (
    declared !== null &&
    (!/^[1-9][0-9]*$/u.test(declared) || Number(declared) > maximumBytes)
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("invalid response length");
  }
  if (!response.body) throw new Error("missing response body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error("response is too large");
      }
      chunks.push(chunk.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (total === 0 || (declared !== null && Number(declared) !== total)) {
    throw new Error("response length mismatch");
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function encodeCanonicalHeader(value: unknown): string {
  return Buffer.from(canonicalJson(value), "utf8").toString("base64url");
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function isBindingRejection(status: number): boolean {
  return status === 400 || status === 409 || status === 413 || status === 422;
}
