import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildNativeRevisionCheckpointEnvelope, revisionCheckpointExportNonce } from "../src/native-contract.js";
import { NativeExportCutConflictError, NativeRunnerUnavailableError } from "../src/native-runner.js";
import { DrawpileRevisionCoordinator, RevisionCheckpointRejectedError } from "../src/revision-coordinator.js";
import { createDrawpileCommandAgentServer } from "../src/server.js";
import { DurableCommandStore } from "../src/store.js";
import type { CommandProcessor } from "../src/processor.js";
import { provisionFixture } from "./fixtures.js";

// 2026-11-22: a checkpoint that crashed between sealing a Drawpile export cut and recording it left Dinossauros' session
// wedged; every other request met that cut, fell through to an unlogged 500 and was retried for a day.
const request = {
  schemaVersion: 1 as const,
  idempotencyKey: "drawing-revision:source-import-applied:1caf51c5-0000-4000-8000-000000000000:8",
  drawingDocumentId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
  drawpileSessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpq",
  requestedAt: "2026-11-21T16:00:26.000Z",
  activeLines: [],
  retainedLines: [],
};
const sealingKey = "drawing-revision:contribution:25a21a99-0000-4000-8000-000000000000";
const jsonLines = (written: string[]) => written.flatMap((chunk) => chunk.split("\n"))
  .filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as Record<string, unknown> & { event?: string; stack?: string });
const evidence = {
  sessionAlias: "topo-0000000000000000001", photoLayerId: 1, backgroundBlobSha256: "a".repeat(64),
  backgroundPixelSha256: "b".repeat(64), adminDescriptionSha256: "c".repeat(64), bootstrapContractSha256: "d".repeat(64),
};

describe("the export nonce a checkpoint seals with", () => {
  it("is the nonce the native envelope carries, derived from the key, the document and the session alone", async () => {
    const provision = await provisionFixture();
    const retained = { ...request, retainedLines: [{ problemId: "118fd3dd-7f55-7c33-b2c7-66c6f7f14d20", stableCode: "R004",
      semanticLayerId: "218fd3dd-7f55-7c33-b2c7-66c6f7f14d20", drawpileLayerId: "257", metadataRevision: 3, active: false }] };
    const envelope = buildNativeRevisionCheckpointEnvelope(retained, {
      sessionAlias: provision.response.sessionAlias, photoLayerId: provision.response.photoLayerId,
      backgroundBlobSha256: provision.response.backgroundBlobSha256, backgroundPixelSha256: provision.response.backgroundPixelSha256,
      adminDescriptionSha256: provision.response.adminDescriptionSha256, bootstrapContractSha256: provision.response.bootstrapContractSha256,
    }, readFileSync(new URL("./fixtures/test-tls-certificate.pem", import.meta.url)));
    expect(revisionCheckpointExportNonce(retained)).toBe(envelope.request.exportNonce);
    expect(revisionCheckpointExportNonce({ ...retained, idempotencyKey: sealingKey })).not.toBe(envelope.request.exportNonce);
  });
});

describe("a session already holding another request's export cut", () => {
  it("is refused as export_cut_conflict and logs which stored request sealed the cut", async () => {
    const activeNonce = revisionCheckpointExportNonce({ ...request, idempotencyKey: sealingKey });
    const store = {
      isSessionRetired: vi.fn(() => false),
      recordOrLoadRevision: vi.fn(() => ({ state: "PENDING", checkpoint: undefined })),
      revisionLayerNames: vi.fn(() => new Map()),
      findProvisionEvidence: vi.fn(() => evidence),
      completeRevision: vi.fn(),
      revisionCheckpointsFor: vi.fn(() => [
        { idempotencyKey: sealingKey, state: "PENDING", createdAt: "2026-11-21T15:58:24.434Z" },
        { idempotencyKey: request.idempotencyKey, state: "PENDING", createdAt: "2026-11-21T16:00:26.990Z" },
      ]),
    };
    const runner = { checkpointRevision: vi.fn(async () => {
      throw new NativeExportCutConflictError(revisionCheckpointExportNonce(request), activeNonce,
        `.topomare-export-${request.drawpileSessionUlid}-${activeNonce}.dprec`);
    }) };
    const written: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      written.push(String(chunk)); return true;
    }) as never);
    try {
      const coordinator = new DrawpileRevisionCoordinator(store as never, runner as never);
      const refusal = await coordinator.checkpoint(request).catch((error: unknown) => error);
      expect(refusal).toBeInstanceOf(RevisionCheckpointRejectedError);
      expect((refusal as RevisionCheckpointRejectedError).code).toBe("export_cut_conflict");
      expect(store.revisionCheckpointsFor).toHaveBeenCalledWith(request.drawingDocumentId, request.drawpileSessionUlid);
      expect(store.completeRevision).not.toHaveBeenCalled();
    } finally { spy.mockRestore(); }
    const logged = jsonLines(written).find((line) => line.event === "drawpile_export_cut_conflict");
    expect(logged).toMatchObject({ idempotencyKey: request.idempotencyKey, activeNonce,
      requestedNonce: revisionCheckpointExportNonce(request), storedCheckpoints: 2,
      sealingKey, sealingKeyState: "PENDING", sealingKeyCreatedAt: "2026-11-21T15:58:24.434Z" });
  });
});

