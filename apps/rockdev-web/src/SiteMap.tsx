import type {
  RockdevMapCatalogV1,
  RockdevMapSourceV1,
  RockdevSiteRecord,
  RockdevSiteState,
} from "@topomare/rockdev-contracts";
import maplibregl, {
  type GeoJSONSource,
  type LngLatBoundsLike,
  type Map as MapLibreMap,
  type StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useRef } from "react";
import type { TerrainTool } from "./MapLayerControl.js";
import { installPersistentPmtilesProtocol } from "./offline-pmtiles.js";

const stateColors: Record<RockdevSiteState, string> = {
  POTENTIAL_UNVISITED: "#1677ff",
  SCOUTED: "#722ed1",
  BUSTED: "#8c8c8c",
  DEVELOPMENT_STARTED: "#d46b08",
  DEVELOPMENT_ADVANCED: "#237804",
};

export type TerrainMeasurement = {
  kind: "ELEVATION";
  coordinate: [number, number];
  elevationMetres?: number;
} | {
  kind: "PROFILE";
  from: [number, number];
  to: [number, number];
  samples: { distanceMetres: number; elevationMetres?: number }[];
};

function activeSources(
  catalog: RockdevMapCatalogV1 | undefined,
  baseSourceId: string | undefined,
  overlaySourceIds: string[],
  includeDem: boolean,
): RockdevMapSourceV1[] {
  if (!catalog) return [];
  const requested = new Set([baseSourceId, ...overlaySourceIds].filter(Boolean));
  if (includeDem) {
    const dem = catalog.sources.find((source) => source.role === "LIDAR_DEM");
    if (dem) requested.add(dem.sourceId);
  }
  return catalog.sources.filter((source) => requested.has(source.sourceId));
}

function wmsTileUrl(source: Extract<RockdevMapSourceV1, { kind: "WMS_RASTER" }>): string {
  const query = new URLSearchParams({
    service: "WMS", request: "GetMap", version: source.version,
    layers: source.layers, styles: source.styles, format: source.format,
    transparent: source.format === "image/png" ? "true" : "false",
    srs: source.spatialReference, width: String(source.tileSize), height: String(source.tileSize),
  });
  return `${source.baseUrl}?${query.toString()}&bbox={bbox-epsg-3857}`;
}

function sourceName(catalog: RockdevMapCatalogV1, source: RockdevMapSourceV1): string {
  return `rockdev-map-${catalog.sources.indexOf(source)}`;
}

