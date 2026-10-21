import {createMapRenderer} from '@topomare/maps-2d';
import {useMapPickInput} from './use-map-pick-input.js';
import {updateThematicLayers} from './map-thematic-layers.js';
import {attachMapLibreLocation} from './maplibre-location-overlay.js';
import {applyNavigationMap,followNavigationMap} from './navigation-map.js';
import {outdoorSources,outdoorMapLayers,applyOutdoorMap,inspectOutdoorLabels,installOutdoorImages} from './outdoor-map-style.js';
import {outsideOutdoorFilter} from './outdoor-sources.js';
import {useLanguage} from './language.js';
import type {WorkspaceApproachDraft,WorkspaceAccessOverlay} from './workspace-approach-map.js';
import type {ScanningCellPreviewSchema} from '@topomare/rockdev-contracts';
import type {z as ScanningZod} from 'zod';
import type {MapContextPoint} from './MapContextMenu.js';
import {attachPrioritySelection,type SelectionOperation,type SelectionGesture} from './priority-selection.js';
import {updateRasterLayers} from "./map-raster-layers.js";
import {attachAccessOverlayEvents} from './access-overlay-events.js';
import {rockTypeProtocol,retainRockTypeRenderer} from './rock-type-protocol.js';
import type {
  DiscoveryMapMarker, PrioritySelectedCell, PriorityRulesStatus,
  DiscoveryCoverageMode, MapLayerDescriptor, MapLayerState,
  DiscoveryScanCoverage as DiscoveryCoverage,
  RockdevMapCatalog,
  RockdevMapSource,
  RockdevPlaceV4,
  MapNodeV1,
  MapNodeViewportBoundsV1,
  MapHierarchyExpansion,
  GeographicSearchEntry,
} from "@topomare/rockdev-contracts";
import { buildMapNodesV1,mapNodeSelectionAncestors,mapPlaceOverlapV1,OUTDOOR_LAND_COLORS,viaFerrataExpression } from "@topomare/rockdev-contracts";
import maplibregl, {
  type ExpressionSpecification,
  type GeoJSONSource,
  type LngLatBoundsLike,
  type Map as MapLibreMap,
  type Marker,
  type StyleSpecification,
} from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {useMobileMapContextMenu} from './useMobileMapContextMenu.js';
import { type ContainerPlace } from "./place-map-hierarchy.js";
import {containerFootprintGeoJson} from './map-hierarchy-context.js';
import {CONTAINER_BOUNDARY_CASING,mapHitHighlightColor} from './container-footprint-style.js';
import {attachMapLibreRasterRecovery} from './maplibre-raster-recovery.js';
import {createMapLibreHitDispatcher,type MapLibreHitContext} from './maplibre-map-hits.js';
import { DEFAULT_MAP_CAMERA, MAINLAND_MAP_BOUNDS, preserveCameraHandoffSelection, type MapCamera, type MapCameraRequest } from "./map-view-policy.js";
import type { TerrainTool } from "./MapLayerControl.js";
import { installPersistentPmtilesProtocol } from "./offline-pmtiles.js";
import {
  baseLayerIds,
  usesVectorFallback,
  visibleBaseSourceIds,
  baseLayerPrefix,
  DETECTOR_CANDIDATE_HIT_LAYER_IDS,
  mapSelectionVisibilityOperations,
  overlayLayerIds,
  overlayLayerPrefix,
  PLACE_HIT_LAYER_IDS,
  siteMapContainerClassName,
  siteMapStyleIdentity,
  initializeWhenMapStyleReady,
  mapSelectionNeedsCenter,
  terrainConfigurationNeedsApply,
  type MapLayerVisibility,
} from "./site-map-policy.js";
import { AREA_FOOTPRINT_MIN_ZOOM, AREA_SELECTION_MAX_ZOOM, candidatesFromMapHits, detectorAreaFootprintsGeoJson, detectorSelectionFrameKey, polygonBounds } from "./detector-map-policy.js";
import { discoveryMarkerImage, discoveryMarkerImageId } from "./discovery-marker.js";
import { MARKER_IMAGE_CSS_PIXELS, MARKER_SIZE, loadPlaceArtwork, placeArtworkKeys, placeArtworkLoaded } from "./place-artwork.js";
import {updateDiscoveryCoverageLayer} from './discovery-coverage-layer.js';
import {setMapSourceData} from './map-source-data.js';
import type {DiscoveryCandidateChoice} from './DiscoveryCandidateChoices.js';
import {mapOpportunities,opportunityChoice,opportunityGeoJson} from './map-opportunities.js';
import {isHumanMapPlace,mapPlacePriority,priorityMapPlaceId} from './map-place-priority.js';
import { geometryDraftGeoJson, type PlaceGeometryDraft, type BoundaryCoordinate } from "./place-geometry-map.js";
import { mapLibreRasterSource, residentMapStyleSources } from "./map-catalog-api.js";
import { portableMapSourceAvailable } from "./portable-map-registry.js";
import {
  isDisplayTerrainSource,
  isTerrainDemSource,
  terrainSourceForViewport,
  type TerrainDemSource,
} from "./terrain-selection.js";
import { type TerrainSampleStatus,type TerrainProfileSample } from "./terrain-sampler.js";
import {PublishedTerrainSampler} from './published-terrain-sampler.js';
import {
  candidateClusterColors, candidateStatusPresentation, lifecyclePresentation, mapMarkerImageId, mapMarkerKinds, markerImage, placeMarkerKey,
  RESTRICTED_TRAIL_CASING, trailPresentation,
} from "./presentation-registry.js";
import {
  applyMapAnnotations, annotationLayerPrefix, buildingMapFacts, DEFAULT_MAP_ANNOTATIONS,
  installPoiIcons, mapAnnotationLayers, MAP_FONT, MAP_GLYPH_URL, type BuildingMapFacts, type MapAnnotationPreferences,
} from "./map-annotations.js";

