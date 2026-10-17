import {Alert,Button,Space,Typography} from 'antd';
import {ExternalLink} from 'lucide-react';
import type {RockdevPlaceV4} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
export function AutomaticRockDBPanel({place}:{place:RockdevPlaceV4}){
  const {t}=useLanguage(),eligible=place.lifecycle==='DEVELOPMENT_ADVANCED';
  return <Space direction="vertical" size="middle"><Typography.Title level={4}>RockDB</Typography.Title>
    <Alert type={eligible?'success':'info'} showIcon message={t(eligible?'This advanced place is included in RockDB automatically.':'Advanced places appear in RockDB automatically.')}
      description={t('Names, positions, climbing details, photos and access information stay synchronized. Parent places provide context. No separate acceptance or sharing step is required.')}/>
    <Button icon={<ExternalLink size={16}/>} href={`https://rockdb.topomare.de/?q=${encodeURIComponent(place.name)}`} target="_blank" rel="noopener noreferrer">{t('Open RockDB')}</Button>
  </Space>;
}
