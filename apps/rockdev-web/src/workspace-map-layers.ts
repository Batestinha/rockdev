import type {MapLayerDescriptor, RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {mapLibreRasterSource} from './map-catalog-api.js';

// These are the display layers. Analysis products remain available to the
// detector and evidence inspection, but are not map overlays.
export const WORKSPACE_RASTER_IDS = new Set(['discovery-imagery', 'lneg-geological-sheets', 'openstreetmap', 'ortofotos']);
export const openStreetMapLayer: MapLayerDescriptor = {
  id:'openstreetmap', title:'OpenStreetMap', kind:'IMAGERY', modality:null, revision:'1',
  availability:'READY', minimumZoom:0, maximumZoom:19,
  tiles:'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  legend:[], sources:[], sourcesTruncated:false, cells:[], footprint:null, offlineAllowed:false, delivery:'LIVE',
  provider:{title:'OpenStreetMap', attribution:'© OpenStreetMap contributors', url:'https://www.openstreetmap.org/copyright',
    note:'Streets, paths, place names and points of interest. Online only; excluded from offline downloads.'},
};
export function workspaceRasterLayers(published:readonly MapLayerDescriptor[],catalog?:RockdevMapCatalog):MapLayerDescriptor[] {
  const source=catalog?.sources.find(s=>s.sourceId==='ortofotos');
  const layers=[...published.filter(l=>WORKSPACE_RASTER_IDS.has(l.id)),openStreetMapLayer];
  if(source&&(source.kind==='XYZ_RASTER'||source.kind==='WMS_RASTER'||source.kind==='RASTER_PMTILES'||source.kind==='COMPOSITE_IMAGERY')) {
    const raster=mapLibreRasterSource(source),tiles=String(raster.url??(raster.tiles as string[])[0]);
    const saved=tiles.startsWith('pmtiles://');
    layers.push({id:'ortofotos',title:'DGT orthophotos',kind:'IMAGERY',modality:null,revision:'1',availability:'READY',
      minimumZoom:Number(raster.minzoom),maximumZoom:Math.min(19,Number(raster.maxzoom)),tiles,
      legend:[],sources:[],sourcesTruncated:false,cells:[],footprint:null,offlineAllowed:saved,delivery:saved?'IMMUTABLE':'LIVE',
      provider:{title:source.title,attribution:source.attribution.text,url:source.attribution.url,
        note:saved?'Saved orthophotos for this offline area.':'National orthophotos. Online service; use Offline & Sync to save an area.'}});
  }
  return layers;
}
export const defaultRasterState=(layer:MapLayerDescriptor)=>({id:layer.id,
  visible:layer.id==='ortofotos'||layer.id==='discovery-imagery',opacity:layer.id==='lneg-geological-sheets'?0.65:1});
