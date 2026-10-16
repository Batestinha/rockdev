import {OSM_AMENITY_SYMBOLS,osmGeographicMaximumZoomExpression} from '@topomare/rockdev-contracts';
import {hasOsmLabels,hasCanonicalGeographicLabels} from './osm-label-capability.js';
import {outsideOutdoorFilter} from './outdoor-sources.js';
import {OUTDOOR_POI_GROUPS,outdoorPoiCategory,outdoorPoiCategoryExpression} from '@topomare/rockdev-contracts';
import type { ExpressionSpecification, LayerSpecification, Map as MapLibreMap } from "maplibre-gl";
import type { RockdevMapCatalog } from "@topomare/rockdev-contracts";
import {OSM_ROAD_KINDS,OSM_ROAD_MIN_ZOOM} from './osm-roads.js';
import {mapRoadColor,mapWayWidth} from './map-way-paint.js';
import {OUTDOOR_WAY_COLORS} from '@topomare/rockdev-contracts';

export const MAP_FONT = "Noto Sans Regular";
export const MAP_GLYPH_URL = "/map-assets/fonts/{fontstack}/{range}.pbf";
export const POI_CATEGORIES = ([
  { value: "OUTDOORS", label: "Nature" },
  { value: "TRANSPORT", label: "Transport" },
  { value: "FACILITIES", label: "Facilities" },
  { value: "FOOD", label: "Food & shops" },
  { value: "STAY", label: "Accommodation" },
  { value: "OTHER", label: "Other landmarks" },
] as const).map(category=>({...category,kinds:OUTDOOR_POI_GROUPS[category.value]}));
export const DEFAULT_POI_CATEGORIES:readonly string[] = ['OUTDOORS'];
export function poiCategory(kind:string){
  return outdoorPoiCategory(kind);
}
export function poiCategoryVisible(kind:string,categories:readonly string[],properties:Record<string,unknown>={}){return categories.includes(outdoorPoiCategory(kind,properties));}
export interface MapAnnotationPreferences {
  roadsEnabled?: boolean;
  trailsEnabled?: boolean;
  viaFerratasEnabled?: boolean;
  namesEnabled: boolean; poisEnabled: boolean; poiCategories: readonly string[]; buildingsEnabled: boolean;
}
export const DEFAULT_MAP_ANNOTATIONS: MapAnnotationPreferences = {
  roadsEnabled: true,
  namesEnabled: true, poisEnabled: true, poiCategories: DEFAULT_POI_CATEGORIES, buildingsEnabled: false,
};
const visibility = (enabled: boolean) => ({ visibility: enabled ? "visible" as const : "none" as const });
const labelPaint = { "text-color": "#172b36", "text-halo-color": "rgba(255,255,255,0.96)", "text-halo-width": 1.4, "text-halo-blur": 0.3 };
const labelLayout = {
  "text-field": ["case",["!=",["coalesce",["get","name"],""],""],["get","name"],["coalesce",["get","name:pt"],""]] as ExpressionSpecification,
  "text-font": [MAP_FONT], "text-pitch-alignment": "viewport" as const,
  "text-rotation-alignment": "viewport" as const, "text-allow-overlap": false,
  "symbol-sort-key": ["coalesce", ["get", "sort_rank"], ["get", "min_zoom"], 99] as ExpressionSpecification,
};

export function poiCategoryFilter(categories: readonly string[]): ExpressionSpecification {
  return ['in',outdoorPoiCategoryExpression(),['literal',categories]] as unknown as ExpressionSpecification;
}

