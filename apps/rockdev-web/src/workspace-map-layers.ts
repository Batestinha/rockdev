import type {MapLayerDescriptor, MapLayerState, RockdevCurrentMapCatalog, RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {mapLibreRasterSource} from './map-catalog-api.js';

// These are the display layers. Analysis products remain available to the
// detector and evidence inspection, but are not map overlays.
export const WORKSPACE_RASTER_IDS = new Set([
  'discovery-imagery', 'discovery-elevation', 'discovery-slope', 'discovery-hillshade',
  'lidar-source-coverage', 'lneg-geological-sheets', 'lneg-rock-types', 'ortofotos',
]);
export function workspaceDisplayCatalog<T extends RockdevCurrentMapCatalog>(catalog:T):T {
  const roles=new Set(['IMAGERY_BASEMAP','TRAIL_OVERLAY','VECTOR_BASEMAP','LIDAR_DEM','LIDAR_SLOPE','LIDAR_CONTOURS']);
  return {...catalog,sources:catalog.sources.filter(source=>roles.has(source.role))} as T;
}
export function workspaceOfflineSourceIds(catalog:RockdevMapCatalog,visibleLayers:readonly MapLayerDescriptor[],trails:boolean):string[] {
  const imageryVisible=visibleLayers.some(layer=>layer.id==='ortofotos');
  return catalog.sources.filter(source=>source.role==='VECTOR_BASEMAP'||
    trails&&source.role==='TRAIL_OVERLAY'||imageryVisible&&source.sourceId==='ortofotos').map(source=>source.sourceId);
}
export function workspaceRasterLayers(published:readonly MapLayerDescriptor[],catalog?:RockdevMapCatalog,evidenceSource?:string):MapLayerDescriptor[] {
  const source=catalog?.sources.find(s=>s.sourceId==='ortofotos');
  const layers=[...published.filter(l=>WORKSPACE_RASTER_IDS.has(l.id)).map(l=>l.id==='discovery-imagery'?{
    ...l,title:evidenceSource?'Candidate source image':'Downloaded imagery',
    ...(!evidenceSource&&l.provider?{provider:{...l.provider,
      note:'Downloaded source imagery within the covered areas. Available independently of the national imagery service; transparent pixels are outside downloaded coverage.'}}:{}),
  }:l)];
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
  visible:layer.id==='ortofotos',opacity:layer.kind==='GEOLOGY'?0.65:1});

/** Keep the two geology choices together when importing the previous UI order. */
export function adjacentGeologyStates(states:readonly MapLayerState[]):MapLayerState[] {
  const rock=states.find(state=>state.id==='lneg-rock-types');
  if(!rock||!states.some(state=>state.id==='lneg-geological-sheets'))return [...states];
  const next=states.filter(state=>state.id!==rock.id);
  next.splice(next.findIndex(state=>state.id==='lneg-geological-sheets')+1,0,rock);
  return next;
}
