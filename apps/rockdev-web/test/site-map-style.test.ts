import type {
  RockdevMapCatalog,
  RockdevPlaceV4,
} from "@topomare/rockdev-contracts";
import { describe, expect, it } from "vitest";
import { catalogStyle, mapPointsGeoJson } from "../src/PlaceMap.js";
import { mapMarkerImageId, mapMarkerKinds } from "../src/presentation-registry.js";
import { boundaryFootprint, geometryDraftGeoJson } from "../src/place-geometry-map.js";
import {mapSelectionVisibilityOperations} from '../src/site-map-policy.js';
import {placeFootprintBounds,type ContainerPlace} from '../src/place-map-hierarchy.js';
import {replacePortableMapSources} from '../src/portable-map-registry.js';

describe("resident MapLibre basemap stacks", () => {
  it('renders the saved vector base when the workspace has no explicit base selection or saved imagery',()=>{
    const catalog={catalogVersion:'offline',sources:[
      {sourceId:'vector',sourceVersion:'v1',role:'VECTOR_BASEMAP',kind:'VECTOR_PMTILES',vectorSchema:'PROTOMAPS',archiveUrl:'https://example.test/vector.pmtiles'},
      {sourceId:'ortofotos',sourceVersion:'v1',role:'IMAGERY_BASEMAP',kind:'XYZ_RASTER',tileSize:256,minimumZoom:0,maximumZoom:19,urlTemplate:'https://example.test/tiles/{z}/{x}/{y}.png'},
    ]} as unknown as RockdevMapCatalog;
    replacePortableMapSources([{sourceId:'vector',sourceVersion:'v1'}]);
    const style=catalogStyle(catalog,undefined,[],false,false);
    expect(Object.keys(style.sources)).toEqual(['rockdev-map-vector']);
    const vectorLayers=style.layers.filter(layer=>layer.id.startsWith('rockdev-base:vector:'));
    expect(vectorLayers.length).toBeGreaterThan(0);
    expect(vectorLayers.every(layer=>layer.layout?.visibility==='visible')).toBe(true);
    expect(new Map(mapSelectionVisibilityOperations(catalog,undefined,[]).map(op=>[op.layerId,op.visibility])).get('rockdev-base:vector:earth')).toBe('visible');
  });
  it('keeps the vector map below national imagery on initial load and selection changes',()=>{
    const catalog={catalogVersion:'national',sources:[
      {sourceId:'vector',sourceVersion:'v1',role:'VECTOR_BASEMAP',kind:'VECTOR_PMTILES',vectorSchema:'PROTOMAPS',archiveUrl:'https://example.test/vector.pmtiles'},
      {sourceId:'ortofotos',sourceVersion:'v1',role:'IMAGERY_BASEMAP',kind:'XYZ_RASTER',tileSize:256,minimumZoom:0,maximumZoom:19,
        urlTemplate:'https://example.test/tiles/{z}/{x}/{y}.png',coverage:{type:'Polygon',coordinates:[[[-10,37],[-6,37],[-6,42],[-10,37]]]}},
    ]} as unknown as RockdevMapCatalog;
    const style=catalogStyle(catalog,'ortofotos',[],false,true);
    expect(style.layers.filter(layer=>layer.id.startsWith('rockdev-base:vector:')).every(layer=>layer.layout?.visibility==='visible')).toBe(true);
    expect(style.layers.some(layer=>layer.id==='rockdev-base:ortofotos:coverage-mask')).toBe(false);
    for(const selected of ['vector','ortofotos','vector','ortofotos']) {
      const operations=new Map(mapSelectionVisibilityOperations(catalog,selected,[]).map(op=>[op.layerId,op.visibility]));
      expect(operations.get('rockdev-base:vector:earth')).toBe('visible');
      expect(operations.get('rockdev-base:ortofotos:raster')).toBe(selected==='ortofotos'?'visible':'none');
    }
  });
  it("closes a drawn boundary without mutating its vertices or inventing a label point", () => {
    const vertices:[number,number][]=[[-9,38],[-8.99,38],[-9,38.01]];
    const footprint=boundaryFootprint(vertices);
    expect(footprint.coordinates[0]).toEqual([...vertices,vertices[0]]);
    footprint.coordinates[0]![0]![0]=-8.5;
    expect(vertices[0]).toEqual([-9,38]);
    expect(geometryDraftGeoJson({vertices}).features.some(feature=>feature.properties?.kind==="label")).toBe(false);
    expect(()=>boundaryFootprint(vertices.slice(0,2))).toThrow(/three/u);
    expect(()=>boundaryFootprint([[181,38],[-8.99,38],[-9,38.01]])).toThrow();
  });
  it("does not install an ANALYSIS DEM as initial style terrain", () => {
    const catalog = {
      schemaVersion: 3,
      catalogVersion: "catalog-v3",
      sources: [{
        sourceId: "analysis-base",
        sourceVersion: "analysis-base-v1",
        role: "LIDAR_DEM",
        kind: "RASTER_DEM_PMTILES",
        archiveUrl: "https://example.test/analysis-base.pmtiles",
        minimumZoom: 8,
        maximumZoom: 16,
        tileSize: 256,
        encoding: "terrarium",
        resolutionClass: "BASE",
        nativeResolutionMetres: 10,
        terrainPurpose: "ANALYSIS",
        coverage: {
          type: "Polygon",
          coordinates: [[
            [-9.25, 38.4], [-8.85, 38.4], [-8.85, 38.65],
            [-9.25, 38.65], [-9.25, 38.4],
          ]],
        },
      }],
    } as unknown as RockdevMapCatalog;

    const style = catalogStyle(catalog, undefined, [], true, true);
    expect(style.terrain).toBeUndefined();
    expect(style.layers.find((layer) => layer.id === "terrain-hillshade-analysis-base")
      ?.layout?.visibility).toBe("none");
  });

  it("loads both sources but exposes only the selected namespaced basemap", () => {
    const catalog = {
      catalogVersion: "catalog-v3",
      sources: [
        {
          sourceId: "vector",
          sourceVersion: "vector-v1",
          role: "VECTOR_BASEMAP",
          kind: "VECTOR_PMTILES",
          vectorSchema: "PROTOMAPS",
          archiveUrl: "https://example.test/vector.pmtiles",
        },
        {
          sourceId: "ortofotos",
          sourceVersion: "imagery-v2",
          role: "IMAGERY_BASEMAP",
          kind: "COMPOSITE_IMAGERY",
          archiveUrl: "https://example.test/imagery.pmtiles",
          minimumZoom: 8,
          maximumZoom: 19,
          tileSize: 256,
          coverage: {
            type: "Polygon",
            coordinates: [[
              [-9.25, 38.4], [-8.85, 38.4], [-8.85, 38.65],
              [-9.25, 38.65], [-9.25, 38.4],
            ]],
          },
        },
      ],
    } as unknown as RockdevMapCatalog;
    const style = catalogStyle(catalog, "ortofotos", [], false, true);
    expect(Object.keys(style.sources)).toEqual([
      "rockdev-map-vector",
      "rockdev-map-ortofotos",
      "rockdev-base-mask:ortofotos",
    ]);
    const bases = style.layers.filter((layer) => layer.id.startsWith("rockdev-base:"));
    expect(bases.filter((layer) => layer.id.startsWith("rockdev-base:vector:"))
      .every((layer) => layer.layout?.visibility === "none")).toBe(true);
    expect(bases.filter((layer) => layer.id.startsWith("rockdev-base:ortofotos:")))
      .toEqual([
        expect.objectContaining({ id: "rockdev-base:ortofotos:raster",
          layout: { visibility: "visible" } }),
        expect.objectContaining({ id: "rockdev-base:ortofotos:coverage-mask",
          layout: { visibility: "visible" } }),
      ]);
  });
});