function catalogStyle(
  catalog: RockdevMapCatalogV1 | undefined,
  baseSourceId: string | undefined,
  overlaySourceIds: string[],
  terrainActive: boolean,
): StyleSpecification {
  const style: Record<string, unknown> = {
    version: 8,
    sources: {},
    layers: [{ id: "background", type: "background", paint: { "background-color": "#e8ede9" } }],
  };
  if (!catalog) return style as unknown as StyleSpecification;
  const sources = style.sources as Record<string, unknown>;
  const layers = style.layers as Record<string, unknown>[];
  const selected = activeSources(catalog, baseSourceId, overlaySourceIds, terrainActive);
  const base = selected.find((source) => source.sourceId === baseSourceId);
  const overlays = selected.filter((source) => overlaySourceIds.includes(source.sourceId));
  const dem = selected.find((source) => source.role === "LIDAR_DEM");

  for (const source of selected) {
    const name = sourceName(catalog, source);
    if (
      source.kind === "VECTOR_PMTILES" || source.kind === "RASTER_PMTILES" ||
      source.kind === "RASTER_DEM_PMTILES"
    ) {
      installPersistentPmtilesProtocol(
        (scheme, handler) => maplibregl.addProtocol(scheme, handler),
        source.archiveUrl,
        source.sourceVersion,
      );
    }
    if (source.kind === "VECTOR_PMTILES") {
      sources[name] = { type: "vector", url: `pmtiles://${source.archiveUrl}` };
    } else if (source.kind === "RASTER_PMTILES") {
      sources[name] = { type: "raster", url: `pmtiles://${source.archiveUrl}`, tileSize: source.tileSize };
    } else if (source.kind === "RASTER_DEM_PMTILES") {
      sources[name] = {
        type: "raster-dem", url: `pmtiles://${source.archiveUrl}`,
        tileSize: source.tileSize, encoding: source.encoding,
      };
    } else if (source.kind === "XYZ_RASTER") {
      sources[name] = {
        type: "raster", tiles: [source.urlTemplate], tileSize: source.tileSize,
        minzoom: source.minimumZoom, maxzoom: source.maximumZoom,
      };
    } else if (source.kind === "WMS_RASTER") {
      sources[name] = {
        type: "raster", tiles: [wmsTileUrl(source)], tileSize: source.tileSize,
        minzoom: source.minimumZoom, maxzoom: source.maximumZoom,
      };
    }
  }

  if (base?.kind === "VECTOR_PMTILES") {
    const source = sourceName(catalog, base);
    if (base.sourceLayer) {
      layers.push({
        id: "vector-base-generic", type: "line", source, "source-layer": base.sourceLayer,
        paint: { "line-color": "#6f746f", "line-width": 1 },
      });
    } else if (base.vectorSchema === "PROTOMAPS") {
      layers.push(
        { id: "earth", type: "fill", source, "source-layer": "earth",
          paint: { "fill-color": "#e8e4d8" } },
        { id: "landcover", type: "fill", source, "source-layer": "landcover",
          paint: { "fill-color": "#dce8d3", "fill-opacity": 0.72 } },
        { id: "landuse", type: "fill", source, "source-layer": "landuse",
          paint: { "fill-color": "#e4e2d5", "fill-opacity": 0.58 } },
        { id: "water", type: "fill", source, "source-layer": "water",
          paint: { "fill-color": "#a9cfdf" } },
        { id: "buildings", type: "fill", source, "source-layer": "buildings", minzoom: 11,
          paint: { "fill-color": "#d4ccc1", "fill-outline-color": "#c1b8aa" } },
        { id: "boundaries", type: "line", source, "source-layer": "boundaries",
          paint: { "line-color": "#9b968e", "line-width": 0.8, "line-dasharray": [3, 2] } },
        { id: "roads", type: "line", source, "source-layer": "roads",
          paint: {
            "line-color": ["match", ["get", "kind"], "highway", "#d08f63",
              "major_road", "#d7a16e", "#ffffff"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.5, 12, 1.5, 15, 4],
          } },
      );
    } else {
      layers.push(
        { id: "landcover", type: "fill", source, "source-layer": "landcover",
          paint: { "fill-color": "#dde8d2", "fill-opacity": 0.7 } },
        { id: "landuse", type: "fill", source, "source-layer": "landuse",
          paint: { "fill-color": "#e7e4d8", "fill-opacity": 0.55 } },
        { id: "park", type: "fill", source, "source-layer": "park",
          paint: { "fill-color": "#d5e8cd", "fill-opacity": 0.75 } },
        { id: "water", type: "fill", source, "source-layer": "water",
          paint: { "fill-color": "#a9cfdf" } },
        { id: "waterway", type: "line", source, "source-layer": "waterway",
          paint: { "line-color": "#8dbdd2", "line-width": 1.2 } },
        { id: "buildings", type: "fill", source, "source-layer": "building", minzoom: 13,
          paint: { "fill-color": "#d4ccc1", "fill-outline-color": "#c1b8aa" } },
        { id: "boundaries", type: "line", source, "source-layer": "boundary",
          paint: { "line-color": "#9b968e", "line-width": 0.8, "line-dasharray": [3, 2] } },
        { id: "roads", type: "line", source, "source-layer": "transportation",
          paint: {
            "line-color": ["match", ["get", "class"], "motorway", "#d08f63", "trunk", "#d7a16e", "#ffffff"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.5, 12, 1.5, 16, 5],
          } },
      );
    }
  } else if (base) {
    layers.push({
      id: "raster-base", type: "raster", source: sourceName(catalog, base),
      paint: { "raster-fade-duration": 0 },
    });
  }

  for (const overlay of overlays) {
    const source = sourceName(catalog, overlay);
    if (overlay.role === "LIDAR_SLOPE") {
      layers.push({
        id: `slope-${catalog.sources.indexOf(overlay)}`, type: "raster", source,
        paint: { "raster-opacity": 0.58, "raster-fade-duration": 0 },
      });
    } else if (overlay.role === "LIDAR_CONTOURS" && overlay.kind === "VECTOR_PMTILES") {
      layers.push({
        id: `contours-${catalog.sources.indexOf(overlay)}`, type: "line", source,
        "source-layer": overlay.sourceLayer ?? "contours",
        paint: {
          "line-color": "#5a4631", "line-opacity": 0.72,
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.45, 17, 1.25],
        },
      });
    }
  }
  if (dem) {
    const source = sourceName(catalog, dem);
    layers.push({
      id: "lidar-hillshade", type: "hillshade", source,
      paint: { "hillshade-exaggeration": 0.35, "hillshade-shadow-color": "#40382f" },
      layout: { visibility: terrainActive ? "visible" : "none" },
    });
    if (terrainActive) style.terrain = { source, exaggeration: 1 };
  }
  return style as unknown as StyleSpecification;
}

