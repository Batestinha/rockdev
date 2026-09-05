import type {
  RockdevDetectorCandidateMapItem,
  RockdevMapCatalog,
  RockdevMapSource,
  RockdevPlaceV2,
  RockdevSiteRecord,
  RockdevSiteState,
} from "@topomare/rockdev-contracts";
import maplibregl, {
  type GeoJSONSource,
  type LngLatBoundsLike,
  type Map as MapLibreMap,
  type Marker,
  type StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef, useState } from "react";
import type { TerrainTool } from "./MapLayerControl.js";
import { installPersistentPmtilesProtocol } from "./offline-pmtiles.js";
import {
  baseLayerIds,
  baseLayerPrefix,
  mapSelectionVisibilityOperations,
  overlayLayerIds,
  overlayLayerPrefix,
  siteMapContainerClassName,
  siteMapStyleIdentity,
  initialMapCollectionNeedsFrame,
  mapSelectionNeedsCenter,
  terrainConfigurationNeedsApply,
  type MapLayerVisibility,
} from "./site-map-policy.js";
import { detectorCandidatesGeoJson } from "./detector-map-policy.js";
import { mapLibreRasterSource, residentMapStyleSources } from "./map-catalog-api.js";
import {
  terrainSourceForViewport,
  type TerrainDemSource,
} from "./terrain-selection.js";
import { AnalyticalTerrainSampler, type TerrainSampleStatus } from "./terrain-sampler.js";
import {
  lifecyclePresentation, markerImage, RESTRICTED_TRAIL_CASING, trailPresentation,
} from "./presentation-registry.js";

const stateColors: Record<RockdevSiteState, string> = Object.fromEntries(
  Object.entries(lifecyclePresentation).filter(([key]) => key !== "ARCHIVED")
    .map(([key, value]) => [key, value.color]),
) as Record<RockdevSiteState, string>;

export type TerrainMeasurement = {
  kind: "ELEVATION";
  status: TerrainSampleStatus;
  coordinate: [number, number];
  elevationMetres?: number;
  sourceId?: string;
  nativeResolutionMetres?: number;
} | {
  kind: "PROFILE";
  status: TerrainSampleStatus;
  from: [number, number];
  to: [number, number];
  samples: { distanceMetres: number; elevationMetres?: number }[];
  sourceId?: string;
  nativeResolutionMetres?: number;
};

export interface MapNavigationOverlay {
  route: [number, number][];
  destination: [number, number];
  currentPosition?: [number, number];
  accuracyMetres?: number;
}

export interface TrailSegmentFacts {
  osmWayId?: string;
  trailClass?: string;
  name?: string;
  ref?: string;
  surface?: string;
  accessClass?: string;
}

export interface MapSelectionBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

function sourceName(_catalog: RockdevMapCatalog, source: RockdevMapSource): string {
  return `rockdev-map-${source.sourceId}`;
}

function visibility(selected: boolean): { visibility: MapLayerVisibility } {
  return { visibility: selected ? "visible" : "none" };
}

function coverageMask(source: RockdevMapSource): GeoJSON.Feature<GeoJSON.MultiPolygon> {
  const polygons = source.coverage.type === "Polygon"
    ? [source.coverage.coordinates]
    : source.coverage.coordinates;
  const world: [number, number][] = [
    [-180, -85.05112878], [180, -85.05112878],
    [180, 85.05112878], [-180, 85.05112878], [-180, -85.05112878],
  ];
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "MultiPolygon",
      coordinates: [
        [world, ...polygons.map((polygon) => polygon[0]!)],
        ...polygons.flatMap((polygon) => polygon.slice(1).map((hole) => [hole])),
      ],
    },
  };
}

