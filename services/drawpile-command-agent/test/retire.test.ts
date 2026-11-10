import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import type {
  DrawpileDocumentProvisionAgentRequest,
  DrawpileDocumentRetireAgentRequest,
} from "@topomare/rockdev-contracts";
import type { DecodedCanonicalImage } from "@topomare/rockdev-pixel-decoder";
import { afterEach, describe, expect, it, vi } from "vitest";
import { postgresJsonbText, sha256Hex } from "../src/identity.js";
import type { DrawpileNativeRunner } from "../src/native-runner.js";
import {
  CommandDeferredError,
  CommandExecutionUnavailableError,
  DrawpileCommandProcessor,
  type CommandProcessor,
} from "../src/processor.js";
import {
  SessionAdminUnavailableError,
  SessionRetirementDeferredError,
  WebAdminSessionAdmin,
  type DrawpileSessionAdmin,
} from "../src/session-admin.js";
import { createDrawpileCommandAgentServer } from "../src/server.js";
import { DurableCommandStore } from "../src/store.js";
import { drawingDocumentId, provisionFixture, routeFixture, sessionUlid } from "./fixtures.js";

const config = { adminOrigin: "http://drawpile-server:27780", adminAuthorization: "Basic dGVzdA==", timeoutMs: 2_500 };
const alias = "topo-0000000000000000001";
const sessionPath = `http://drawpile-server:27780/api/sessions/${sessionUlid}/`;
const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, { recursive: true })));
});

function retireRequest(): DrawpileDocumentRetireAgentRequest {
  const idempotencyKey = `drawpile-retire:${drawingDocumentId}`;
  const payload = { drawingDocumentId, drawpileSessionUlid: sessionUlid, idempotencyKey };
  return {
    schemaVersion: 1,
    commandTopic: "drawpile.document.retire",
    idempotencyKey,
    payloadSha256: sha256Hex(postgresJsonbText(payload)),
    drawingDocumentId,
    drawpileSessionUlid: sessionUlid,
  };
}

function session(overrides: Record<string, unknown> = {}) {
  return { id: sessionUlid, alias, userCount: 0, persistent: true,
    users: [{ id: 2, name: "earlier editor", online: false }], ...overrides };
}

type Step = { method: string; url: string; response: Response | Error };

function scripted(steps: Step[]) {
  const calls: Array<{ method: string; url: string; authorization: string | null }> = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    calls.push({ method, url: String(url), authorization: new Headers(init?.headers).get("authorization") });
    const step = steps.shift();
    if (!step) throw new Error(`unexpected ${method} ${String(url)}`);
    expect({ method, url: String(url) }).toEqual({ method: step.method, url: step.url });
    if (step.response instanceof Error) throw step.response;
    return step.response;
  });
  return { fetcher: fetcher as unknown as typeof fetch, calls, steps };
}

const serverSettings = (archive = false) => ({ method: "GET", url: "http://drawpile-server:27780/api/server",
  response: Response.json({ sessionCountLimit: 4_096, persistence: true, archive }) });
const describeSession = (response: Response) => ({ method: "GET", url: sessionPath, response });
const deleteSession = (response: Response) => ({ method: "DELETE", url: `${sessionPath}?quiet=true`, response });
const gone = () => new Response(JSON.stringify({ status: "error", message: "Not found" }), { status: 404 });

