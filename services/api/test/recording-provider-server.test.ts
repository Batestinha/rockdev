import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Pool } from "pg";
import { describe, expect, it, vi } from "vitest";
import { createRecordingProviderServer } from "../src/rockdev/recording-provider-server.js";

const contributionId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d40";
const recording = Buffer.from("DPREC test recording", "utf8");
const sha256 = "a".repeat(64);
const token = "recording-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx";

async function fixture() {
  const fixtureRoot = join(process.cwd(), "../drawpile-command-agent/test/fixtures");
  const query = vi.fn(async (statement: string) => {
    if (statement.includes("current_user")) return { rows: [{ role: "rockdev_recording_provider" }] };
    return { rows: [{
      contribution_id: contributionId,
      sha256,
      byte_size: String(recording.length),
      mime_type: "application/x-drawpile-recording",
      bytes: recording,
      drawpile_layer_id: null,
    }] };
  });
  const server = createRecordingProviderServer({
    config: {
      serviceToken: token,
      capabilityHmac: Buffer.alloc(32, 0x5a),
      tlsKey: await readFile(join(fixtureRoot, "test-tls-key.pem")),
      tlsCertificate: await readFile(join(fixtureRoot, "test-tls-certificate.pem")),
      publicOrigin: "https://recording-provider:59643",
    },
    pool: { query } as unknown as Pool,
    now: () => Date.parse("2026-08-27T10:00:00.000Z"),
  });
  return { server, query };
}

describe("recording-provider HTTP boundary", () => {
  it("issues a short request-bound capability and returns only exact retained bytes", async () => {
    const { server } = await fixture();
    const authorization = await server.inject({
      method: "POST",
      url: `/v1/contributions/${contributionId}/read-authorizations`,
      headers: { authorization: `Bearer ${token}` },
      payload: { schemaVersion: 1, contributionId, sha256, byteSize: recording.length },
    });
    expect(authorization.statusCode).toBe(200);
    const body = authorization.json();
    expect(body).toMatchObject({ schemaVersion: 1, contributionId, sha256,
      byteSize: recording.length, expiresAt: "2026-08-27T10:02:00.000Z" });
    const readUrl = new URL(body.url);
    const response = await server.inject({
      method: "GET",
      url: `${readUrl.pathname}${readUrl.search}`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.rawPayload).toEqual(recording);
    expect(response.headers["cache-control"]).toBe("no-store");
    await server.close();
  });

  it("conceals missing or tampered capabilities and rejects untrusted control callers", async () => {
    const { server } = await fixture();
    const unauthorized = await server.inject({
      method: "POST",
      url: `/v1/contributions/${contributionId}/read-authorizations`,
      payload: { schemaVersion: 1, contributionId, sha256, byteSize: recording.length },
    });
    expect(unauthorized.statusCode).toBe(401);
    const tampered = await server.inject({
      method: "GET",
      url: `/v1/recordings/${sha256}?contributionId=${contributionId}&byteSize=${recording.length}` +
        "&expiresAt=2026-08-27T10%3A02%3A00.000Z&cap=" + "A".repeat(43),
    });
    expect(tampered.statusCode).toBe(404);
    await server.close();
  });
});
