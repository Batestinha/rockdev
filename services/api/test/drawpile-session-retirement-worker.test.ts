import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  DrawpileCommandAgentContractError,
  DrawpileCommandAgentDeferredError,
  DrawpileCommandAgentRejectedError,
  DrawpileCommandAgentUnavailableError,
  HttpDrawpileCommandAgent,
} from "../src/rockdev/drawpile-command-agent.js";
import { DrawpileSessionRetirementWorker } from "../src/rockdev/drawpile-session-retirement-worker.js";

const documentId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20";
const ulid = "01j5a7b8c9d0e1f2g3h4jkmnpq";
const key = `drawpile-retire:${documentId}`;
// PostgreSQL jsonb text of the retirement payload (keys by length, then bytes).
const payloadText = `{"idempotencyKey": "${key}", "drawingDocumentId": "${documentId}", "drawpileSessionUlid": "${ulid}"}`;
const payloadSha256 = createHash("sha256").update(payloadText).digest("hex");
const claimToken = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d99";
const options = { workerInstanceId: "drawpile-worker-1", recoveryAfterSeconds: 300, minimumIntervalSeconds: 10,
  maxAttempts: 3, retryBaseSeconds: 15, retryMaxSeconds: 3_600 };

function claimRow(attempt = 1) {
  return { retirement_id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d98", drawing_document_id: documentId,
    drawpile_session_ulid: ulid, idempotency_key: key,
    payload: { drawingDocumentId: documentId, drawpileSessionUlid: ulid, idempotencyKey: key },
    payload_sha256: payloadSha256, attempt, claim_token: claimToken };
}

function receipt(sessionPresent = true) {
  return { schemaVersion: 1 as const, status: "succeeded" as const, commandTopic: "drawpile.document.retire" as const,
    idempotencyKey: key, payloadSha256, drawingDocumentId: documentId, drawpileSessionUlid: ulid,
    sessionAlias: "topo-0000000000000000001", sessionPresent,
    verification: { serverRelease: "2.3.0" as const, protocolVersion: "25.1" as const,
      terminationMethod: "WEB_ADMIN_DELETE_SESSION" as const, serverArchiveMode: false as const,
      editorsConnected: false as const, sessionAbsentAfterRetire: true as const } };
}

function fakePool(claim: unknown) {
  const query = vi.fn(async (sql: string, _values?: unknown[]) => {
    if (sql.includes("claim_next_drawpile_session_retirement")) return { rows: claim ? [claim] : [] };
    if (sql.includes("complete_drawpile_session_retirement")) return { rows: [{ completed: true }] };
    if (sql.includes("fail_drawpile_session_retirement")) return { rows: [{ recorded: true }] };
    throw new Error(`unexpected SQL ${sql}`);
  });
  return { query };
}

