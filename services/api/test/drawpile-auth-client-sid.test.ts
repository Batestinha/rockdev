import { describe, expect, it, vi } from "vitest";
import { DrawpileExternalAuthService } from "../src/drawpile-auth-service.js";

const userId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01";
const launchId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";
const alias = "tm_0000000000000000001";
const drawingSession = "01m2z21r5g365wnmsvt9p02jdr";
const clientSid = "f3521a7e10cd48f098e42baf9de264ab";

describe("Drawpile external authentication", () => {
  it("accepts a Drawpile client SID distinct from the scoped drawing session", async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("drawpile_identity_aliases")) return { rows: [{ alias }] };
      if (sql.includes("FROM rockdev.topo_editor_launches")) return { rows: [{
        token_id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d03",
        drawing_document_id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d04",
        topo_line_id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d05",
        allowed_operation: "ROUTE_GESTURE_V1",
        preset: { color: "#ff334e" },
        expires_at: new Date("2026-09-23T02:00:00Z"),
        lease_id: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d06",
        drawpile_session_ulid: drawingSession,
        drawpile_layer_id: "2",
      }] };
      return { rows: [] };
    });
    const client = { query, release: vi.fn() };
    const pool = { connect: vi.fn(async () => client) };
    const signer = { keyId: "test-key", sign: vi.fn(() => "signed-token") };
    const service = new DrawpileExternalAuthService(pool as never, signer as never, {
      group: "rockdev-drawers", origin: "https://rockdev.topomare.de",
    }, () => Date.parse("2026-09-23T01:00:00Z"));

    await expect(service.authenticate(userId, {
      username: alias, nonce: "1234", group: "rockdev-drawers",
      launchId, session: clientSid,
    })).resolves.toEqual({ status: "auth", token: "signed-token" });
    expect(signer.sign).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: drawingSession, launchId, username: alias, nonce: "1234",
    }));
    expect(query.mock.calls.some(([sql]) => sql.includes("UPDATE rockdev.topo_editor_launches"))).toBe(true);
    expect(client.release).toHaveBeenCalledOnce();
  });
});
