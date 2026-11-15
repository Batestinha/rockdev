import {Switch,Typography} from 'antd';
import {useLanguage} from './language.js';
import {OfficialRouteSwatch} from '@topomare/rockexplorer';
export {OfficialRouteSwatch};
export function OfficialRoutesLegend({enabled,onChange,error}:{enabled:boolean;onChange:(v:boolean)=>void;error?:string|undefined}){
  const {t}=useLanguage();return <div className="official-routes-legend"><div className="map-tool-toggle">
    <Typography.Text><OfficialRouteSwatch/>{t('Official routes')}</Typography.Text>
    <Switch size="small" aria-label={t('Official routes')} checked={enabled} onChange={onChange}/></div>
    {error?<Typography.Text type="warning" role="status">{t('Official routes unavailable')}</Typography.Text>:null}</div>;
}
