import { describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";

describe("Mergin browser-session boundary", () => {
  it("retired human Mergin browser handoffs cannot issue or consume credentials", async () => {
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
    const server = createServer({
      pool: { query: vi.fn() } as never,
      access: access as never,
      catalogProposals: { submit: vi.fn() } as never,
      catalogEvidenceToken: "catalog-evidence-service-token-000001",
    });

    const start = await server.inject({
      method: "GET",
      url: "/v1/rockdev/mergin-browser-session",
      headers: { cookie: "platform_session=opaque", host: "rockdev.topomare.de" },
    });
    expect(start.statusCode).toBe(410);
    expect(start.json()).toMatchObject({error:"protocol_retired"});
    expect(access.runAuthorized).not.toHaveBeenCalled();

    const wrongHost = await server.inject({
      method: "POST",
      url: "/internal/v1/rockdev/mergin-browser-session/consume",
      headers: { host: "rockdev.topomare.de", "content-type": "application/x-www-form-urlencoded" },
      payload: `code=${code}`,
    });
    expect(wrongHost.statusCode).toBe(410);

    const consumed = await server.inject({
      method: "POST",
      url: "/internal/v1/rockdev/mergin-browser-session/consume",
      headers: {
        host: "rockdevmap.topomare.de",
        "content-type": "application/x-www-form-urlencoded",
      },
      payload: `code=${code}`,
    });
    expect(consumed.statusCode).toBe(410);
    expect(access.runAuthorized).not.toHaveBeenCalled();
    await server.close();
  });
});