function sitesGeoJson(sites: RockdevSiteRecord[], selectedSiteId?: string): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: sites.map((site) => ({
      type: "Feature", id: site.id, geometry: site.location,
      properties: {
        id: site.id, name: site.name, state: site.state,
        color: stateColors[site.state], selected: site.id === selectedSiteId,
      },
    })),
  };
}

function emptyProfile(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

function addInteractiveLayers(instance: MapLibreMap, sites: RockdevSiteRecord[], selectedSiteId?: string) {
  instance.addSource("rockdev-profile", { type: "geojson", data: emptyProfile() });
  instance.addLayer({
    id: "rockdev-profile", type: "line", source: "rockdev-profile",
    paint: { "line-color": "#d4380d", "line-width": 3, "line-dasharray": [2, 1] },
  });
  instance.addSource("rockdev-sites", { type: "geojson", data: sitesGeoJson(sites, selectedSiteId) });
  instance.addLayer({
    id: "rockdev-site-halo", type: "circle", source: "rockdev-sites",
    paint: {
      "circle-radius": ["case", ["get", "selected"], 11, 8],
      "circle-color": ["case", ["get", "selected"], "#102a43", "#ffffff"],
    },
  });
  instance.addLayer({
    id: "rockdev-sites", type: "circle", source: "rockdev-sites",
    paint: {
      "circle-radius": ["case", ["get", "selected"], 7, 5],
      "circle-color": ["get", "color"],
    },
  });
}

export function SiteMap({
  sites, selectedSiteId, mapCatalog, baseSourceId, overlaySourceIds,
  terrainEnabled, terrainTool, coordinatePicking, onSelect, onCoordinatePick,
  onTerrainMeasurement, onViewportChange,
}: {
  sites: RockdevSiteRecord[];
  selectedSiteId?: string;
  mapCatalog?: RockdevMapCatalogV1;
  baseSourceId?: string;
  overlaySourceIds: string[];
  terrainEnabled: boolean;
  terrainTool: TerrainTool;
  coordinatePicking: boolean;
  onSelect: (siteId: string) => void;
  onCoordinatePick: (longitude: number, latitude: number) => void;
  onTerrainMeasurement?: (measurement: TerrainMeasurement) => void;
  onViewportChange?: (viewport: {
    west: number; south: number; east: number; north: number; zoom: number;
  }) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap | null>(null);
  const loaded = useRef(false);
  const profileStart = useRef<[number, number] | undefined>(undefined);
  const onSelectRef = useRef(onSelect);
  const onCoordinatePickRef = useRef(onCoordinatePick);
  const onTerrainMeasurementRef = useRef(onTerrainMeasurement);
  const onViewportChangeRef = useRef(onViewportChange);
  const coordinatePickingRef = useRef(coordinatePicking);
  const terrainToolRef = useRef(terrainTool);
  const sitesRef = useRef(sites);
  const selectedRef = useRef(selectedSiteId);

  onSelectRef.current = onSelect;
  onCoordinatePickRef.current = onCoordinatePick;
  onTerrainMeasurementRef.current = onTerrainMeasurement;
  onViewportChangeRef.current = onViewportChange;
  coordinatePickingRef.current = coordinatePicking;
  terrainToolRef.current = terrainTool;
  sitesRef.current = sites;
  selectedRef.current = selectedSiteId;

  useEffect(() => {
    if (!container.current) return;
    const terrainActive = terrainEnabled || terrainTool !== "NONE";
    const instance = new maplibregl.Map({
      container: container.current,
      style: catalogStyle(mapCatalog, baseSourceId, overlaySourceIds, terrainActive),
      center: [-8.98, 38.5], zoom: 11, attributionControl: false,
      maxBounds: [[-32.5, 28.5], [-5.2, 43]] as LngLatBoundsLike,
    });
    instance.addControl(new maplibregl.NavigationControl({ showCompass: true }), "top-left");
    instance.on("load", () => {
      loaded.current = true;
      addInteractiveLayers(instance, sitesRef.current, selectedRef.current);
    });
    instance.on("click", (event) => {
      if (coordinatePickingRef.current) {
        onCoordinatePickRef.current(event.lngLat.lng, event.lngLat.lat);
        return;
      }
      const coordinate: [number, number] = [event.lngLat.lng, event.lngLat.lat];
      if (terrainToolRef.current === "ELEVATION") {
        const elevation = instance.queryTerrainElevation(event.lngLat);
        onTerrainMeasurementRef.current?.({
          kind: "ELEVATION", coordinate,
          ...(elevation === null ? {} : { elevationMetres: elevation }),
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
        onTerrainMeasurementRef.current?.({
          kind: "PROFILE", from, to: coordinate, samples: sampleProfile(instance, from, coordinate),
        });
        return;
      }
      const hit = instance.queryRenderedFeatures(event.point, { layers: ["rockdev-sites"] })[0];
      const siteId = hit?.properties?.id;
      if (typeof siteId === "string") onSelectRef.current(siteId);
    });
    instance.on("mousemove", (event) => {
      const hits = loaded.current
        ? instance.queryRenderedFeatures(event.point, { layers: ["rockdev-sites"] }) : [];
      instance.getCanvas().style.cursor = coordinatePickingRef.current || terrainToolRef.current !== "NONE"
        ? "crosshair" : hits.length > 0 ? "pointer" : "";
    });
    instance.on("moveend", () => {
      const bounds = instance.getBounds();
      onViewportChangeRef.current?.({
        west: bounds.getWest(), south: bounds.getSouth(),
        east: bounds.getEast(), north: bounds.getNorth(), zoom: instance.getZoom(),
      });
    });
    map.current = instance;
    return () => {
      loaded.current = false;
      instance.remove();
      map.current = null;
    };
  }, [baseSourceId, mapCatalog, overlaySourceIds.join("\0"), terrainEnabled, terrainTool]);

  useEffect(() => {
    if (terrainTool !== "PROFILE") profileStart.current = undefined;
    const source = map.current?.getSource("rockdev-profile") as GeoJSONSource | undefined;
    if (terrainTool === "NONE") source?.setData(emptyProfile());
  }, [terrainTool]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current) return;
    const source = instance.getSource("rockdev-sites") as GeoJSONSource | undefined;
    source?.setData(sitesGeoJson(sites, selectedSiteId));
    if (selectedSiteId) {
      const selected = sites.find((site) => site.id === selectedSiteId);
      if (selected) instance.easeTo({ center: selected.location.coordinates, duration: 300 });
    } else if (sites.length === 1) {
      instance.easeTo({ center: sites[0]!.location.coordinates, zoom: 14, duration: 300 });
    } else if (sites.length > 1) {
      const bounds = new maplibregl.LngLatBounds();
      for (const site of sites) bounds.extend(site.location.coordinates);
      instance.fitBounds(bounds, { padding: 28, maxZoom: 15, duration: 300 });
    }
  }, [selectedSiteId, sites]);

  return (
    <div ref={container}
      className={`site-map${coordinatePicking || terrainTool !== "NONE" ? " site-map--picking" : ""}`}
      role="region"
      aria-label={coordinatePicking ? "Choose coordinates for the new location"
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

function sampleProfile(instance: MapLibreMap, from: [number, number], to: [number, number]) {
  const samples: { distanceMetres: number; elevationMetres?: number }[] = [];
  for (let index = 0; index < 64; index += 1) {
    const progress = index / 63;
    const coordinate: [number, number] = [
      from[0] + (to[0] - from[0]) * progress,
      from[1] + (to[1] - from[1]) * progress,
    ];
    const elevation = instance.queryTerrainElevation(coordinate);
    samples.push({
      distanceMetres: haversineMetres(from, coordinate),
      ...(elevation === null ? {} : { elevationMetres: elevation }),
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
