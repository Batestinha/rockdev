import {Button,Switch,Typography} from 'antd';
import type {AuthoredTrailsModel} from './use-authored-trails.js';
import {useLanguage} from './language.js';
export function TrailLegend({model,onOpen}:{model:AuthoredTrailsModel;onOpen:()=>void}){
  const {t,tm}=useLanguage();return <>
    <div className="map-tool-toggle"><Typography.Text>{t('Trails · Rockdev')}</Typography.Text>
      <Switch size="small" aria-label={t('Show Rockdev trails')} checked={model.enabled} onChange={model.toggle}/></div>
    <Button type="link" size="small" onClick={onOpen}>{t('Browse Rockdev trails')}</Button>
  </>;
}