export function catalogStyle(
  catalog: RockdevMapCatalog | undefined,
  baseSourceId: string | undefined,
  overlaySourceIds: string[],
  terrainActive: boolean,
  _online: boolean,
): StyleSpecification {
  const style: Record<string, unknown> = {
    version: 8,
    sources: {},
    layers: [{ id: "background", type: "background", paint: { "background-color": "#e8ede9" } }],
  };
  if (!catalog) return style as unknown as StyleSpecification;
  const sources = style.sources as Record<string, unknown>;
  const layers = style.layers as Record<string, unknown>[];
  // Keep DEM sources resident so interaction-mode toggles can change terrain
  // without replacing the MapLibre instance or resetting its camera.
  const selected = residentMapStyleSources(catalog);
  const selectedOverlays = new Set(overlaySourceIds);
  const dems = selected.filter((source) => source.role === "LIDAR_DEM" &&
    source.kind === "RASTER_DEM_PMTILES");
  const baseDem = dems.find((source) =>
    "resolutionClass" in source && source.resolutionClass === "BASE");

  for (const source of selected) {
    const name = sourceName(catalog, source);
    if (
      source.kind === "VECTOR_PMTILES" || source.kind === "VECTOR_TRAILS_PMTILES" ||
      source.kind === "RASTER_PMTILES" || source.kind === "GEOLOGY_RASTER_PMTILES" ||
      source.kind === "RASTER_DEM_PMTILES" || source.kind === "COMPOSITE_IMAGERY"
    ) {
      installPersistentPmtilesProtocol(
        (scheme, handler) => maplibregl.addProtocol(scheme, handler),
        source.archiveUrl,
        source.sourceVersion,
      );
    }
    if (source.kind === "VECTOR_PMTILES" || source.kind === "VECTOR_TRAILS_PMTILES") {
      sources[name] = { type: "vector", url: `pmtiles://${source.archiveUrl}` };
    } else if (
      source.kind === "RASTER_PMTILES" || source.kind === "GEOLOGY_RASTER_PMTILES" ||
      source.kind === "COMPOSITE_IMAGERY" ||
      source.kind === "XYZ_RASTER" || source.kind === "WMS_RASTER"
    ) {
      sources[name] = mapLibreRasterSource(source);
    } else if (source.kind === "RASTER_DEM_PMTILES") {
      sources[name] = {
        type: "raster-dem", url: `pmtiles://${source.archiveUrl}`,
        tileSize: source.tileSize, encoding: source.encoding,
      };
    }
  }

  const bases = selected.filter((source) => source.role === "VECTOR_BASEMAP" ||
    source.role === "SATELLITE_BASEMAP" || source.role === "IMAGERY_BASEMAP");
  for (const vectorBase of bases.filter((source) => source.kind === "VECTOR_PMTILES")) {
    const source = sourceName(catalog, vectorBase);
    const prefix = baseLayerPrefix(vectorBase.sourceId);
    const layout = visibility(vectorBase.sourceId === baseSourceId);
    if (vectorBase.sourceLayer) {
      layers.push({
        id: `${prefix}generic`, type: "line", source, "source-layer": vectorBase.sourceLayer,
        layout,
        paint: { "line-color": "#6f746f", "line-width": 1 },
      });
    } else if (vectorBase.vectorSchema === "PROTOMAPS") {
      layers.push(
        { id: `${prefix}earth`, type: "fill", source, "source-layer": "earth", layout,
          paint: { "fill-color": "#e8e4d8" } },
        { id: `${prefix}landcover`, type: "fill", source, "source-layer": "landcover", layout,
          paint: { "fill-color": "#dce8d3", "fill-opacity": 0.72 } },
        { id: `${prefix}landuse`, type: "fill", source, "source-layer": "landuse", layout,
          paint: { "fill-color": "#e4e2d5", "fill-opacity": 0.58 } },
        { id: `${prefix}water`, type: "fill", source, "source-layer": "water", layout,
          paint: { "fill-color": "#a9cfdf" } },
        { id: `${prefix}buildings`, type: "fill", source, "source-layer": "buildings", minzoom: 11, layout,
          paint: { "fill-color": "#d4ccc1", "fill-outline-color": "#c1b8aa" } },
        { id: `${prefix}boundaries`, type: "line", source, "source-layer": "boundaries", layout,
          paint: { "line-color": "#9b968e", "line-width": 0.8, "line-dasharray": [3, 2] } },
        { id: `${prefix}roads`, type: "line", source, "source-layer": "roads", layout,
          paint: {
            "line-color": ["match", ["get", "kind"], "highway", "#d08f63",
              "major_road", "#d7a16e", "#ffffff"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.5, 12, 1.5, 15, 4],
          } },
      );
    } else {
      layers.push(
        { id: `${prefix}landcover`, type: "fill", source, "source-layer": "landcover", layout,
          paint: { "fill-color": "#dde8d2", "fill-opacity": 0.7 } },
        { id: `${prefix}landuse`, type: "fill", source, "source-layer": "landuse", layout,
          paint: { "fill-color": "#e7e4d8", "fill-opacity": 0.55 } },
        { id: `${prefix}park`, type: "fill", source, "source-layer": "park", layout,
          paint: { "fill-color": "#d5e8cd", "fill-opacity": 0.75 } },
        { id: `${prefix}water`, type: "fill", source, "source-layer": "water", layout,
          paint: { "fill-color": "#a9cfdf" } },
        { id: `${prefix}waterway`, type: "line", source, "source-layer": "waterway", layout,
          paint: { "line-color": "#8dbdd2", "line-width": 1.2 } },
        { id: `${prefix}buildings`, type: "fill", source, "source-layer": "building", minzoom: 13, layout,
          paint: { "fill-color": "#d4ccc1", "fill-outline-color": "#c1b8aa" } },
        { id: `${prefix}boundaries`, type: "line", source, "source-layer": "boundary", layout,
          paint: { "line-color": "#9b968e", "line-width": 0.8, "line-dasharray": [3, 2] } },
        { id: `${prefix}roads`, type: "line", source, "source-layer": "transportation", layout,
          paint: {
            "line-color": ["match", ["get", "class"], "motorway", "#d08f63", "trunk", "#d7a16e", "#ffffff"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.5, 12, 1.5, 16, 5],
          } },
      );
    }
  }
  for (const base of bases.filter((source) => source.kind !== "VECTOR_PMTILES")) {
    const prefix = baseLayerPrefix(base.sourceId);
    const layout = visibility(base.sourceId === baseSourceId);
    layers.push({
      id: `${prefix}raster`, type: "raster", source: sourceName(catalog, base), layout,
      paint: { "raster-fade-duration": 0 },
    });
    if (base.role === "SATELLITE_BASEMAP" || base.role === "IMAGERY_BASEMAP") {
      const maskSource = `rockdev-base-mask:${base.sourceId}`;
      sources[maskSource] = { type: "geojson", data: coverageMask(base) };
      layers.push({
        id: `${prefix}coverage-mask`, type: "fill", source: maskSource, layout,
        paint: { "fill-color": "#e8ede9", "fill-opacity": 1 },
      });
    }
  }

  const overlays = selected.filter((source) => source.role === "LIDAR_SLOPE" ||
    source.role === "LIDAR_CONTOURS" || source.role === "TRAIL_OVERLAY" ||
    source.role === "GEOLOGY_OVERLAY");
  for (const overlay of overlays) {
    const source = sourceName(catalog, overlay);
    const prefix = overlayLayerPrefix(overlay.sourceId);
    const layout = visibility(selectedOverlays.has(overlay.sourceId));
    if (overlay.role === "LIDAR_SLOPE") {
      layers.push({
        id: `${prefix}slope`, type: "raster", source, layout,
        paint: { "raster-opacity": 0.58, "raster-fade-duration": 0 },
      });
    } else if (overlay.role === "GEOLOGY_OVERLAY" && overlay.kind === "GEOLOGY_RASTER_PMTILES") {
      layers.push({
        id: `${prefix}geology`, type: "raster", source, layout,
        paint: { "raster-opacity": overlay.initialOpacity, "raster-fade-duration": 0 },
      });
    } else if (overlay.role === "LIDAR_CONTOURS" && overlay.kind === "VECTOR_PMTILES") {
      layers.push({
        id: `${prefix}contours`, type: "line", source, layout,
        "source-layer": overlay.sourceLayer ?? "contours",
        paint: {
          "line-color": "#5a4631", "line-opacity": 0.72,
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.45, 17, 1.25],
        },
      });
    } else if (overlay.role === "TRAIL_OVERLAY" && overlay.kind === "VECTOR_TRAILS_PMTILES") {
      layers.push(
        {
          id: `${prefix}casing`, type: "line", source, layout,
          "source-layer": overlay.sourceLayer, minzoom: 12,
          paint: {
            "line-color": ["case",
              ["in", ["get", "accessClass"], ["literal", ["PRIVATE", "PROHIBITED"]]],
              RESTRICTED_TRAIL_CASING, "#402c16"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 12, 1.2, 16, 5.2, 19, 8],
            "line-opacity": 0.88,
          },
        },
        {
          id: `${prefix}trails`, type: "line", source, layout,
          "source-layer": overlay.sourceLayer, minzoom: 12,
          paint: {
            "line-color": ["match", ["get", "trailClass"],
              "TRACK", trailPresentation.TRACK.color,
              "BRIDLEWAY", trailPresentation.BRIDLEWAY.color,
              "STEPS", trailPresentation.STEPS.color,
              "UNPAVED_ROAD", trailPresentation.UNPAVED_ROAD.color,
              "FOOTWAY", trailPresentation.FOOTWAY.color,
              trailPresentation.PATH.color],
            "line-width": ["interpolate", ["linear"], ["zoom"], 12, 0.7, 16, 3.2, 19, 5],
            "line-dasharray": ["match", ["get", "trailClass"],
              "PATH", ["literal", [...trailPresentation.PATH.dash]],
              "FOOTWAY", ["literal", [...trailPresentation.FOOTWAY.dash]],
              "TRACK", ["literal", [...trailPresentation.TRACK.dash]],
              "BRIDLEWAY", ["literal", [...trailPresentation.BRIDLEWAY.dash]],
              "STEPS", ["literal", [...trailPresentation.STEPS.dash]],
              "UNPAVED_ROAD", ["literal", [...trailPresentation.UNPAVED_ROAD.dash]],
              ["literal", [...trailPresentation.PATH.dash]]],
          },
        },
        {
          id: `${prefix}labels`, type: "symbol", source,
          "source-layer": overlay.sourceLayer, minzoom: 15,
          filter: ["has", "name"],
          layout: {
            ...layout,
            "symbol-placement": "line",
            "text-field": ["get", "name"],
            "text-size": 11,
            "text-max-angle": 35,
          },
          paint: { "text-color": "#312719", "text-halo-color": "#fff8dc", "text-halo-width": 1.2 },
        },
      );
    }
  }
  for (const dem of dems) {
    const source = sourceName(catalog, dem);
    layers.push({
      id: `terrain-hillshade-${dem.sourceId}`, type: "hillshade", source,
      paint: { "hillshade-exaggeration": 0.35, "hillshade-shadow-color": "#40382f" },
      layout: { visibility: terrainActive && dem.sourceId === baseDem?.sourceId ? "visible" : "none" },
    });
  }
  if (terrainActive && baseDem) {
    style.terrain = { source: sourceName(catalog, baseDem),
      exaggeration: "displayExaggeration" in baseDem ? baseDem.displayExaggeration ?? 1 : 1 };
  }
  return style as unknown as StyleSpecification;
}

