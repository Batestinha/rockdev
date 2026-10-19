import {Select,Switch,Typography} from 'antd';
import type {Map3DBudgetStatus,Map3DProvider} from '@topomare/rockdev-contracts';
import type {MapViewMode} from './map-view-policy.js';
import {useLanguage} from './language.js';
import {memo} from 'react';
export type TerrainTool = 'NONE' | 'ELEVATION' | 'PROFILE';
export const MapLayerControl=memo(function MapLayerControl({viewMode,onViewModeChange,threeDUnavailableReason,threeDLoading=false,threeDToggle=true,
  budgets,onDevelopmentProvider,locationEnabled,onLocationChange}:{viewMode:MapViewMode;onViewModeChange:(mode:MapViewMode)=>void;
  locationEnabled?:boolean;onLocationChange?:(enabled:boolean)=>void;
  budgets?:readonly Map3DBudgetStatus[];onDevelopmentProvider?:(provider:Map3DProvider)=>void;
  threeDUnavailableReason?:string;threeDLoading?:boolean;
  /** False when the map toolbar owns the 3D toggle; this control then only reports the provider and loading state. */
  threeDToggle?:boolean}) {
  const {t}=useLanguage();
  return <div className="map-layer-control">
    {onLocationChange?<div className="map-tool-toggle"><Typography.Text>{t("Show my location")}</Typography.Text>
      <Switch size="small" aria-label={t("Show my location")} checked={locationEnabled===true} onChange={onLocationChange}/></div>:null}
    {threeDToggle?<><div className="map-tool-toggle"><Typography.Text>{t("3D view")}</Typography.Text>
      <Switch size="small" aria-label={t("Enable 3D view")} checked={viewMode!=='DGT_2D'} disabled={viewMode==='DGT_2D'&&!!threeDUnavailableReason}
        onChange={v=>onViewModeChange(v?'CESIUM_3D':'DGT_2D')}/></div>
    {threeDUnavailableReason?<Typography.Text type="secondary">{t(threeDUnavailableReason)}</Typography.Text>:null}</>:null}
    {viewMode!=='DGT_2D'?<Typography.Text type="secondary">{viewMode==='CESIUM_3D'?'Cesium ion · Google Photorealistic 3D':'Google Maps 3D'}</Typography.Text>:null}
    {budgets?.map(budget=><div key={budget.provider}><Typography.Text type="secondary">
      {budget.provider==='cesium-ion'?'Cesium':'Google'}: {budget.verified?<>{t('Available today')}: {budget.availableToday} · {t('Monthly remaining')}: {budget.monthlyRemaining}</>:t('Unverified budget')}
    </Typography.Text></div>)}
    {onDevelopmentProvider?<Select size="small" aria-label={t('Development renderer')} placeholder={t('Development renderer')}
      value={viewMode==='CESIUM_3D'?'cesium-ion':viewMode==='GOOGLE_3D'?'google-maps':null}
      options={[{value:'cesium-ion',label:'Cesium ion'},{value:'google-maps',label:'Google Maps 3D'}]}
      onChange={onDevelopmentProvider}/>:null}
    {threeDLoading&&viewMode!=='DGT_2D'?<div role="status">{t("Loading 3D…")}</div>:null}
  </div>;
});
