import { afterEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EditorActivityReporter, loadEditorActivityConfig } from "../src/editor-activity.js";

const binding = {
  connectionId: "118fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
  launchId: "218fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
  leaseId: "318fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
  drawingDocumentId: "418fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
  problemId: "518fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
};

describe("authoritative Drawpile editor activity", () => {
  const roots: string[] = [];
  afterEach(async () => { for (const root of roots.splice(0)) await rm(root, {recursive:true}); });
  it("accepts only the private container origins used by the deployment", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-editor-activity-"));
    roots.push(root);
    const adminCredential = join(root, "admin");
    const activityToken = join(root, "activity");
    await writeFile(adminCredential, `observer:${"a".repeat(32)}\n`, { mode: 0o600 });
    await writeFile(activityToken, `${"b".repeat(32)}\n`, { mode: 0o600 });
    await chmod(root, 0o700);
    const base = {
      ROCKDEV_DRAWPILE_AGENT_ADMIN_CREDENTIAL_FILE: adminCredential,
      ROCKDEV_DRAWPILE_AGENT_ACTIVITY_TOKEN_FILE: activityToken,
    };
    await expect(loadEditorActivityConfig({
      ...base,
      ROCKDEV_DRAWPILE_AGENT_ADMIN_ORIGIN: "http://drawpile-server:27780",
      ROCKDEV_DRAWPILE_AGENT_ACTIVITY_API_ORIGIN: "http://api:3300",
    })).resolves.toMatchObject({
      adminOrigin: "http://drawpile-server:27780",
      apiOrigin: "http://api:3300",
    });
    await expect(loadEditorActivityConfig({
      ...base,
      ROCKDEV_DRAWPILE_AGENT_ADMIN_ORIGIN: "http://host.docker.internal:27780",
      ROCKDEV_DRAWPILE_AGENT_ACTIVITY_API_ORIGIN: "http://api:3300",
    })).rejects.toThrow(/private control network/u);
    await expect(loadEditorActivityConfig({
      ...base,
      ROCKDEV_DRAWPILE_AGENT_ADMIN_ORIGIN: "http://drawpile-server:27780",
      ROCKDEV_DRAWPILE_AGENT_ACTIVITY_API_ORIGIN: "http://example.test:3300",
    })).rejects.toThrow(/private api-service origin/u);
  });

  it("reports changes immediately, forces ten-second refreshes, and never converts partial reads to empty", async () => {
    let now = 1_000;
    let connected = true;
    let failDetail = false;
    const reports: unknown[] = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const value = String(url);
      if (value.endsWith("/api/sessions/?v=2")) return Response.json({ sessions: [{ id: "01j5a7b8c9d0e1f2g3h4jkmnpq", userCount: connected ? 1 : 0 }] });
      if (value.includes("/api/sessions/")) {
        if (failDetail) return new Response("failed", { status: 503 });
        return Response.json({ users: connected ? [{ online: true, state: "session", topomareEditor: binding }] : [] });
      }
      reports.push(JSON.parse(String(init?.body)));
      return Response.json({ connected: connected ? 1 : 0, released: connected ? 0 : 1 });
    });
    const reporter = new EditorActivityReporter({
      adminOrigin: "http://127.0.0.1:27780",
      apiOrigin: "https://api.test",
      adminAuthorization: "Basic credential",
      activityToken: "x".repeat(32),
      timeoutMs: 2_500,
    }, fetcher as typeof fetch, () => now);

    await reporter.tick();
    await reporter.tick();
    expect(reports).toEqual([[{ ...binding, sequence: 1 }]]);
    now += 10_000;
    await reporter.tick();
    expect(reports[1]).toEqual([{ ...binding, sequence: 2 }]);
    connected = false;
    await reporter.tick();
    expect(reports[2]).toEqual([]);
    expect(fetcher.mock.calls.filter(([url]) => String(url).includes("/api/sessions/01j5"))).toHaveLength(3);
    failDetail = true;
    await reporter.tick();
    connected = true;
    await expect(reporter.tick()).rejects.toThrow(/snapshot/u);
    expect(reports).toHaveLength(3);
  });

  it("tracks a live editor among thousands of retained idle sessions", async () => {
    const reports: unknown[] = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const value = String(url);
      if (value.endsWith("/api/sessions/?v=2")) return Response.json({sessions:
        Array.from({length:4_096}, (_, i) => ({id:String(i), userCount:i===4_095?1:0}))});
      if (value.includes("/api/sessions/")) {
        expect(value).toBe("http://drawpile-server:27780/api/sessions/4095/");
        return Response.json({users:[{online:true,state:"session",topomareEditor:binding}]});
      }
      reports.push(JSON.parse(String(init?.body)));
      return Response.json({connected:1,released:0});
    });
    const reporter = new EditorActivityReporter({adminOrigin:"http://drawpile-server:27780",
      apiOrigin:"https://api.test",adminAuthorization:"Basic fixture",activityToken:"x".repeat(32),timeoutMs:2_500},fetcher);
    await reporter.tick();
    expect(reports).toEqual([[{...binding,sequence:1}]]);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
});