describe("Drawpile web-admin session retirement", () => {
  it("terminates the session with the server's DELETE call and verifies it is gone", async () => {
    const script = scripted([
      serverSettings(),
      describeSession(Response.json(session())),
      deleteSession(Response.json({ status: "ok" })),
      describeSession(Response.json(session())),
      describeSession(gone()),
    ]);
    const admin = new WebAdminSessionAdmin(config, script.fetcher, { pause: async () => undefined });
    await expect(admin.retireSession(sessionUlid, alias)).resolves.toEqual({ sessionPresent: true });
    expect(script.steps).toEqual([]);
    expect(script.calls.every((call) => call.authorization === "Basic dGVzdA==")).toBe(true);
    expect(script.calls.filter((call) => call.method === "DELETE")).toHaveLength(1);
  });

  it("treats a session the server no longer has (404) as already retired", async () => {
    const absent = scripted([serverSettings(), describeSession(gone())]);
    await expect(new WebAdminSessionAdmin(config, absent.fetcher).retireSession(sessionUlid, alias))
      .resolves.toEqual({ sessionPresent: false });
    const raced = scripted([serverSettings(), describeSession(Response.json(session())),
      deleteSession(gone()), describeSession(gone())]);
    await expect(new WebAdminSessionAdmin(config, raced.fetcher).retireSession(sessionUlid, alias))
      .resolves.toEqual({ sessionPresent: false });
  });

  it.each([502, 503, 504])("reports %i as a retryable server outage without deciding anything", async (status) => {
    for (const steps of [
      [{ ...serverSettings(), response: new Response(null, { status }) }],
      [serverSettings(), describeSession(new Response(null, { status }))],
      [serverSettings(), describeSession(Response.json(session())), deleteSession(new Response(null, { status }))],
    ]) {
      const script = scripted(steps);
      await expect(new WebAdminSessionAdmin(config, script.fetcher).retireSession(sessionUlid, alias))
        .rejects.toBeInstanceOf(SessionAdminUnavailableError);
    }
    const refused = scripted([serverSettings(), describeSession(Response.json(session())),
      deleteSession(new Response(null, { status: 503 })), ]);
    await expect(new WebAdminSessionAdmin(config, refused.fetcher).retireSession(sessionUlid, alias))
      .rejects.toThrow(`not ready (503)`);
  });

  it("never terminates while an editor is connected, an export cut is frozen or archive mode keeps files", async () => {
    const cases: Array<[Step[], string]> = [
      [[serverSettings(true)], "server_archive_mode"],
      [[serverSettings(), describeSession(Response.json(session({ userCount: 1,
        users: [{ id: 3, online: true }] })))], "editor_connected"],
      [[serverSettings(), describeSession(Response.json(session({ topomareExportFrozen: true })))], "export_frozen"],
      [[serverSettings(), describeSession(Response.json(session())),
        deleteSession(new Response(JSON.stringify({ message: "frozen" }), { status: 409 }))], "export_frozen"],
    ];
    for (const [steps, reason] of cases) {
      const script = scripted(steps);
      const error = await new WebAdminSessionAdmin(config, script.fetcher).retireSession(sessionUlid, alias)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SessionRetirementDeferredError);
      expect((error as SessionRetirementDeferredError).reason).toBe(reason);
      expect(script.steps).toEqual([]);
    }
  });

  it("refuses a session listed under another alias", async () => {
    const script = scripted([serverSettings(), describeSession(Response.json(session({ alias: "topo-0000000000000000999" })))]);
    await expect(new WebAdminSessionAdmin(config, script.fetcher).retireSession(sessionUlid, alias))
      .rejects.toThrow("alias");
  });
});

class Background {
  constructor(private readonly decoded: DecodedCanonicalImage) {}
  async read(_request: DrawpileDocumentProvisionAgentRequest) {
    return { ...this.decoded, pixels: Buffer.from(this.decoded.pixels) };
  }
}

async function provisioned(admin?: DrawpileSessionAdmin) {
  const fixture = await provisionFixture();
  const root = await stateRoot();
  const store = await DurableCommandStore.open(root);
  const route = routeFixture();
  const runner = {
    provision: vi.fn(async () => fixture.response),
    createRouteLayer: vi.fn(async () => route.response),
  } as unknown as DrawpileNativeRunner;
  const processor = new DrawpileCommandProcessor(store, new Background(fixture.decoded),
    { read: async () => Buffer.alloc(0) }, runner, 1, {}, admin);
  expect((await processor.process(fixture.request)).statusCode).toBe(200);
  return { store, processor, runner, route, root };
}

