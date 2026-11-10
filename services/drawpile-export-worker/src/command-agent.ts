import {
  DrawpileCommandAgentContractSchema,
  DrawpileCommandAgentRejectionSchema,
  DrawpileExportFreezeAgentRequestSchema,
  DrawpileExportFreezeAgentResponseSchema,
  DrawingRevisionCheckpointSchema,
  DrawingRevisionReleaseResponseSchema,
  DrawingRevisionRequestSchema,
  type DrawpileCommandAgentRejectionCode,
  type DrawpileExportFreezeAgentResponse,
  type DrawingRevisionCheckpoint,
  type DrawingRevisionRequest,
} from "@topomare/rockdev-contracts";
import type { DrawpileExportFreezeClaim } from "./database.js";

const MAXIMUM_RESPONSE_BYTES = 65_536;

export class DrawpileExportCommandUnavailableError extends Error {}
/** The agent refused a revision for a reason that will not change on retry (its session no longer matches the
 * drawing's contract, or the document is gone): terminal for this request (2026-11-10: an archived E2E drawing's
 * retirement capture was retried with growing backoff on session_contract_mismatch). */
export class DrawpileRevisionRefusedError extends Error {
  constructor(readonly step: string, readonly code: string, readonly drawingDocumentId: string) {
    super(`revision ${step} refused for drawing ${drawingDocumentId} (409: ${code})`);
  }
}
const TERMINAL_REVISION_REFUSALS = new Set(["session_contract_mismatch", "document_unavailable"]);
export class DrawpileExportCommandRejectedError extends Error {
  constructor(readonly code: DrawpileCommandAgentRejectionCode) {
    super("Drawpile export freeze was rejected");
  }
}

export class DrawpileExportCommandClient {
  readonly #authorization: string;

  constructor(
    private readonly origin: string,
    serviceToken: string,
    private readonly timeoutMs: number,
    private readonly fetchImplementation: typeof fetch = fetch,
  ) {
    this.#authorization = `Bearer ${serviceToken}`;
  }

  async assertContract(): Promise<void> {
    const response = await this.request("/v1/contract", { method: "GET" });
    if (response.status !== 200) throw new DrawpileExportCommandUnavailableError();
    try {
      DrawpileCommandAgentContractSchema.parse(await boundedJson(response));
    } catch {
      throw new DrawpileExportCommandUnavailableError();
    }
  }

  async freeze(claim: DrawpileExportFreezeClaim): Promise<DrawpileExportFreezeAgentResponse> {
    const request = DrawpileExportFreezeAgentRequestSchema.parse({
      schemaVersion: 1,
      commandTopic: "drawpile.export.freeze",
      idempotencyKey: claim.idempotency_key,
      payloadSha256: claim.payload_sha256,
      drawingDocumentId: claim.drawing_document_id,
      exportJobId: claim.export_job_id,
      drawpileSessionUlid: claim.drawpile_session_ulid,
      freezeContract: claim.freeze_contract,
    });
    const response = await this.request(
      `/v1/commands/${encodeURIComponent(request.idempotencyKey)}`,
      {
        method: "PUT",
        headers: {
          "content-type": "application/json",
          "idempotency-key": request.idempotencyKey,
        },
        body: JSON.stringify(request),
      },
    );
    if (response.status !== 200 && response.status !== 409) {
      await response.body?.cancel().catch(() => undefined);
      throw new DrawpileExportCommandUnavailableError();
    }
    let body: unknown;
    try {
      body = await boundedJson(response);
    } catch {
      throw new DrawpileExportCommandUnavailableError();
    }
    if (response.status === 409) {
      try {
        const rejection = DrawpileCommandAgentRejectionSchema.parse(body);
        if (
          rejection.commandTopic !== request.commandTopic ||
          rejection.idempotencyKey !== request.idempotencyKey ||
          rejection.payloadSha256 !== request.payloadSha256
        ) throw new Error("echo");
        throw new DrawpileExportCommandRejectedError(rejection.code);
      } catch (error) {
        if (error instanceof DrawpileExportCommandRejectedError) throw error;
        throw new DrawpileExportCommandUnavailableError();
      }
    }
    const result = DrawpileExportFreezeAgentResponseSchema.parse(body);
    if (
      result.drawingDocumentId !== request.drawingDocumentId ||
      result.exportJobId !== request.exportJobId ||
      result.drawpileSessionUlid !== request.drawpileSessionUlid ||
      result.recordingFileName !==
        `.topomare-export-${request.drawpileSessionUlid}-${result.exportNonce}.dprec` ||
      result.idempotencyKey !== request.idempotencyKey ||
      result.payloadSha256 !== request.payloadSha256
    ) {
      throw new DrawpileExportCommandUnavailableError();
    }
    return result;
  }

