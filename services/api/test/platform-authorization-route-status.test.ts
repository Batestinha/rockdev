import { describe, expect, it, vi } from "vitest";
import { createServer } from "../src/server.js";
import { PlatformRockdevAuthorizationError } from "../src/platform-rockdev-authorization-provider.js";

describe("Rockdev authorization failure responses", () => {
  it.each([
    ["provider_invalid", 502],
    ["provider_stale", 502],
    ["provider_unavailable", 503],
  ] as const)("maps %s to HTTP %s on workspace, Browse and map catalog routes", async (code, status) => {
    const access = {
      runAuthorized: vi.fn(async () => {
        throw new PlatformRockdevAuthorizationError(code, "sanitized fixture");
      }),
    };
    const server = createServer({
      pool: {} as never,
      access: access as never,
      catalogProposals: {} as never,
    });
    try {
      for (const url of [
        "/v5/rockdev/workspace-bootstrap",
        "/v6/rockdev/browse/paths",
        "/v4/rockdev/map-catalog",
      ]) {
        const response = await server.inject({
          method: "GET",
          url,
          headers: { authorization: "Bearer synthetic-human" },
        });
        expect(response.statusCode, url).toBe(status);
        expect(response.json(), url).toEqual({ error: code });
        expect(response.headers["cache-control"], url).toBe("no-store");
      }
      expect(access.runAuthorized).toHaveBeenCalledTimes(3);
    } finally {
      await server.close();
    }
  });
});
