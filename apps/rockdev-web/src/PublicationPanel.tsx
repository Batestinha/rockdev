import {Alert,Button,Descriptions,Skeleton,Space,Tag,Typography} from 'antd';
import {ExternalLink} from 'lucide-react';
import {useEffect,useState} from 'react';
import type {ClimbingSharing} from '@topomare/rockexplorer/climbing/sharing';
import type {RockdevPlaceLifecycle} from './current-places.js';
import {useLanguage} from './language.js';
import {loadClimbingSharing,rockdbRecordUrl} from './publication-api.js';

const ROCKDB_ORIGIN=(import.meta.env.VITE_ROCKDB_ORIGIN as string|undefined)||'https://rockdb.topomare.de';
export function usePublicationStatus(placeId:string|undefined,online:boolean,revision=0){
  const [status,setStatus]=useState<ClimbingSharing>(),[error,setError]=useState<string>(),[loading,setLoading]=useState(false);
  useEffect(()=>{setStatus(undefined);setError(undefined);
    if(!placeId||!online)return;const controller=new AbortController();setLoading(true);
    void loadClimbingSharing(placeId,controller.signal).then(value=>{if(!controller.signal.aborted)setStatus(value);})
      .catch(caught=>{if(!controller.signal.aborted)setError(caught instanceof Error?caught.message:'RockDB status is unavailable');})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();},[placeId,online,revision]);
  return {status,error,loading};
}

export function StagePublicationNotice({to}:{status:ClimbingSharing|undefined;from:RockdevPlaceLifecycle;to:RockdevPlaceLifecycle|undefined}){
  const {t}=useLanguage();
  return <Alert type="info" showIcon message={t(to==='ARCHIVED'?'Archiving hides this place from the viewer. Its history remains available in Rockdev.':
    'The new stage is shared across apps. Access permissions still apply.')}/>;
}

export function PublicationPanel({placeId,online,revision=0}:{placeId:string;online:boolean;revision?:number}){
  const {t,tm}=useLanguage(),{status,error,loading}=usePublicationStatus(placeId,online,revision);
  if(!online)return <Alert type="info" message={t('Connect to check access to this place in RockDB.')}/>;
  if(loading&&!status)return <Skeleton active/>;
  if(error)return <Alert type="warning" message={t('RockDB status is unavailable')} description={tm(error)}/>;
  if(!status)return null;
  const active=status.audiences.length>0,audience=status.audiences.includes('PUBLIC')?'Public':status.audiences.includes('MEMBERS')?'Members':'Restricted access';
  return <Space direction="vertical" size="middle" style={{width:'100%'}}>
    <Typography.Title level={4}>RockDB</Typography.Title>
    <Typography.Paragraph>{t('Rockdev and RockDB use the same climbing record. Saved edits, photos, topos and access information are shared automatically.')}</Typography.Paragraph>
    <Descriptions size="small" column={1} items={[
      {key:'access',label:t('Access'),children:<Tag>{t(active?audience:'Archived')}</Tag>},
      {key:'revision',label:t('Revision'),children:status.revision},
    ]}/>
    <Typography.Text type="secondary">{t('Access includes restrictions inherited from the sector, area and region.')}</Typography.Text>
    {active?<Button icon={<ExternalLink size={16}/>} href={rockdbRecordUrl(ROCKDB_ORIGIN,status.id)} target="_blank" rel="noopener noreferrer">{t('Open in RockDB')}</Button>:null}
  </Space>;
}
