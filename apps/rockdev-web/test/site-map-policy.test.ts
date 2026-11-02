import { describe, expect, it } from "vitest";
import {
  DEFAULT_TERRAIN_ENABLED,
  DETECTOR_CANDIDATE_HIT_LAYER_IDS,
  initialMapCollectionNeedsFrame,
  initializeWhenMapStyleReady,
  isValidDraftMarkerCoordinate,
  mapItemSelectionCoordinate,
  mapSelectionNeedsCenter,
  mapSelectionVisibilityOperations,
  candidateQueryBounds,
  candidateViewportRefused,
  CANDIDATE_QUERY_MAX_AREA_SQUARE_DEGREES,
  mapViewportNeedsUpdate,
  PLACE_HIT_LAYER_IDS,
  siteMapContainerClassName,
  siteMapStyleIdentity,
  terrainConfigurationNeedsApply,
} from "../src/site-map-policy.js";
import type { RockdevMapCatalog, RockdevPlaceV4 } from "@topomare/rockdev-contracts";

describe("MapLibre container ownership", () => {
  it("defaults to flat 2D terrain", () => {
    expect(DEFAULT_TERRAIN_ENABLED).toBe(false);
  });

  it("uses only visible point markers for place pointer hits", () => {
    expect(PLACE_HIT_LAYER_IDS).toEqual(["rockdev-places"]);
    expect(PLACE_HIT_LAYER_IDS).not.toContain("rockdev-place-footprint-lines");
    expect(PLACE_HIT_LAYER_IDS).not.toContain("rockdev-place-footprints");
  });

  it("makes the visible detector-candidate halo and area fill part of its click target", () => {
    expect(DETECTOR_CANDIDATE_HIT_LAYER_IDS).toContain("rockdev-detector-candidate-halo");
    expect(DETECTOR_CANDIDATE_HIT_LAYER_IDS).not.toContain("rockdev-detector-area-fill");
    expect(DETECTOR_CANDIDATE_HIT_LAYER_IDS).toContain("rockdev-detector-area-selected-fill");
  });

  it("allows draft markers outside Arrabida while rejecting invalid world coordinates", () => {
    expect(isValidDraftMarkerCoordinate([-9.2, 38.4])).toBe(true);
    expect(isValidDraftMarkerCoordinate([181, 38.4])).toBe(false);
    expect(isValidDraftMarkerCoordinate([-9.2, Number.NaN])).toBe(false);
  });

  it("initializes interactive layers from style readiness without waiting for full map load", () => {
    let styleLoad: (() => void) | undefined;
    let initialized = 0;
    const target = {
      once(event: "style.load", listener: () => void) {
        expect(event).toBe("style.load");
        styleLoad = listener;
      },
      isStyleLoaded: () => false,
    };

    initializeWhenMapStyleReady(target, () => {
      initialized += 1;
    });
    expect(initialized).toBe(0);
    styleLoad?.();
    styleLoad?.();
    expect(initialized).toBe(1);
  });

  it("closes the already-loaded style race and still initializes only once", () => {
    let styleLoad: (() => void) | undefined;
    let queued: (() => void) | undefined;
    let initialized = 0;
    const target = {
      once(_event: "style.load", listener: () => void) {
        styleLoad = listener;
      },
      isStyleLoaded: () => true,
    };

    initializeWhenMapStyleReady(target, () => {
      initialized += 1;
    }, (callback) => {
      queued = callback;
    });
    expect(initialized).toBe(0);
    queued?.();
    styleLoad?.();
    expect(initialized).toBe(1);
  });

  it("retains both React and MapLibre containment classes through interaction toggles", () => {
    const modes = [false, true, false, true, true, false];
    const classes = modes.map(siteMapContainerClassName);

    for (const className of classes) {
      expect(className.split(" ")).toEqual(expect.arrayContaining([
        "maplibregl-map",
        "site-map",
      ]));
    }
    expect(classes[1]).toContain("site-map--picking");
    expect(classes[2]).not.toContain("site-map--picking");
  });

  it("does not include interaction, terrain, or selection modes in the reconstruction key", () => {
    const identity = siteMapStyleIdentity("catalog-v2");
    const interactionModes = [
      { marker: false, coordinate: false, pack: false, terrain: "NONE", enabled3d: false },
      { marker: true, coordinate: false, pack: false, terrain: "NONE", enabled3d: false },
      { marker: false, coordinate: true, pack: false, terrain: "ELEVATION", enabled3d: true },
      { marker: false, coordinate: false, pack: true, terrain: "PROFILE", enabled3d: false },
    ];
    expect(interactionModes.map(() =>
      siteMapStyleIdentity("catalog-v2")))
      .toEqual(interactionModes.map(() => identity));
    expect(siteMapStyleIdentity("catalog-v2")).toBe(identity);
    expect(siteMapStyleIdentity("catalog-v3")).not.toBe(identity);
  });

  it("hides every base before showing one namespaced stack", () => {
    const catalog = {
      sources: [
        { sourceId: "vector", role: "VECTOR_BASEMAP", kind: "VECTOR_PMTILES", vectorSchema: "PROTOMAPS" },
        { sourceId: "ortofotos", role: "IMAGERY_BASEMAP", kind: "COMPOSITE_IMAGERY" },
        { sourceId: "trails", role: "TRAIL_OVERLAY", kind: "VECTOR_TRAILS_PMTILES" },
      ],
    } as unknown as RockdevMapCatalog;
    const operations = mapSelectionVisibilityOperations(catalog, "ortofotos", ["trails"]);
    const firstVisibleBase = operations.findIndex((operation) =>
      operation.layerId.startsWith("rockdev-base:") && operation.visibility === "visible");
    expect(firstVisibleBase).toBeGreaterThan(0);
    expect(operations.slice(0, firstVisibleBase).filter((operation) =>
      operation.layerId.startsWith("rockdev-base:")).every((operation) =>
      operation.visibility === "none")).toBe(true);
    expect(operations.filter((operation) =>
      operation.layerId.startsWith("rockdev-base:vector:") && operation.visibility === "visible"))
      .toHaveLength(0);
    expect(operations.filter((operation) =>
      operation.layerId.startsWith("rockdev-base:ortofotos:") && operation.visibility === "visible"))
      .toHaveLength(2);
    expect(operations.filter((operation) =>
      operation.layerId.startsWith("rockdev-overlay:trails:") && operation.visibility === "visible"))
      .toHaveLength(3);
  });

  it("centers once for a selected map item across viewport refreshes", () => {
    expect(mapSelectionNeedsCenter(undefined, "place-a")).toBe(true);
    expect(mapSelectionNeedsCenter("place-a", "place-a")).toBe(false);
    expect(mapSelectionNeedsCenter("place-a", "place-b")).toBe(true);
    expect(mapSelectionNeedsCenter(undefined, undefined)).toBe(false);
  });

  it("centers a selected Boulder on its coordinate rather than an ancestor label point", () => {
    const boulder = {
      placeId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d40",
      kind: "BOULDER", featureKind:"BOULDER",
      parentPlaceId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d41",
      location: { type: "Point", coordinates: [-9.104, 38.443] },
    } as RockdevPlaceV4;
    const ancestor = {
      placeId: boulder.parentPlaceId,
      kind: "SECTOR",
      labelPoint: { type: "Point", coordinates: [-8.5, 39] },
    } as RockdevPlaceV4;

    expect(mapItemSelectionCoordinate([ancestor, boulder], boulder.placeId))
      .toEqual([-9.104, 38.443]);
  });

  it("frames the unselected collection only once when data becomes available", () => {
    expect(initialMapCollectionNeedsFrame(false, undefined, 0)).toBe(false);
    expect(initialMapCollectionNeedsFrame(false, undefined, 12)).toBe(true);
    expect(initialMapCollectionNeedsFrame(true, undefined, 12)).toBe(false);
    expect(initialMapCollectionNeedsFrame(false, "place-a", 12)).toBe(false);
  });

  it("does not reload viewport data for duplicate MapLibre moveend reports", () => {
    const viewport = {
      west: -9.140994,
      south: 38.425385,
      east: -9.040412,
      north: 38.48198,
      zoom: 14,
    };
    expect(mapViewportNeedsUpdate(undefined, viewport)).toBe(true);
    expect(mapViewportNeedsUpdate(viewport, { ...viewport })).toBe(false);
    expect(mapViewportNeedsUpdate(viewport, {
      ...viewport,
      west: viewport.west + 1e-8,
      zoom: viewport.zoom + 1e-5,
    })).toBe(false);
    expect(mapViewportNeedsUpdate(viewport, {
      ...viewport,
      west: viewport.west + 0.001,
    })).toBe(true);
  });

  it("does not recreate an unchanged terrain configuration after moveend", () => {
    expect(terrainConfigurationNeedsApply(
      { source: "terrain-arrabida", exaggeration: 1 },
      "terrain-arrabida",
    )).toBe(false);
    expect(terrainConfigurationNeedsApply(null, "terrain-arrabida")).toBe(true);
    expect(terrainConfigurationNeedsApply(
      { source: "terrain-sintra", exaggeration: 1 },
      "terrain-arrabida",
    )).toBe(true);
    expect(terrainConfigurationNeedsApply(
      { source: "terrain-arrabida", exaggeration: 2 },
      "terrain-arrabida",
    )).toBe(true);
    expect(terrainConfigurationNeedsApply(
      { source: "terrain-arrabida", exaggeration: 1 },
      undefined,
    )).toBe(true);
    expect(terrainConfigurationNeedsApply(null, undefined)).toBe(false);
  });
});

