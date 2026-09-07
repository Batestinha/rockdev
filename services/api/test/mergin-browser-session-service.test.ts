import { describe, expect, it, vi } from "vitest";
import {
  MerginBrowserSessionError,
  MerginBrowserSessionService,
} from "../src/rockdev/mergin-browser-session-service.js";

const actor = {
  topomareUserId: "05dfbe71-f768-49fa-b77a-acfa39d8e420",
  displayName: "Field user",
  credentialKind: "BROWSER_SESSION" as const,
  providerDecisionId: "88888888-8888-4888-8888-888888888888",
  providerDecisionSha256: "8".repeat(64),
};
const credential = {
  login: "tm-05dfbe71f76849fab77aacfa39d8e420",
  password: "projected-password-with-at-least-32-characters",
};

function responseWithSession(value: string, csrf?: string): Response {
  return new Response("{}", {
    status: 200,
    headers: {
      "content-type": "application/json",
      "set-cookie": `session=${value}; HttpOnly; Path=/`,
      ...(csrf ? { "x-csrf-token": csrf } : {}),
    },
  });
}

function service(pool: unknown, fetchImplementation: typeof fetch) {
  return new MerginBrowserSessionService(pool as never, {
    credential,
    internalOrigin: "http://mergin-server:5000",
    publicOrigin: "https://rockdevmap.topomare.de",
    projectId: "rockdev-field",
    projectPath: "topomare/rockdev",
    fetchImplementation,
  });
}

describe("Mergin browser session handoff", () => {
  it("issues only for the actor's exact active projected account", async () => {
    const pool = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ available: false }] })
      .mockResolvedValueOnce({ rows: [{ id: crypto.randomUUID() }] }) };
    const bridge = service(pool, vi.fn() as never);
    const code = await bridge.issue(actor);
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(pool.query).toHaveBeenCalledTimes(2);
    const parameters = pool.query.mock.calls[1]?.[1] as unknown[];
    expect(parameters).toEqual([
      expect.stringMatching(/^[a-f0-9]{64}$/u),
      actor.topomareUserId,
      credential.login,
      "rockdev-field",
      actor.providerDecisionId,
      actor.providerDecisionSha256,
      60_000,
      "topomare/rockdev",
    ]);
    expect(parameters[0]).not.toBe(code);
  });

  it("selects the retained current-project route after the field-v2 ledger is available", async () => {
    const pool = { query: vi.fn()
      .mockResolvedValueOnce({ rows: [{ available: true }] })
      .mockResolvedValueOnce({ rows: [{ id: crypto.randomUUID() }] }) };
    const bridge = service(pool, vi.fn() as never);

    await expect(bridge.issue(actor)).resolves.toMatch(/^[A-Za-z0-9_-]{43}$/u);
    const statement = String(pool.query.mock.calls[1]?.[0]);
    expect(statement).toContain("FROM rockdev.current_field_project_route AS route");
    expect(statement).toContain("JOIN target ON target.id = project.id");
  });

  it("atomically consumes the handoff and forwards only the Mergin session cookie value", async () => {
    const pool = {
      query: vi.fn()
        .mockResolvedValueOnce({
          rows: [{ id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01",
            mergin_username: credential.login, project_path: "topomare/rockdev-field-v2" }],
        })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 }),
    };
    const fetchImplementation = vi.fn()
      .mockResolvedValueOnce(responseWithSession("initial-cookie", "csrf-value"))
      .mockResolvedValueOnce(responseWithSession("final-cookie"));
    const bridge = service(pool, fetchImplementation as never);
    const result = await bridge.consume("a".repeat(43));
    expect(result).toEqual({
      sessionCookie: "final-cookie",
      projectUrl: "https://rockdevmap.topomare.de/projects/topomare/rockdev-field-v2",
    });
    expect(fetchImplementation.mock.calls[0]?.[0]).toBe("http://mergin-server:5000/app/init");
    expect(fetchImplementation.mock.calls[1]?.[1]).toMatchObject({
      method: "POST",
      headers: expect.objectContaining({
        cookie: "session=initial-cookie",
        "x-csrf-token": "csrf-value",
      }),
      body: JSON.stringify(credential),
    });
    expect(pool.query.mock.calls[0]?.[1]).toEqual([
      expect.stringMatching(/^[a-f0-9]{64}$/u),
    ]);
    expect(pool.query.mock.calls[1]?.[1]).toEqual([
      "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01",
      true,
    ]);
  });

  it("rejects replay or expiry before contacting Mergin", async () => {
    const pool = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    const fetchImplementation = vi.fn();
    const bridge = service(pool, fetchImplementation as never);
    await expect(bridge.consume("a".repeat(43))).rejects.toMatchObject<MerginBrowserSessionError>({
      code: "handoff_invalid_or_expired",
    });
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("records a stable failure without exposing upstream detail", async () => {
    const pool = {
      query: vi.fn()
        .mockResolvedValueOnce({
          rows: [{ id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01",
            mergin_username: credential.login, project_path: "topomare/rockdev-field-v2" }],
        })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 }),
    };
    const bridge = service(pool, vi.fn().mockResolvedValue(new Response("failed", { status: 502 })) as never);
    await expect(bridge.consume("a".repeat(43))).rejects.toMatchObject<MerginBrowserSessionError>({
      code: "mergin_unavailable",
      message: "Mergin could not establish the projected browser session",
    });
    expect(pool.query.mock.calls[1]?.[1]).toEqual([
      "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01",
      false,
    ]);
  });
});