function applyLayerSelection(
  catalog: RockdevMapCatalog | undefined,
  instance: MapLibreMap,
  baseSourceId: string | undefined,
  overlaySourceIds: readonly string[],
): void {
  if (!catalog) return;
  for (const operation of mapSelectionVisibilityOperations(
    catalog,
    baseSourceId,
    overlaySourceIds,
  )) {
    if (instance.getLayer(operation.layerId)) {
      instance.setLayoutProperty(operation.layerId, "visibility", operation.visibility);
    }
  }
}

function sitesGeoJson(sites: RockdevSiteRecord[], selectedSiteId?: string): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: sites.map((site) => ({
      type: "Feature", id: site.id, geometry: site.location,
      properties: {
        id: site.id, name: site.name, state: site.state,
        color: stateColors[site.state], selected: site.id === selectedSiteId,
        iconId: `rockdev-marker-SECTOR-${site.state}`,
      },
    })),
  };
}

function placePointsGeoJson(
  places: RockdevPlaceV2[],
  selectedPlaceId: string | undefined,
  zoom: number,
): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: places.flatMap((place) => {
      const geometry = place.kind === "BOULDER" ? place.location : place.labelPoint;
      if (!geometry || (place.kind !== "BOULDER" && zoom >= place.revealChildrenAtZoom)) return [];
      return [{
        type: "Feature" as const, id: place.placeId, geometry,
        properties: {
          id: place.placeId, name: place.name, kind: place.kind, state: place.lifecycle,
          color: lifecyclePresentation[place.lifecycle].color,
          iconId: place.kind === "BOULDER"
            ? "rockdev-marker-BOULDER"
            : `rockdev-marker-${place.kind}-${place.lifecycle}`,
          selected: place.placeId === selectedPlaceId,
        },
      }];
    }),
  };
}

export function mapPointsGeoJson(
  sites: RockdevSiteRecord[],
  places: RockdevPlaceV2[] | undefined,
  selectedItemId: string | undefined,
  zoom: number,
): GeoJSON.FeatureCollection {
  const siteFeatures = sitesGeoJson(sites, selectedItemId);
  if (!places) return siteFeatures;
  const placeFeatures = placePointsGeoJson(places, selectedItemId, zoom);
  const renderedPlaceIds = new Set(placeFeatures.features.map((feature) => feature.id));
  return {
    type: "FeatureCollection",
    features: [
      ...placeFeatures.features,
      ...siteFeatures.features.filter((feature) => !renderedPlaceIds.has(feature.id)),
    ],
  };
}

function placeFootprintsGeoJson(
  places: RockdevPlaceV2[],
  selectedPlaceId?: string,
): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: places.flatMap((place) => place.kind === "BOULDER" ? [] : [{
      type: "Feature" as const, id: place.placeId, geometry: place.footprint,
      properties: {
        id: place.placeId, name: place.name, kind: place.kind, state: place.lifecycle,
        color: lifecyclePresentation[place.lifecycle].color,
        selected: place.placeId === selectedPlaceId,
      },
    }]),
  };
}