describe("drawpile.document.retire command processing", () => {
  it("retires once, records the receipt and replays it without calling the server again", async () => {
    const admin = { retireSession: vi.fn(async () => ({ sessionPresent: true })) };
    const { store, processor } = await provisioned(admin);
    const first = await processor.process(retireRequest());
    expect(first.statusCode).toBe(200);
    expect(first.body).toMatchObject({ status: "succeeded", commandTopic: "drawpile.document.retire",
      drawingDocumentId, drawpileSessionUlid: sessionUlid, sessionAlias: alias, sessionPresent: true,
      verification: { terminationMethod: "WEB_ADMIN_DELETE_SESSION", serverArchiveMode: false,
        sessionAbsentAfterRetire: true } });
    expect(admin.retireSession).toHaveBeenCalledWith(sessionUlid, alias);
    await expect(processor.process(retireRequest())).resolves.toEqual(first);
    expect(admin.retireSession).toHaveBeenCalledTimes(1);
    expect(store.isSessionRetired(drawingDocumentId, sessionUlid)).toBe(true);
    store.close();
  });

  it("refuses native work on a retired session instead of failing inside Drawpile", async () => {
    const admin = { retireSession: vi.fn(async () => ({ sessionPresent: false })) };
    const { store, processor, runner, route } = await provisioned(admin);
    await processor.process(retireRequest());
    const result = await processor.process(route.request);
    expect(result).toMatchObject({ statusCode: 409, body: { status: "rejected", code: "document_unavailable" } });
    expect(runner.createRouteLayer).not.toHaveBeenCalled();
    store.close();
  });

  it("defers while a revision checkpoint cut is unreleased and records nothing", async () => {
    const admin = { retireSession: vi.fn(async () => ({ sessionPresent: true })) };
    const { store, processor } = await provisioned(admin);
    store.recordOrLoadRevision({
      schemaVersion: 1,
      idempotencyKey: `drawing-revision:${drawingDocumentId}:9`,
      drawingDocumentId,
      drawpileSessionUlid: sessionUlid,
      requestedAt: "2026-11-09T12:00:00.000Z",
      activeLines: [],
      retainedLines: [],
    });
    const error = await processor.process(retireRequest()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CommandDeferredError);
    expect((error as CommandDeferredError).reason).toBe("revision_checkpoint_unreleased");
    expect(admin.retireSession).not.toHaveBeenCalled();
    expect(store.isSessionRetired(drawingDocumentId, sessionUlid)).toBe(false);
    store.close();
  });

  it("an unreadable unreleased checkpoint holds back only the drawing its key names", async () => {
    // Before 2026-11-10 one damaged row counted for every drawing and would have stopped every retirement.
    const admin = { retireSession: vi.fn(async () => ({ sessionPresent: true })) };
    const { store, processor, root } = await provisioned(admin);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const raw = new DatabaseSync(join(root, "commands.sqlite"));
    const insert = raw.prepare(`INSERT INTO revision_checkpoints(idempotency_key,request_sha256,request_json,state,created_at)
      VALUES(?,?,?,'PENDING',?)`);
    const other = "drawing-revision:11111111-2222-4333-8444-555555555555:3";
    insert.run(other, "0".repeat(64), "{damaged", "2026-10-13T15:35:04.769Z");
    insert.run("orphan-checkpoint", "1".repeat(64), "null", "2026-10-13T15:35:05.000Z");
    expect(store.unreadableRevisionCheckpoints()).toEqual([other, "orphan-checkpoint"]);
    await expect(processor.process(retireRequest())).resolves.toMatchObject({ statusCode: 200 });
    expect(admin.retireSession).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
      { event: "drawpile-revision-checkpoint-unreadable", idempotencyKey: other },
      { event: "drawpile-revision-checkpoint-unreadable", idempotencyKey: "orphan-checkpoint" },
    ]);
    raw.close();
    warn.mockRestore();
    store.close();
  });

  it("an unreadable unreleased checkpoint keyed to this drawing still defers its retirement", async () => {
    const admin = { retireSession: vi.fn(async () => ({ sessionPresent: true })) };
    const { store, processor, root } = await provisioned(admin);
    const raw = new DatabaseSync(join(root, "commands.sqlite"));
    raw.prepare(`INSERT INTO revision_checkpoints(idempotency_key,request_sha256,request_json,state,created_at)
      VALUES(?,?,?,'PENDING',?)`).run(`drawing-revision:${drawingDocumentId}:4`, "2".repeat(64), "{damaged",
      "2026-10-13T15:35:04.769Z");
    raw.close();
    const error = await processor.process(retireRequest()).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CommandDeferredError);
    expect((error as CommandDeferredError).reason).toBe("revision_checkpoint_unreleased");
    expect(admin.retireSession).not.toHaveBeenCalled();
    store.close();
  });

  it("passes server deferrals and outages through as retryable, then completes on retry", async () => {
    const admin = { retireSession: vi.fn<DrawpileSessionAdmin["retireSession"]>()
      .mockRejectedValueOnce(new SessionRetirementDeferredError("editor_connected"))
      .mockRejectedValueOnce(new SessionAdminUnavailableError("Drawpile session termination is not ready (503)"))
      .mockResolvedValueOnce({ sessionPresent: true }) };
    const { store, processor } = await provisioned(admin);
    await expect(processor.process(retireRequest())).rejects.toBeInstanceOf(CommandDeferredError);
    await expect(processor.process(retireRequest())).rejects.toBeInstanceOf(CommandExecutionUnavailableError);
    await expect(processor.process(retireRequest())).resolves.toMatchObject({ statusCode: 200 });
    expect(admin.retireSession).toHaveBeenCalledTimes(3);
    store.close();
  });

  it("rejects a retirement for a session it never provisioned", async () => {
    const admin = { retireSession: vi.fn(async () => ({ sessionPresent: true })) };
    const store = await DurableCommandStore.open(await stateRoot());
    const processor = new DrawpileCommandProcessor(store, new Background((await provisionFixture()).decoded),
      { read: async () => Buffer.alloc(0) }, {} as DrawpileNativeRunner, 1, {}, admin);
    await expect(processor.process(retireRequest())).resolves.toMatchObject({
      statusCode: 409, body: { status: "rejected", commandTopic: "drawpile.document.retire", code: "document_unavailable" } });
    expect(admin.retireSession).not.toHaveBeenCalled();
    store.close();
  });

  it("rejects a forged payload digest", async () => {
    const { store, processor } = await provisioned({ retireSession: vi.fn() });
    await expect(processor.process({ ...retireRequest(), payloadSha256: "0".repeat(64) })).rejects.toThrow();
    store.close();
  });
});

