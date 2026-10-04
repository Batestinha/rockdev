import { describe, expect, it, vi } from "vitest";
import { ROCKDEV_PLACES_V5_CONTRACT } from "@topomare/rockdev-contracts";
import { createServer } from "../src/server.js";
import { RockdevPlaceService } from "../src/rockdev/place-service.js";
import { RockdevBrowseV2Service } from "../src/rockdev/browse-v2-service.js";

describe("v7 map viewport with Browse filters", () => {
  it("passes only viewport fields to the strict place parser and applies Browse filters separately", async () => {
    const viewport = vi.spyOn(RockdevPlaceService.prototype, "viewport").mockResolvedValue({
      schemaVersion: 5, contract: ROCKDEV_PLACES_V5_CONTRACT, places: [], truncated: false,
    });
    const archived = vi.spyOn(RockdevBrowseV2Service.prototype, "archivedPlaceIds")
      .mockResolvedValue(new Set());
    const browse = vi.spyOn(RockdevBrowseV2Service.prototype, "matchingMapBrowseIds")
      .mockResolvedValue({ ids: new Set(), truncated: false });
    const characteristics = vi.spyOn(RockdevBrowseV2Service.prototype, "matchingMapPlaceIds")
      .mockResolvedValue(new Set());
    const server = createServer({
      logger: false,
      pool: { query: vi.fn() } as never,
      access: { runAuthorized: vi.fn(async (_request, operation) => operation({
        topomareUserId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01", permissionKey: "rockdev.view",
      })) } as never,
      catalogProposals: { submit: vi.fn() } as never,
      catalogEvidenceToken: "catalog-evidence-service-token-000001",
      featureFlags: { spatialEpoch: true, dgtAcquisition: false, discovery: false },
    });
    try {
      const filters = [{ key: "TIDE_DEPENDENT" }];
      const params = new URLSearchParams({ west: "-9", south: "38", east: "-8", north: "39",
        zoom: "11", limit: "50", archive: "ALL", q: "Capitão", kind: "BOULDER",
        stage: "VISITED", characteristicFilters: JSON.stringify(filters) });
      const response = await server.inject({ method: "GET", url: `/v7/rockdev/places/viewport?${params}`,
        headers: { cookie: "platform_session=opaque" } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ places: [], truncated: false });
      expect(viewport).toHaveBeenCalledWith("018fd3dd-7f55-7c33-b2c7-66c6f7f14d01", {
        west: -9, south: 38, east: -8, north: 39, zoom: 11, limit: 50,
        includeArchived: true, includeBusted: false, characteristicFilters: [],
      });
      expect(archived).toHaveBeenCalledWith([]);
      expect(browse).toHaveBeenCalledWith({ q: "Capitão", kind: "BOULDER", stage: "VISITED",
        archive: "ALL", characteristicFilters: filters }, []);
      expect(characteristics).toHaveBeenCalledWith([], filters, true);
    } finally {
      await server.close();
      vi.restoreAllMocks();
    }
  });
});