describe("the stored checkpoints of one document's session", () => {
  const roots: string[] = [];
  afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
  it("are read from the real store by document and session, and their nonces name the sealing one", async () => {
    const parent = await mkdtemp(join(tmpdir(), "topomare-drawpile-agent-conflict-"));
    roots.push(parent);
    const root = join(parent, "state");
    await mkdir(root, { mode: 0o700 });
    const store = await DurableCommandStore.open(root);
    try {
      const sealing = { ...request, idempotencyKey: sealingKey };
      const otherDocument = { ...request, idempotencyKey: `${sealingKey}:other`, drawingDocumentId: "118fd3dd-7f55-7c33-b2c7-66c6f7f14d20" };
      for (const value of [sealing, request, otherDocument]) expect(store.recordOrLoadRevision(value).state).toBe("PENDING");
      const stored = store.revisionCheckpointsFor(request.drawingDocumentId, request.drawpileSessionUlid);
      expect(stored.map((record) => [record.idempotencyKey, record.state])).toEqual([
        [sealingKey, "PENDING"], [request.idempotencyKey, "PENDING"]]);
      expect(stored.every((record) => /^\d{4}-\d{2}-\d{2}T/u.test(record.createdAt))).toBe(true);
      const activeNonce = revisionCheckpointExportNonce(sealing);
      expect(stored.filter((record) => revisionCheckpointExportNonce({ ...request, idempotencyKey: record.idempotencyKey }) === activeNonce)
        .map((record) => record.idempotencyKey)).toEqual([sealingKey]);
    } finally { store.close(); }
  });
});

describe("the agent's answers to failures it does not name", () => {
  const serviceToken = "fake-service-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";
  const servers: Array<ReturnType<typeof createDrawpileCommandAgentServer>> = [];
  afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });
  async function serverThrowing(error: Error) {
    const [tlsKey, tlsCertificate] = await Promise.all([
      readFile(fileURLToPath(new URL("./fixtures/test-tls-key.pem", import.meta.url))),
      readFile(fileURLToPath(new URL("./fixtures/test-tls-certificate.pem", import.meta.url))),
    ]);
    const server = createDrawpileCommandAgentServer({
      config: { serviceToken, tlsKey, tlsCertificate, maximumConnections: 8, requestTimeoutMs: 5_000 },
      processor: {} as CommandProcessor,
      revisionCoordinator: { checkpoint: vi.fn(async () => { throw error; }), release: vi.fn() },
      readinessProbe: async () => "topomare-durable-sync-v1" as const,
    });
    servers.push(server);
    return server;
  }
  const checkpoint = (server: ReturnType<typeof createDrawpileCommandAgentServer>) => server.inject({
    method: "POST", url: "/v1/revisions/checkpoint", payload: request,
    headers: { authorization: `Bearer ${serviceToken}`, "content-type": "application/json", "idempotency-key": request.idempotencyKey },
  });

  it("answers a native failure as a 503 without retry-after and a cut conflict as a 409 rejection", async () => {
    const spy = vi.spyOn(process.stderr, "write").mockImplementation((() => true) as never);
    try {
      const unavailable = await checkpoint(await serverThrowing(new NativeRunnerUnavailableError()));
      expect(unavailable.statusCode).toBe(503);
      expect(unavailable.json()).toEqual({ error: "native_unavailable" });
      expect(unavailable.headers["retry-after"]).toBeUndefined();
      const conflict = await checkpoint(await serverThrowing(new RevisionCheckpointRejectedError("export_cut_conflict")));
      expect(conflict.statusCode).toBe(409);
      expect(conflict.json()).toEqual({ error: "export_cut_conflict" });
    } finally { spy.mockRestore(); }
  });

  it("logs anything unexpected with a correlation id and answers with that id only", async () => {
    const written: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation(((chunk: unknown) => {
      written.push(String(chunk)); return true;
    }) as never);
    const server = await serverThrowing(new Error("internal detail that must not leak"));
    const response = await checkpoint(server).finally(() => spy.mockRestore());
    expect(response.statusCode).toBe(500);
    const body = response.json() as { correlationId?: string };
    expect(body).toEqual({ error: "internal_error", correlationId: expect.stringMatching(/^[0-9a-f-]{36}$/u) });
    expect(response.body).not.toContain("internal detail");
    const logged = jsonLines(written).find((line) => line.event === "drawpile_command_agent_internal_error");
    expect(logged).toMatchObject({ correlationId: body.correlationId, name: "Error", message: "internal detail that must not leak" });
    expect(logged?.stack).toContain("internal detail that must not leak");
  });
});