function emptyProfile(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

function emptyLine(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

async function addInteractiveLayers(
  instance: MapLibreMap,
  sites: RockdevSiteRecord[],
  hierarchyPlaces: RockdevPlaceV2[] | undefined,
  selectedSiteId: string | undefined,
  detectorCandidates: RockdevDetectorCandidateMapItem[],
  selectedDetectorCandidateId: string | undefined,
  showDetectorCandidates: boolean,
) {
  for (const kind of ["REGION", "AREA", "SECTOR"] as const) {
    for (const lifecycle of Object.keys(lifecyclePresentation) as Array<keyof typeof lifecyclePresentation>) {
      const id = `rockdev-marker-${kind}-${lifecycle}`;
      if (!instance.hasImage(id)) instance.addImage(id, markerImage(kind, lifecycle), { pixelRatio: 2 });
    }
  }
  if (!instance.hasImage("rockdev-marker-BOULDER")) {
    const boulder = await instance.loadImage("/icons/boulder.svg");
    instance.addImage("rockdev-marker-BOULDER", boulder.data, { pixelRatio: 2, sdf: true });
  }
  instance.addSource("rockdev-profile", { type: "geojson", data: emptyProfile() });
  instance.addLayer({
    id: "rockdev-profile", type: "line", source: "rockdev-profile",
    paint: { "line-color": "#d4380d", "line-width": 3, "line-dasharray": [2, 1] },
  });
  instance.addSource("rockdev-detector-candidates", {
    type: "geojson",
    data: detectorCandidatesGeoJson(
      detectorCandidates,
      selectedDetectorCandidateId,
      showDetectorCandidates,
    ),
    cluster: true,
    clusterMaxZoom: 15,
    clusterRadius: 48,
  });
  instance.addLayer({
    id: "rockdev-detector-clusters", type: "circle", source: "rockdev-detector-candidates",
    filter: ["has", "point_count"],
    paint: {
      "circle-radius": ["step", ["get", "point_count"], 16, 25, 21, 100, 27],
      "circle-color": ["step", ["get", "point_count"], "#4f6f52", 25, "#315c3a", 100, "#173f29"],
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 2,
    },
  });
  instance.addLayer({
    id: "rockdev-detector-cluster-count", type: "symbol", source: "rockdev-detector-candidates",
    filter: ["has", "point_count"],
    layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 11 },
    paint: { "text-color": "#ffffff" },
  });
  instance.addLayer({
    id: "rockdev-detector-candidate-halo", type: "circle", source: "rockdev-detector-candidates",
    filter: ["!", ["has", "point_count"]],
    paint: {
      "circle-radius": ["case", ["get", "selected"], 11, 8],
      "circle-color": "#ffffff",
      "circle-opacity": 0.94,
    },
  });
  instance.addLayer({
    id: "rockdev-detector-candidates", type: "circle", source: "rockdev-detector-candidates",
    filter: ["!", ["has", "point_count"]],
    paint: {
      "circle-radius": ["case", ["get", "selected"], 7, 5],
      "circle-color": ["get", "color"],
      "circle-stroke-color": ["case", ["get", "selected"], "#102a43", "#ffffff"],
      "circle-stroke-width": ["case", ["get", "selected"], 2.5, 1],
    },
  });
  instance.addSource("rockdev-place-footprints", {
    type: "geojson", data: hierarchyPlaces
      ? placeFootprintsGeoJson(hierarchyPlaces, selectedSiteId) : emptyLine(),
  });
  instance.addLayer({
    id: "rockdev-place-footprints", type: "fill", source: "rockdev-place-footprints",
    paint: {
      "fill-color": ["get", "color"],
      "fill-opacity": ["case", ["get", "selected"], 0.2, 0.08],
      "fill-outline-color": ["get", "color"],
    },
  });
  instance.addLayer({
    id: "rockdev-place-footprint-lines", type: "line", source: "rockdev-place-footprints",
    paint: {
      "line-color": ["get", "color"],
      "line-width": ["case", ["get", "selected"], 3, 1.25],
    },
  });
  instance.addSource("rockdev-sites", {
    type: "geojson",
    data: mapPointsGeoJson(sites, hierarchyPlaces, selectedSiteId, instance.getZoom()),
    cluster: true,
    clusterMaxZoom: 17,
    clusterRadius: 44,
  });
  instance.addLayer({
    id: "rockdev-place-clusters", type: "circle", source: "rockdev-sites",
    filter: ["has", "point_count"],
    paint: {
      "circle-radius": ["step", ["get", "point_count"], 16, 25, 21, 100, 27],
      "circle-color": "#315c3a", "circle-stroke-color": "#ffffff", "circle-stroke-width": 2,
    },
  });
  instance.addLayer({
    id: "rockdev-place-cluster-count", type: "symbol", source: "rockdev-sites",
    filter: ["has", "point_count"],
    layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 11 },
    paint: { "text-color": "#ffffff" },
  });
  instance.addLayer({
    id: "rockdev-site-halo", type: "circle", source: "rockdev-sites",
    filter: ["!", ["has", "point_count"]],
    paint: {
      "circle-radius": ["case", ["get", "selected"], 11, 8],
      "circle-color": ["case", ["get", "selected"], "#102a43", "#ffffff"],
    },
  });
  instance.addLayer({
    id: "rockdev-sites", type: "symbol", source: "rockdev-sites",
    filter: ["!", ["has", "point_count"]],
    layout: {
      "icon-image": ["get", "iconId"], "icon-size": ["case", ["get", "selected"], 1.35, 1],
      "icon-allow-overlap": ["step", ["zoom"], false, 18, true],
      "icon-ignore-placement": ["step", ["zoom"], false, 18, true],
      "icon-rotation-alignment": "viewport",
    },
    paint: { "icon-color": ["get", "color"] },
  });
  instance.addSource("rockdev-pack-selection", { type: "geojson", data: emptyLine() });
  instance.addLayer({
    id: "rockdev-pack-selection-fill", type: "fill", source: "rockdev-pack-selection",
    paint: { "fill-color": "#52c41a", "fill-opacity": 0.12 },
  });
  instance.addLayer({
    id: "rockdev-pack-selection", type: "line", source: "rockdev-pack-selection",
    paint: { "line-color": "#389e0d", "line-width": 2, "line-dasharray": [3, 2] },
  });
  instance.addSource("rockdev-navigation", { type: "geojson", data: emptyLine() });
  instance.addLayer({
    id: "rockdev-navigation", type: "line", source: "rockdev-navigation",
    paint: { "line-color": "#096dd9", "line-width": 5, "line-opacity": 0.9 },
  });
  instance.addSource("rockdev-navigation-destination", { type: "geojson", data: emptyLine() });
  instance.addLayer({
    id: "rockdev-navigation-destination-halo", type: "circle",
    source: "rockdev-navigation-destination",
    paint: { "circle-radius": 11, "circle-color": "#ffffff", "circle-opacity": 0.94 },
  });
  instance.addLayer({
    id: "rockdev-navigation-destination", type: "circle",
    source: "rockdev-navigation-destination",
    paint: { "circle-radius": 7, "circle-color": "#096dd9", "circle-stroke-color": "#003a8c", "circle-stroke-width": 2 },
  });
  instance.addSource("rockdev-navigation-position", { type: "geojson", data: emptyLine() });
  instance.addLayer({
    id: "rockdev-navigation-accuracy", type: "circle", source: "rockdev-navigation-position",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 12, 4, 19, 18],
      "circle-color": "#1677ff", "circle-opacity": 0.16,
      "circle-stroke-color": "#1677ff", "circle-stroke-width": 1,
    },
  });
  instance.addLayer({
    id: "rockdev-navigation-position", type: "circle", source: "rockdev-navigation-position",
    paint: { "circle-radius": 6, "circle-color": "#1677ff", "circle-stroke-color": "#fff", "circle-stroke-width": 2 },
  });
}