  async checkpointRevision(inputValue: DrawingRevisionRequest): Promise<DrawingRevisionCheckpoint> {
    const input = DrawingRevisionRequestSchema.parse(inputValue);
    const response = await this.request("/v1/revisions/checkpoint", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": input.idempotencyKey,
      },
      body: JSON.stringify(input),
    });
    if (response.status !== 200) throw await refused("checkpoint", response, input.drawingDocumentId);
    const checkpoint = DrawingRevisionCheckpointSchema.parse(await boundedJson(response,2_097_152));
    if (checkpoint.idempotencyKey !== input.idempotencyKey ||
        checkpoint.drawingDocumentId !== input.drawingDocumentId ||
        checkpoint.drawpileSessionUlid !== input.drawpileSessionUlid) {
      throw new DrawpileExportCommandUnavailableError();
    }
    return checkpoint;
  }

  async releaseRevision(
    inputValue: DrawingRevisionRequest,
    checkpointNonce: string,
  ): Promise<void> {
    const input = DrawingRevisionRequestSchema.parse(inputValue);
    const response = await this.request("/v1/revisions/release", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": input.idempotencyKey,
      },
      body: JSON.stringify({ schemaVersion: 1, request: input, checkpointNonce }),
    });
    if (response.status !== 200) throw await refused("release", response, input.drawingDocumentId);
    const released = DrawingRevisionReleaseResponseSchema.parse(await boundedJson(response));
    if (released.idempotencyKey !== input.idempotencyKey ||
        released.checkpointNonce !== checkpointNonce) {
      throw new DrawpileExportCommandUnavailableError();
    }
  }

  private async request(path: string, init: RequestInit): Promise<Response> {
    try {
      const headers = new Headers(init.headers);
      headers.set("authorization", this.#authorization);
      headers.set("accept", "application/json");
      return await this.fetchImplementation(`${this.origin}${path}`, {
        ...init,
        redirect: "error",
        headers,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new DrawpileExportCommandUnavailableError();
    }
  }
}

/** A refused revision command still names why: the agent's status and error code
 * reach the producer's failure log instead of a blank "unavailable". */
async function refused(step: string, response: Response, drawingDocumentId: string): Promise<Error> {
  let code = "";
  try {
    const body = await boundedJson(response);
    const error = (body as { error?: unknown; code?: unknown } | null)?.error;
    const named = (body as { code?: unknown } | null)?.code;
    if (typeof error === "string" && /^[a-z0-9_.-]{1,80}$/u.test(error)) code = error;
    if (typeof named === "string" && /^[a-z0-9_.-]{1,80}$/u.test(named)) code = named;
  } catch {
    await response.body?.cancel().catch(() => undefined);
  }
  if (response.status === 409 && TERMINAL_REVISION_REFUSALS.has(code)) return new DrawpileRevisionRefusedError(step, code, drawingDocumentId);
  return new DrawpileExportCommandUnavailableError(`revision ${step} refused for drawing ${drawingDocumentId} (${response.status}${code ? `: ${code}` : ""})`);
}

async function boundedJson(response: Response,maximumBytes=MAXIMUM_RESPONSE_BYTES): Promise<unknown> {
  if (response.headers.get("content-type")?.split(";", 1)[0]?.trim() !== "application/json") {
    throw new Error("content type");
  }
  const chunks:Buffer[]=[];let length=0;const reader=response.body?.getReader();
  if(!reader)throw new Error("empty response");
  try{for(;;){const chunk=await reader.read();if(chunk.done)break;
    length+=chunk.value.length;if(length>maximumBytes){await reader.cancel();throw new Error("size");}
    chunks.push(Buffer.from(chunk.value));
  }}finally{reader.releaseLock();}
  const bytes=Buffer.concat(chunks,length);
  if (bytes.length === 0) throw new Error("size");
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
}
