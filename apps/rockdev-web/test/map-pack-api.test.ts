import { describe, expect, it, vi } from "vitest";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { createPortableMapPackV2, loadPortableMapPackV2, portableMapPackV2DownloadUrl } from "../src/map-pack-api.js";

vi.mock("@topomare/rockdev-web-ui", () => ({ apiRequest: vi.fn() }));
const id = "00000000-0000-4000-8000-000000000001";
const input = { requestId: id, catalogVersion: "arrabida-map-v3",
  imagerySourceId: "arrabida-ortofotos-2025", geologySourceId: "arrabida-lneg-cgp50k-38b" };
const pack = { ...input, packId: id, state: "QUEUED", byteSize: 0, requestedAt: "2026-09-12T01:00:00.000Z" };

describe("current portable map transport", () => {
  it("creates, reads and downloads through v2 with the exact source request", async () => {
    const api = vi.mocked(apiRequest); api.mockReset();
    api.mockImplementation(async () => new Response(JSON.stringify(pack), { status: 200 }));
    expect(await createPortableMapPackV2(input)).toEqual(pack);
    expect(api).toHaveBeenCalledWith("/v2/rockdev/map-packs", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
    });
    expect(await loadPortableMapPackV2(id)).toEqual(pack);
    expect(api).toHaveBeenLastCalledWith(`/v2/rockdev/map-packs/${id}`, undefined);
    expect(portableMapPackV2DownloadUrl(id)).toBe(`/api/v2/rockdev/map-packs/${id}/file`);
  });

  it("rejects an old pack response without retrying an older route", async () => {
    const api = vi.mocked(apiRequest); api.mockReset();
    const { catalogVersion, geologySourceId, ...old } = pack;
    api.mockResolvedValue(new Response(JSON.stringify({ ...old, sourceVersion: "old", maximumZoom: 19 }), { status: 200 }));
    await expect(loadPortableMapPackV2(id)).rejects.toThrow();
    expect(api).toHaveBeenCalledTimes(1);
  });

  it("rejects receipts for another source request or pack", async () => {
    const api = vi.mocked(apiRequest); api.mockReset();
    api.mockResolvedValueOnce(new Response(JSON.stringify({ ...pack, geologySourceId: "different-geology" }), { status: 200 }));
    await expect(createPortableMapPackV2(input)).rejects.toThrow(/requested sources/);
    api.mockResolvedValueOnce(new Response(JSON.stringify({ ...pack, packId: "00000000-0000-4000-8000-000000000002" }), { status: 200 }));
    await expect(loadPortableMapPackV2(id)).rejects.toThrow(/identity mismatch/);
    expect(api).toHaveBeenCalledTimes(2);
  });
});
