import { afterEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { reserveGoogle3DLoad } from "../src/google-3d-load-api.js";
vi.mock("@topomare/rockdev-web-ui", () => ({ apiRequest: vi.fn() }));
const request = vi.mocked(apiRequest);
afterEach(() => vi.resetAllMocks());
describe("Google 3D allowance client", () => {
  it("uses the authenticated POST boundary and accepts an explicit allowance", async () => {
    request.mockResolvedValue(new Response('{"allowed":true}', { status: 201 }));
    await expect(reserveGoogle3DLoad()).resolves.toBeUndefined();
    expect(request).toHaveBeenCalledWith("/v1/rockdev/maps/google-3d/loads", expect.objectContaining({ method: "POST", cache: "no-store", redirect: "error", body: "{}" }));
  });
  it.each(["DAY", "MONTH"])("explains an exhausted %s allowance", async period => {
    request.mockResolvedValue(new Response(JSON.stringify({ allowed: false, period, resetsAt: "2030-01-01T00:00:00.000Z" }), { status: 429 }));
    await expect(reserveGoogle3DLoad()).rejects.toThrow(period === "DAY" ? /daily/ : /monthly/);
  });
  it.each([[201, '{}'], [201, '{"allowed":true,"unexpected":1}'], [429, '{"allowed":true}'], [503, '{}'], [201, ' '.repeat(4097)]])("fails closed on status %s or an invalid body", async (status, body) => {
    request.mockResolvedValue(new Response(body, { status }));
    await expect(reserveGoogle3DLoad()).rejects.toThrow(/could not check/);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
