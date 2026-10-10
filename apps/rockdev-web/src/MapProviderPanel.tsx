import {Alert,Button,Card,Select,Space,Typography} from 'antd';
import type {MapViewMode} from './map-view-policy.js';
import type {Map3DProviderPreference} from './map-renderer-policy.js';
import {useLanguage} from './language.js';

export function MapProviderPanel({preference,onPreference,viewMode,onOpen,unavailableReason,loading}: {
  preference:Map3DProviderPreference;onPreference:(value:Map3DProviderPreference)=>void;viewMode:MapViewMode;
  onOpen:()=>void;unavailableReason?:string;loading:boolean;
}){
  const {t}=useLanguage();
  return <Card size="small" title={t('3D provider testing')}>
    <Space direction="vertical" style={{width:'100%'}}>
      <Typography.Paragraph>{t('Choose a provider for this tab only. Google can be opened without using up Cesium first. Other users and provider accounts are unchanged.')}</Typography.Paragraph>
      <label htmlFor="admin-map-provider">{t('3D provider')}</label>
      <Select id="admin-map-provider" aria-label={t('3D provider')} value={preference} style={{width:'100%'}}
        onChange={onPreference} options={[
          {value:'automatic',label:t('Automatic — Cesium, then Google')},
          {value:'cesium-ion',label:'Cesium ion'},
          {value:'google-maps',label:'Google Maps 3D'},
        ]}/>
      <Typography.Text>{t('Current map')}: {viewMode==='DGT_2D'?'MapLibre':viewMode==='CESIUM_3D'?'Cesium ion':'Google Maps 3D'}</Typography.Text>
      <Button type="primary" onClick={onOpen} disabled={!!unavailableReason||loading}>{t('Open selected 3D view')}</Button>
      {unavailableReason?<Alert type="warning" message={t(unavailableReason)}/>:null}
      <Typography.Paragraph type="secondary">{t('Selection alone does not start a map. Open it here or use 3D view in Map & layers. Loaded 3D maps are reused; new starts still obey daily and monthly budgets. A pinned provider never silently falls back to the other provider.')}</Typography.Paragraph>
    </Space>
  </Card>;
}