function terrainSourceForMap(
  catalog: RockdevMapCatalog | undefined,
  instance: MapLibreMap,
): TerrainDemSource | undefined {
  const bounds = instance.getBounds();
  return terrainSourceForViewport(catalog, {
    west: bounds.getWest(), south: bounds.getSouth(),
    east: bounds.getEast(), north: bounds.getNorth(), zoom: instance.getZoom(),
  });
}

function applyTerrainSource(
  catalog: RockdevMapCatalog | undefined,
  instance: MapLibreMap,
  active: boolean,
): TerrainDemSource | undefined {
  const selected = active ? terrainSourceForMap(catalog, instance) : undefined;
  const selectedSourceName = selected ? sourceName(catalog!, selected) : undefined;
  for (const source of catalog?.sources ?? []) {
    if (source.kind !== "RASTER_DEM_PMTILES") continue;
    const layerId = `terrain-hillshade-${source.sourceId}`;
    if (instance.getLayer(layerId)) {
      instance.setLayoutProperty(layerId, "visibility", source.sourceId === selected?.sourceId
        ? "visible" : "none");
    }
  }
  if (terrainConfigurationNeedsApply(
    instance.getTerrain(), selectedSourceName, selected?.displayExaggeration ?? 1,
  )) {
    instance.setTerrain(selectedSourceName ? {
      source: selectedSourceName,
      exaggeration: selected?.displayExaggeration ?? 1,
    } : null);
  }
  return selected;
}