export type {TerrainMeasurement,TrailSegmentFacts} from './workspace-map-types.js';
import type {WorkspaceMapProps,TerrainMeasurement,TrailSegmentFacts} from './workspace-map-types.js';
import {COMPACT_WORKSPACE_QUERY} from './compact-layout.js';
const EMPTY_SELECTED_NODE_IDS:readonly string[]=[];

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
  _terrainActive: boolean,
  online: boolean,
  annotations: MapAnnotationPreferences = DEFAULT_MAP_ANNOTATIONS,
  _hillshadeEnabled = false,
): StyleSpecification {
  const style: Record<string, unknown> = {
    version: 8,
    glyphs: MAP_GLYPH_URL,
    light: { anchor: "viewport", color: "#ffffff", intensity: 0.25, position: [1.15, 210, 40] },
    sources: {},
    layers: [{ id: "background", type: "background", paint: { "background-color": "#e8ede9" } }],
  };
  if (!catalog) return style as unknown as StyleSpecification;
  const sources = style.sources as Record<string, unknown>;
  const layers = style.layers as Record<string, unknown>[];
  // Keep DEM sources resident so interaction-mode toggles can change terrain
  // without replacing the MapLibre instance or resetting its camera.
  const selected = residentMapStyleSources(catalog).filter(source=>online||
    portableMapSourceAvailable(source.sourceId,source.sourceVersion)!==false);
  const selectedOverlays = new Set(overlaySourceIds);
  const dems = selected.filter(isTerrainDemSource);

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
        source.kind==='RASTER_DEM_PMTILES'&&source.encoding==='terrarium'&&'terrainPurpose' in source&&source.terrainPurpose==='VISUALIZATION'&&
          'derivation' in source&&source.derivation?.algorithm==='DGT_MDT10_MAINLAND_DISPLAY_V1',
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
        // The archive's last zoom overzooms. Without it, a zoomed-in topographic
        // basemap requests missing tiles and the hillshade stays blank.
        minzoom: source.minimumZoom, maxzoom: source.maximumZoom,
      };
    }
  }

  const bases = selected.filter((source) => source.role === "VECTOR_BASEMAP" ||
    source.role === "SATELLITE_BASEMAP" || source.role === "IMAGERY_BASEMAP");
  for (const vectorBase of bases.filter((source) => source.kind === "VECTOR_PMTILES")) {
    const source = sourceName(catalog, vectorBase);
    const prefix = baseLayerPrefix(vectorBase.sourceId);
    const layout = visibility(visibleBaseSourceIds(catalog,baseSourceId).has(vectorBase.sourceId));
    if('outdoorContract' in vectorBase)continue;
    if (vectorBase.sourceLayer) {
      layers.push({
        id: `${prefix}generic`, type: "line", source, "source-layer": vectorBase.sourceLayer,
        layout,
        paint: { "line-color": "#6f746f", "line-width": 1 },
      });
    } else if (vectorBase.vectorSchema === "PROTOMAPS") {
      layers.push(
        { id: `${prefix}earth`, type: "fill", source, "source-layer": "earth", layout,
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: { "fill-color": "#e8e4d8" } },
        { id: `${prefix}landcover`, type: "fill", source, "source-layer": "landcover", layout,
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: { "fill-color": ['match',['get','kind'],...Object.entries({...OUTDOOR_LAND_COLORS,crop:OUTDOOR_LAND_COLORS.farmland,barren:OUTDOOR_LAND_COLORS.bare_rock}).flat(),'#e6e0cb'], "fill-opacity": 1 } },
        { id: `${prefix}landuse`, type: "fill", source, "source-layer": "landuse", layout,
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: { "fill-color": "#e4e2d5", "fill-opacity": 0.58 } },
        { id: `${prefix}water`, type: "fill", source, "source-layer": "water", layout,
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: { "fill-color": "#a9cfdf" } },
        { id: `${prefix}water-lines`, type: 'line', source, 'source-layer': 'water', layout,
          filter: ['==', ['geometry-type'], 'LineString'],
          paint: {'line-color':'#8dbdd2','line-width':['interpolate',['linear'],['zoom'],7,0.5,14,1.8]} },
        { id: `${prefix}buildings`, type: "fill", source, "source-layer": "buildings", minzoom: 11, layout,
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: { "fill-color": "#d4ccc1", "fill-outline-color": "#c1b8aa" } },
        { id: `${prefix}boundaries`, type: "line", source, "source-layer": "boundaries", layout,
          paint: { "line-color": "#9b968e", "line-width": 0.8, "line-dasharray": [3, 2] } },
        { id: `${prefix}roads`, type: "line", source, "source-layer": "roads", layout,
          // Road and trail geometry belongs to independently controlled overlays.
          filter:['in', ['get','kind'], ['literal',['rail','railway','ferry']]],
          paint: {
            "line-color": ["match", ["get", "kind"], "highway", "#d08f63",
              "major_road", "#d7a16e", "#ffffff"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.5, 12, 1.5, 15, 4],
          } },
      );
    } else {
      layers.push(
        { id: `${prefix}landcover`, type: "fill", source, "source-layer": "landcover", layout,
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: { "fill-color": "#dde8d2", "fill-opacity": 0.7 } },
        { id: `${prefix}landuse`, type: "fill", source, "source-layer": "landuse", layout,
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: { "fill-color": "#e7e4d8", "fill-opacity": 0.55 } },
        { id: `${prefix}park`, type: "fill", source, "source-layer": "park", layout,
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: { "fill-color": "#d5e8cd", "fill-opacity": 0.75 } },
        { id: `${prefix}water`, type: "fill", source, "source-layer": "water", layout,
          filter: ['==', ['geometry-type'], 'Polygon'],
          paint: { "fill-color": "#a9cfdf" } },
        { id: `${prefix}waterway`, type: "line", source, "source-layer": "waterway", layout,
          paint: { "line-color": "#8dbdd2", "line-width": 1.2 } },
        { id: `${prefix}buildings`, type: "fill", source, "source-layer": "building", minzoom: 13, layout,
          filter: ['==', ['geometry-type'], 'Polygon'],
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
  const outdoor=outdoorMapLayers({...catalog,sources:selected} as RockdevMapCatalog,annotations,overlaySourceIds.some(id=>outdoorSources(catalog).some(source=>source.sourceId===id)),_hillshadeEnabled);
  const outdoorBackground=outdoor.filter(layer=>layer.id.endsWith(':landcover')||layer.id.includes(':texture-'));
  layers.push(...outdoorBackground.filter(layer=>layer.id.endsWith(':landcover')) as unknown as Record<string,unknown>[]);
  // Shade above the coloured ground, below landscape glyphs, imagery, contours
  // and ways. Stronger relief must not wash out navigation or elevation labels.
  for (const dem of dems) {
    const source = sourceName(catalog, dem);
    const hillshadeSource = `${source}-hillshade`;
    // Terrain and hillshade prepare tiles differently but share PMTiles bytes.
    sources[hillshadeSource] = { ...(sources[source] as Record<string, unknown>) };
    layers.push({
      id: `terrain-hillshade-${dem.sourceId}`, type: "hillshade", source: hillshadeSource,
      paint: { "hillshade-exaggeration": 0.85, "hillshade-shadow-color": "#34463d",
        "hillshade-highlight-color": "#fff5da", "hillshade-accent-color": "#59634d",
        "hillshade-illumination-anchor": "map", "hillshade-illumination-direction": 315 },
      layout: { visibility: "none" },
    });
  }
  layers.push(...outdoorBackground.filter(layer=>layer.id.includes(':texture-')) as unknown as Record<string,unknown>[]);
  for (const base of bases.filter((source) => source.kind !== "VECTOR_PMTILES")) {
    const prefix = baseLayerPrefix(base.sourceId);
    const layout = visibility(base.sourceId === baseSourceId);
    layers.push({
      id: `${prefix}raster`, type: "raster", source: sourceName(catalog, base), layout,
      paint: { "raster-fade-duration": 0 },
    });
    if ((base.role === "SATELLITE_BASEMAP" || base.role === "IMAGERY_BASEMAP") && !usesVectorFallback(base)) {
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
          "line-color": "#8b694a", "line-opacity": ['interpolate',['linear'],['zoom'],8,.28,10,.42,12,.6,15,.72],
          "line-width": ["interpolate", ["linear"], ["zoom"], 8, ["case",["==",["get","interval"],100],0.35,0.25],11,["case",["==",["get","interval"],100],0.6,0.35],17,["case",["==",["get","interval"],100],1.6,0.8]],
        },
      });
      layers.push({id:`${prefix}contour-labels`,type:'symbol',source,'source-layer':overlay.sourceLayer??'contours',minzoom:11,
        filter:['all',['has','elevation'],['>=',['coalesce',['get','interval'],0],50]],
        layout:{...layout,'symbol-placement':'line','symbol-spacing':300,'text-field':['concat',['to-string',['round',['get','elevation']]],' m'],
          'text-font':[MAP_FONT],'text-size':10,'text-max-angle':25},
        paint:{'text-color':'#795a3f','text-halo-color':'#fffbea','text-halo-width':1.2}});
    } else if (overlay.role === "TRAIL_OVERLAY" && overlay.kind === "VECTOR_TRAILS_PMTILES") {
      const paths=['case',viaFerrataExpression(),annotations.viaFerratasEnabled??selectedOverlays.has(overlay.sourceId),annotations.trailsEnabled??selectedOverlays.has(overlay.sourceId)];
      layers.push(
        {
          id: `${prefix}casing`, type: "line", source, layout,
          filter:paths,
          "source-layer": overlay.sourceLayer, minzoom: overlay.minimumZoom,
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
          filter:paths,
          "source-layer": overlay.sourceLayer, minzoom: overlay.minimumZoom,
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
          filter: ['all',["has", "name"],paths],
          layout: {
            ...layout,
            "symbol-placement": "line",
            "text-field": ["get", "name"],
            "text-font": [MAP_FONT],
            "text-size": 11,
            "text-max-angle": 35,
          },
          paint: { "text-color": "#312719", "text-halo-color": "#fff8dc", "text-halo-width": 1.2 },
        },
      );
    }
  }
  // Terrain and hillshade are selected from the actual viewport after style
  // initialization. An arbitrary first BASE source may be on another island,
  // and must not become an uncached prerequisite for opening an offline pack.
  const residentCatalog={...catalog,sources:selected} as RockdevMapCatalog;
  layers.push(...outdoor.filter(layer=>!outdoorBackground.includes(layer)) as unknown as Record<string,unknown>[]);
  if(outdoor.length){
    for(let i=layers.length-1;i>=0;i--){const layer=layers[i]!;
      // Keep overview cover until detailed polygons exist at zoom 7. Exclude
      // overlapping context geometry, including merged features that cross
      // coverage boundaries, instead of redrawing them over outdoor detail.
      if(String(layer.id).startsWith('rockdev-base:')&&['landcover','landuse','park','buildings'].some(id=>String(layer.id).endsWith(':'+id))){
        layer.filter=outsideOutdoorFilter(residentCatalog,layer.filter,String(layer.id).endsWith(':buildings')?13:7);continue;
      }
      if(String(layer.id).startsWith('rockdev-base:')&&String(layer.id).endsWith(':water')){
        layer.filter=['all',['==',['geometry-type'],'Polygon'],['any',['in',['get','kind'],['literal',['ocean','sea','bay']]],outsideOutdoorFilter(residentCatalog,undefined,7)]];continue;
      }
      if(String(layer.id).startsWith('rockdev-base:')&&['landcover','landuse','water','water-lines','waterway','buildings','boundaries','roads'].some(id=>String(layer.id).endsWith(':'+id))||
        selected.some(source=>source.role==='TRAIL_OVERLAY'&&String(layer.id).startsWith(overlayLayerPrefix(source.sourceId))))layer.filter=outsideOutdoorFilter(residentCatalog,layer.filter);
    }
  }
  layers.push(...mapAnnotationLayers(residentCatalog, annotations) as unknown as Record<string, unknown>[]);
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

export function mapPointsGeoJson(
  places: RockdevPlaceV4[],
  selectedPlaceId: string | undefined,
  zoom: number,
  selectedNodeKey?: string,
  viewport?:MapNodeViewportBoundsV1,
  selectedNodePlaceIds:readonly string[]=[],
  expansion?:MapHierarchyExpansion,
): GeoJSON.FeatureCollection {
  const byId = new Map(places.map(place => [place.placeId, place]));
  const highlighted=mapNodeSelectionAncestors([...selectedNodePlaceIds,...(selectedPlaceId?[selectedPlaceId]:[])],places);
  // With a place selected, markers outside its branch (not its ancestors, not inside it) recede so the drill-down reads as context.
  const insideSelection=(place:RockdevPlaceV4)=>{for(let id:string|null|undefined=place.parentPlaceId,steps=0;id&&steps<16;id=byId.get(id)?.parentPlaceId,steps++)if(id===selectedPlaceId)return true;return false;};
  return {
    type: "FeatureCollection",
    features: buildMapNodesV1(places, zoom,viewport,expansion).flatMap((node) => {
      const place = node.kind === "PLACE" ? byId.get(node.placeId) : undefined;
      if (node.kind === "PLACE" && (!place||place.kind==='SEARCH_AREA')) return [];
      return [{
        type: "Feature" as const, id: node.key,
        geometry: {type:"Point" as const, coordinates:node.point},
        properties: {
          id: place?.placeId, nodeKey:node.key, nodeKind:node.kind,
          count:node.immediateMemberCount, name: place?.name ?? `${node.immediateMemberCount} places`,
          kind: place?.kind, state: place?.lifecycle,
          priority:place?mapPlacePriority(place,highlighted.has(place.placeId)):0,
          color:place?lifecyclePresentation[place.lifecycle].color:"#315c3a",
          iconId:place?mapMarkerImageId(placeMarkerKey(place),place.lifecycle):undefined,
          selected:node.key===selectedNodeKey || (place && highlighted.has(place.placeId)) || node.children.some(child=>highlighted.has(child.placeId)),
          dimmed:Boolean(selectedPlaceId&&place&&!highlighted.has(place.placeId)&&!insideSelection(place)),
        },
      }];
    }),
  };
}

function fannedNodeGeoJson(instance:MapLibreMap,node:MapNodeV1|undefined):GeoJSON.FeatureCollection{
  if(!node||node.kind!=='COUNT_GROUP')return {type:'FeatureCollection',features:[]};
  const visible=node.children.slice(0,32),projected=instance.project(node.point);
  const canvas=instance.getCanvas(),radius=Math.min(110,Math.max(48,visible.length*12));
  const center={x:Math.max(radius+16,Math.min(canvas.clientWidth-radius-16,projected.x)),
    y:Math.max(radius+16,Math.min(canvas.clientHeight-radius-16,projected.y))};
  return {type:'FeatureCollection',features:visible.flatMap((child,index)=>{
    const angle=-Math.PI/2+index*2*Math.PI/visible.length;
    const target=instance.unproject([center.x+Math.cos(angle)*radius,center.y+Math.sin(angle)*radius]);
    const point:[number,number]=[target.lng,target.lat];
    return [
      {type:'Feature' as const,geometry:{type:'LineString' as const,coordinates:[child.point,point]},properties:{kind:'line'}},
      {type:'Feature' as const,geometry:{type:'Point' as const,coordinates:point},properties:{kind:'point',id:child.placeId,name:child.name,label:child.kind==='BOULDER'?'B':child.kind[0]}},
    ];
  })};
}

function emptyProfile(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

function emptyLine(): GeoJSON.FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

/**
 * Zoom-scaled marker size: the region size at the region zoom, the detail size from the detail zoom,
 * selected markers 20% larger. Companion circles pass their radius as a fraction of the marker size.
 */
function markerScale(selected: number, other = selected): ExpressionSpecification {
  const { regionZoom, region, detailZoom, detail, selectedScale } = MARKER_SIZE;
  const at = (size: number) => ["case", ["get", "selected"], size * selectedScale * selected, size * other];
  return ["interpolate", ["linear"], ["zoom"], regionZoom, at(region), detailZoom, at(detail)] as unknown as ExpressionSpecification;
}
const markerIconSize = markerScale(1 / MARKER_IMAGE_CSS_PIXELS);

function installMarkerImages(instance: MapLibreMap, replace = false) {
  const put = (id: string, image: () => ImageData) => {
    if (!instance.hasImage(id)) instance.addImage(id, image(), { pixelRatio: 2 });
    else if (replace) instance.updateImage(id, image());
  };
  for (const artwork of placeArtworkKeys)
    for (const status of Object.keys(candidateStatusPresentation) as DiscoveryMapMarker["status"][])
      put(discoveryMarkerImageId(artwork, status), () => discoveryMarkerImage(artwork, status));
  for (const kind of mapMarkerKinds)
    for (const lifecycle of Object.keys(lifecyclePresentation) as Array<keyof typeof lifecyclePresentation>)
      put(mapMarkerImageId(kind, lifecycle), () => markerImage(kind, lifecycle));
}

function addInteractiveLayers(
  instance: MapLibreMap,
  hierarchyPlaces: RockdevPlaceV4[],
  selectedPlaceId: string | undefined,
  detectorCandidates: DiscoveryMapMarker[],
  selectedDetectorCandidateId: string | undefined,
  showDetectorCandidates: boolean,
) {
  installMarkerImages(instance);
  // Artwork decodes asynchronously; redraw the plates once it is available.
  if (!placeArtworkLoaded()) void loadPlaceArtwork().then(() => { if (instance.style) installMarkerImages(instance, true); }, () => undefined);
  instance.addSource("rockdev-profile", { type: "geojson", data: emptyProfile() });
  instance.addLayer({
    id: "rockdev-profile", type: "line", source: "rockdev-profile",
    paint: { "line-color": "#d4380d", "line-width": 3, "line-dasharray": [2, 1] },
  });
  instance.addSource("rockdev-detector-candidates", {
    type: "geojson",
    data: opportunityGeoJson(hierarchyPlaces,detectorCandidates,selectedPlaceId,selectedDetectorCandidateId,showDetectorCandidates),
    cluster: true,
    maxzoom: 22,
    clusterMaxZoom: 20,
    clusterRadius: 30,
    clusterProperties: { selectedCount: ["+", ["case", ["get", "selected"], 1, 0]] },
  });
  instance.addSource("rockdev-detector-areas", { type: "geojson",
    data: detectorAreaFootprintsGeoJson(detectorCandidates, selectedDetectorCandidateId, showDetectorCandidates) });
  instance.addLayer({ id: "rockdev-detector-area-fill", type: "fill", source: "rockdev-detector-areas", minzoom: AREA_FOOTPRINT_MIN_ZOOM,
    filter: ["!=", ["get", "selected"], true],
    paint: { "fill-color": ["get", "color"], "fill-opacity": 0.1 } });
  instance.addLayer({ id: "rockdev-detector-area-line", type: "line", source: "rockdev-detector-areas", minzoom: AREA_FOOTPRINT_MIN_ZOOM,
    filter: ["!=", ["get", "selected"], true],
    paint: { "line-color": ["get", "color"], "line-width": 1.6, "line-dasharray": [3, 2] } });
  instance.addLayer({ id: "rockdev-detector-area-selected-fill", type: "fill", source: "rockdev-detector-areas",
    filter: ["==", ["get", "selected"], true],
    paint: { "fill-color": ["get", "color"], "fill-opacity": 0.22 } });
  instance.addLayer({ id: "rockdev-detector-area-selected-line", type: "line", source: "rockdev-detector-areas",
    filter: ["==", ["get", "selected"], true],
    paint: { "line-color": ["get", "color"], "line-width": 3, "line-dasharray": [3, 2] } });
  instance.addLayer({
    id: "rockdev-detector-clusters", type: "circle", source: "rockdev-detector-candidates",
    filter: ["has", "point_count"],
    paint: {
      "circle-radius": ["step", ["get", "point_count"], 16, 25, 21, 100, 27],
      "circle-color": ["step", ["get", "point_count"], candidateClusterColors[0], 25, candidateClusterColors[1], 100, candidateClusterColors[2]],
      "circle-stroke-color": ["case", [">", ["get", "selectedCount"], 0], "#102a43", "#ffffff"],
      "circle-stroke-width": ["case", [">", ["get", "selectedCount"], 0], 4, 2],
    },
  });
  instance.addLayer({
    id: "rockdev-detector-cluster-count", type: "symbol", source: "rockdev-detector-candidates",
    filter: ["has", "point_count"],
    layout: { "text-field": ["get", "point_count_abbreviated"], "text-font": [MAP_FONT], "text-size": 14,
      "text-allow-overlap": true, "text-ignore-placement": true },
    paint: { "text-color": "#102a43" },
  });
  instance.addLayer({
    id: "rockdev-detector-candidate-halo", type: "circle", source: "rockdev-detector-candidates",
    filter: ["!", ["has", "point_count"]],
    paint: {
      "circle-radius": markerScale(23 / 44, 17 / 36),
      "circle-color": "#102a43",
      "circle-opacity": ["case", ["get", "selected"], 0.9, 0],
    },
  });
  instance.addLayer({
    id: "rockdev-detector-candidates", type: "symbol", source: "rockdev-detector-candidates",
    filter: ["!", ["has", "point_count"]],
    layout: { "icon-image": ["get", "iconId"], "icon-size": markerIconSize,
      "icon-allow-overlap": true, "icon-ignore-placement": true, "icon-pitch-alignment": "viewport",
      "icon-rotation-alignment": "viewport", "symbol-sort-key": ["case", ["get", "selected"], 1, 0] },
  });
  instance.addSource("rockdev-places", {
    type: "geojson",
    data: mapPointsGeoJson(hierarchyPlaces, selectedPlaceId, instance.getZoom(),undefined,{
      west:instance.getBounds().getWest(),south:instance.getBounds().getSouth(),
      east:instance.getBounds().getEast(),north:instance.getBounds().getNorth()}),
  });
  instance.addLayer({id:'rockdev-opportunity-labels',type:'symbol',source:'rockdev-detector-candidates',
    filter:['has','placeId'],layout:{'text-field':['get','name'],'text-font':[MAP_FONT],'text-size':['case',['get','selected'],13,12],
      'text-anchor':'top','text-offset':[0,1.25],'text-max-width':10,'text-padding':2,'text-optional':true},
    paint:{'text-color':'#102a43','text-halo-color':'#ffffff','text-halo-width':1.5}});
  instance.addSource("rockdev-selected-footprint", {type:"geojson",data:emptyProfile()});
  instance.addLayer({id:"rockdev-selected-footprint-fill",type:"fill",source:"rockdev-selected-footprint",
    layout:{"fill-sort-key":["get","order"]},paint:{"fill-color":["get","color"],"fill-opacity":["get","opacity"]}});
  // Decorative casing is deliberately excluded from the map-hit layer list.
  instance.addLayer({id:"rockdev-selected-footprint-casing",type:"line",source:"rockdev-selected-footprint",
    layout:{"line-sort-key":["get","order"]},paint:{"line-color":CONTAINER_BOUNDARY_CASING,"line-width":["+",["get","width"],2]}});
  instance.addLayer({id:"rockdev-selected-footprint-line",type:"line",source:"rockdev-selected-footprint",
    layout:{"line-sort-key":["get","order"]},paint:{"line-color":["get","color"],"line-width":["get","width"]}});
  instance.addLayer({
    id: "rockdev-place-halo", type: "circle", source: "rockdev-places",
    filter: ["==", ["get", "nodeKind"], "PLACE"],
    paint: {
      "circle-radius": markerScale(11 / 44, 8 / 36),
      "circle-color": ["case", ["get", "selected"], "#102a43", "#ffffff"],
      "circle-opacity": ["case", ["boolean", ["get", "dimmed"], false], 0.45, 1],
    },
  });
  instance.addLayer({
    id: "rockdev-places", type: "symbol", source: "rockdev-places",
    filter: ["==", ["get", "nodeKind"], "PLACE"],
    layout: {
      "icon-image": ["get", "iconId"], "icon-size": markerIconSize,
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
      "icon-rotation-alignment": "viewport",
      "symbol-sort-key": ["get", "priority"],
    },
    paint: { "icon-opacity": ["case", ["boolean", ["get", "dimmed"], false], 0.45, 1] },
  });
  // Container names (as the 3D renderers already show), placed under the marker and dropped where they would collide.
  instance.addLayer({
    id: "rockdev-place-labels", type: "symbol", source: "rockdev-places",
    filter: ["all", ["==", ["get", "nodeKind"], "PLACE"], ["in", ["get", "kind"], ["literal", ["REGION", "AREA", "SECTOR", "SEARCH_AREA"]]]],
    layout: {
      "text-field": ["get", "name"], "text-font": [MAP_FONT], "text-size": ["case", ["get", "selected"], 13, 12],
      "text-anchor": "top", "text-offset": [0, 1.25], "text-max-width": 10, "text-padding": 2,
      "text-optional": true, "symbol-sort-key": ["-", 0, ["get", "priority"]],
    },
    paint: { "text-color": "#102a43", "text-halo-color": "#ffffff", "text-halo-width": 1.5,
      "text-opacity": ["case", ["boolean", ["get", "dimmed"], false], 0.5, 1] },
  });
  instance.addSource('rockdev-overlap-fan',{type:'geojson',data:emptyProfile()});
  instance.addLayer({id:'rockdev-overlap-leaders',type:'line',source:'rockdev-overlap-fan',
    filter:['==',['get','kind'],'line'],paint:{'line-color':'#102a43','line-width':2,'line-dasharray':[2,1]}});
  instance.addLayer({id:'rockdev-overlap-markers',type:'circle',source:'rockdev-overlap-fan',
    filter:['==',['get','kind'],'point'],paint:{'circle-radius':18,'circle-color':'#facc15',
      'circle-stroke-color':'#102a43','circle-stroke-width':2}});
  instance.addLayer({id:'rockdev-overlap-labels',type:'symbol',source:'rockdev-overlap-fan',
    filter:['==',['get','kind'],'point'],layout:{'text-field':['get','label'],
      'text-font':[MAP_FONT],'text-size':14,'text-allow-overlap':true,'text-ignore-placement':true},
    paint:{'text-color':'#102a43'}});

}

function terrainSourceForMap(
  catalog: RockdevMapCatalog | undefined,
  instance: MapLibreMap,
  purpose: 'TERRAIN' | 'HILLSHADE' = 'TERRAIN',
): TerrainDemSource | undefined {
  const bounds = instance.getBounds();
  const residentCatalog=catalog?{...catalog,sources:catalog.sources.filter(source=>instance.getSource(sourceName(catalog,source)))} as RockdevMapCatalog:undefined;
  return terrainSourceForViewport(residentCatalog, {
    west: bounds.getWest(), south: bounds.getSouth(),
    east: bounds.getEast(), north: bounds.getNorth(), zoom: instance.getZoom(),
  },purpose);
}

export function applyTerrainSource(
  catalog: RockdevMapCatalog | undefined,
  instance: MapLibreMap,
  active: boolean,
  hillshadeEnabled = false,
): TerrainDemSource | undefined {
  const candidate = active || hillshadeEnabled ? terrainSourceForMap(catalog, instance,active?'TERRAIN':'HILLSHADE') : undefined;
  // Keep this invariant immediately adjacent to setTerrain.  Selection policy
  // changes cannot accidentally turn an ANALYSIS/DETAIL source into terrain.
  const selected = isDisplayTerrainSource(candidate) ? candidate : undefined;
  const selectedSourceName = active && selected ? sourceName(catalog!, selected) : undefined;
  for (const source of catalog?.sources ?? []) {
    if (source.kind !== "RASTER_DEM_PMTILES") continue;
    const layerId = `terrain-hillshade-${source.sourceId}`;
    if (instance.getLayer(layerId)) {
      instance.setLayoutProperty(layerId, "visibility", hillshadeEnabled && source.sourceId === selected?.sourceId
        ? "visible" : "none");
    }
  }
  if (terrainConfigurationNeedsApply(
    instance.getTerrain(), selectedSourceName, 1,
  )) {
    instance.setTerrain(selectedSourceName ? {
      source: selectedSourceName,
      exaggeration: 1,
    } : null);
  }
  return active ? selected : undefined;
}

export function PlaceMap({
  hierarchyPlaces, hierarchyExpansion, containerFootprints, containerColors, onMapHits, highlightedHit, selectedPlaceId, selectedFootprint, footprintFocusRevision=0,thematicFeatures=[],
  navigation,onNavigationPan,locationSource,mapCatalog, baseSourceId, overlaySourceIds,
  terrainEnabled, terrainTool, coordinatePicking, imageryArchiveRevision, geologyArchiveRevision, portablePackRevision,
  onSelect, onCoordinatePick,
  onNodeSelect, selectedNodeKey, selectedNodePlaceIds=EMPTY_SELECTED_NODE_IDS, exploreNode, fanNode,
  online = true,
  imageryRefresh=0, detectorCandidates = [], showDetectorCandidates = false, selectedDetectorCandidateId,
  markerPlacementEnabled = false, draftMarker,
  geometryDraft, geometryFrame, approachDraft,accessOverlay,accessFitRevision=0,
  onDetectorCandidateSelect, onCandidateGroupSelect, candidateGroupExplore, onDraftMarkerChange, onMapContextMenu,
  onTrailSegment, onTerrainMeasurement, onViewportChange,
  namesEnabled = true, roadsEnabled = false,
  trailsEnabled = overlaySourceIds.some(id=>mapCatalog?.sources.some(s=>s.sourceId===id&&(s.role==='TRAIL_OVERLAY'||'outdoorContract' in s))),
  viaFerratasEnabled = trailsEnabled, poisEnabled = true, poiCategories = DEFAULT_MAP_ANNOTATIONS.poiCategories,
  buildingsEnabled = false, hillshadeEnabled = false, geographicSelection, geographicLocateRevision = 0, discoveryLocate,
  onBuildingSelect, active = true, cameraRequest, onCameraChange, registerCameraReader, mapRevealRevision=0,
  rasterLayers=[],rasterStates=[],inspectCoordinate,onInspectCoordinate,onRasterError,mapBottomInset=0,
  coverageMode="LIDAR",coverageOpacity=1,scanCoverage,showScanCoverage=false,scanCoverageStale=false,onScanCoverageSelect,selectingScanCells=false,selectedScanCellIds=[],prioritySelection=[],priorityRulePreview=[],priorityRuleArea,scanningOrigin,scanningCells=[],geologyOutline,selectionMode="REPLACE",onSelectionGesture,
}: WorkspaceMapProps) {
  const {t}=useLanguage();
  const contextMenuRef=useRef(onMapContextMenu);contextMenuRef.current=onMapContextMenu;
  const mapHitsRef=useRef(onMapHits);
  const context=useMemo<MapLibreHitContext>(()=>({places:hierarchyPlaces,footprints:containerFootprints,candidates:detectorCandidates,candidatesVisible:showDetectorCandidates,access:accessOverlay}),
    [hierarchyPlaces,containerFootprints,detectorCandidates,showDetectorCandidates,accessOverlay]);
  const hitContext=useRef(context);
  const [hitDispatch]=useState(createMapLibreHitDispatcher);
  // Native events must see committed props, never speculative transition renders.
  useLayoutEffect(()=>{mapHitsRef.current=onMapHits;hitContext.current=context;},[onMapHits,context]);
  useLayoutEffect(()=>()=>hitDispatch.cancel(),[hitDispatch,active,selectedPlaceId,selectedDetectorCandidateId,
    footprintFocusRevision,approachDraft,geometryDraft,markerPlacementEnabled,coordinatePicking,terrainTool,inspectCoordinate,selectingScanCells,
    roadsEnabled,poisEnabled,buildingsEnabled,showScanCoverage]);
  const selectionRef=useRef({selectionMode,onSelectionGesture});selectionRef.current={selectionMode,onSelectionGesture};
  const inspectionRef=useRef({inspectCoordinate,onInspectCoordinate});inspectionRef.current={inspectCoordinate,onInspectCoordinate};
  const activeRef = useRef(active); activeRef.current = active;
  const cameraChangeRef = useRef(onCameraChange); cameraChangeRef.current = onCameraChange;
  const handoffRevision = useRef<number | undefined>(undefined);
  const lastMapReveal = useRef(0);
  const lastDiscoveryLocate = useRef<number | undefined>(undefined);
  const container = useRef<HTMLDivElement>(null);
  const pickInput=useMapPickInput(container);
  const map = useRef<MapLibreMap | null>(null);
  const labels=useRef(t);labels.current=t;
  useEffect(()=>{if(map.current)localizeMapControls(map.current.getContainer(),t);},[t]);
  useEffect(()=>{
    registerCameraReader?.(()=>{const instance=map.current;if(!instance)return viewState.current;
      const center=instance.getCenter();return {center:[center.lng,center.lat],zoom:instance.getZoom(),bearing:instance.getBearing()};});
    return()=>registerCameraReader?.(undefined);
  },[registerCameraReader]);
  const selectingScanCellsRef=useRef(selectingScanCells);selectingScanCellsRef.current=selectingScanCells;
  const scanCoverageSelect=useRef(onScanCoverageSelect);scanCoverageSelect.current=onScanCoverageSelect;
  const [mapRevision, setMapRevision] = useState(0);
  const loaded = useRef(false);
  const viewState = useRef({
    ...(cameraRequest??DEFAULT_MAP_CAMERA), pitch: 0,
  });
  const profileStart = useRef<[number, number] | undefined>(undefined);
  const draftMarkerInstance = useRef<Marker | undefined>(undefined);
  const approachDrag=useRef(approachDraft?.onDrag);approachDrag.current=approachDraft?.onDrag;
  const activeTerrainSource = useRef<TerrainDemSource | undefined>(undefined);
  const geographicMarker = useRef<Marker | undefined>(undefined);
  const geographicCentered = useRef<string | undefined>(undefined);
  const annotations = { namesEnabled, roadsEnabled, trailsEnabled, viaFerratasEnabled, poisEnabled, poiCategories, buildingsEnabled };
  const annotationsRef = useRef(annotations);
  const hillshadeRef = useRef(hillshadeEnabled);
  const buildingSelectRef = useRef(onBuildingSelect);
  const onSelectRef = useRef(onSelect);
  const onNodeSelectRef=useRef(onNodeSelect);
  const onDetectorCandidateSelectRef = useRef(onDetectorCandidateSelect);
  const onCandidateGroupSelectRef=useRef(onCandidateGroupSelect);
  const onCoordinatePickRef = useRef(onCoordinatePick);
  const onTerrainMeasurementRef = useRef(onTerrainMeasurement);
  const onViewportChangeRef = useRef(onViewportChange);
  const coordinatePickingRef = useRef(coordinatePicking);
  const markerPlacementRef = useRef(markerPlacementEnabled);
  const onDraftMarkerChangeRef = useRef(onDraftMarkerChange);
  const onTrailSegmentRef = useRef(onTrailSegment);
  const terrainToolRef = useRef(terrainTool);
  const samplerRef=useRef(new PublishedTerrainSampler(rasterLayers.find(l=>l.kind==='ELEVATION'),online));
  samplerRef.current=new PublishedTerrainSampler(rasterLayers.find(l=>l.kind==='ELEVATION'),online);
  const terrainActiveRef = useRef(terrainEnabled);
  const hierarchyPlacesRef = useRef(hierarchyPlaces);
  const hierarchyExpansionRef=useRef(hierarchyExpansion);hierarchyExpansionRef.current=hierarchyExpansion;
  const selectedRef = useRef(selectedPlaceId);
  const selectedNodeKeyRef=useRef(selectedNodeKey);
  const selectedNodePlaceIdsRef=useRef(selectedNodePlaceIds);
  const fanNodeRef=useRef(fanNode);
  const lastCenteredMapItemRef = useRef<string | undefined>(undefined);
  const overviewInitialized = useRef(!!cameraRequest);
  const detectorCandidatesRef = useRef(detectorCandidates);
  const selectedDetectorCandidateRef = useRef(selectedDetectorCandidateId);
  const lastCenteredDetectorCandidateRef = useRef<string | undefined>(undefined);
  const lastGeometryFrame=useRef<number|undefined>(undefined);
  const lastAccessFit=useRef<number|undefined>(undefined);
  const lastGroupExplore=useRef<number|undefined>(undefined);
  const lastNodeExplore=useRef<number|undefined>(undefined);
  const showDetectorCandidatesRef = useRef(showDetectorCandidates);
  const baseSourceRef = useRef(baseSourceId);
  const overlaySourceIdsRef = useRef<readonly string[]>(overlaySourceIds);
  const styleIdentity = `${siteMapStyleIdentity(mapCatalog?.catalogVersion)}:${portablePackRevision??"online"}:${portablePackRevision&&!online?"portable":"connected"}`;
  const touchContext=useMobileMapContextMenu((x,y)=>{
    const instance=map.current;
    if(!instance||selectingScanCellsRef.current||terrainToolRef.current!=="NONE"||
      coordinatePickingRef.current||markerPlacementRef.current)return;
    const rect=instance.getCanvas().getBoundingClientRect();
    const coordinate=instance.unproject([x-rect.left,y-rect.top]);
    contextMenuRef.current?.({coordinate:[coordinate.lng,coordinate.lat],x,y});
  },target=>target===map.current?.getCanvas());

  onSelectRef.current = onSelect;
  onNodeSelectRef.current=onNodeSelect;
  onDetectorCandidateSelectRef.current = onDetectorCandidateSelect;
  onCandidateGroupSelectRef.current=onCandidateGroupSelect;
  onCoordinatePickRef.current = onCoordinatePick;
  onTerrainMeasurementRef.current = onTerrainMeasurement;
  onViewportChangeRef.current = onViewportChange;
  coordinatePickingRef.current = coordinatePicking;
  markerPlacementRef.current = markerPlacementEnabled;
  onDraftMarkerChangeRef.current = onDraftMarkerChange;
  onTrailSegmentRef.current = onTrailSegment;
  terrainToolRef.current = terrainTool;
  terrainActiveRef.current = terrainEnabled;
  hierarchyPlacesRef.current = hierarchyPlaces;
  selectedRef.current = selectedPlaceId;
  selectedNodeKeyRef.current=selectedNodeKey;
  selectedNodePlaceIdsRef.current=selectedNodePlaceIds;
  fanNodeRef.current=fanNode;
  detectorCandidatesRef.current = detectorCandidates;
  selectedDetectorCandidateRef.current = selectedDetectorCandidateId;
  showDetectorCandidatesRef.current = showDetectorCandidates;
  baseSourceRef.current = baseSourceId;
  overlaySourceIdsRef.current = overlaySourceIds;
  annotationsRef.current = annotations;
  hillshadeRef.current = hillshadeEnabled;
  buildingSelectRef.current = onBuildingSelect;


  useEffect(() => {
    // A hidden MapLibre canvas still loads tiles, paints and retains GPU memory.
    // Dispose the native renderer while inactive; React refs and parent-owned
    // layer/edit state survive, and the next activation recreates one map.
    if (!container.current || !active) return;
    const terrainActive = terrainActiveRef.current;
    const handoff = cameraRequest && cameraRequest.revision !== handoffRevision.current ? cameraRequest : undefined;
    const initialView = handoff ? {...handoff,pitch:0} : viewState.current;
    const instance = createMapRenderer({
      container: container.current,
      style: catalogStyle(mapCatalog, baseSourceId, overlaySourceIds, terrainActive, online, annotationsRef.current, hillshadeRef.current),
      center: initialView.center, zoom: initialView.zoom,
      ...(!overviewInitialized.current ? { bounds: MAINLAND_MAP_BOUNDS, fitBoundsOptions: { padding: 36 } } : {}),
      bearing: initialView.bearing, pitch: terrainActive ? initialView.pitch : 0,
      maxPitch: terrainActive ? 55 : 0,
      attributionControl: false,
      maxBounds: [[-32.5, 28.5], [-5.2, 43]] as LngLatBoundsLike,
    });
    // Retain the fitted camera even if StrictMode or a catalog refresh replaces
    // the map before its first style-load event.
    viewState.current = { center: instance.getCenter().toArray() as [number, number],
      zoom: instance.getZoom(), bearing: instance.getBearing(), pitch: instance.getPitch() };
    overviewInitialized.current = true;
    const reportViewport = () => {
      const bounds = instance.getBounds();
      const center = instance.getCenter();
      viewState.current = {
        center: [center.lng, center.lat], zoom: instance.getZoom(),
        bearing: instance.getBearing(), pitch: instance.getPitch(),
      };
      if (!activeRef.current) return;
      cameraChangeRef.current?.(viewState.current);
      onViewportChangeRef.current?.({
        west: bounds.getWest(), south: bounds.getSouth(),
        east: bounds.getEast(), north: bounds.getNorth(), zoom: instance.getZoom(),
      });
    };
    instance.addControl(new maplibregl.NavigationControl({ showCompass: true }), "top-left");
    localizeMapControls(instance.getContainer(),labels.current);
    const releaseRasterRecovery=attachMapLibreRasterRecovery(instance);
    const initializeInteractiveMap = () => {
      if (loaded.current) return;
      installPoiIcons(instance);installOutdoorImages(instance);
      addInteractiveLayers(
        instance,
        hierarchyPlacesRef.current,
        selectedRef.current,
        detectorCandidatesRef.current,
        selectedDetectorCandidateRef.current,
        showDetectorCandidatesRef.current,
      );
      loaded.current = true;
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
        hillshadeRef.current,
      );
      applyMapAnnotations(instance, mapCatalog, annotationsRef.current);
      if(mapCatalog)void inspectOutdoorLabels(instance,mapCatalog,()=>{if(map.current===instance)setMapRevision(value=>value+1);}).catch(()=>undefined);
      reportViewport();
      setMapRevision((current) => current + 1);
    };
    initializeWhenMapStyleReady(instance, initializeInteractiveMap);
    instance.on("click", async (event) => {
      hitDispatch.cancel();
      if(event.originalEvent.target instanceof Element&&event.originalEvent.target.closest('[data-approach-vertex]'))return;
      if(touchContext.suppressNative())return;
      contextMenuRef.current?.(undefined);
      if(inspectionRef.current.inspectCoordinate){
        inspectionRef.current.onInspectCoordinate?.([event.lngLat.lng,event.lngLat.lat],{...pickInput.current,
          ctrlKey:event.originalEvent.ctrlKey,metaKey:event.originalEvent.metaKey});return;
      }
      if(selectingScanCellsRef.current)return;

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
        const sample = await samplerRef.current.point(coordinate);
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
        const profile = await samplerRef.current.profile(from, coordinate);
        onTerrainMeasurementRef.current?.({
          kind: "PROFILE", from, to: coordinate, ...profile,
        });
        return;
      }
      if(mapHitsRef.current){
        hitDispatch.dispatch(instance,event.point,()=>hitContext.current,collection=>{
          if(map.current===instance&&activeRef.current)mapHitsRef.current?.(collection);
        });
        return;
      }
      // Legacy embedded map consumers retain their one-feature callbacks.
      // Resolve clicks in the same order as the visible layers: places above
      // candidate clusters, candidates and contextual basemap features.
      const fanned=instance.queryRenderedFeatures(event.point,{layers:['rockdev-overlap-markers']})[0];
      const fannedId=fanned?.properties?.id;
      if(typeof fannedId==='string'){onSelectRef.current(fannedId);return;}
      const siteId=priorityMapPlaceId(hierarchyPlacesRef.current,instance.queryRenderedFeatures(event.point,{layers:[...PLACE_HIT_LAYER_IDS]}));
      if(siteId){
        lastCenteredMapItemRef.current=siteId;
        const bounds=instance.getBounds(),places=hierarchyPlacesRef.current;
        const nodes=buildMapNodesV1(places,instance.getZoom(),{west:bounds.getWest(),south:bounds.getSouth(),east:bounds.getEast(),north:bounds.getNorth()},hierarchyExpansionRef.current);
        const place=places.find(p=>p.placeId===siteId),node=nodes.find(n=>n.kind==='PLACE'&&n.placeId===siteId);
        const humanIds=new Set(places.filter(isHumanMapPlace).map(p=>p.placeId));
        const peers=place&&isHumanMapPlace(place)?nodes.filter(n=>n.kind==='PLACE'&&humanIds.has(n.placeId)):nodes;
        const overlap=mapPlaceOverlapV1(peers,`place:${siteId}`,instance.getZoom(),places);
        if(onNodeSelectRef.current&&(overlap||node))onNodeSelectRef.current((overlap??node)!);
        else onSelectRef.current(siteId);
        return;
      }
      const cluster = instance.queryRenderedFeatures(event.point, {
        layers: ["rockdev-detector-clusters"],
      })[0];
      const clusterId = cluster?.properties?.cluster_id;
      if (cluster && typeof clusterId === "number") {
        const source = instance.getSource("rockdev-detector-candidates") as GeoJSONSource;
        const clickedCandidates = detectorCandidatesRef.current,clickedPlaces=hierarchyPlacesRef.current;
        void Promise.all([source.getClusterLeaves(clusterId, 5000, 0), source.getClusterExpansionZoom(clusterId)])
          .then(([leaves, zoom]) => {
            if (map.current !== instance || detectorCandidatesRef.current !== clickedCandidates || hierarchyPlacesRef.current!==clickedPlaces) return;
            const keys=new Set(leaves.map(leaf=>leaf.properties?.opportunityKey));
            const choices=mapOpportunities(clickedPlaces,clickedCandidates,showDetectorCandidatesRef.current).filter(item=>keys.has(item.key));
            if (choices.length && cluster.geometry.type === "Point") onCandidateGroupSelectRef.current?.(
              opportunityChoice(choices,cluster.geometry.coordinates as [number,number],zoom));
          }).catch(() => { /* A viewport refresh can retire this cluster before its leaves arrive. */ });
        return;
      }
      const detectorHits = instance.queryRenderedFeatures(event.point, {
        layers: [...DETECTOR_CANDIDATE_HIT_LAYER_IDS],
      });
      const searchAreaId=detectorHits.find(hit=>typeof hit.properties?.placeId==='string')?.properties?.placeId;
      if(typeof searchAreaId==='string'){onSelectRef.current(searchAreaId);return;}
      const choices = candidatesFromMapHits(detectorCandidatesRef.current, detectorHits);
      if (choices.length > 1) {
        onCandidateGroupSelectRef.current?.({ ids: choices.map(candidate => candidate.candidateId), coordinate });
        return;
      }
      const detectorCandidateId = choices[0]?.candidateId;
      if (detectorCandidateId) {
        lastCenteredDetectorCandidateRef.current = detectorCandidateId;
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
      if(instance.getLayer('rockdev-scan-coverage-fill')){
        const cell=instance.queryRenderedFeatures(event.point,{layers:['rockdev-scan-coverage-fill']})[0];
        if(cell?.properties?.id){scanCoverageSelect.current?.(String(cell.properties.id));return;}
      }
      const buildingLayers = (mapCatalog?.sources ?? []).map(source => `${annotationLayerPrefix(source.sourceId)}buildings-3d`)
        .filter(layer => instance.getLayer(layer));
      if (buildingLayers.length) {
        const building = instance.queryRenderedFeatures(event.point, { layers: buildingLayers })[0];
        if (building?.properties) buildingSelectRef.current?.(buildingMapFacts(building.properties));
      }
    });
    instance.on("mousemove", (event) => {
      const hits = loaded.current
        ? instance.queryRenderedFeatures(event.point, {
          layers: [...PLACE_HIT_LAYER_IDS,'rockdev-overlap-markers',
            ...DETECTOR_CANDIDATE_HIT_LAYER_IDS, "rockdev-detector-clusters"],
        }) : [];
      instance.getCanvas().style.cursor = coordinatePickingRef.current || markerPlacementRef.current ||
        terrainToolRef.current !== "NONE"
        ? "crosshair" : hits.length > 0 ? "pointer" : "";
    });
    instance.on("contextmenu", (event) => {
      event.preventDefault();
      if(touchContext.suppressNative())return;
      if (!selectingScanCellsRef.current && terrainToolRef.current === "NONE") {
        const rect=instance.getCanvas().getBoundingClientRect();
        contextMenuRef.current?.({coordinate:[event.lngLat.lng,event.lngLat.lat],x:rect.left+event.point.x,y:rect.top+event.point.y});
      }
    });
    instance.on("movestart",()=>contextMenuRef.current?.(undefined));
    instance.on("moveend", () => {
      activeTerrainSource.current = applyTerrainSource(
        mapCatalog,
        instance,
        terrainActiveRef.current,
        hillshadeRef.current,
      );
      const hierarchySource = instance.getSource("rockdev-places") as GeoJSONSource | undefined;
      setMapSourceData(hierarchySource,mapPointsGeoJson(
        hierarchyPlacesRef.current,
        selectedRef.current,
        instance.getZoom(),
        selectedNodeKeyRef.current,
        {west:instance.getBounds().getWest(),south:instance.getBounds().getSouth(),
          east:instance.getBounds().getEast(),north:instance.getBounds().getNorth()},
        selectedNodePlaceIdsRef.current,
        hierarchyExpansionRef.current,
      ));
      setMapSourceData(instance.getSource('rockdev-overlap-fan') as GeoJSONSource|undefined,
        fannedNodeGeoJson(instance,fanNodeRef.current));
      reportViewport();
    });
    map.current = instance;
    const resize = new ResizeObserver(entries => {
      if (entries.some(entry => entry.contentRect.width > 0 && entry.contentRect.height > 0)) instance.resize();
    });
    resize.observe(container.current);
    return () => {
      hitDispatch.cancel();
      releaseRasterRecovery();
      resize.disconnect();
      loaded.current = false;
      draftMarkerInstance.current?.remove();
      draftMarkerInstance.current = undefined;
      geographicMarker.current?.remove(); geographicMarker.current = undefined; geographicCentered.current = undefined;
      instance.remove();
      map.current = null;
    };
  }, [styleIdentity, active]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current) return;
    applyLayerSelection(mapCatalog, instance, baseSourceId, overlaySourceIds);
  }, [baseSourceId, mapCatalog, mapRevision, overlaySourceIds]);

  useEffect(()=>{
    const m=map.current;if(!m||!loaded.current)return;
    updateThematicLayers(m,thematicFeatures);
  },[thematicFeatures,mapRevision]);

  useEffect(()=>{
    if(!map.current||!loaded.current||!selectingScanCells||!active)return;
    return attachPrioritySelection(map.current,()=>selectionRef.current.selectionMode,g=>selectionRef.current.onSelectionGesture?.(g));
  },[selectingScanCells,active,mapRevision]);
  useEffect(()=>{
    const m=map.current;if(!m||!loaded.current)return;
    const id='rockdev-priority-selection',data:GeoJSON.FeatureCollection={type:'FeatureCollection',features:prioritySelection.map(c=>({type:'Feature',id:c.id,geometry:c.geometry,properties:{}}))};
    if(!m.getSource(id))m.addSource(id,{type:'geojson',data});else (m.getSource(id) as GeoJSONSource).setData(data);
    if(!m.getLayer(id))m.addLayer({id,type:'line',source:id,paint:{'line-color':'#facc15','line-width':5}});
  },[prioritySelection,mapRevision]);
  useEffect(()=>{
    const m=map.current;if(!m||!loaded.current)return;
    const id='rockdev-priority-rule-preview',features:GeoJSON.Feature[]=priorityRulePreview.map(c=>({type:'Feature',geometry:c.geometry,properties:{}}));
    if(priorityRuleArea)features.push({type:'Feature',geometry:priorityRuleArea,properties:{}});
    const data:GeoJSON.FeatureCollection={type:'FeatureCollection',features};
    if(!m.getSource(id))m.addSource(id,{type:'geojson',data});else (m.getSource(id) as GeoJSONSource).setData(data);
    if(!m.getLayer(id))m.addLayer({id,type:'line',source:id,paint:{'line-color':'#06b6d4','line-width':3,'line-dasharray':[1,2]}});
  },[priorityRulePreview,priorityRuleArea,mapRevision]);
  useEffect(()=>{
    const m=map.current;if(!m||!loaded.current)return;
    const id='rockdev-scanning-plan',features:GeoJSON.Feature[]=scanningCells.flatMap(c=>[
      {type:'Feature' as const,geometry:c.geometry,properties:{kind:'CELL',status:c.unknown.length?'UNKNOWN':c.stageId?'ASSIGNED':'UNASSIGNED'}},
      ...c.mask.components.filter(part=>part.geometry).map(part=>({type:'Feature' as const,geometry:part.geometry!,properties:{kind:part.kind,sourceIds:part.sourceIds.join(',')}})),
    ]);
    if(geologyOutline)features.push({type:'Feature',geometry:geologyOutline,properties:{kind:'UNIT'}});
    if(scanningOrigin)features.push({type:'Feature',geometry:{type:'Point',coordinates:scanningOrigin},properties:{kind:'ORIGIN'}});
    const data:GeoJSON.FeatureCollection={type:'FeatureCollection',features};
    if(!m.getSource(id))m.addSource(id,{type:'geojson',data});else (m.getSource(id) as GeoJSONSource).setData(data);
    if(!m.getLayer(id+'-mask'))m.addLayer({id:id+'-mask',type:'fill',source:id,filter:['in',['get','kind'],['literal',['URBAN','GEOLOGY']]],
      paint:{'fill-color':['match',['get','kind'],'URBAN','#b45309','#7e22ce'],'fill-opacity':.25}});
    if(!m.getLayer(id+'-cells'))m.addLayer({id:id+'-cells',type:'line',source:id,filter:['==',['get','kind'],'CELL'],
      paint:{'line-color':['match',['get','status'],'UNKNOWN','#d97706','UNASSIGNED','#64748b','#0891b2'],'line-width':2}});
    if(!m.getLayer(id+'-unit'))m.addLayer({id:id+'-unit',type:'line',source:id,filter:['==',['get','kind'],'UNIT'],paint:{'line-color':'#e11d48','line-width':3}});
    if(!m.getLayer(id+'-origin'))m.addLayer({id:id+'-origin',type:'circle',source:id,filter:['==',['get','kind'],'ORIGIN'],
      paint:{'circle-radius':8,'circle-color':'#0e7490','circle-stroke-color':'#fff','circle-stroke-width':3}});
  },[scanningCells,scanningOrigin,geologyOutline,mapRevision]);
  useEffect(()=>{
    if(map.current&&loaded.current)updateDiscoveryCoverageLayer(map.current,scanCoverage,showScanCoverage,scanCoverageStale,selectedScanCellIds,coverageMode,coverageOpacity);
  },[scanCoverage,showScanCoverage,scanCoverageStale,selectedScanCellIds,coverageMode,coverageOpacity,mapRevision]);

  useEffect(()=>{const release=retainRockTypeRenderer();return()=>{maplibregl.removeProtocol('rocktypes');release();};},[]);
  useEffect(()=>{
    if(!map.current||!loaded.current)return;
    maplibregl.addProtocol('rocktypes',rockTypeProtocol);
    const displayLayers=rasterLayers.map(layer=>layer.id==='ortofotos'&&imageryRefresh&&!layer.tiles.startsWith('pmtiles://')?
      {...layer,tiles:`${layer.tiles}${layer.tiles.includes('?')?'&':'?'}recovery=${imageryRefresh}`}:layer);
    updateRasterLayers(map.current,displayLayers,rasterStates,online);
  },[rasterLayers,rasterStates,online,mapRevision,imageryRefresh]);
  useEffect(()=>{const instance=map.current;if(!instance||!loaded.current)return;
    onRasterError?.(undefined);
    const failed=new Set<string>();
    const error=(event:{sourceId?:string})=>{const layer=rasterLayers.find(l=>'rockdev-raster-'+l.id===event.sourceId);
      if(layer&&rasterStates.some(s=>s.id===layer.id&&s.visible)){
        failed.add(layer.title);
        onRasterError?.(`${[...failed].join(', ')} could not load some map tiles. Check the connection or toggle the layer to retry.`);
      }};
    instance.on('error',error);return()=>{instance.off('error',error);};
  },[rasterLayers,rasterStates,mapRevision,onRasterError]);
  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current || !imageryArchiveRevision || !mapCatalog) return;
    const imagery = mapCatalog.sources.find((source) => source.sourceId === baseSourceId);
    if (!imagery || imagery.kind !== "COMPOSITE_IMAGERY") return;
    const source = instance.getSource(sourceName(mapCatalog, imagery)) as
      { setUrl?: (url: string) => unknown } | undefined;
    source?.setUrl?.(`pmtiles://${imagery.archiveUrl}`);
  }, [baseSourceId, imageryArchiveRevision, mapCatalog, mapRevision]);

  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current)return;
    let source=instance.getSource("rockdev-geometry-draft") as GeoJSONSource|undefined;
    if(!source&&geometryDraft){
      instance.addSource("rockdev-geometry-draft",{type:"geojson",data:geometryDraftGeoJson()});
      instance.addLayer({id:"rockdev-geometry-area",source:"rockdev-geometry-draft",type:"fill",filter:["==",["get","kind"],"area"],paint:{"fill-color":"#fa8c16","fill-opacity":0.17}});
      instance.addLayer({id:"rockdev-geometry-boundary",source:"rockdev-geometry-draft",type:"line",filter:["==",["get","kind"],"boundary"],paint:{"line-color":"#d46b08","line-width":3}});
      instance.addLayer({id:"rockdev-geometry-points",source:"rockdev-geometry-draft",type:"circle",filter:["==",["geometry-type"],"Point"],paint:{
        "circle-radius":["case",["==",["get","kind"],"label"],8,["==",["get","selected"],true],7,4],
        "circle-color":["match",["get","kind"],"label","#722ed1","seed","#389e0d","#fa8c16"],"circle-stroke-color":"#fff","circle-stroke-width":2}});
      source=instance.getSource("rockdev-geometry-draft") as GeoJSONSource;
    }
    source?.setData(geometryDraftGeoJson(geometryDraft));
  },[geometryDraft,mapRevision]);

  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current)return;
    let source=instance.getSource('rockdev-approach-draft') as GeoJSONSource|undefined;
    if(!source&&approachDraft){
      instance.addSource('rockdev-approach-draft',{type:'geojson',data:approachDraft.data});
      instance.addLayer({id:'rockdev-approach-radius',type:'fill',source:'rockdev-approach-draft',filter:['==',['get','kind'],'radius'],paint:{'fill-color':'#37886c','fill-opacity':.16}});
      instance.addLayer({id:'rockdev-approach-sector',type:'line',source:'rockdev-approach-draft',filter:['==',['get','kind'],'sector'],paint:{'line-color':'#57725d','line-width':2,'line-dasharray':[3,2]}});
      instance.addLayer({id:'rockdev-approach-lines',type:'line',source:'rockdev-approach-draft',filter:['all',['in',['get','kind'],['literal',['section','anchors','candidate']]],['!=',['get','source'],'new']],paint:{
        'line-color':['coalesce',['get','color'],['match',['get','kind'],'candidate','#d18b28','anchors','#777777',['match',['get','mode'],'FOLLOW','#2879a2','#276c48']]],'line-width':['match',['get','kind'],'candidate',5,3]}});
      instance.addLayer({id:'rockdev-approach-new',type:'line',source:'rockdev-approach-draft',filter:['all',['in',['get','kind'],['literal',['section','anchors']]],['==',['get','source'],'new']],
        paint:{'line-color':['coalesce',['get','color'],'#d9822b'],'line-width':3.5,'line-dasharray':[2,1.5]}});
      source=instance.getSource('rockdev-approach-draft') as GeoJSONSource;
    }
    source?.setData(approachDraft?.data??{type:'FeatureCollection',features:[]});
    const handles:Marker[]=[];
    for(const vertex of approachDraft?.vertices??[]){
      const button=document.createElement('button');button.type='button';button.dataset.approachVertex='true';button.className='approach-map-vertex';
      button.title=vertex.label;button.setAttribute('aria-label',vertex.label);button.textContent=vertex.text??(vertex.drag?'•':'◉');
      if(vertex.text){button.classList.add('trail-map-point');button.classList.toggle('is-selected',!!vertex.selected);}
      const marker=new maplibregl.Marker({element:button,draggable:Boolean(vertex.drag)}).setLngLat(vertex.coordinate).addTo(instance);handles.push(marker);
      button.addEventListener('click',event=>{event.stopPropagation();if(vertex.drag)approachDraft?.onSelectVertex?.(vertex.drag.vertex);});
      const drag=vertex.drag;
      if(drag){marker.on('dragend',()=>{const p=marker.getLngLat();approachDrag.current?.(drag.section,drag.vertex,[p.lng,p.lat]);});
        button.addEventListener('keydown',event=>{if(!['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key))return;
          event.preventDefault();event.stopPropagation();const p=marker.getLngLat(),step=(event.shiftKey?10:1)/111320;
          approachDrag.current?.(drag.section,drag.vertex,[p.lng+(event.key==='ArrowRight'?step/Math.cos(p.lat*Math.PI/180):event.key==='ArrowLeft'?-step/Math.cos(p.lat*Math.PI/180):0),
            p.lat+(event.key==='ArrowUp'?step:event.key==='ArrowDown'?-step:0)]);});}
    }
    return()=>{for(const handle of handles)handle.remove();};
  },[approachDraft,mapRevision]);

  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current)return;
    let source=instance.getSource('rockdev-access-overlay') as GeoJSONSource|undefined;
    const data:GeoJSON.FeatureCollection={type:'FeatureCollection',features:(accessOverlay?.lines??[]).map(line=>({type:'Feature',
      id:line.lineId,properties:{lineId:line.lineId,preferred:line.preferred,label:[...new Set(line.choices.map(choice=>choice.name))].join(' / ')},geometry:{type:'LineString',coordinates:line.coordinates}}))};
    if(!source&&accessOverlay){instance.addSource('rockdev-access-overlay',{type:'geojson',data});
      instance.addLayer({id:'rockdev-access-path-casing',type:'line',source:'rockdev-access-overlay',paint:{'line-color':'#ffffff',
        'line-opacity':.86,'line-width':['case',['boolean',['get','preferred'],false],8,6]}});
      instance.addLayer({id:'rockdev-access-paths',type:'line',source:'rockdev-access-overlay',paint:{
        'line-color':['case',['boolean',['get','preferred'],false],'#f59e0b','#2f855a'],
        'line-width':['case',['boolean',['get','preferred'],false],5,3]}});
      instance.addLayer({id:'rockdev-access-path-labels',type:'symbol',source:'rockdev-access-overlay',layout:{
        'symbol-placement':'line-center','text-field':['get','label'],'text-size':13,'text-offset':[0,-1],
        // Labels collide normally: where several paths meet at a parking, overlapping names were drawn as an unreadable pile.
        'text-font':[MAP_FONT],'text-allow-overlap':false,'text-ignore-placement':false,'text-padding':4},paint:{
        'text-color':'#172b36','text-halo-color':'#ffffff','text-halo-width':2}});
      source=instance.getSource('rockdev-access-overlay') as GeoJSONSource;}
    source?.setData(data);
    const markers:Marker[]=[];
    for(const parking of accessOverlay?.parkings??[]){const button=document.createElement('button');button.type='button';button.className='approach-parking-marker';
      button.textContent='P';button.title=parking.name;button.setAttribute('aria-label',`Parking: ${parking.name}`);
      const label=document.createElement('span');label.className='approach-parking-label';label.textContent=parking.name;button.append(label);
      if(approachDraft)button.style.pointerEvents='none';else button.addEventListener('click',event=>{event.stopPropagation();
        if(mapHitsRef.current){hitDispatch.dispatch(instance,instance.project(parking.coordinate),()=>hitContext.current,collection=>{
          if(map.current===instance&&activeRef.current)mapHitsRef.current?.(collection);
        },[{
          key:'parking:'+parking.parkingId,kind:'PARKING',id:parking.parkingId,name:parking.name,objectType:'Parking',geometry:{type:'Point',coordinates:parking.coordinate},marker:true,
          activate:()=>accessOverlay?.onParking(parking.parkingId)}]);}
        else accessOverlay?.onParking(parking.parkingId);});
      markers.push(new maplibregl.Marker({element:button}).setLngLat(parking.coordinate).addTo(instance));}
    const click=(event:maplibregl.MapMouseEvent)=>{if(mapHitsRef.current||approachDraft||!accessOverlay)return;
      const feature=instance.queryRenderedFeatures(event.point,{layers:['rockdev-access-paths']})[0],line=accessOverlay.lines.find(value=>value.lineId===feature?.properties?.lineId);
      if(line){event.originalEvent.stopPropagation();accessOverlay.onPaths(line.choices);}};
    const enter=()=>{instance.getCanvas().style.cursor=approachDraft?'crosshair':'pointer';},leave=()=>{instance.getCanvas().style.cursor='';};
    const detachEvents=attachAccessOverlayEvents(instance,{click,enter,leave});
    return()=>{for(const marker of markers)marker.remove();detachEvents();};
  },[accessOverlay,approachDraft,mapRevision]);
  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current||!active)return;
    const id='rockdev-hit-highlight',data:GeoJSON.FeatureCollection={type:'FeatureCollection',features:highlightedHit?[{type:'Feature',geometry:highlightedHit.geometry,properties:{color:mapHitHighlightColor(highlightedHit,containerColors)}}]:[]};
    if(!instance.getSource(id)){instance.addSource(id,{type:'geojson',data});
      instance.addLayer({id:id+'-point',type:'circle',source:id,filter:['==',['geometry-type'],'Point'],paint:{'circle-radius':21,'circle-color':'#facc15','circle-opacity':.25,'circle-stroke-color':'#facc15','circle-stroke-width':3}});
      instance.addLayer({id:id+'-casing',type:'line',source:id,filter:['!=',['geometry-type'],'Point'],paint:{'line-color':CONTAINER_BOUNDARY_CASING,'line-width':7}});
      instance.addLayer({id:id+'-line',type:'line',source:id,filter:['!=',['geometry-type'],'Point'],paint:{'line-color':['get','color'],'line-width':5}});
    }else setMapSourceData(instance.getSource(id) as GeoJSONSource,data);
  },[highlightedHit,containerColors,mapRevision,active]);

  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current||!active||!accessOverlay||accessFitRevision<=0||lastAccessFit.current===accessFitRevision)return;
    const coordinates=[...accessOverlay.parkings.map(value=>value.coordinate),...accessOverlay.lines.flatMap(value=>value.coordinates)];
    if(selectedFootprint)coordinates.push(...selectedFootprint.footprint.coordinates.flat() as [number,number][]);if(!coordinates.length)return;
    const bounds=new maplibregl.LngLatBounds();for(const coordinate of coordinates)bounds.extend(coordinate);
    instance.fitBounds(bounds,{padding:{top:48,right:48,bottom:Math.max(48,mapBottomInset+24),left:48},maxZoom:18,duration:250});
    lastAccessFit.current=accessFitRevision;
  },[accessFitRevision,accessOverlay,mapRevision,mapBottomInset,selectedFootprint,active]);

  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current||!active||!geometryFrame||lastGeometryFrame.current===geometryFrame.key)return;
    if(!geometryFrame.coordinates.length)return;
    const bounds=new maplibregl.LngLatBounds();for(const coordinate of geometryFrame.coordinates)bounds.extend(coordinate);
    instance.fitBounds(bounds,{padding:40,maxZoom:18,duration:250});lastGeometryFrame.current=geometryFrame.key;
  },[geometryFrame,mapRevision,active]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current || !geologyArchiveRevision || mapCatalog?.schemaVersion !== 4) return;
    const geology = mapCatalog.sources.find((source) => source.kind === "GEOLOGY_RASTER_PMTILES");
    if (!geology || geology.kind !== "GEOLOGY_RASTER_PMTILES") return;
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
      hillshadeEnabled,
    );
    instance.setMaxPitch(terrainEnabled ? 55 : 0);
    if (!terrainEnabled && instance.getPitch() !== 0) instance.setPitch(0);
  }, [mapCatalog, mapRevision, terrainEnabled, hillshadeEnabled]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current || !active) return;
    instance.resize();
    if (!cameraRequest || handoffRevision.current === cameraRequest.revision) return;
    handoffRevision.current = cameraRequest.revision;
    if(!preserveCameraHandoffSelection(lastMapReveal.current,mapRevealRevision))lastMapReveal.current=mapRevealRevision;
    else {
      lastCenteredMapItemRef.current = selectedPlaceId;
      lastCenteredDetectorCandidateRef.current = selectedDetectorCandidateId;
      lastDiscoveryLocate.current = discoveryLocate?.revision;
      lastGeometryFrame.current = geometryFrame?.key;
      lastAccessFit.current = accessFitRevision;
      lastGroupExplore.current = candidateGroupExplore?.revision;
      lastNodeExplore.current = exploreNode?.revision;
      geographicCentered.current = geographicSelection
        ? `${geographicSelection.sourceSnapshotId}:${geographicSelection.featureId}:${geographicLocateRevision}` : undefined;
    }
    instance.stop();
    instance.jumpTo({ center: cameraRequest.center, zoom: cameraRequest.zoom, bearing: cameraRequest.bearing, pitch: 0 });
  }, [active, cameraRequest, mapRevision, mapRevealRevision]);

  const lastNavigationRoute=useRef<import('@stadiamaps/ferrostar').Route|undefined>(undefined);
  useEffect(()=>{const instance=map.current;if(!instance||!loaded.current||!locationSource||!active)return;
    return attachMapLibreLocation(instance,locationSource);
  },[mapRevision,locationSource,active]);
  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current||!navigation)return;
    applyNavigationMap(instance,navigation);
    if(navigation.phase==='PREVIEW'&&navigation.route&&lastNavigationRoute.current!==navigation.route){
      const bounds=navigation.route.bbox;instance.fitBounds([[bounds.sw.lng,bounds.sw.lat],[bounds.ne.lng,bounds.ne.lat]],{padding:70,maxZoom:17});
    }
    lastNavigationRoute.current=navigation.route;
    followNavigationMap(instance,navigation);
  },[navigation,mapRevision]);
  useEffect(()=>{const instance=map.current;if(!instance||!onNavigationPan)return;
    instance.on('dragstart',onNavigationPan);return()=>{instance.off('dragstart',onNavigationPan);};
  },[onNavigationPan,mapRevision]);

  useEffect(() => {
    const instance = map.current;
    if (instance && loaded.current) applyMapAnnotations(instance, mapCatalog,
      { namesEnabled, roadsEnabled, poisEnabled, poiCategories, buildingsEnabled });
    if(instance&&loaded.current)applyOutdoorMap(instance,mapCatalog,{namesEnabled,roadsEnabled,trailsEnabled,viaFerratasEnabled,poisEnabled,poiCategories,buildingsEnabled},
      outdoorSources(mapCatalog).some(source=>overlaySourceIds.includes(source.sourceId)),hillshadeEnabled);
    if(instance&&loaded.current&&mapCatalog)for(const source of mapCatalog.sources){
      if(source.kind!=='VECTOR_TRAILS_PMTILES'||source.role!=='TRAIL_OVERLAY')continue;
      const paths=['case',viaFerrataExpression(),viaFerratasEnabled,trailsEnabled];
      for(const suffix of ['casing','trails','labels']){
        const id=overlayLayerPrefix(source.sourceId)+suffix;
        if(instance.getLayer(id))instance.setFilter(id,outsideOutdoorFilter(mapCatalog,suffix==='labels'?['all',['has','name'],paths]:paths));
      }
    }
  }, [mapCatalog, mapRevision, namesEnabled, roadsEnabled, trailsEnabled, viaFerratasEnabled, poisEnabled, poiCategories, buildingsEnabled,overlaySourceIds,hillshadeEnabled]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current || !active) return;
    if (!geographicSelection) { geographicMarker.current?.remove(); geographicMarker.current = undefined; geographicCentered.current = undefined; return; }
    let marker = geographicMarker.current;
    if (!marker) {
      marker = new maplibregl.Marker({ color: "#315c85" }); geographicMarker.current = marker;
    }
    marker.setLngLat(geographicSelection.location.coordinates).addTo(instance);
    marker.getElement().setAttribute("aria-label", `Map place: ${geographicSelection.name}`);
    const key = `${geographicSelection.sourceSnapshotId}:${geographicSelection.featureId}:${geographicLocateRevision}`;
    if (geographicCentered.current === key) return;
    geographicCentered.current = key;
    if (geographicSelection.bounds) {
      const b = geographicSelection.bounds;
      instance.fitBounds([[b.west, b.south], [b.east, b.north]], { padding: 60, maxZoom: 17, duration: 500 });
    } else instance.easeTo({ center: geographicSelection.location.coordinates, zoom: Math.max(instance.getZoom(), 15), duration: 500 });
  }, [geographicSelection, geographicLocateRevision, mapRevision, active]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current || !active || !discoveryLocate || lastDiscoveryLocate.current === discoveryLocate.revision) return;
    lastDiscoveryLocate.current = discoveryLocate.revision;
    instance.easeTo({ center: discoveryLocate.coordinate, zoom: Math.max(instance.getZoom(), 17), duration: 500 });
  }, [discoveryLocate?.coordinate[0], discoveryLocate?.coordinate[1], discoveryLocate?.revision, mapRevision, active]);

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
    if (terrainTool !== "PROFILE") profileStart.current = undefined;
    const source = map.current?.getSource("rockdev-profile") as GeoJSONSource | undefined;
    if (terrainTool === "NONE") source?.setData(emptyProfile());
  }, [terrainTool]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current) return;
    const source = instance.getSource("rockdev-places") as GeoJSONSource | undefined;
    if(!active)return;
    setMapSourceData(source,mapPointsGeoJson(
      hierarchyPlaces,
      selectedPlaceId,
      instance.getZoom(),
      selectedNodeKey,
      {west:instance.getBounds().getWest(),south:instance.getBounds().getSouth(),
        east:instance.getBounds().getEast(),north:instance.getBounds().getNorth()},
      selectedNodePlaceIds,
      hierarchyExpansion,
    ));
  }, [hierarchyPlaces, hierarchyExpansion, mapRevision, selectedPlaceId, active,selectedNodeKey,selectedNodePlaceIds]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current) return;
    const source = instance.getSource("rockdev-selected-footprint") as GeoJSONSource | undefined;
    setMapSourceData(source,containerFootprintGeoJson(containerFootprints??(selectedFootprint?[{place:selectedFootprint,active:true,interactive:false}]:[]),containerColors));
  },[containerFootprints,selectedFootprint,containerColors,footprintFocusRevision,mapRevision,active]);

  useEffect(()=>{
    if(!active||!map.current||!candidateGroupExplore||lastGroupExplore.current===candidateGroupExplore.revision)return;
    lastGroupExplore.current=candidateGroupExplore.revision;
    map.current.easeTo({center:candidateGroupExplore.coordinate,zoom:candidateGroupExplore.zoom});
  },[candidateGroupExplore?.revision,active,mapRevision]);

  useEffect(()=>{
    const instance=map.current,node=exploreNode?.node;
    if(!active||!instance||!node||node.nextExpansionZoom===null||lastNodeExplore.current===exploreNode?.revision)return;
    lastNodeExplore.current=exploreNode?.revision;
    const [[west,south],[east,north]]=node.bounds;
    const mobile=window.matchMedia(COMPACT_WORKSPACE_QUERY).matches;
    if(west===east&&south===north){
      const canvas=instance.getCanvas();
      const offset: [number,number]=mobile?[0,-Math.min(Math.max(mapBottomInset/2,48),canvas.clientHeight*.3)]:
        [-Math.min(200,canvas.clientWidth*.2),0];
      instance.easeTo({center:node.point,zoom:exploreNode?.fitBounds?exploreNode.maximumZoom??node.nextExpansionZoom:Math.max(instance.getZoom(),node.nextExpansionZoom),offset,duration:350});
      return;
    }
    const padding=mobile?{left:24,right:24,top:40,bottom:Math.min(mapBottomInset+24,instance.getCanvas().clientHeight*.45)}:
      {left:48,right:Math.min(440,instance.getCanvas().clientWidth*.4),top:56,bottom:56};
    const camera=instance.cameraForBounds([[west,south],[east,north]],{padding,maxZoom:exploreNode?.maximumZoom??node.nextExpansionZoom});
    if(!camera)return;
    if(exploreNode?.fitBounds){
      // A container that is already fully visible in the padded view stays where it is: selecting a sibling
      // never zooms the map out just because the fit has a maximum zoom.
      const canvas=instance.getCanvas(),corners=[[west,south],[east,north],[west,north],[east,south]].map(c=>instance.project(c as [number,number]));
      const visible=corners.every(p=>p.x>=padding.left&&p.x<=canvas.clientWidth-padding.right&&p.y>=padding.top&&p.y<=canvas.clientHeight-padding.bottom);
      if(visible&&instance.getZoom()>=(camera.zoom??0))return;
      instance.easeTo({...camera,duration:350});return;
    }
    instance.easeTo({...camera,zoom:Math.max(camera.zoom??instance.getZoom(),node.nextExpansionZoom),duration:350});
  },[exploreNode?.revision,active,mapRevision,mapBottomInset]);

  useEffect(()=>{
    const instance=map.current;if(!instance||!loaded.current)return;
    setMapSourceData(instance.getSource('rockdev-overlap-fan') as GeoJSONSource|undefined,fannedNodeGeoJson(instance,fanNode));
  },[fanNode,mapRevision]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded.current) return;
    const source = instance.getSource("rockdev-detector-candidates") as GeoJSONSource | undefined;
    if(!active)return;
    setMapSourceData(source,opportunityGeoJson(hierarchyPlaces,detectorCandidates,selectedPlaceId,selectedDetectorCandidateId,showDetectorCandidates));
    setMapSourceData(instance.getSource("rockdev-detector-areas") as GeoJSONSource | undefined,
      detectorAreaFootprintsGeoJson(detectorCandidates, selectedDetectorCandidateId, showDetectorCandidates));
  }, [hierarchyPlaces,selectedPlaceId,detectorCandidates, mapRevision, selectedDetectorCandidateId, showDetectorCandidates, active]);

  useEffect(() => {
    if (!selectedDetectorCandidateId) {
      lastCenteredDetectorCandidateRef.current = undefined;
      return;
    }
    const instance = map.current;
    const selected = detectorCandidates.find((candidate) =>
      candidate.candidateId === selectedDetectorCandidateId);
    const frameKey = detectorSelectionFrameKey(selectedDetectorCandidateId, Boolean(selected?.footprint));
    if (!instance || !loaded.current || !active || !mapSelectionNeedsCenter(
      lastCenteredDetectorCandidateRef.current,
      frameKey,
    )) return;
    if (!selected) return;
    lastCenteredDetectorCandidateRef.current = frameKey;
    const bounds = selected.footprint ? polygonBounds(selected.footprint) : undefined;
    if (bounds) {
      const [[west, south], [east, north]] = bounds;
      const mobile = window.matchMedia(COMPACT_WORKSPACE_QUERY).matches;
      const padding = mobile
        ? { left: 24, right: 24, top: 40, bottom: Math.min(mapBottomInset + 24, instance.getCanvas().clientHeight * .45) }
        : { left: 48, right: Math.min(440, instance.getCanvas().clientWidth * .4), top: 56, bottom: 56 };
      const camera = instance.cameraForBounds([[west, south], [east, north]], { padding, maxZoom: AREA_SELECTION_MAX_ZOOM });
      if (camera) { instance.easeTo({ ...camera, duration: 300 }); return; }
    }
    instance.easeTo({ center: selected.location.coordinates, zoom: Math.max(instance.getZoom(), 16),
      offset:[0,-mapBottomInset/2], duration: 300 });
  }, [detectorCandidates, mapRevision, selectedDetectorCandidateId, active,mapBottomInset]);

  return (
    <div className="site-map-surface"><div ref={container}
      onPointerDown={touchContext.onPointerDown} onPointerMove={touchContext.onPointerMove}
      onPointerUp={touchContext.onPointerUp} onPointerCancel={touchContext.onPointerCancel}
      className={siteMapContainerClassName(
        coordinatePicking || markerPlacementEnabled || terrainTool !== "NONE",
      )}
      role="region"
      aria-label={markerPlacementEnabled ? t("Place a draft marker on the map") : coordinatePicking ? t("Choose coordinates for the new location") : terrainTool === "PROFILE" ? t("Choose two points for a LiDAR elevation profile") : terrainTool === "ELEVATION" ? t("Choose a point to sample LiDAR elevation") : t("RockDev locations map")}
    />
    </div>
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

function localizeMapControls(root:HTMLElement,t:(key:string)=>string){
  for(const [selector,key] of [
    ['.maplibregl-ctrl-zoom-in','Zoom in'],['.maplibregl-ctrl-zoom-out','Zoom out'],
    ['.maplibregl-ctrl-compass','Reset bearing to north'],['.maplibregl-canvas','Map']]){
    for(const element of root.querySelectorAll<HTMLElement>(selector!)){
      const label=t(key!);element.setAttribute('aria-label',label);element.setAttribute('title',label);
    }
  }
}
