import { Alert, BodyParagraph, BodyText, Button, Card, ComboBox, Space } from "@topomare/ui";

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
      <BodyParagraph>{t('Choose a provider for this tab only. Google can be opened without using up Cesium first. Other users and provider accounts are unchanged.')}</BodyParagraph>
      <label htmlFor="admin-map-provider">{t('3D provider')}</label>
      <ComboBox id="admin-map-provider" aria-label={t('3D provider')} value={preference} style={{width:'100%'}} onChange={onPreference} options={[
          {value:'automatic',label:t('Automatic — Cesium, then Google')},
          {value:'cesium-ion',label:'Cesium ion'},
          {value:'google-maps',label:'Google Maps 3D'},
        ]} />
      <BodyText>{t('Current map')}: {viewMode==='DGT_2D'?'MapLibre':viewMode==='CESIUM_3D'?'Cesium ion':'Google Maps 3D'}</BodyText>
      <Button variant="primary" onClick={onOpen} disabled={!!unavailableReason||loading}>{t('Open selected 3D view')}</Button>
      {unavailableReason?<Alert tone="warning" title={t(unavailableReason)} />:null}
      <BodyParagraph type="secondary">{t('Selection alone does not start a map. Open it here or use 3D view in Map & layers. Loaded 3D maps are reused; new starts still obey daily and monthly budgets. A pinned provider never silently falls back to the other provider.')}</BodyParagraph>
    </Space>
  </Card>;
}
