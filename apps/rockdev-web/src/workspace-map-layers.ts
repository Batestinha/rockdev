import type {MapLayerDescriptor, MapLayerState, RockdevCurrentMapCatalog, RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {mapLibreRasterSource} from './map-catalog-api.js';
import {type MapBasemap} from './map-presentation.js';

// These are the display layers. Analysis products remain available to the
// detector and evidence inspection, but are not map overlays.
export const WORKSPACE_RASTER_IDS = new Set([
  'discovery-imagery', 'lneg-geological-sheets', 'lneg-rock-types', 'ortofotos',
]);
export function workspaceDisplayCatalog<T extends RockdevCurrentMapCatalog>(catalog:T):T {
  const roles=new Set(['IMAGERY_BASEMAP','TRAIL_OVERLAY','VECTOR_BASEMAP']);
  return {...catalog,sources:catalog.sources.filter(source=>roles.has(source.role)||source.role==='LIDAR_CONTOURS'||
    source.role==='LIDAR_DEM'&&source.kind==='RASTER_DEM_PMTILES'&&'terrainPurpose' in source&&source.terrainPurpose==='VISUALIZATION')} as T;
}
/** Credit only the active presentation, independently of imagery visibility.
 * A paid renderer does not display the local vector/terrain basemap. */
export function workspaceMapAttributions(catalog:RockdevCurrentMapCatalog|undefined,basemap:MapBasemap,
  localBasemap:boolean,osmOverlays:boolean,visibleLayers:readonly MapLayerDescriptor[]):{text:string;url:string}[] {
  const sources=localBasemap?catalog?.sources.filter(source=>source.role==='VECTOR_BASEMAP'||
    basemap==='TOPOGRAPHIC'&&(source.role==='LIDAR_DEM'||source.role==='LIDAR_CONTOURS'))??[]:[];
  const credits=[...sources.map(source=>source.attribution),
    ...(osmOverlays?[{text:'© OpenStreetMap contributors',url:'https://www.openstreetmap.org/copyright'}]:[]),
    ...visibleLayers.flatMap(layer=>layer.provider?[{text:layer.provider.attribution,url:layer.provider.url}]:
      layer.sources.map(source=>({text:source.attribution,url:'https://www.dgterritorio.gov.pt/'})))];
  return Array.from(new Map(credits.map(credit=>[`${credit.text}\0${credit.url}`,{text:credit.text,url:credit.url}])).values());
}
export function workspaceOfflineSourceIds(catalog:RockdevMapCatalog,visibleLayers:readonly MapLayerDescriptor[],trails:boolean,basemap:MapBasemap='TOPOGRAPHIC'):string[] {
  const imageryVisible=visibleLayers.some(layer=>layer.id==='ortofotos');
  return catalog.sources.filter(source=>source.role==='VECTOR_BASEMAP'||
    trails&&source.role==='TRAIL_OVERLAY'||imageryVisible&&source.sourceId==='ortofotos'||
    basemap==='TOPOGRAPHIC'&&(source.role==='LIDAR_DEM'||source.role==='LIDAR_CONTOURS')).map(source=>source.sourceId);
}
export function workspaceRasterLayers(published:readonly MapLayerDescriptor[],catalog?:RockdevMapCatalog,evidenceSource?:string):MapLayerDescriptor[] {
  const source=catalog?.sources.find(s=>s.sourceId==='ortofotos');
  const local=published.find(layer=>layer.id==='discovery-imagery');
  const layers=[...published.filter(l=>WORKSPACE_RASTER_IDS.has(l.id)&&(l.id!=='discovery-imagery'||evidenceSource)).map(l=>l.id==='discovery-imagery'?{
    ...l,title:evidenceSource?'Candidate source image':'Downloaded imagery',
    ...(!evidenceSource&&l.provider?{provider:{...l.provider,
      note:'Downloaded source imagery within the covered areas. Available independently of the national imagery service; transparent pixels are outside downloaded coverage.'}}:{}),
  }:l)];
  if(!evidenceSource&&source&&(source.kind==='XYZ_RASTER'||source.kind==='WMS_RASTER'||source.kind==='RASTER_PMTILES'||source.kind==='COMPOSITE_IMAGERY')) {
    const raster=mapLibreRasterSource(source);let tiles=String(raster.url??(raster.tiles as string[])[0]);
    const saved=tiles.startsWith('pmtiles://');
    if(!saved&&local&&tiles.includes('/rockdev/map-tiles/ortofotos/'))tiles+=(tiles.includes('?')?'&':'?')+'localPublicationRevision='+encodeURIComponent(local.revision);
    if(!saved&&tiles.includes('/rockdev/map-tiles/ortofotos/'))tiles=imageryTileRefresh(tiles,0);
    layers.push({id:'ortofotos',title:'Orthophotos',kind:'IMAGERY',modality:null,revision:source.sourceVersion,availability:'READY',
      minimumZoom:Number(raster.minzoom),maximumZoom:Math.min(19,Number(raster.maxzoom)),tiles,
      legend:[],sources:[],sourcesTruncated:false,cells:[],footprint:null,offlineAllowed:saved,delivery:saved?'IMMUTABLE':'LIVE',
      provider:{title:source.title,attribution:source.attribution.text,url:source.attribution.url,
        note:saved?'Saved orthophotos for this offline area.':'Finest available native resolution, then most recent acquisition. Published local pixels win equal-quality ties; approved national coverage fills gaps.'}});
  }else if(!evidenceSource&&local){
    layers.push({...local,id:'ortofotos',title:'Orthophotos'});
  }
  return layers;
}
export const defaultRasterState=(layer:MapLayerDescriptor,threeD=false)=>({id:layer.id,
  visible:!threeD&&layer.id==='ortofotos',opacity:layer.kind==='GEOLOGY'?0.65:1});

const RASTER_ORDER=['lneg-geological-sheets','lneg-rock-types','discovery-imagery','ortofotos'];
const rasterRank=(id:string)=>{const rank=RASTER_ORDER.indexOf(id);return rank<0?RASTER_ORDER.length:rank;};
/** Layers have one fixed order, top first: geology over imagery. Older saved orders no longer apply. */
export const fixedRasterOrder=<T extends {id:string}>(states:readonly T[]):T[]=>[...states].sort((a,b)=>rasterRank(a.id)-rasterRank(b.id));
/** Keep the two geology choices together when importing the previous UI order. */
export function adjacentGeologyStates(states:readonly MapLayerState[]):MapLayerState[] {
  const rock=states.find(state=>state.id==='lneg-rock-types');
  if(!rock||!states.some(state=>state.id==='lneg-geological-sheets'))return [...states];
  const next=states.filter(state=>state.id!==rock.id);
  next.splice(next.findIndex(state=>state.id==='lneg-geological-sheets')+1,0,rock);
  return next;
}
// Browsers keep imagery tiles for a day. Raise this when delivered pixels change without a new source revision.
const IMAGERY_DELIVERY_VERSION=20261111;
/** The tile route reads one `recovery` value: an outage refresh replaces it rather than adding another. */
export function imageryTileRefresh(tiles:string,refresh:number){
  const value='recovery='+(IMAGERY_DELIVERY_VERSION+refresh);
  return /[?&]recovery=\d+/u.test(tiles)?tiles.replace(/recovery=\d+/u,value):tiles+(tiles.includes('?')?'&':'?')+value;
}
