import type {ExpressionSpecification,Map as MapLibreMap} from 'maplibre-gl';
import {MARKER_IMAGE_CSS_PIXELS,MARKER_SIZE} from '@topomare/rockexplorer/map/place-artwork';
import {discoveryGroupImage,discoveryGroupImagePrefix,parseDiscoveryGroupImageId} from '@topomare/rockexplorer/map/group-artwork';
import type {DiscoveryFamily} from './map-opportunities.js';

/** The clustered source of each discovery family (user, 2026-11-13): search areas and opportunities never share a cluster. */
export const DISCOVERY_CLUSTER_SOURCES={SEARCH_AREA:'rockdev-search-areas',OPPORTUNITY:'rockdev-detector-candidates'} as const satisfies Record<DiscoveryFamily,string>;
export const DISCOVERY_CLUSTER_LAYERS={SEARCH_AREA:'rockdev-search-area-clusters',OPPORTUNITY:'rockdev-detector-clusters'} as const satisfies Record<DiscoveryFamily,string>;
export const discoveryClusterFamily=(source:string|undefined):DiscoveryFamily|undefined=>
  source===DISCOVERY_CLUSTER_SOURCES.SEARCH_AREA?'SEARCH_AREA':source===DISCOVERY_CLUSTER_SOURCES.OPPORTUNITY?'OPPORTUNITY':undefined;
/** Clusters share the place markers' clustering radius and final expansion level in every renderer. */
export const DISCOVERY_CLUSTER_RADIUS=30,DISCOVERY_CLUSTER_MAX_ZOOM=20;
/** One sprite per family, abbreviated count and selection: the core's discovery group marker. */
export const discoveryClusterImageExpression=(family:DiscoveryFamily):ExpressionSpecification=>['concat',discoveryGroupImagePrefix(family),
  ['to-string',['get','point_count_abbreviated']],':',['case',['>',['coalesce',['get','selectedCount'],0],0],'1','0']];
/** Clusters are drawn at the place markers' size. Their features carry selectedCount, not `selected`, so the marker
 * size expression (which reads `selected`) does not apply. */
export const discoveryClusterIconSize:ExpressionSpecification=['interpolate',['linear'],['zoom'],
  MARKER_SIZE.regionZoom,MARKER_SIZE.region/MARKER_IMAGE_CSS_PIXELS,MARKER_SIZE.detailZoom,MARKER_SIZE.detail/MARKER_IMAGE_CSS_PIXELS];
/** Discovery group bitmaps: the 40-unit marker at 120 px and pixel ratio 1, so the place markers' icon size draws
 * them at the same 44 px while thousands of distinct counts stay cheap (willReadFrequently: no GPU read-back). */
const DISCOVERY_GROUP_PIXELS=MARKER_IMAGE_CSS_PIXELS;
/** Draw a cluster sprite the first time a tile asks for it, and drop unused ones once there are many. */
export function installDiscoveryGroupImages(map:MapLibreMap){
  const owned=new Set<string>();
  const missing=({id}:{id:string})=>{
    const group=parseDiscoveryGroupImageId(id);if(!group||map.hasImage(id))return;
    map.addImage(id,discoveryGroupImage(group.family,group.label,group.selected,DISCOVERY_GROUP_PIXELS),{pixelRatio:1});owned.add(id);
  };
  const prune=()=>{
    if(owned.size<=512)return;
    const used=new Set<string>();
    for(const [family,source] of Object.entries(DISCOVERY_CLUSTER_SOURCES) as [DiscoveryFamily,string][]){
      if(!map.getSource(source))continue;
      for(const feature of map.querySourceFeatures(source))if(feature.properties.point_count)
        used.add(discoveryGroupImagePrefix(family)+feature.properties.point_count_abbreviated+':'+(Number(feature.properties.selectedCount)>0?'1':'0'));
    }
    for(const id of owned){if(owned.size<=256)break;if(!used.has(id)){if(map.hasImage(id))map.removeImage(id);owned.delete(id);}}
  };
  map.on('styleimagemissing',missing);map.on('idle',prune);
  return()=>{map.off('styleimagemissing',missing);map.off('idle',prune);};
}
