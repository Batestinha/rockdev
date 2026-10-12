import type {Map as MapLibreMap,RasterTileSource} from 'maplibre-gl';
import type {MapLayerDescriptor,MapLayerState} from '@topomare/rockdev-contracts';

/** Raster order is independent of operational vectors, which always stay above it. */
export function updateRasterLayers(map:MapLibreMap,layers:readonly MapLayerDescriptor[],states:readonly MapLayerState[],online:boolean) {
  const desired=new Set(layers.map(l=>'rockdev-raster-'+l.id));
  for(const layer of map.getStyle().layers.filter(l=>l.id.startsWith('rockdev-raster-')))
    if(!desired.has(layer.id)){map.removeLayer(layer.id);map.removeSource(layer.id);}
  const before=map.getStyle().layers.find(l=>!l.id.startsWith('rockdev-raster-')&&
    (l.id.startsWith('rockdev-thematic')||l.id.startsWith('rockdev-overlay:')||l.id.startsWith('rockdev-place')||l.id.startsWith('rockdev-detector')||
      l.id.startsWith('rockdev-scan')||l.id.startsWith('rockdev-geometry')||l.id.includes('annotation')||l.type==='symbol'))?.id;
  for(const state of [...states].reverse()) {
    const layer=layers.find(l=>l.id===state.id);if(!layer)continue;
    // URL normalizes braces in paths; restore only MapLibre's tile placeholders.
    const id='rockdev-raster-'+layer.id,url=layer.tiles.startsWith('pmtiles://')?layer.tiles:
      new URL(layer.tiles,window.location.origin).href.replace(/%7B(z|x|y|bbox-epsg-3857)%7D/gi,'{$1}');
    const source=map.getSource(id) as RasterTileSource|undefined;
    if(source&&((source.url??source.tiles?.[0])!==url)){map.removeLayer(id);map.removeSource(id);}
    if(!map.getSource(id))map.addSource(id,{type:'raster',...(url.startsWith('pmtiles://')?{url}:{tiles:[url]}),tileSize:256,minzoom:layer.minimumZoom,maxzoom:layer.maximumZoom,
      attribution:layer.provider?.attribution??[...new Set(layer.sources.map(s=>s.attribution))].join(' · ')});
    const visible=state.visible&&layer.availability==='READY'&&(online||layer.delivery==='IMMUTABLE');
    if(!map.getLayer(id))map.addLayer({id,type:'raster',source:id,layout:{visibility:visible?'visible':'none'},
      paint:{'raster-opacity':state.opacity,'raster-fade-duration':0,...(layer.id==='lneg-rock-types'?{'raster-resampling':'nearest' as const}:{})}},before);
    else {map.setLayoutProperty(id,'visibility',visible?'visible':'none');map.setPaintProperty(id,'raster-opacity',state.opacity);map.moveLayer(id,before);}
  }
}
