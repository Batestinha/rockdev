import {Switch,Typography} from 'antd';
import type {MapViewMode} from './map-view-policy.js';
import {useLanguage} from './language.js';
export type TerrainTool = 'NONE' | 'ELEVATION' | 'PROFILE';
export function MapLayerControl({viewMode,onViewModeChange,threeDUnavailableReason,threeDLoading=false,
  cesiumLabelsEnabled=true,onCesiumLabelsChange}:{viewMode:MapViewMode;onViewModeChange:(mode:MapViewMode)=>void;
  threeDUnavailableReason?:string;threeDLoading?:boolean;cesiumLabelsEnabled?:boolean;onCesiumLabelsChange?:(v:boolean)=>void}) {
  const {t}=useLanguage();
  return <div className="map-layer-control">
    <div className="map-tool-toggle"><Typography.Text>{t("3D view")}</Typography.Text>
      <Switch size="small" aria-label={t("Enable Cesium 3D view")} checked={viewMode==='CESIUM_3D'} disabled={!!threeDUnavailableReason}
        onChange={v=>onViewModeChange(v?'CESIUM_3D':'DGT_2D')}/></div>
    {threeDUnavailableReason?<Typography.Text type="secondary">{threeDUnavailableReason}</Typography.Text>:null}
    {threeDLoading&&viewMode==='CESIUM_3D'?<div role="status">{t("Loading Cesium 3D…")}</div>:null}
    {viewMode==='CESIUM_3D'?<div className="map-tool-toggle"><Typography.Text>{t("OSM labels")}</Typography.Text>
      <Switch size="small" aria-label={t("Show OSM labels")} checked={cesiumLabelsEnabled} onChange={enabled=>onCesiumLabelsChange?.(enabled)}/></div>:null}
  </div>;
}
