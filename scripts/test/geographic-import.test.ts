import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type pg from "pg";
import { describe, expect, it, vi } from "vitest";
import { geographicTerritory, importGeographicSearch, prepareGeographicFeature } from "../import-geographic-search.js";

const line = { type: "LineString", coordinates: [[-9.1, 38.44], [-9.099, 38.441]] };
const polygon = { type: "Polygon", coordinates: [[[-9.1, 38.44], [-9.099, 38.44], [-9.099, 38.441], [-9.1, 38.44]]] };
const feature = (tags: Record<string, string>, geometry: unknown = line) => ({ type: "Feature", id: "w12", geometry,
  properties: { "@type": "way", "@id": "12", ...tags } });

describe("geographic OSM import", () => {
  it("classifies mainland and archipelago bounds and skips points outside the Portugal extraction envelope", () => {
    expect(geographicTerritory([-9.1, 38.44])).toBe("MAINLAND");
    expect(geographicTerritory([-16.9, 32.65])).toBe("MADEIRA");
    expect(geographicTerritory([-25.67, 37.74])).toBe("AZORES");
    expect(geographicTerritory([-3.7, 40.4])).toBeUndefined();
  });
  it("preserves accents, aliases and explicit address locality evidence", () => {
    const result = prepareGeographicFeature(feature({ name: "Praia da Califórnia", natural: "beach", alt_name: "California Beach", "addr:city": "Sesimbra" }), "snapshot");
    expect(result?.entry?.name).toBe("Praia da Califórnia");
    expect(result?.entry?.aliases).toContain("California Beach");
    expect(result?.entry?.localityRelation).toBe("WITHIN");
  });
  it("rejects retained global relations and keeps Portugal's separate island boundary parts", () => {
    expect(prepareGeographicFeature(feature({ name: "Atlantic Ocean" },
      { type: "LineString", coordinates: [[-34,35],[15,44]] }), "snapshot")).toBeUndefined();
    const portugal = prepareGeographicFeature(feature({ name: "Portugal", boundary: "administrative", admin_level: "2", "ISO3166-1": "PT" },
      { type: "MultiPolygon", coordinates: [polygon.coordinates, [[[-31.2,39],[-31.1,39],[-31.1,39.1],[-31.2,39]]]] }), "snapshot");
    expect(portugal?.entry?.category).toBe("country");
    expect(portugal?.entry?.territory).toBe("MAINLAND");
  });
  it("requires width and surface evidence before a road buffer can veto a candidate", () => {
    const uncertain = prepareGeographicFeature(feature({ highway: "residential", name: "Rua" }), "snapshot");
    expect(uncertain?.entry?.name).toBe("Rua");
    expect(uncertain?.exclusion).toBeUndefined();
    const verified = prepareGeographicFeature(feature({ highway: "residential", width: "6 m", surface: "asphalt" }), "snapshot");
    expect(verified?.exclusion?.properties.verifiedFootprint).toBe(true);
    expect(verified?.exclusion?.properties.uncertain).toBe(false);
    expect(verified?.exclusion?.bufferMetres).toBe(3);
    expect(prepareGeographicFeature(feature({ highway: "residential", width: "6", surface: "asphalt", tunnel: "yes" }), "snapshot")?.exclusion).toBeUndefined();
  });
  it("accepts richly translated OSM relations while bounding the searchable aliases", () => {
    const names = Object.fromEntries(Array.from({ length: 320 }, (_, i) => [`name:fixture-${i}`, `Nome ${i}`]));
    const result = prepareGeographicFeature(feature({ name: "Portugal", ...names }, polygon), "snapshot");
    expect(result?.entry?.aliases).toHaveLength(32);
    expect(Object.keys(result!.properties.tags as object)).toHaveLength(323);
  });
  it("rejects a late invalid feature before opening a database connection", async () => {
    const root = await mkdtemp(join(tmpdir(), "rockdev-geographic-preflight-"));
    try {
      const features = [feature({ name: "Valid" }), feature({ name: "Invalid" }, { type: "Point", coordinates: [999, 38] })];
      const body = features.map(value => JSON.stringify(value)).join("\n") + "\n", path = join(root, "features.ndjson");
      await writeFile(path, body);
      const connect = vi.fn(() => { throw new Error("Database must not be reached"); });
      await expect(importGeographicSearch({ connect } as unknown as pg.Pool, path, {
        schemaVersion: 5, contract: "topomare.rockdev.osm-geographic-extraction.v5", sourceUrl: "https://example.test/test.pbf",
        sourceSha256: "a".repeat(64), sourceByteSize: 123, snapshotAt: "2026-09-13T20:21:20Z", license: "ODbL-1.0", attribution: "Fixture",
        featureSha256: createHash("sha256").update(body).digest("hex"), featureByteSize: Buffer.byteLength(body),
        counts: { points: 1, lines: 1, areas: 0, invalidGeometry: 0, oversizedGeometry: 0 }, implementationSha256: "b".repeat(64),
      })).rejects.toThrow();
      expect(connect).not.toHaveBeenCalled();
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it("imports verified building polygons without converting ordinary OSM rocks into Rockdev records", () => {
    expect(prepareGeographicFeature(feature({ building: "yes" }, polygon), "snapshot")?.exclusion?.kind).toBe("BUILDING");
    expect(prepareGeographicFeature(feature({ building: "construction" }, polygon), "snapshot")?.exclusion?.properties.uncertain).toBe(true);
    const rock = prepareGeographicFeature(feature({ name: "Diamante", natural: "bare_rock" }, polygon), "snapshot");
    expect(rock?.entry?.origin).toBe("GEOGRAPHIC"); expect(rock?.exclusion).toBeUndefined();
  });
  it('retains actual mapped settlement landuse footprints but never buffers village place points',()=>{
    const residential=prepareGeographicFeature(feature({landuse:'residential',name:'Vila'},polygon),'snapshot');
    expect(residential?.exclusion?.kind).toBe('SETTLEMENT');
    expect(residential?.exclusion?.properties).toMatchObject({verifiedFootprint:true,sourceEvidence:'OSM_SETTLEMENT_LANDUSE'});
    const village=prepareGeographicFeature(feature({place:'village',name:'Vila'},
      {type:'Point',coordinates:[-9.1,38.44]}),'snapshot');
    expect(village?.exclusion).toBeUndefined();
    expect(prepareGeographicFeature(feature({landuse:'forest'},polygon),'snapshot')?.exclusion).toBeUndefined();
  });
});
