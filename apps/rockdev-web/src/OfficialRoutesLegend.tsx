import {Switch,Typography} from 'antd';
import {OUTDOOR_OFFICIAL_ROUTE,OUTDOOR_VISIBILITY,OUTDOOR_WAY_COLORS} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
export function OfficialRouteSwatch(){
  return <svg width="34" height="12" viewBox="0 0 34 12" aria-hidden="true">
    <path d="M0 6H34" stroke={OUTDOOR_WAY_COLORS.unknown} strokeWidth="3.4"/>
    <path d="M0 6H34" stroke={OUTDOOR_OFFICIAL_ROUTE.color} strokeWidth="2" strokeDasharray={OUTDOOR_VISIBILITY.unknown.map(n=>n*2).join(' ')}/>
  </svg>;
}
export function OfficialRoutesLegend({enabled,onChange,error}:{enabled:boolean;onChange:(v:boolean)=>void;error?:string|undefined}){
  const {t}=useLanguage();return <div className="official-routes-legend"><div className="map-tool-toggle">
    <Typography.Text><OfficialRouteSwatch/>{t('Official routes')}</Typography.Text>
    <Switch size="small" aria-label={t('Official routes')} checked={enabled} onChange={onChange}/></div>
    <Typography.Paragraph type="secondary">{t('Routes published by the responsible authority. Coverage is incomplete; publication does not establish current access conditions.')}</Typography.Paragraph>
    {error?<Typography.Text type="warning" role="status">{t('Official routes unavailable')}</Typography.Text>:null}</div>;
}