export function annotationLayerPrefix(sourceId: string): string { return `rockdev-annotations:${sourceId}:`; }
export function mapAnnotationLayers(catalog: RockdevMapCatalog, preferences: MapAnnotationPreferences): LayerSpecification[] {
  const layers: LayerSpecification[] = [];
  for (const source of catalog.sources) {
    if (source.kind !== "VECTOR_PMTILES" || source.role !== "VECTOR_BASEMAP" || source.vectorSchema !== "PROTOMAPS") continue;
    const name = `rockdev-map-${source.sourceId}`, prefix = annotationLayerPrefix(source.sourceId);
    const roadFilter:ExpressionSpecification=['all',['==',['geometry-type'],'LineString'],['in',['get','kind'],['literal',[...OSM_ROAD_KINDS]]],
      ['<=',['coalesce',['get','min_zoom'],0],['zoom']]];
    const highway:ExpressionSpecification=['coalesce',['get','kind_detail'],['match',['get','kind'],'highway','motorway','major_road','primary','residential']];
    layers.push({id:`${prefix}roads-casing`,type:'line',source:name,'source-layer':'roads',minzoom:OSM_ROAD_MIN_ZOOM,
      filter:roadFilter,layout:{...visibility(!!preferences.roadsEnabled),'line-cap':'round','line-join':'round'},
      paint:{'line-color':OUTDOOR_WAY_COLORS.unknown,'line-width':mapWayWidth(highway,true)}},
      {id:`${prefix}roads-fill`,type:'line',source:name,'source-layer':'roads',minzoom:OSM_ROAD_MIN_ZOOM,
        filter:roadFilter,layout:{...visibility(!!preferences.roadsEnabled),'line-cap':'round','line-join':'round'},
        paint:{'line-color':mapRoadColor(highway),'line-width':mapWayWidth(highway)}});
    layers.push({ id: `${prefix}buildings-3d`, type: "fill-extrusion", source: name, "source-layer": "buildings", minzoom: 15,
      filter: ["==", ["geometry-type"], "Polygon"], layout: visibility(preferences.buildingsEnabled),
      paint: { "fill-extrusion-color": "#c9c6be", "fill-extrusion-opacity": 1, "fill-extrusion-vertical-gradient": false,
        "fill-extrusion-height": ["let", "base", ["max", 0, ["to-number", ["get", "min_height"], 0]],
          "height", ["to-number", ["get", "height"], 0],
          ["case", [">", ["var", "height"], ["var", "base"]], ["var", "height"], ["+", ["var", "base"], 6]]],
        "fill-extrusion-base": ["max", 0, ["to-number", ["get", "min_height"], 0]] } });
    layers.push({ id: `${prefix}street-names`, type: "symbol", source: name, "source-layer": "roads", minzoom: 13,
      filter: ["all",["any",["!=",["coalesce",["get","name"],""],""],["!=",["coalesce",["get","name:pt"],""],""]],roadFilter], layout: { ...labelLayout, ...visibility(preferences.namesEnabled&&!!preferences.roadsEnabled), "symbol-placement": "line",
        "text-rotation-alignment": "map", "text-size": 11, "text-max-angle": 35, "symbol-spacing": 300 }, paint: labelPaint });
    layers.push({ id: `${prefix}place-names`, type: "symbol", source: name, "source-layer": "places",
      filter: ["all",["<",["zoom"],osmGeographicMaximumZoomExpression() as ExpressionSpecification], ["any",["!=",["coalesce",["get","name"],""],""],["!=",["coalesce",["get","name:pt"],""],""]], ["<=", ["coalesce", ["get", "min_zoom"], 0], ["zoom"]]],
      layout: { ...labelLayout, ...visibility(preferences.namesEnabled),
        "text-size": ["interpolate", ["linear"], ["zoom"], 4, 11, 10, 14, 16, 16], "text-max-width": 12,
        "text-padding": 4 }, paint: labelPaint });
    layers.push({ id: `${prefix}poi-labels`, type: "symbol", source: name, "source-layer": "pois", minzoom: 10,
      filter: ["all", ["any",["!=",["coalesce",["get","name"],""],""],["!=",["coalesce",["get","name:pt"],""],""]], ["<=", ["coalesce", ["get", "min_zoom"], 15], ["zoom"]], poiCategoryFilter(preferences.poiCategories)],
      layout: { ...labelLayout, ...visibility(preferences.poisEnabled&&preferences.namesEnabled), "text-size": 11, "text-max-width": 13,
        "text-variable-anchor": ["top", "bottom", "left", "right"], "text-radial-offset": 0.75, "text-padding": 3,
        "text-anchor":"center" }, paint: labelPaint });
    // Useful unnamed facilities still have a discoverable icon at close zoom.
    layers.push({ id: `${prefix}poi-icons`, type: "symbol", source: name, "source-layer": "pois", minzoom: 16,
      filter: ["all", ["all",["==",["coalesce",["get","name"],""],""],["==",["coalesce",["get","name:pt"],""],""]], ["in",["coalesce",["get","kind_detail"],["get","kind"],""],["literal",Object.keys(OSM_AMENITY_SYMBOLS)]], poiCategoryFilter(preferences.poiCategories)],
      layout: { ...visibility(preferences.poisEnabled), "symbol-sort-key": ["coalesce", ["get", "min_zoom"], 99],
        "icon-image": ["concat","rockdev-maki-",["match",["coalesce",["get","kind_detail"],["get","kind"],""],...Object.entries(OSM_AMENITY_SYMBOLS).flat(),""]] as unknown as ExpressionSpecification,
        "icon-size": 0.6, "icon-padding": 4, "icon-pitch-alignment": "viewport", "icon-rotation-alignment": "viewport" } });
  }
  return layers.map(layer=>{
    const filter='filter' in layer?layer.filter:undefined;
    if(!layer.id.endsWith(':place-names'))return {...layer,filter:outsideOutdoorFilter(catalog,filter)!};
    const covered={...catalog,sources:catalog.sources.filter(s=>!('outdoorContract' in s)||hasOsmLabels(s))} as RockdevMapCatalog;
    const canonical={...catalog,sources:catalog.sources.filter(s=>!('outdoorContract' in s)||hasCanonicalGeographicLabels(s))} as RockdevMapCatalog;
    // Older archives only have fragment anchors. Retain the basemap's stable
    // geographic points until their replacement archive declares policy v2.
    const broad=['all',filter!,['<',osmGeographicMaximumZoomExpression(),24]];
    return {...layer,filter:['any',outsideOutdoorFilter(covered,filter)!,outsideOutdoorFilter(canonical,broad)!] as ExpressionSpecification};
  });
}

