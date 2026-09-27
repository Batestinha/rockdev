import { describe, expect, it } from "vitest";
import { GeographicOfflineRegionSchema, geographicTextScore, normalizeSearchText, RockdevSearchResponseSchema } from "@topomare/rockdev-contracts";
import { searchDownloadedGeography } from "../src/geographic-search-offline.js";
import { geographicResultContext } from "../src/PlaceSearchResults.js";

const snapshot = { snapshotId: "osm-pilot", sourceUrl: "https://example.test/portugal.osm.pbf", sourceSha256: "a".repeat(64),
  snapshotAt: "2026-09-13T20:21:20.000Z", license: "ODbL-1.0", attribution: "OpenStreetMap contributors", territories: ["MAINLAND", "MADEIRA", "AZORES"] };
const entry = { origin: "GEOGRAPHIC", featureId: "osm:way:12", name: "Praia da Califórnia", aliases: ["California Beach"], category: "beach",
  locality: "Sesimbra", localityRelation: "NEAR", territory: "MAINLAND", location: { type: "Point", coordinates: [-9.095658, 38.442064] },
  bounds: null, sourceSnapshotId: "osm-pilot", importance: .65 };
const region = GeographicOfflineRegionSchema.parse({ schemaVersion: 5, contract: "topomare.rockdev.geographic-search-pack.v5", snapshot,
  bounds: { west: -9.11, south: 38.43, east: -9.08, north: 38.46 }, entries: [entry, { ...entry, featureId: "osm:node:2", name: "Califórnia", importance: .3 }] });

describe("downloaded geographic search", () => {
  it("finds accented local names, aliases and typing mistakes", () => {
    expect(normalizeSearchText("  São João — d’Água ")).toBe("sao joao d agua");
    for (const q of ["california", "californa", "California Beach"]) expect(searchDownloadedGeography({ q }, [region]).entries.some(e => e.featureId === "osm:way:12")).toBe(true);
    expect(geographicTextScore("california", "Califórnia")).toBeGreaterThan(geographicTextScore("california", "Praia da Califórnia"));
  });
  it("does not apply Rockdev lifecycle and kind filters to geographic records", () => {
    const result = searchDownloadedGeography({ q: "california", kind: "BOULDER", lifecycle: "BUSTED", includeArchived: false }, [region]);
    expect(result.entries).toHaveLength(2);
    expect(result.coverage).toBe("DOWNLOADED");
    expect(geographicResultContext(result.entries.find(e => e.featureId === "osm:way:12")!)).toContain("near Sesimbra");
  });
  it("accepts the active v6 search query when field filters are present",()=>{
    const result=searchDownloadedGeography({q:"california",scope:"ALL",characteristicFilters:[]},[region]);
    expect(result.entries.map(value=>value.name)).toContain("Praia da Califórnia");
  });
  it("keeps symbol-only searches literal instead of returning every downloaded entry", () => {
    const literalRegion = { ...region, entries: [...region.entries, { ...region.entries[0]!, featureId: "osm:node:literal", name: "100% Boulder" }] };
    expect(searchDownloadedGeography({ q: "%" }, [literalRegion]).entries.map(entry => entry.name)).toEqual(["100% Boulder"]);
    expect(searchDownloadedGeography({ q: "_" }, [literalRegion]).entries).toEqual([]);
    expect(geographicTextScore(" ", "anything")).toBe(1);
  });
  it("paginates locally and identifies changed-query cursors", () => {
    const first = searchDownloadedGeography({ q: "california", limit: 1 }, [region]);
    const second = searchDownloadedGeography({ q: "california", limit: 1, geographicCursor: first.nextCursor! }, [region]);
    expect(first.entries[0]!.featureId).not.toBe(second.entries[0]!.featureId);
    expect(() => searchDownloadedGeography({ q: "other", geographicCursor: first.nextCursor! }, [region])).toThrow(/changed/u);
    expect(() => searchDownloadedGeography({ q: "california", longitude: -9, latitude: 38,
      geographicCursor: first.nextCursor! }, [region])).toThrow(/changed/u);
    expect(() => searchDownloadedGeography({ q: "california", geographicCursor: first.nextCursor! },
      [{ ...region, bounds: { ...region.bounds, west: -9.12 } }])).toThrow(/changed/u);
  });
  it("does not claim nationwide coverage offline and permits source-bound entries from downloaded regions", () => {
    const geographic = searchDownloadedGeography({ q: "california" }, [region]);
    expect(RockdevSearchResponseSchema.parse({ schemaVersion: 5, contract: "topomare.rockdev.search.v5", query: { q: "california" },
      rockdev: { state: "NOT_REQUESTED", entries: [], nextCursor: null, message: null }, geographic }).geographic.coverage).toBe("DOWNLOADED");
    expect(searchDownloadedGeography({ q: "anything" }, []).state).toBe("UNAVAILABLE");
  });
});
