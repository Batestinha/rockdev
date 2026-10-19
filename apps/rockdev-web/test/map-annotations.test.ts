import { describe, expect, it } from "vitest";
import { validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import type { RockdevMapCatalog } from "@topomare/rockdev-contracts";
import { applyMapAnnotations,buildingMapFacts, DEFAULT_MAP_ANNOTATIONS, mapAnnotationLayers, MAP_GLYPH_URL } from "../src/map-annotations.js";
import {featureFilter} from '@maplibre/maplibre-gl-style-spec';
import { catalogStyle } from "../src/PlaceMap.js";
import { replacePortableMapSources } from "../src/portable-map-registry.js";

const catalog = { schemaVersion: 4, catalogVersion: "annotation-test", sources: [
  { sourceId: "portugal", sourceVersion: "osm-test", kind: "VECTOR_PMTILES", role: "VECTOR_BASEMAP", vectorSchema: "PROTOMAPS",
    archiveUrl: "https://example.test/portugal.pmtiles" },
  { sourceId: "photo", sourceVersion: "photo-test", kind: "XYZ_RASTER", role: "IMAGERY_BASEMAP", minimumZoom: 0, maximumZoom: 19,
    tileSize: 256, urlTemplate: "https://example.test/{z}/{x}/{y}.png" },
] } as unknown as RockdevMapCatalog;

describe("map names, POIs and buildings", () => {
  it("uses valid MapLibre expressions and glyphs for every independent annotation layer", () => {
    const layers = mapAnnotationLayers(catalog, DEFAULT_MAP_ANNOTATIONS);
    const errors = validateStyleMin({ version: 8, glyphs: `https://example.test${MAP_GLYPH_URL}`,
      sources: { "rockdev-map-portugal": { type: "vector", tiles: ["https://example.test/{z}/{x}/{y}.pbf"] } }, layers });
    expect(errors.map(error => error.message)).toEqual([]);
    expect(layers.map(layer => "source-layer" in layer ? layer["source-layer"] : undefined)).toEqual(["roads", "roads", "buildings", "roads", "places", "pois", "pois"]);
  });
  it("keeps annotation overlays visible over photography and changes controls independently", () => {
    const style = catalogStyle(catalog, "photo", [], false, true);
    for (const name of ["place-names", "poi-labels"])
      expect(style.layers.find(layer => layer.id.endsWith(name))?.layout?.visibility).toBe("visible");
    expect(style.layers.find(layer=>layer.id.endsWith('street-names'))?.layout?.visibility).toBe('visible');
    const roads=mapAnnotationLayers(catalog,{...DEFAULT_MAP_ANNOTATIONS,roadsEnabled:true});
    expect(roads.find(layer=>layer.id.endsWith('street-names'))?.layout?.visibility).toBe('visible');
    expect(style.layers.find(layer => layer.id.endsWith("buildings-3d"))?.layout?.visibility).toBe("none");
    const toggled = mapAnnotationLayers(catalog, { ...DEFAULT_MAP_ANNOTATIONS, namesEnabled: false, buildingsEnabled: false });
    // OSM labels control all text; the POI toggle independently retains icons.
    expect(toggled.find(layer => layer.id.endsWith("poi-labels"))?.layout?.visibility).toBe("none");
    expect(toggled.find(layer => layer.id.endsWith("poi-icons"))?.layout?.visibility).toBe("visible");
    expect(toggled.find(layer => layer.id.endsWith("place-names"))?.layout?.visibility).toBe("none");
    expect(toggled.find(layer => layer.id.endsWith("buildings-3d"))?.layout?.visibility).toBe("none");
  });
  it("identifies estimated building heights instead of claiming source measurements", () => {
    expect(buildingMapFacts({ height: 14, min_height: 3 })).toEqual({ heightMetres: 14, baseHeightMetres: 3, estimatedHeight: false });
    expect(buildingMapFacts({})).toEqual({ heightMetres: 6, baseHeightMetres: 0, estimatedHeight: true });
    expect(buildingMapFacts({ height: "bad" }).estimatedHeight).toBe(true);
  });
  it("does not require headers from unrelated sources for a cold offline pack",()=>{
    replacePortableMapSources([{sourceId:"portugal",sourceVersion:"osm-test"}]);
    const style=catalogStyle(catalog,"portugal",[],true,false);
    expect(Object.keys(style.sources)).toEqual(["rockdev-map-portugal"]);
    expect(style.terrain).toBeUndefined();
    expect(style.layers.some(layer=>layer.id.endsWith("poi-labels"))).toBe(true);
    expect(style.layers.some(layer=>layer.id.includes("photo"))).toBe(false);
  });
  it('keeps legacy roads after toggling controls in an offline pack without outdoor bytes',()=>{
    const current={...catalog,sources:[...catalog.sources,{...catalog.sources[0],sourceId:'outdoor',
      outdoorContract:'topomare.rockdev.outdoor-vector.v1'}]} as unknown as RockdevMapCatalog;
    const filters=new Map();
    applyMapAnnotations({getSource:(id:string)=>id==='rockdev-map-portugal'?{}:undefined,getLayer:()=>({}),
      setLayoutProperty:()=>{},setFilter:(id:string,value:unknown)=>filters.set(id,value)} as never,
      current,{...DEFAULT_MAP_ANNOTATIONS,roadsEnabled:true});
    expect(featureFilter(filters.get('rockdev-annotations:portugal:roads-fill')).filter({zoom:12},
      {type:2,properties:{kind:'major_road'}})).toBe(true);
  });
});