describe("durable receipt store upgrade", () => {
  it("rebuilds a state database created before retirements and keeps every receipt", async () => {
    const legacyRoot = await stateRoot();
    const created = await DurableCommandStore.open(legacyRoot);
    created.close();
    const database = new DatabaseSync(join(legacyRoot, "commands.sqlite"));
    database.exec(`
      DROP INDEX commands_provision_evidence;
      ALTER TABLE commands RENAME TO current_commands;
      CREATE TABLE commands (idempotency_key TEXT PRIMARY KEY, command_topic TEXT NOT NULL CHECK (
        command_topic IN ('drawpile.document.provision','drawpile.route_layer.create','drawpile.route_layer.rename',
          'drawpile.topo_contribution.replay','drawpile.export.freeze')),
        payload_sha256 TEXT NOT NULL, identity_sha256 TEXT NOT NULL, identity_json TEXT NOT NULL,
        state TEXT NOT NULL, http_status INTEGER, result_json TEXT, result_sha256 TEXT,
        drawing_document_id TEXT NOT NULL, drawpile_session_ulid TEXT, created_at TEXT NOT NULL,
        completed_at TEXT) STRICT, WITHOUT ROWID;
      DROP TABLE current_commands;
      INSERT INTO commands VALUES ('drawpile-layer:x','drawpile.route_layer.create','${"a".repeat(64)}',
        '${"b".repeat(64)}','{}','PENDING',NULL,NULL,NULL,'${drawingDocumentId}','${sessionUlid}','2026-11-01T00:00:00.000Z',NULL);
    `);
    database.close();
    const upgraded = await DurableCommandStore.open(legacyRoot);
    upgraded.close();
    const check = new DatabaseSync(join(legacyRoot, "commands.sqlite"));
    const sql = (check.prepare("SELECT sql FROM sqlite_schema WHERE name='commands'").get() as { sql: string }).sql;
    expect(sql).toContain("drawpile.document.retire");
    expect(check.prepare("SELECT idempotency_key FROM commands").all()).toEqual([{ idempotency_key: "drawpile-layer:x" }]);
    check.close();
  });
});

describe("command-agent HTTPS boundary for deferrals", () => {
  it("answers 423 with the deferral reason and no stored result", async () => {
    const process = vi.fn<CommandProcessor["process"]>().mockRejectedValue(new CommandDeferredError("editor_connected"));
    const [tlsKey, tlsCertificate] = await Promise.all([
      readFile(fileURLToPath(new URL("./fixtures/test-tls-key.pem", import.meta.url))),
      readFile(fileURLToPath(new URL("./fixtures/test-tls-certificate.pem", import.meta.url))),
    ]);
    const server = createDrawpileCommandAgentServer({
      config: { serviceToken: "fake-service-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", tlsKey, tlsCertificate,
        maximumConnections: 8, requestTimeoutMs: 5_000 },
      processor: { process },
      revisionCoordinator: { checkpoint: vi.fn(), release: vi.fn() } as never,
      readinessProbe: async () => "topomare-durable-sync-v1" as const,
    });
    try {
      const request = retireRequest();
      const response = await server.inject({ method: "PUT", url: `/v1/commands/${request.idempotencyKey}`,
        headers: { authorization: "Bearer fake-service-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
          "content-type": "application/json", "idempotency-key": request.idempotencyKey },
        payload: request });
      expect(response.statusCode).toBe(423);
      expect(response.json()).toEqual({ error: "deferred", reason: "editor_connected" });
    } finally {
      await server.close();
    }
  });
});

async function stateRoot(): Promise<string> {
  const parent = await mkdtemp(join(tmpdir(), "topomare-drawpile-retire-test-"));
  temporaryRoots.push(parent);
  const root = join(parent, "state");
  await mkdir(root, { mode: 0o700 });
  return root;
}
