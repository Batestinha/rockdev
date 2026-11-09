import { describe, expect, it } from "vitest";
import { loadMerginOfflinePublisherConfig } from "../src/rockdev/mergin-offline-publisher-config.js";
import { echoAllowed, readInteractiveState } from "../src/rockdev/interactive-pace.js";

const now = Date.parse("2026-11-09T22:30:00.000Z");
const file = (value: unknown) => async () => JSON.stringify(value);
const state = (value: Record<string, unknown>) => ({ schemaVersion: "topomare.interactive-priority.v1",
  observedAt: "2026-11-09T22:29:55.000Z", ...value });

describe("interactive pace for background echo verification", () => {
  it("reads the guard's interactive and idle states", async () => {
    expect(await readInteractiveState("/w/i.json", now, file(state({ state: "interactive" })))).toBe("interactive");
    expect(await readInteractiveState("/w/i.json", now, file(state({ state: "idle" })))).toBe("idle");
  });

  it("treats a missing, malformed, foreign or stale state as unknown", async () => {
    expect(await readInteractiveState(undefined, now)).toBe("unknown");
    expect(await readInteractiveState("/w/i.json", now, async () => { throw new Error("ENOENT"); })).toBe("unknown");
    expect(await readInteractiveState("/w/i.json", now, async () => "{not json")).toBe("unknown");
    expect(await readInteractiveState("/w/i.json", now, file({ ...state({ state: "interactive" }), schemaVersion: "x" })))
      .toBe("unknown");
    expect(await readInteractiveState("/w/i.json", now,
      file(state({ state: "interactive", observedAt: "2026-11-09T22:20:00.000Z" })))).toBe("unknown");
  });

  it("verifies echoes freely unless someone is using the apps", () => {
    expect(echoAllowed("idle", now - 1_000, 60_000, now)).toBe(true);
    expect(echoAllowed("unknown", now - 1_000, 60_000, now)).toBe(true);
    expect(echoAllowed("interactive", now - 59_999, 60_000, now)).toBe(false);
    expect(echoAllowed("interactive", now - 60_000, 60_000, now)).toBe(true);
  });

  it("parses the interactive knobs with safe defaults", async () => {
    const { mkdtemp, writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "mergin-pace-"));
    const secret = join(dir, "db");
    await writeFile(secret, "postgresql://rockdev_mergin_worker:x@database:5432/rockdev\n");
    const base = {
      ROCKDEV_MERGIN_OFFLINE_DATABASE_URL_FILE: secret,
      ROCKDEV_MERGIN_OFFLINE_ORIGIN: "http://mergin-server:5000",
      ROCKDEV_MERGIN_OFFLINE_PLATFORM_ORIGIN: "https://topomare.de",
      ROCKDEV_MERGIN_OFFLINE_PLATFORM_OIDC_ISSUER: "https://auth.topomare.de/realms/topomare",
      ROCKDEV_MERGIN_OFFLINE_PLATFORM_CLIENT_ID: "topomare-rockdev-api-service",
      ROCKDEV_MERGIN_OFFLINE_PLATFORM_CLIENT_SECRET_FILE: "/run/secrets/platform-client-secret",
      ROCKDEV_MERGIN_OFFLINE_WORKER_INSTANCE_ID: "test",
    };
    const defaults = await loadMerginOfflinePublisherConfig(base);
    expect(defaults.interactiveStateFile).toBeUndefined();
    expect(defaults.interactiveEchoIntervalMs).toBe(60_000);
    const set = await loadMerginOfflinePublisherConfig({ ...base,
      ROCKDEV_MERGIN_OFFLINE_INTERACTIVE_STATE_FILE: "/workload-summary/interactive-priority.json",
      ROCKDEV_MERGIN_OFFLINE_INTERACTIVE_ECHO_INTERVAL_MS: "90000" });
    expect(set.interactiveStateFile).toBe("/workload-summary/interactive-priority.json");
    expect(set.interactiveEchoIntervalMs).toBe(90_000);
    await expect(loadMerginOfflinePublisherConfig({ ...base,
      ROCKDEV_MERGIN_OFFLINE_INTERACTIVE_STATE_FILE: "relative.json" })).rejects.toThrow();
  });
});
