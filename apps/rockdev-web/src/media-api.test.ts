import { beforeEach, describe, expect, it, vi } from "vitest";

const apiRequest = vi.hoisted(() => vi.fn());
vi.mock("@topomare/rockdev-web-ui", () => ({ apiRequest }));

import { authorizePhotoRead } from "./media-api.js";

const sha256 = "a".repeat(64);
const authorized = () => new Response(JSON.stringify({
  url: "https://rockdevphotos.topomare.de/v1/objects/photo",
  expiresAt: new Date(Date.now() + 300_000).toISOString(),
  sha256,
}), { status: 200, headers: { "content-type": "application/json" } });

beforeEach(() => apiRequest.mockReset());

describe("photo preview authorizations", () => {
  it("sends one request at a time to a gateway with one read slot", async () => {
    let active = 0;
    let maximumActive = 0;
    apiRequest.mockImplementation(async () => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return authorized();
    });

    await Promise.all(["1", "2", "3", "4"].map((id) => authorizePhotoRead(id)));
    expect(maximumActive).toBe(1);
    expect(apiRequest).toHaveBeenCalledTimes(4);
  });

  it("retries a temporary media capacity failure", async () => {
    apiRequest
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: "media_gateway_unavailable" }), {
        status: 503, headers: { "content-type": "application/json" },
      }))
      .mockResolvedValueOnce(authorized());

    await expect(authorizePhotoRead("5")).resolves.toMatchObject({ sha256 });
    expect(apiRequest).toHaveBeenCalledTimes(2);
  });
});