export function applyMapAnnotations(map: MapLibreMap, catalog: RockdevMapCatalog | undefined, preferences: MapAnnotationPreferences): void {
  if (!catalog) return;
  // An old offline pack can have the current catalog but only legacy bytes.
  // Toggling controls must not suppress its roads against an absent source.
  const resident={...catalog,sources:catalog.sources.filter(source=>map.getSource(`rockdev-map-${source.sourceId}`))} as RockdevMapCatalog;
  for (const layer of mapAnnotationLayers(resident, preferences)) {
    if (!map.getLayer(layer.id)) continue;
    map.setLayoutProperty(layer.id, "visibility", layer.layout?.visibility ?? "visible");
    if ("filter" in layer && layer.filter) map.setFilter(layer.id, layer.filter);
  }
}

/** Small canvas glyphs follow the existing marker renderer and need no network sprite request. */
export function installPoiIcons(map: Pick<MapLibreMap, "hasImage" | "addImage">): void {
  const glyphs: Record<string, string> = { OUTDOORS: "◇", TRANSPORT: "↔", FACILITIES: "i", FOOD: "☕", STAY: "⌂", OTHER: "·" };
  for (const category of POI_CATEGORIES) {
    const id = `rockdev-poi-${category.value}`;
    if (map.hasImage(id)) continue;
    const canvas = document.createElement("canvas"); canvas.width = 36; canvas.height = 36;
    const context = canvas.getContext("2d"); if (!context) continue;
    context.beginPath(); context.arc(18, 18, 15, 0, Math.PI * 2);
    context.fillStyle = "#fffdf7"; context.fill(); context.lineWidth = 2; context.strokeStyle = "#4a6674"; context.stroke();
    context.fillStyle = "#27434d"; context.font = "bold 20px sans-serif"; context.textAlign = "center"; context.textBaseline = "middle";
    context.fillText(glyphs[category.value]!, 18, 18);
    map.addImage(id, context.getImageData(0, 0, 36, 36), { pixelRatio: 1 });
  }
}

export interface BuildingMapFacts { heightMetres: number; estimatedHeight: boolean; baseHeightMetres: number }
export function buildingMapFacts(properties: Record<string, unknown>): BuildingMapFacts {
  const height = Number(properties.height), base = Number(properties.min_height);
  const baseHeightMetres = Number.isFinite(base) && base > 0 ? base : 0;
  const estimatedHeight = !Number.isFinite(height) || height <= baseHeightMetres;
  return { heightMetres: estimatedHeight ? baseHeightMetres + 6 : height, estimatedHeight, baseHeightMetres };
}
