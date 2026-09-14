import {readFile} from "node:fs/promises";
import {describe,expect,it} from "vitest";
import {RockdevMapCatalogV4Schema,type RockdevGeoJsonArea} from "@topomare/rockdev-contracts";
import {mapStyleSources} from "../src/map-catalog-api.js";
import {terrainSourceForViewport} from "../src/terrain-selection.js";

const catalog=RockdevMapCatalogV4Schema.parse(JSON.parse(await readFile(new URL("../../../scripts/tests/discovery-geospatial-fixture.json",import.meta.url),"utf8")).catalog);
const island:RockdevGeoJsonArea={type:"Polygon",coordinates:[[[-17.4,32.3],[-16.5,32.3],[-16.5,33.1],[-17.4,33.1],[-17.4,32.3]]]};
const base=catalog.sources.find(source=>source.sourceId==="arrabida-base-dem")!;
const current=RockdevMapCatalogV4Schema.parse({...catalog,sources:[...catalog.sources,{...base,
  sourceId:"madeira-display",sourceVersion:"madeira-display-current",coverage:island,
  terrainModel:"DSM",terrainPurpose:"VISUALIZATION",nativeResolutionMetres:30,minimumZoom:0}]});

describe("current map download source selection",()=>{
  it("includes covered island terrain and annotations without selecting Arrábida-only DEMs",()=>{
    const viewport={west:-16.92,south:32.64,east:-16.89,north:32.67,zoom:16};
    const sources=mapStyleSources(current,"portugal-vector",[],true,viewport);
    expect(sources.map(source=>source.sourceId)).toEqual(["portugal-vector","madeira-display"]);
    expect(terrainSourceForViewport(current,viewport)?.sourceId).toBe("madeira-display");
  });
  it("retains covered base terrain for lower zooms and omits detail above the selected download zoom",()=>{
    const viewport={west:-9.1,south:38.44,east:-9.09,north:38.45,zoom:12};
    const sources=mapStyleSources(current,"arrabida-ortofotos-2025",[],true,viewport);
    expect(sources.map(source=>source.sourceId)).toContain("arrabida-base-dem");
    expect(sources.some(source=>source.sourceId==="arrabida-terrain-render"||source.sourceId==="arrabida-lidar-dem")).toBe(false);
    expect(sources.map(source=>source.sourceId)).toContain("portugal-vector");
  });
});