describe("Drawpile session retirement worker", () => {
  it("is idle when the database has nothing eligible and claims with the rate limit", async () => {
    const pool = fakePool(undefined);
    const agent = { retireDocument: vi.fn() };
    await expect(new DrawpileSessionRetirementWorker(pool as never, agent, options).runOnce()).resolves.toEqual({ status: "IDLE" });
    expect(pool.query.mock.calls[0]![1]).toEqual(["drawpile-worker-1", 300, 10, 3, 15, 3_600]);
    expect(agent.retireDocument).not.toHaveBeenCalled();
  });

  it("sends the exact retire command and records the receipt", async () => {
    const pool = fakePool(claimRow());
    const agent = { retireDocument: vi.fn(async () => receipt(false)) };
    const result = await new DrawpileSessionRetirementWorker(pool as never, agent, options).runOnce();
    expect(agent.retireDocument).toHaveBeenCalledWith({ schemaVersion: 1, commandTopic: "drawpile.document.retire",
      idempotencyKey: key, payloadSha256, drawingDocumentId: documentId, drawpileSessionUlid: ulid });
    expect(result).toEqual({ status: "RETIRED", drawingDocumentId: documentId, drawpileSessionUlid: ulid,
      sessionPresent: false, attempt: 1 });
    const completion = pool.query.mock.calls.find(([sql]) => sql.includes("complete_drawpile_session_retirement"))!;
    expect(completion[1]).toEqual([claimRow().retirement_id, claimToken, 1, JSON.stringify(receipt(false))]);
  });

  it.each([
    [new DrawpileCommandAgentDeferredError("editor_connected"), "DEFERRED", "editor_connected", "DEFERRED"],
    [new DrawpileCommandAgentDeferredError("revision_checkpoint_unreleased"), "DEFERRED", "revision_checkpoint_unreleased", "DEFERRED"],
    [new DrawpileCommandAgentUnavailableError(), "RETRYABLE", "agent_unavailable", "RETRYING"],
    [new DrawpileCommandAgentRejectedError("document_unavailable"), "TERMINAL", "agent_rejected_document_unavailable", "FAILED"],
    [new DrawpileCommandAgentContractError(), "TERMINAL", "agent_contract_mismatch", "FAILED"],
  ] as const)("records %s as %s", async (error, outcome, reason, status) => {
    const pool = fakePool(claimRow());
    const agent = { retireDocument: vi.fn(async () => { throw error; }) };
    const result = await new DrawpileSessionRetirementWorker(pool as never, agent, options).runOnce();
    expect(result).toEqual({ status, drawingDocumentId: documentId, reason, attempt: 1 });
    const failure = pool.query.mock.calls.find(([sql]) => sql.includes("fail_drawpile_session_retirement"))!;
    expect(failure[1]).toEqual([claimRow().retirement_id, claimToken, 1, outcome, reason, 15, 3_600]);
    expect(pool.query.mock.calls.some(([sql]) => sql.includes("complete_drawpile_session_retirement"))).toBe(false);
  });

  it("reports the last transport failure as terminal", async () => {
    const pool = fakePool(claimRow(3));
    const agent = { retireDocument: vi.fn(async () => { throw new DrawpileCommandAgentUnavailableError(); }) };
    await expect(new DrawpileSessionRetirementWorker(pool as never, agent, options).runOnce())
      .resolves.toMatchObject({ status: "FAILED", reason: "agent_unavailable", attempt: 3 });
  });

  it("never sends a claim whose payload differs from its row", async () => {
    const pool = fakePool({ ...claimRow(), drawpile_session_ulid: "01j5a7b8c9d0e1f2g3h4jkmnpr" });
    const agent = { retireDocument: vi.fn() };
    await expect(new DrawpileSessionRetirementWorker(pool as never, agent, options).runOnce())
      .resolves.toMatchObject({ status: "FAILED", reason: "command_contract_invalid" });
    expect(agent.retireDocument).not.toHaveBeenCalled();
  });
});

describe("HTTP command-agent retire client", () => {
  const origin = "https://drawpile-agent.internal";
  const token = "t".repeat(40);
  const request = { schemaVersion: 1 as const, commandTopic: "drawpile.document.retire" as const,
    idempotencyKey: key, payloadSha256, drawingDocumentId: documentId, drawpileSessionUlid: ulid };

  it("returns a verified receipt", async () => {
    const fetcher = vi.fn(async () => Response.json(receipt()));
    const agent = new HttpDrawpileCommandAgent(origin, token, 5_000, fetcher as never);
    await expect(agent.retireDocument(request)).resolves.toEqual(receipt());
    expect(fetcher).toHaveBeenCalledWith(`${origin}/v1/commands/${encodeURIComponent(key)}`,
      expect.objectContaining({ method: "PUT" }));
  });

  it("maps 423 to a deferral and other statuses to retryable unavailability", async () => {
    const deferred = new HttpDrawpileCommandAgent(origin, token, 5_000, (async () =>
      Response.json({ error: "deferred", reason: "export_frozen" }, { status: 423 })) as never);
    await expect(deferred.retireDocument(request)).rejects.toMatchObject({ reason: "export_frozen" });
    for (const status of [502, 503, 504]) {
      const agent = new HttpDrawpileCommandAgent(origin, token, 5_000, (async () =>
        new Response(null, { status })) as never);
      await expect(agent.retireDocument(request)).rejects.toBeInstanceOf(DrawpileCommandAgentUnavailableError);
    }
  });

  it("refuses a receipt for another session", async () => {
    const agent = new HttpDrawpileCommandAgent(origin, token, 5_000, (async () =>
      Response.json({ ...receipt(), drawpileSessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpr" })) as never);
    await expect(agent.retireDocument(request)).rejects.toBeInstanceOf(DrawpileCommandAgentContractError);
  });
});
