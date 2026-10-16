import {Switch,Typography} from 'antd';
import {useLanguage} from './language.js';
export function OfficialRoutesLegend({enabled,onChange,error}:{enabled:boolean;onChange:(v:boolean)=>void;error?:string|undefined}){
  const {t}=useLanguage();return <div className="official-routes-legend"><div className="map-tool-toggle">
    <Typography.Text><span aria-hidden className="legend-line" style={{borderColor:'#0d9488',borderTopStyle:'dashed',marginRight:8}}/>{t('Official routes')}</Typography.Text>
    <Switch size="small" aria-label={t('Official routes')} checked={enabled} onChange={onChange}/></div>
    <Typography.Paragraph type="secondary">{t('Routes published by the responsible authority. Coverage is incomplete; publication does not establish current access conditions.')}</Typography.Paragraph>
    {error?<Typography.Text type="warning" role="status">{t('Official routes unavailable')}</Typography.Text>:null}</div>;
}
