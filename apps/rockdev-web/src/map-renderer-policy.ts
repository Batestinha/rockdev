import type {Map3DConfiguration,Map3DProvider} from '@topomare/rockdev-contracts';
import type {WorkspaceMapProps} from './workspace-map-types.js';
import type {MapViewMode} from './map-view-policy.js';
import {GOOGLE_ACCESS_CAPABILITY_REASON,googleAccessOverlaySupported} from './access-line-pieces.js';
export type Map3DProviderPreference='automatic'|Map3DProvider;
export const providerMode=(provider:Map3DProvider):MapViewMode=>provider==='cesium-ion'?'CESIUM_3D':'GOOGLE_3D';
export function canStart3D(configuration:Map3DConfiguration|undefined,provider:Map3DProvider){
  return configuration?.providers.some(c=>c.provider===provider&&c.available&&c.budget.verified&&
    (c.budget.allowed||(configuration.development?.active&&c.budget.monthlyRemaining>0)))===true;
}
export function choose3DProvider(configuration:Map3DConfiguration|undefined,admitted:Partial<Record<Map3DProvider,boolean>>,
  previous:Map3DProvider='cesium-ion',exclude?:Map3DProvider):Map3DProvider|undefined {
  const order=[previous,...(['cesium-ion','google-maps'] as const).filter(p=>p!==previous)];
  const retained=order.find(p=>p!==exclude&&admitted[p]);if(retained)return retained;
  // A new session always tries Cesium first; replenishment never replaces a
  // healthy retained Google map. Accounts are not separate quota buckets.
  return (['cesium-ion','google-maps'] as const).find(p=>p!==exclude&&canStart3D(configuration,p));
}
/** Manual testing pins one provider, not a different quota bucket. A failed or
 * unavailable pin must not silently consume a start from the other provider. */
export function choosePreferred3DProvider(configuration:Map3DConfiguration|undefined,admitted:Partial<Record<Map3DProvider,boolean>>,
  preference:Map3DProviderPreference,previous:Map3DProvider='cesium-ion',exclude?:Map3DProvider):Map3DProvider|undefined {
  if(preference==='automatic')return choose3DProvider(configuration,admitted,previous,exclude);
  return preference!==exclude&&(admitted[preference]||canStart3D(configuration,preference))?preference:undefined;
}
export function googleUnsupportedReason(props:Pick<WorkspaceMapProps,'rasterStates'|'geometryDraft'|'approachDraft'|'trailDraft'|'sketchDraft'|'selectingScanCells'|'accessOverlay'>):string|undefined {
  if(props.rasterStates?.some(state=>state.visible&&state.opacity>0))return 'Google 3D cannot drape DGT or geology raster layers. This layer opens in MapLibre; the 3D map stays loaded.';
  if(props.geometryDraft||props.approachDraft||props.trailDraft||props.sketchDraft)return 'Terrain-aware vertex dragging is unavailable in Google 3D. Continue editing in MapLibre; your draft and 3D map are retained.';
  if(props.selectingScanCells)return 'Drag-box selection is unavailable in Google 3D. Continue in MapLibre; the 3D map stays loaded.';
  if(props.accessOverlay&&!googleAccessOverlaySupported(props.accessOverlay.lines,props.accessOverlay.parkings.length))return GOOGLE_ACCESS_CAPABILITY_REASON;
}
