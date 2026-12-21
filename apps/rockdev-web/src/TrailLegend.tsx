import { BodyText, Button, Switch } from "@topomare/ui";

import type {AuthoredTrailsModel} from './use-authored-trails.js';
import {useLanguage} from './language.js';
export function TrailLegend({model,onOpen}:{model:AuthoredTrailsModel;onOpen:()=>void}){
  const {t,tm}=useLanguage();return <>
    <div className="map-tool-toggle"><BodyText>{t('Trails · Rockdev')}</BodyText>
      <Switch size="small" aria-label={t('Show Rockdev trails')} checked={model.enabled} onChange={model.toggle} /></div>
    <Button variant="link" size="small" onClick={onOpen}>{t('Browse Rockdev trails')}</Button>
  </>;
}
