import {
  DrawpileDocumentRetireAgentRequestSchema,
  DrawpileDocumentRetireOutboxPayloadSchema,
  Sha256Schema,
  UuidSchema,
  type DrawpileDocumentRetireAgentRequest,
  type DrawpileDocumentRetireAgentResponse,
} from "@topomare/rockdev-contracts";
import type { Pool } from "pg";
import { z } from "zod";
import {
  DrawpileCommandAgentContractError,
  DrawpileCommandAgentDeferredError,
  DrawpileCommandAgentRejectedError,
  DrawpileCommandAgentUnavailableError,
} from "./drawpile-command-agent.js";

// Closes the live Drawpile session of an archived photo drawing
// (migration 399). Eligibility is decided in the database when a retirement is
// claimed; the agent re-checks the live session (editors, export cut,
// unreleased revision cut) before asking the Drawpile server to terminate it.

export interface DrawpileSessionRetirementAgent {
  retireDocument?(request: DrawpileDocumentRetireAgentRequest): Promise<DrawpileDocumentRetireAgentResponse>;
}

export interface DrawpileSessionRetirementWorkerOptions {
  workerInstanceId: string;
  recoveryAfterSeconds: number;
  minimumIntervalSeconds: number;
  maxAttempts: number;
  retryBaseSeconds: number;
  retryMaxSeconds: number;
}

const ClaimSchema = z.object({
  retirement_id: UuidSchema,
  drawing_document_id: UuidSchema,
  drawpile_session_ulid: z.string(),
  idempotency_key: z.string(),
  payload: z.unknown(),
  payload_sha256: Sha256Schema,
  attempt: z.number().int().min(1).max(20),
  claim_token: UuidSchema,
}).strict();

export type DrawpileSessionRetirementCycleResult =
  | { status: "IDLE" }
  | { status: "RETIRED"; drawingDocumentId: string; drawpileSessionUlid: string; sessionPresent: boolean; attempt: number }
  | { status: "DEFERRED" | "RETRYING" | "FAILED" | "STALE"; drawingDocumentId: string; reason: string; attempt: number };

type Outcome = "DEFERRED" | "RETRYABLE" | "TERMINAL";

export class DrawpileSessionRetirementWorker {
  readonly #options: DrawpileSessionRetirementWorkerOptions;

  constructor(
    private readonly pool: Pick<Pool, "query">,
    private readonly agent: DrawpileSessionRetirementAgent,
    options: DrawpileSessionRetirementWorkerOptions,
  ) {
    this.#options = z.object({
      workerInstanceId: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/u),
      recoveryAfterSeconds: z.number().int().min(30).max(86_400),
      minimumIntervalSeconds: z.number().int().min(0).max(3_600),
      maxAttempts: z.number().int().min(1).max(20),
      retryBaseSeconds: z.number().int().min(1).max(86_400),
      retryMaxSeconds: z.number().int().min(1).max(604_800),
    }).strict().parse(options);
    if (this.#options.retryBaseSeconds > this.#options.retryMaxSeconds) {
      throw new Error("Drawpile retirement retry base cannot exceed retry maximum");
    }
  }

  async runOnce(): Promise<DrawpileSessionRetirementCycleResult> {
    const options = this.#options;
    const row = (await this.pool.query(
      `SELECT * FROM rockdev.claim_next_drawpile_session_retirement($1, $2, $3, $4, $5, $6)`,
      [options.workerInstanceId, options.recoveryAfterSeconds, options.minimumIntervalSeconds,
        options.maxAttempts, options.retryBaseSeconds, options.retryMaxSeconds],
    )).rows[0];
    if (row === undefined) return { status: "IDLE" };
    const claim = ClaimSchema.parse(row);
    let request: DrawpileDocumentRetireAgentRequest;
    try {
      const payload = DrawpileDocumentRetireOutboxPayloadSchema.parse(claim.payload);
      if (payload.drawingDocumentId !== claim.drawing_document_id ||
          payload.drawpileSessionUlid !== claim.drawpile_session_ulid ||
          payload.idempotencyKey !== claim.idempotency_key) {
        throw new Error("retirement payload identity mismatch");
      }
      request = DrawpileDocumentRetireAgentRequestSchema.parse({
        schemaVersion: 1,
        commandTopic: "drawpile.document.retire",
        idempotencyKey: payload.idempotencyKey,
        payloadSha256: claim.payload_sha256,
        drawingDocumentId: payload.drawingDocumentId,
        drawpileSessionUlid: payload.drawpileSessionUlid,
      });
    } catch {
      return this.#fail(claim, "TERMINAL", "command_contract_invalid");
    }
    if (!this.agent.retireDocument) return this.#fail(claim, "RETRYABLE", "agent_unavailable");
    let response: DrawpileDocumentRetireAgentResponse;
    try {
      response = await this.agent.retireDocument(request);
    } catch (error) {
      const [outcome, reason] = classify(error);
      return this.#fail(claim, outcome, reason);
    }
    const completed = (await this.pool.query<{ completed: boolean }>(
      `SELECT rockdev.complete_drawpile_session_retirement($1, $2, $3, $4::jsonb) AS completed`,
      [claim.retirement_id, claim.claim_token, claim.attempt, JSON.stringify(response)],
    )).rows[0]?.completed === true;
    if (!completed) {
      return { status: "STALE", drawingDocumentId: claim.drawing_document_id, reason: "claim_superseded", attempt: claim.attempt };
    }
    return {
      status: "RETIRED",
      drawingDocumentId: claim.drawing_document_id,
      drawpileSessionUlid: claim.drawpile_session_ulid,
      sessionPresent: response.sessionPresent,
      attempt: claim.attempt,
    };
  }

  async #fail(
    claim: z.infer<typeof ClaimSchema>,
    outcome: Outcome,
    reason: string,
  ): Promise<DrawpileSessionRetirementCycleResult> {
    const recorded = (await this.pool.query<{ recorded: boolean }>(
      `SELECT rockdev.fail_drawpile_session_retirement($1, $2, $3, $4, $5, $6, $7) AS recorded`,
      [claim.retirement_id, claim.claim_token, claim.attempt, outcome, reason,
        this.#options.retryBaseSeconds, this.#options.retryMaxSeconds],
    )).rows[0]?.recorded === true;
    const status = !recorded ? "STALE" : outcome === "DEFERRED" ? "DEFERRED"
      : outcome === "RETRYABLE" && claim.attempt < this.#options.maxAttempts ? "RETRYING" : "FAILED";
    return { status, drawingDocumentId: claim.drawing_document_id, reason, attempt: claim.attempt };
  }
}

function classify(error: unknown): [Outcome, string] {
  if (error instanceof DrawpileCommandAgentDeferredError) return ["DEFERRED", error.reason];
  if (error instanceof DrawpileCommandAgentUnavailableError) return ["RETRYABLE", "agent_unavailable"];
  if (error instanceof DrawpileCommandAgentRejectedError) return ["TERMINAL", `agent_rejected_${error.code}`];
  if (error instanceof DrawpileCommandAgentContractError) return ["TERMINAL", "agent_contract_mismatch"];
  if (error instanceof z.ZodError) return ["TERMINAL", "command_contract_invalid"];
  return ["RETRYABLE", "unexpected_failure"];
}