describe('outdoor display source ownership',()=>{
  it('retains geographic context behind the detailed outdoor source',()=>{
    const catalog={sources:[
      {sourceId:'outdoor',role:'VECTOR_BASEMAP',kind:'VECTOR_PMTILES',outdoorContract:'v1'},
      {sourceId:'context',role:'VECTOR_BASEMAP',kind:'VECTOR_PMTILES',vectorSchema:'PROTOMAPS'},
      {sourceId:'contours',role:'LIDAR_CONTOURS',kind:'VECTOR_PMTILES'},
    ]} as unknown as RockdevMapCatalog;
    const operations=mapSelectionVisibilityOperations(catalog,'outdoor',[]);
    expect(operations).toContainEqual({layerId:'rockdev-base:context:earth',visibility:'visible'});
    expect(operations).toContainEqual({layerId:'rockdev-overlay:contours:contours',visibility:'none'});
    expect(operations).toContainEqual({layerId:'rockdev-overlay:contours:contour-labels',visibility:'none'});
  });
});

describe('candidate query bounds',()=>{
  const view={west:-9.1,south:38.4,east:-9,north:38.5};
  it('adds a margin and reuses it while panning inside',()=>{
    const first=candidateQueryBounds(view,undefined,false,.04);
    expect(first.west).toBeCloseTo(-9.125);expect(first.north).toBeCloseTo(38.525);expect(first.footprints).toBe(false);
    expect(candidateQueryBounds({west:-9.12,south:38.41,east:-9.02,north:38.51},first,false,.04)).toBe(first);
    expect(candidateQueryBounds({west:-9.2,south:38.41,east:-9.1,north:38.51},first,false,.04)).not.toBe(first);
  });
  it('never reuses a truncated sample and refetches when footprints become needed',()=>{
    const first=candidateQueryBounds(view,undefined,false,.04);
    expect(candidateQueryBounds(view,first,true,.04)).toEqual({...view,footprints:false});
    expect(candidateQueryBounds({west:-9.06,south:38.45,east:-9.03,north:38.47},first,false,.04).footprints).toBe(true);
  });
  const area=(b:{west:number;south:number;east:number;north:number})=>(b.east-b.west)*(b.north-b.south);
  it('keeps every requested box inside the area the server accepts',()=>{
    for(const viewport of [{west:-9,south:36,east:-4,north:41},{west:-9.5,south:37.1,east:-6.75,north:41.33},{west:-9,south:36,east:-4.01,north:40.99}]){
      expect(candidateViewportRefused(viewport)).toBe(false);
      const box=candidateQueryBounds(viewport,undefined,false,.04);
      expect(area(box)).toBeLessThanOrEqual(CANDIDATE_QUERY_MAX_AREA_SQUARE_DEGREES);
      expect(box.west).toBeLessThanOrEqual(viewport.west);expect(box.north).toBeGreaterThanOrEqual(viewport.north);
    }
  });
  it('loads candidates when zooming in from the refused national opening view',()=>{
    // Viewports logged from a phone on 2026-11-02: the opening z6 view is refused, then z7.07 and z9.95.
    const opening={west:-10.155,south:36.066,east:-5.585,north:42.958},z7={west:-9.146,south:37.6,east:-6.966,north:40.96},z10={west:-7.47,south:39.05,east:-7.17,north:39.51};
    expect(candidateViewportRefused(opening)).toBe(true);
    // The workspace keeps no bounds for a refused viewport, so the first readable one starts fresh.
    const first=candidateQueryBounds(z7,undefined,false,.04);
    expect(area(first)).toBeLessThanOrEqual(CANDIDATE_QUERY_MAX_AREA_SQUARE_DEGREES);
    expect(first.west).toBeCloseTo(-9.691,2);
    // Zooming in stays inside markers already read, without a second request.
    expect(candidateQueryBounds(z10,first,false,.04)).toBe(first);
  });
});
