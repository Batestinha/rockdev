import {Alert,Button,Space,Switch,Tag,Typography} from 'antd';
import type {ReactNode} from 'react';
import {useLanguage} from './language.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {WorkspacePreferences} from './WorkspacePreferences.js';

function Group({title,scope,children}:{title:string;scope:string;children:ReactNode}){
  return <section className="preferences-group" aria-label={title}>
    <Space wrap align="center"><Typography.Title level={5} style={{margin:0}}>{title}</Typography.Title><Tag>{scope}</Tag></Space>
    <div className="preferences-group-content">{children}</div></section>;
}

/** Personal settings, each labelled with where it applies. Shared settings stay in Administration. */
export function PreferencesPanel({mapDefaults,onOpenOffline}:{mapDefaults:ReactNode;onOpenOffline:()=>void}){
  const {t}=useLanguage(),offline=useRockdevOffline();
  return <Space direction="vertical" size="large" style={{width:'100%'}} className="preferences-panel">
    <Group title={t('Language and theme')} scope={t('All Topomare apps in this browser')}><WorkspacePreferences/></Group>
    <Group title={t('Map defaults')} scope={t('This device')}>{mapDefaults}</Group>
    <Group title={t('Device protection')} scope={t('This device and account')}>
      <Typography.Paragraph>{t(!offline.configured?'Offline storage is not set up on this device. Set a PIN to keep drafts and downloaded areas available without a connection.':
        offline.unlocked?'Offline storage is unlocked.':'Offline storage is locked.')}</Typography.Paragraph>
      <Space wrap><Button onClick={onOpenOffline}>{t(offline.configured?'Manage offline storage':'Set up offline storage')}</Button>
        {offline.unlocked?<Button onClick={offline.lock}>{t('Lock now')}</Button>:null}</Space>
    </Group>
    <Group title={t('Mobile data')} scope={t('This device and account')}>
      {offline.unlocked?<Space><Switch aria-label={t('Allow large media sync on mobile data')} checked={offline.mobileDataAllowed===true}
        loading={offline.mobileDataAllowed===undefined} onChange={checked=>void offline.setMobileDataAllowed(checked)}/>
        <Typography.Text>{t('Allow large media sync on mobile data')}</Typography.Text></Space>
        :<Alert type="info" message={t('Unlock offline storage to change this setting.')}/>}
    </Group>
  </Space>;
}
