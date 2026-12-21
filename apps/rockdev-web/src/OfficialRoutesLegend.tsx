import { BodyText, Switch } from "@topomare/ui";

import {useLanguage} from './language.js';
import {OfficialRouteSwatch} from '@topomare/rockexplorer';
export {OfficialRouteSwatch};
export function OfficialRoutesLegend({enabled,onChange,error}:{enabled:boolean;onChange:(v:boolean)=>void;error?:string|undefined}){
  const {t}=useLanguage();return <div className="official-routes-legend"><div className="map-tool-toggle">
    <BodyText><OfficialRouteSwatch/>{t('Official routes')}</BodyText>
    <Switch size="small" aria-label={t('Official routes')} checked={enabled} onChange={onChange} /></div>
    {error?<BodyText type="warning" role="status">{t('Official routes unavailable')}</BodyText>:null}</div>;
}