export function SiteMap({
  sites, hierarchyPlaces, selectedSiteId, mapCatalog, baseSourceId, overlaySourceIds,
  terrainEnabled, terrainTool, coordinatePicking, imageryArchiveRevision, geologyArchiveRevision,
  onSelect, onCoordinatePick,
  online = true,
  detectorCandidates = [], showDetectorCandidates = false, selectedDetectorCandidateId,
  markerPlacementEnabled = false, draftMarker, navigation,
  packSelectionEnabled = false, packBounds,
  onDetectorCandidateSelect, onDraftMarkerChange, onPackBoundsChange,
  onTrailSegment, onTerrainMeasurement, onViewportChange,
}: {
  sites: RockdevSiteRecord[];
  hierarchyPlaces?: RockdevPlaceV2[];
  selectedSiteId?: string;
  detectorCandidates?: RockdevDetectorCandidateMapItem[];
  showDetectorCandidates?: boolean;
  selectedDetectorCandidateId?: string;
  mapCatalog?: RockdevMapCatalog;
  baseSourceId?: string;
  overlaySourceIds: string[];
  imageryArchiveRevision?: string;
  geologyArchiveRevision?: string;
  terrainEnabled: boolean;
  terrainTool: TerrainTool;
  coordinatePicking: boolean;
  online?: boolean;
  markerPlacementEnabled?: boolean;
  packSelectionEnabled?: boolean;
  draftMarker?: [number, number];
  packBounds?: MapSelectionBounds;
  navigation?: MapNavigationOverlay;
  onSelect: (siteId: string) => void;
  onDetectorCandidateSelect?: (candidateId: string) => void;
  onCoordinatePick: (longitude: number, latitude: number) => void;
  onDraftMarkerChange?: (coordinate: [number, number]) => void;
  onPackBoundsChange?: (bounds: MapSelectionBounds) => void;
  onTrailSegment?: (facts: TrailSegmentFacts) => void;
  onTerrainMeasurement?: (measurement: TerrainMeasurement) => void;
  onViewportChange?: (viewport: {
    west: number; south: number; east: number; north: number; zoom: number;
  }) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const [mapRevision, setMapRevision] = useState(0);
  const loaded = useRef(false);
  const viewState = useRef({
    center: [-8.98, 38.5] as [number, number], zoom: 11, bearing: 0, pitch: 0,
  });
  const profileStart = useRef<[number, number] | undefined>(undefined);
  const draftMarkerInstance = useRef<Marker | undefined>(undefined);
  const packCornerStart = useRef<[number, number] | undefined>(undefined);
  const packCornerMarkers = useRef<Marker[]>([]);
  const activeTerrainSource = useRef<TerrainDemSource | undefined>(undefined);
  const onSelectRef = useRef(onSelect);
  const onDetectorCandidateSelectRef = useRef(onDetectorCandidateSelect);
  const onCoordinatePickRef = useRef(onCoordinatePick);
  const onTerrainMeasurementRef = useRef(onTerrainMeasurement);
  const onViewportChangeRef = useRef(onViewportChange);
  const coordinatePickingRef = useRef(coordinatePicking);
  const markerPlacementRef = useRef(markerPlacementEnabled);
  const packSelectionRef = useRef(packSelectionEnabled);
  const onDraftMarkerChangeRef = useRef(onDraftMarkerChange);
  const onPackBoundsChangeRef = useRef(onPackBoundsChange);
  const onTrailSegmentRef = useRef(onTrailSegment);
  const terrainToolRef = useRef(terrainTool);
  const terrainActiveRef = useRef(terrainEnabled);
  const sitesRef = useRef(sites);
  const hierarchyPlacesRef = useRef(hierarchyPlaces);
  const selectedRef = useRef(selectedSiteId);
  const lastCenteredMapItemRef = useRef<string | undefined>(undefined);
  const initialSiteCollectionFramedRef = useRef(false);
  const detectorCandidatesRef = useRef(detectorCandidates);
  const selectedDetectorCandidateRef = useRef(selectedDetectorCandidateId);
  const lastCenteredDetectorCandidateRef = useRef<string | undefined>(undefined);
  const showDetectorCandidatesRef = useRef(showDetectorCandidates);
  const baseSourceRef = useRef(baseSourceId);
  const overlaySourceIdsRef = useRef<readonly string[]>(overlaySourceIds);
  const styleIdentity = siteMapStyleIdentity(mapCatalog?.catalogVersion);

  onSelectRef.current = onSelect;
  onDetectorCandidateSelectRef.current = onDetectorCandidateSelect;
  onCoordinatePickRef.current = onCoordinatePick;
  onTerrainMeasurementRef.current = onTerrainMeasurement;
  onViewportChangeRef.current = onViewportChange;
  coordinatePickingRef.current = coordinatePicking;
  markerPlacementRef.current = markerPlacementEnabled;
  packSelectionRef.current = packSelectionEnabled;
  onDraftMarkerChangeRef.current = onDraftMarkerChange;
  onPackBoundsChangeRef.current = onPackBoundsChange;
  onTrailSegmentRef.current = onTrailSegment;
  terrainToolRef.current = terrainTool;
  terrainActiveRef.current = terrainEnabled;
  sitesRef.current = sites;
  hierarchyPlacesRef.current = hierarchyPlaces;
  selectedRef.current = selectedSiteId;
  detectorCandidatesRef.current = detectorCandidates;
  selectedDetectorCandidateRef.current = selectedDetectorCandidateId;
  showDetectorCandidatesRef.current = showDetectorCandidates;
  baseSourceRef.current = baseSourceId;
  overlaySourceIdsRef.current = overlaySourceIds;

  useEffect(() => {
    if (!container.current) return;
    const terrainActive = terrainActiveRef.current;
    const initialView = viewState.current;
    const analyticalSampler = mapCatalog ? new AnalyticalTerrainSampler(mapCatalog) : undefined;
    const instance = new maplibregl.Map({
      container: container.current,
      style: catalogStyle(mapCatalog, baseSourceId, overlaySourceIds, terrainActive, online),
      center: initialView.center, zoom: initialView.zoom,
      bearing: initialView.bearing, pitch: initialView.pitch,
      maxPitch: 55,
      attributionControl: false,
      maxBounds: [[-32.5, 28.5], [-5.2, 43]] as LngLatBoundsLike,
    });
    const reportViewport = () => {
      const bounds = instance.getBounds();
      const center = instance.getCenter();
      viewState.current = {
        center: [center.lng, center.lat], zoom: instance.getZoom(),
        bearing: instance.getBearing(), pitch: instance.getPitch(),
      };
      onViewportChangeRef.current?.({
        west: bounds.getWest(), south: bounds.getSouth(),
        east: bounds.getEast(), north: bounds.getNorth(), zoom: instance.getZoom(),
      });
    };
    instance.addControl(new maplibregl.NavigationControl({ showCompass: true }), "top-left");
    instance.on("load", async () => {
      loaded.current = true;
      await addInteractiveLayers(
        instance,
        sitesRef.current,
        hierarchyPlacesRef.current,
        selectedRef.current,
        detectorCandidatesRef.current,
        selectedDetectorCandidateRef.current,
        showDetectorCandidatesRef.current,
      );
      applyLayerSelection(
        mapCatalog,
        instance,
        baseSourceRef.current,
        overlaySourceIdsRef.current,
      );
      activeTerrainSource.current = applyTerrainSource(
        mapCatalog,
        instance,
        terrainActiveRef.current,
      );
      reportViewport();
      setMapRevision((current) => current + 1);
    });
    instance.on("click", async (event) => {
      if (packSelectionRef.current) {
        const coordinate: [number, number] = [event.lngLat.lng, event.lngLat.lat];
        if (!packCornerStart.current) {
          packCornerStart.current = coordinate;
          return;
        }
        const start = packCornerStart.current;
        packCornerStart.current = undefined;
        onPackBoundsChangeRef.current?.({
          west: Math.min(start[0], coordinate[0]),
          south: Math.min(start[1], coordinate[1]),
          east: Math.max(start[0], coordinate[0]),
          north: Math.max(start[1], coordinate[1]),
        });
        return;
      }
      if (markerPlacementRef.current) {
        onDraftMarkerChangeRef.current?.([event.lngLat.lng, event.lngLat.lat]);
        return;
      }
      if (coordinatePickingRef.current) {
        onCoordinatePickRef.current(event.lngLat.lng, event.lngLat.lat);
        return;
      }
      const coordinate: [number, number] = [event.lngLat.lng, event.lngLat.lat];
      if (terrainToolRef.current === "ELEVATION") {
        const sample = analyticalSampler
          ? await analyticalSampler.point(coordinate)
          : { status: "UNAVAILABLE" as const, coordinate };
        onTerrainMeasurementRef.current?.({
          kind: "ELEVATION", ...sample,
        });
        return;
      }
      if (terrainToolRef.current === "PROFILE") {
        if (!profileStart.current) {
          profileStart.current = coordinate;
          updateProfileLine(instance, coordinate, coordinate);
          return;
        }
        const from = profileStart.current;
        profileStart.current = undefined;
        updateProfileLine(instance, from, coordinate);
        const profile = analyticalSampler
          ? await analyticalSampler.profile(from, coordinate)
          : { status: "UNAVAILABLE" as const, samples: sampleProfileFallback(from, coordinate) };
        onTerrainMeasurementRef.current?.({
          kind: "PROFILE", from, to: coordinate, ...profile,
        });
        return;
      }
      const cluster = instance.queryRenderedFeatures(event.point, {
        layers: ["rockdev-detector-clusters"],
      })[0];
      const clusterId = cluster?.properties?.cluster_id;
      if (cluster && typeof clusterId === "number") {
        const source = instance.getSource("rockdev-detector-candidates") as GeoJSONSource;
        void source.getClusterExpansionZoom(clusterId).then((zoom) => {
          if (cluster.geometry.type === "Point") {
            instance.easeTo({ center: cluster.geometry.coordinates as [number, number], zoom });
          }
        });
        return;
      }
      const detectorHit = instance.queryRenderedFeatures(event.point, {
        layers: ["rockdev-detector-candidates"],
      })[0];
      const detectorCandidateId = detectorHit?.properties?.id;
      if (typeof detectorCandidateId === "string") {
        onDetectorCandidateSelectRef.current?.(detectorCandidateId);
        return;
      }
      const trailLayers = (mapCatalog?.sources ?? [])
        .filter((source) => source.role === "TRAIL_OVERLAY")
        .map((source) => `${overlayLayerPrefix(source.sourceId)}trails`)
        .filter((layerId) => instance.getLayer(layerId) !== undefined);
      if (trailLayers.length > 0) {
        const trail = instance.queryRenderedFeatures(event.point, { layers: trailLayers })[0];
        if (trail) {
          const property = (name: string) => typeof trail.properties?.[name] === "string"
            ? trail.properties[name] as string : undefined;
          const osmWayId = property("osmWayId");
          const trailClass = property("trailClass");
          const name = property("name");
          const ref = property("ref");
          const surface = property("surface");
          const accessClass = property("accessClass");
          onTrailSegmentRef.current?.({
            ...(osmWayId ? { osmWayId } : {}),
            ...(trailClass ? { trailClass } : {}),
            ...(name ? { name } : {}),
            ...(ref ? { ref } : {}),
            ...(surface ? { surface } : {}),
            ...(accessClass ? { accessClass } : {}),
          });
          return;
        }
      }
      const placeCluster = instance.queryRenderedFeatures(event.point, {
        layers: ["rockdev-place-clusters"],
      })[0];
      const placeClusterId = placeCluster?.properties?.cluster_id;
      if (placeCluster && typeof placeClusterId === "number") {
        const source = instance.getSource("rockdev-sites") as GeoJSONSource;
        void source.getClusterExpansionZoom(placeClusterId).then((zoom) => {
          if (placeCluster.geometry.type === "Point") {
            instance.easeTo({ center: placeCluster.geometry.coordinates as [number, number], zoom });
          }
        });
        return;
      }
      const hit = instance.queryRenderedFeatures(event.point, {
        layers: ["rockdev-sites", "rockdev-place-footprints"],
      })[0];
      const siteId = hit?.properties?.id;
      if (typeof siteId === "string") onSelectRef.current(siteId);
    });
    instance.on("mousemove", (event) => {
      const hits = loaded.current
        ? instance.queryRenderedFeatures(event.point, {
          layers: ["rockdev-sites", "rockdev-place-footprints", "rockdev-place-clusters",
            "rockdev-detector-candidates", "rockdev-detector-clusters"],
        }) : [];
      instance.getCanvas().style.cursor = coordinatePickingRef.current || markerPlacementRef.current ||
        packSelectionRef.current || terrainToolRef.current !== "NONE"
        ? "crosshair" : hits.length > 0 ? "pointer" : "";
    });
    instance.on("contextmenu", (event) => {
      if (!coordinatePickingRef.current && terrainToolRef.current === "NONE") {
        onDraftMarkerChangeRef.current?.([event.lngLat.lng, event.lngLat.lat]);
      }
    });
    instance.on("moveend", () => {
      activeTerrainSource.current = applyTerrainSource(
        mapCatalog,
        instance,
        terrainActiveRef.current,
      );
      const hierarchySource = instance.getSource("rockdev-sites") as GeoJSONSource | undefined;
      hierarchySource?.setData(mapPointsGeoJson(
        sitesRef.current,
        hierarchyPlacesRef.current,
        selectedRef.current,
        instance.getZoom(),
      ));
      reportViewport();
    });
    map.current = instance;
    return () => {
      loaded.current = false;
      draftMarkerInstance.current?.remove();
      draftMarkerInstance.current = undefined;
      for (const marker of packCornerMarkers.current) marker.remove();
      packCornerMarkers.current = [];
      instance.remove();
      map.current = null;
    };
  }, [styleIdentity]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current) return;
    applyLayerSelection(mapCatalog, instance, baseSourceId, overlaySourceIds);
  }, [baseSourceId, mapCatalog, mapRevision, overlaySourceIds]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current || !imageryArchiveRevision || !mapCatalog) return;
    const imagery = mapCatalog.sources.find((source) => source.sourceId === baseSourceId);
    if (!imagery || imagery.kind !== "COMPOSITE_IMAGERY") return;
    const source = instance.getSource(sourceName(mapCatalog, imagery)) as
      { setUrl?: (url: string) => unknown } | undefined;
    source?.setUrl?.(`pmtiles://${imagery.archiveUrl}`);
  }, [baseSourceId, imageryArchiveRevision, mapCatalog, mapRevision]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current || !geologyArchiveRevision || mapCatalog?.schemaVersion !== 3) return;
    const geology = mapCatalog.sources.find((source) => source.kind === "GEOLOGY_RASTER_PMTILES");
    if (!geology) return;
    const source = instance.getSource(sourceName(mapCatalog, geology)) as
      { setUrl?: (url: string) => unknown } | undefined;
    source?.setUrl?.(`pmtiles://${geology.archiveUrl}`);
  }, [geologyArchiveRevision, mapCatalog, mapRevision]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current) return;
    activeTerrainSource.current = applyTerrainSource(
      mapCatalog,
      instance,
      terrainEnabled,
    );
  }, [mapCatalog, mapRevision, terrainEnabled]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current) return;
    if (!draftMarker) {
      draftMarkerInstance.current?.remove();
      draftMarkerInstance.current = undefined;
      return;
    }
    let marker = draftMarkerInstance.current;
    if (!marker) {
      marker = new maplibregl.Marker({ color: "#d4380d", draggable: true })
        .setLngLat(draftMarker)
        .addTo(instance);
      marker.on("dragend", () => {
        const coordinate = marker!.getLngLat();
        onDraftMarkerChangeRef.current?.([coordinate.lng, coordinate.lat]);
      });
      draftMarkerInstance.current = marker;
    } else marker.setLngLat(draftMarker);
  }, [draftMarker?.[0], draftMarker?.[1], mapRevision]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current) return;
    const source = instance.getSource("rockdev-pack-selection") as GeoJSONSource | undefined;
    source?.setData(packBounds ? {
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[
        [packBounds.west, packBounds.south], [packBounds.east, packBounds.south],
        [packBounds.east, packBounds.north], [packBounds.west, packBounds.north],
        [packBounds.west, packBounds.south],
      ]] } }],
    } : emptyLine());
    for (const marker of packCornerMarkers.current) marker.remove();
    packCornerMarkers.current = [];
    if (!packBounds) return;
    const corners: [number, number][] = [
      [packBounds.west, packBounds.south], [packBounds.east, packBounds.south],
      [packBounds.east, packBounds.north], [packBounds.west, packBounds.north],
    ];
    packCornerMarkers.current = corners.map((coordinate) => {
      const marker = new maplibregl.Marker({ color: "#389e0d", draggable: true })
        .setLngLat(coordinate).addTo(instance);
      marker.on("dragend", () => {
        const points = packCornerMarkers.current.map((candidate) => candidate.getLngLat());
        onPackBoundsChangeRef.current?.({
          west: Math.min(...points.map((point) => point.lng)),
          south: Math.min(...points.map((point) => point.lat)),
          east: Math.max(...points.map((point) => point.lng)),
          north: Math.max(...points.map((point) => point.lat)),
        });
      });
      return marker;
    });
  }, [packBounds?.west, packBounds?.south, packBounds?.east, packBounds?.north, mapRevision]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current) return;
    const routeSource = instance.getSource("rockdev-navigation") as GeoJSONSource | undefined;
    routeSource?.setData(navigation && navigation.route.length >= 2 ? {
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry: {
        type: "LineString", coordinates: navigation.route,
      } }],
    } : emptyLine());
    const destinationSource = instance.getSource("rockdev-navigation-destination") as GeoJSONSource | undefined;
    destinationSource?.setData(navigation ? {
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {}, geometry: {
        type: "Point", coordinates: navigation.destination,
      } }],
    } : emptyLine());
    const positionSource = instance.getSource("rockdev-navigation-position") as GeoJSONSource | undefined;
    positionSource?.setData(navigation?.currentPosition ? {
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: {
        accuracyMetres: navigation.accuracyMetres ?? 0,
      }, geometry: { type: "Point", coordinates: navigation.currentPosition } }],
    } : emptyLine());
  }, [navigation, mapRevision]);

  useEffect(() => {
    if (!packSelectionEnabled) packCornerStart.current = undefined;
  }, [packSelectionEnabled]);

  useEffect(() => {
    if (terrainTool !== "PROFILE") profileStart.current = undefined;
    const source = map.current?.getSource("rockdev-profile") as GeoJSONSource | undefined;
    if (terrainTool === "NONE") source?.setData(emptyProfile());
  }, [terrainTool]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current) return;
    const source = instance.getSource("rockdev-sites") as GeoJSONSource | undefined;
    source?.setData(mapPointsGeoJson(
      sites,
      hierarchyPlaces,
      selectedSiteId,
      instance.getZoom(),
    ));
    const footprints = instance.getSource("rockdev-place-footprints") as GeoJSONSource | undefined;
    footprints?.setData(hierarchyPlaces
      ? placeFootprintsGeoJson(hierarchyPlaces, selectedSiteId) : emptyLine());
    if (selectedSiteId && mapSelectionNeedsCenter(
      lastCenteredMapItemRef.current,
      selectedSiteId,
    )) {
      const selectedPlace = hierarchyPlaces?.find((place) => place.placeId === selectedSiteId);
      const selected = sites.find((site) => site.id === selectedSiteId);
      const coordinate = selectedPlace
        ? selectedPlace.kind === "BOULDER" ? selectedPlace.location?.coordinates : selectedPlace.labelPoint.coordinates
        : selected?.location.coordinates;
      if (coordinate) {
        lastCenteredMapItemRef.current = selectedSiteId;
        instance.easeTo({ center: coordinate, duration: 300 });
      }
    } else if (!selectedSiteId) {
      lastCenteredMapItemRef.current = undefined;
      if (initialMapCollectionNeedsFrame(
        initialSiteCollectionFramedRef.current,
        selectedSiteId,
        sites.length,
      )) {
        initialSiteCollectionFramedRef.current = true;
        if (sites.length === 1) {
          instance.easeTo({ center: sites[0]!.location.coordinates, zoom: 14, duration: 300 });
        } else {
          const bounds = new maplibregl.LngLatBounds();
          for (const site of sites) bounds.extend(site.location.coordinates);
          instance.fitBounds(bounds, { padding: 28, maxZoom: 15, duration: 300 });
        }
      }
    }
  }, [hierarchyPlaces, mapRevision, selectedSiteId, sites]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current) return;
    const source = instance.getSource("rockdev-detector-candidates") as GeoJSONSource | undefined;
    source?.setData(detectorCandidatesGeoJson(
      detectorCandidates,
      selectedDetectorCandidateId,
      showDetectorCandidates,
    ));
  }, [detectorCandidates, mapRevision, selectedDetectorCandidateId, showDetectorCandidates]);

  useEffect(() => {
    if (!selectedDetectorCandidateId) {
      lastCenteredDetectorCandidateRef.current = undefined;
      return;
    }
    const instance = map.current;
    if (!instance || !loaded.current || !mapSelectionNeedsCenter(
      lastCenteredDetectorCandidateRef.current,
      selectedDetectorCandidateId,
    )) return;
    const selected = detectorCandidates.find((candidate) =>
      candidate.candidateId === selectedDetectorCandidateId);
    if (!selected) return;
    lastCenteredDetectorCandidateRef.current = selectedDetectorCandidateId;
    instance.easeTo({ center: selected.location.coordinates, duration: 300 });
  }, [detectorCandidates, mapRevision, selectedDetectorCandidateId]);

  return (
    <div ref={container}
      className={siteMapContainerClassName(
        coordinatePicking || markerPlacementEnabled || packSelectionEnabled || terrainTool !== "NONE",
      )}
      role="region"
      aria-label={packSelectionEnabled ? "Choose two corners of an offline imagery pack"
        : markerPlacementEnabled ? "Place a draft marker on the map"
        : coordinatePicking ? "Choose coordinates for the new location"
        : terrainTool === "PROFILE" ? "Choose two points for a LiDAR elevation profile"
          : terrainTool === "ELEVATION" ? "Choose a point to sample LiDAR elevation"
            : "RockDev locations map"}
    />
  );
}

