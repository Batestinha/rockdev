import {twoDPresentation} from '@topomare/rockexplorer/map/two-d-presentation';
import {MapLayerStateSchema,type MapLayerState,type CharacteristicFilterQueryV2} from '@topomare/rockdev-contracts';
import type {MapVectorKind,MapVectorStage} from './map-vector-filter.js';
import type {WorkspaceMapProps} from './workspace-map-types.js';
export type MapBasemap='TOPOGRAPHIC'|'PLAIN';
export const TOPO_TERRAIN_SOURCE='dgt-mainland-topographic-terrain';
export const TOPO_CONTOUR_SOURCE='dgt-mainland-topographic-contours';
export const MAP_APPEARANCE_KEY='rockdev-map-presentation-v1';
export type MapAppearance={twoD:{basemap:MapBasemap;approaches:boolean};threeD:{approaches:boolean}};
export function applySavedPackBasemap(appearance:MapAppearance,basemap:MapBasemap|undefined):MapAppearance {
  // Older packs have no presentation binding and keep the user's preference.
  return !basemap||appearance.twoD.basemap===basemap?appearance:{...appearance,twoD:{...appearance.twoD,basemap}};
}
export function readMapAppearance(storage:Pick<Storage,'getItem'>|undefined):MapAppearance {
  let saved:Partial<MapAppearance>={};try{saved=JSON.parse(storage?.getItem(MAP_APPEARANCE_KEY)??'null')??{};}catch{/* Optional preferences. */}
  return {twoD:{basemap:saved.twoD?.basemap==='PLAIN'?'PLAIN':'TOPOGRAPHIC',approaches:saved.twoD?.approaches!==false},
    threeD:{approaches:saved.threeD?.approaches!==false}};
}
export const NORMAL_UNDERLAY_IDS=['lneg-geological-sheets','ortofotos'] as const;
export type MapPresentation={
  basemap:MapBasemap;
  underlays:readonly MapLayerState[];
  overlays:{roads:boolean;trails:boolean;viaFerratas?:boolean;pois:boolean;approaches:boolean;scanCoverage:boolean};
  filters:{kinds:readonly MapVectorKind[];stages:readonly MapVectorStage[];characteristics:CharacteristicFilterQueryV2;archived:boolean};
};
/** The same contents keep the same array: map effects depend on its identity, and a new
 * array on every workspace render would rebuild the whole map style on every camera report. */
export function stableList<T>(previous:readonly T[]|undefined,next:readonly T[]):readonly T[]{
  return previous&&previous.length===next.length&&previous.every((value,index)=>value===next[index])?previous:next;
}
/** One presentation interpretation at the adapter boundary. Individual native
 * renderers keep their camera/session; toggling a layer never remounts a map. */
export function presentWorkspaceMap(props:WorkspaceMapProps):WorkspaceMapProps {
  const presentation=props.presentation;if(!presentation)return props;
  const {accessOverlay,...rest}=props;
  const shared=twoDPresentation(props.mapCatalog?.sources??[],presentation.basemap,presentation.underlays,presentation.overlays.trails,presentation.overlays.viaFerratas??presentation.overlays.trails);
  return {...rest,rasterStates:presentation.underlays,roadsEnabled:presentation.overlays.roads,poisEnabled:presentation.overlays.pois,
    trailsEnabled:presentation.overlays.trails,viaFerratasEnabled:presentation.overlays.viaFerratas??presentation.overlays.trails,
    showScanCoverage:presentation.overlays.scanCoverage,...shared,
    ...(accessOverlay&&(presentation.overlays.approaches||props.approachDraft)?{accessOverlay}:{})};
}
export function migrateUnderlays(input:unknown,threeD=false):MapLayerState[]{
  const parsed=MapLayerStateSchema.array().max(16).safeParse(input),saved=parsed.success?parsed.data:[];
  const imageIds=new Set(['ortofotos','discovery-imagery']),images=saved.filter(state=>imageIds.has(state.id));
  const chosen=images.find(state=>state.visible)??images[0];
  const merged:MapLayerState={id:'ortofotos',visible:images.length?images.some(state=>state.visible):!threeD,opacity:chosen?.opacity??1};
  const next:MapLayerState[]=[],seen=new Set<string>();
  for(const state of saved){
    if(imageIds.has(state.id)){if(state!==chosen)continue;next.push(merged);seen.add(merged.id);}
    else if((NORMAL_UNDERLAY_IDS as readonly string[]).includes(state.id)&&!seen.has(state.id)){next.push(state);seen.add(state.id);}
  }
  if(!saved.length)return NORMAL_UNDERLAY_IDS.map(id=>id==='ortofotos'?merged:{id,visible:false,opacity:.65});
  for(const id of NORMAL_UNDERLAY_IDS)if(!seen.has(id))next.push(id==='ortofotos'?merged:{id,visible:false,opacity:.65});
  return next;
}
export const UNDERLAY_STORAGE_KEYS={twoD:'rockdev-map-underlays-v4',threeD:'rockdev-map-underlays-3d-v3'} as const;
export function readUnderlays(storage:Pick<Storage,'getItem'|'setItem'>|undefined,threeD=false):MapLayerState[]{
  const key=threeD?UNDERLAY_STORAGE_KEYS.threeD:UNDERLAY_STORAGE_KEYS.twoD;
  try{
    if(!storage)return migrateUnderlays([],threeD);
    const current=storage.getItem(key);if(current!==null)return migrateUnderlays(JSON.parse(current),threeD);
    const oldKeys=threeD?['rockdev-map-underlays-3d-v2','rockdev-map-layers-3d-v1']:['rockdev-map-underlays-v3','rockdev-map-layers-v2','rockdev-map-layers-v1'];
    for(const old of oldKeys){const raw=storage.getItem(old);if(raw===null)continue;
      // Preserve the original verbatim; rollback readers still own their keys.
      if(storage.getItem(key+':legacy-backup')===null)storage.setItem(key+':legacy-backup',JSON.stringify({key:old,raw}));
      const migrated=migrateUnderlays(JSON.parse(raw),threeD);storage.setItem(key,JSON.stringify(migrated));return migrated;
    }
  }catch{/* Storage may be blocked or contain an older invalid value. */}
  return migrateUnderlays([],threeD);
}