describe("development location map points", () => {
  it('frames the selected container from its current footprint vertices',()=>{
    const place={kind:'SECTOR',footprint:{type:'Polygon',coordinates:[[
      [-9.04,38.46],[-9.01,38.46],[-9.01,38.49],[-9.04,38.46],
    ]]}} as ContainerPlace;
    expect(placeFootprintBounds(place)).toEqual([[-9.04,38.46],[-9.01,38.49]]);
  });
  it("registers boulders through the browser-generated marker path", () => {
    expect(mapMarkerKinds).toContain("BOULDER");
    expect(mapMarkerImageId("BOULDER", "POTENTIAL_UNVISITED"))
      .toBe("rockdev-marker-BOULDER-POTENTIAL_UNVISITED");
  });

  it("keeps standalone place proposals visible at high zoom", () => {
    const region = {
      placeId: "arrabida-region",
      parentPlaceId: null,
      name: "Arrabida",
      kind: "REGION",
      lifecycle: "POTENTIAL_UNVISITED",
      source: "DIRECT",
      footprintMode: "PROVISIONAL",
      revealChildrenAtZoom: 10,
      labelPoint: { type: "Point", coordinates: [-9.006649244, 38.48231067] },
    } as RockdevPlaceV4;

    const points = mapPointsGeoJson([region], undefined, 14);

    expect(points.features.map((feature) => feature.id)).toEqual([
      "place:arrabida-region",
    ]);
  });

  it("uses footprint size for hierarchy expansion instead of the legacy reveal zoom", () => {
    const region = {
      placeId: "region",
      parentPlaceId: null,
      name: "Region",
      kind: "REGION",
      lifecycle: "POTENTIAL_UNVISITED",
      source: "DIRECT",
      footprintMode: "CURATED",
      revealChildrenAtZoom: 10,
      labelPoint: { type: "Point", coordinates: [-9, 38.48] },
      footprint:{type:'Polygon',coordinates:[[[-9.02,38.46],[-8.98,38.46],[-8.98,38.50],[-9.02,38.50],[-9.02,38.46]]]},
    } as RockdevPlaceV4;
    const area = {
      placeId: "area",
      parentPlaceId: "region",
      name: "Area",
      kind: "AREA",
      lifecycle: "POTENTIAL_UNVISITED",
      source: "DIRECT",
      footprintMode: "PROVISIONAL",
      revealChildrenAtZoom: 16,
      labelPoint: { type: "Point", coordinates: [-9.01, 38.47] },
      footprint:{type:'Polygon',coordinates:[[[-9.011,38.469],[-9.009,38.469],[-9.009,38.471],[-9.011,38.471],[-9.011,38.469]]]},
    } as RockdevPlaceV4;

    expect(mapPointsGeoJson([region, area], undefined, 9).features
      .map((feature) => feature.id)).toEqual(["place:region"]);
    expect(mapPointsGeoJson([region, area], undefined, 14).features
      .map((feature) => feature.id)).toEqual(["place:area"]);
    expect(mapPointsGeoJson([region, area], "region", 9).features
      .map((feature) => feature.id)).toEqual(["place:region"]);
  });

  it("keeps an Area visible until a child can replace it", () => {
    const area = {
      placeId: "park-area",
      parentPlaceId: "region",
      name: "Parque Natural da Arrábida",
      kind: "AREA",
      lifecycle: "POTENTIAL_UNVISITED",
      source: "DIRECT",
      footprintMode: "PROVISIONAL",
      revealChildrenAtZoom: 10,
      labelPoint: { type: "Point", coordinates: [-9.006649244, 38.48231067] },
    } as RockdevPlaceV4;

    expect(mapPointsGeoJson([area], undefined, 14).features.map(feature=>feature.id)).toEqual(["place:park-area"]);
  });

  it("keeps a small Sector inspectable through the shared Sector zoom boundary", () => {
    const sector = {
      placeId: "sector", parentPlaceId: null, name: "Sector", kind: "SECTOR",
      lifecycle: "DEVELOPMENT_STARTED", revealChildrenAtZoom: 17,
      labelPoint: { type: "Point", coordinates: [-8.5, 40] },
      footprint:{type:'Polygon',coordinates:[[[-8.5002,39.9998],[-8.4998,39.9998],[-8.4998,40.0002],[-8.5002,40.0002],[-8.5002,39.9998]]]},
    } as RockdevPlaceV4;
    const boulder = {
      placeId: "boulder", parentPlaceId: "sector", name: "Boulder", kind: "BOULDER",
      lifecycle: "DEVELOPMENT_STARTED", location: { type: "Point", coordinates: [-8.5001, 40] },
    } as RockdevPlaceV4;
    expect(mapPointsGeoJson([sector,boulder],undefined,16).features.map(feature=>feature.id)).toEqual(["place:sector"]);
    expect(mapPointsGeoJson([sector,boulder],undefined,16.85221).features.map(feature=>feature.id)).toEqual(["place:sector"]);
    expect(mapPointsGeoJson([sector,boulder],undefined,17).features.map(feature=>feature.id)).toEqual(["place:boulder"]);
    expect(mapPointsGeoJson([sector,boulder],undefined,22).features.map(feature=>feature.id)).toEqual(["place:boulder"]);
  });

});