function updateProfileLine(instance: MapLibreMap, from: [number, number], to: [number, number]) {
  const source = instance.getSource("rockdev-profile") as GeoJSONSource | undefined;
  source?.setData({
    type: "FeatureCollection",
    features: [{
      type: "Feature", properties: {},
      geometry: { type: "LineString", coordinates: [from, to] },
    }],
  });
}

function sampleProfileFallback(from: [number, number], to: [number, number]) {
  const samples: { distanceMetres: number; elevationMetres?: number }[] = [];
  for (let index = 0; index < 64; index += 1) {
    const progress = index / 63;
    const coordinate: [number, number] = [
      from[0] + (to[0] - from[0]) * progress,
      from[1] + (to[1] - from[1]) * progress,
    ];
    samples.push({
      distanceMetres: haversineMetres(from, coordinate),
    });
  }
  return samples;
}

function haversineMetres(from: [number, number], to: [number, number]): number {
  const radians = (value: number) => value * Math.PI / 180;
  const latitudeDelta = radians(to[1] - from[1]);
  const longitudeDelta = radians(to[0] - from[0]);
  const fromLatitude = radians(from[1]);
  const toLatitude = radians(to[1]);
  const a = Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(fromLatitude) * Math.cos(toLatitude) * Math.sin(longitudeDelta / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
