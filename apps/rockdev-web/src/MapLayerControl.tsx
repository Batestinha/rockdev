import {Switch,Typography} from 'antd';
import type {MapViewMode} from './map-view-policy.js';
import {useLanguage} from './language.js';
export type TerrainTool = 'NONE' | 'ELEVATION' | 'PROFILE';
export function MapLayerControl({viewMode,onViewModeChange,threeDUnavailableReason,threeDLoading=false,
  googleLabelsEnabled=true,onGoogleLabelsChange}:{viewMode:MapViewMode;onViewModeChange:(mode:MapViewMode)=>void;
  threeDUnavailableReason?:string;threeDLoading?:boolean;googleLabelsEnabled?:boolean;onGoogleLabelsChange?:(v:boolean)=>void}) {
  const {t}=useLanguage();
  return <div className="map-layer-control">
    <div className="map-tool-toggle"><Typography.Text>{t("3D view")}</Typography.Text>
      <Switch size="small" aria-label={t("Enable Google 3D view")} checked={viewMode==='GOOGLE_3D'} disabled={!!threeDUnavailableReason}
        onChange={v=>onViewModeChange(v?'GOOGLE_3D':'DGT_2D')}/></div>
    {threeDUnavailableReason?<Typography.Text type="secondary">{threeDUnavailableReason}</Typography.Text>:null}
    {threeDLoading&&viewMode==='GOOGLE_3D'?<div role="status">{t("Loading Google 3D…")}</div>:null}
    {viewMode==='GOOGLE_3D'?<div className="map-tool-toggle"><Typography.Text>{t("Google labels")}</Typography.Text>
      <Switch size="small" aria-label={t("Show Google labels")} checked={googleLabelsEnabled} onChange={enabled=>onGoogleLabelsChange?.(enabled)}/></div>:null}
  </div>;
}
