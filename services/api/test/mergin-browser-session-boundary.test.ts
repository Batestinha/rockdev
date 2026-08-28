import { describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";

describe("Mergin browser-session boundary", () => {
  it("authorizes entry, auto-posts the one-use code, and sets only a hardened host cookie", async () => {
    const access = {
      runAuthorized: vi.fn(async (_request, operation) => operation({
        topomareUserId: "05dfbe71-f768-49fa-b77a-acfa39d8e420",
        displayName: "Field user",
        credentialKind: "BROWSER_SESSION",
        providerDecisionId: "88888888-8888-4888-8888-888888888888",
        providerDecisionSha256: "8".repeat(64),
      })),
    };
    const code = "a".repeat(43);
    const bridge = {
      consumeUrl: "https://rockdevmap.topomare.de/topomare-session/consume",
      publicHost: "rockdevmap.topomare.de",
      issue: vi.fn().mockResolvedValue(code),
      consume: vi.fn().mockResolvedValue({
        sessionCookie: "opaque-mergin-cookie",
        projectUrl: "https://rockdevmap.topomare.de/projects/topomare/rockdev",
      }),
    };
    const server = createServer({
      pool: { query: vi.fn() } as never,
      access: access as never,
      catalogProposals: { submit: vi.fn() } as never,
      catalogEvidenceToken: "catalog-evidence-service-token-000001",
      merginBrowserSession: bridge as never,
    });

    const start = await server.inject({
      method: "GET",
      url: "/v1/rockdev/mergin-browser-session",
      headers: { cookie: "platform_session=opaque", host: "rockdev.topomare.de" },
    });
    expect(start.statusCode).toBe(200);
    expect(start.headers["cache-control"]).toBe("no-store");
    expect(start.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(start.body).toContain(`name=\"code\" value=\"${code}\"`);
    expect(start.body).toContain("document.forms[0].submit()");
    expect(access.runAuthorized.mock.calls[0]?.[0]).toMatchObject({
      permissionKey: "rockdev.view",
      credential: { kind: "BROWSER_SESSION" },
    });

    const wrongHost = await server.inject({
      method: "POST",
      url: "/internal/v1/rockdev/mergin-browser-session/consume",
      headers: { host: "rockdev.topomare.de", "content-type": "application/x-www-form-urlencoded" },
      payload: `code=${code}`,
    });
    expect(wrongHost.statusCode).toBe(400);
    expect(bridge.consume).not.toHaveBeenCalled();

    const consumed = await server.inject({
      method: "POST",
      url: "/internal/v1/rockdev/mergin-browser-session/consume",
      headers: {
        host: "rockdevmap.topomare.de",
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: `code=${code}`,
    });
    expect(consumed.statusCode).toBe(303);
    expect(consumed.headers.location).toBe(
      "https://rockdevmap.topomare.de/projects/topomare/rockdev",
    );
    expect(consumed.headers["set-cookie"]).toBe(
      "session=opaque-mergin-cookie; Path=/; Secure; HttpOnly; SameSite=Lax",
    );
    expect(bridge.consume).toHaveBeenCalledWith(code);
    await server.close();
  });
});
