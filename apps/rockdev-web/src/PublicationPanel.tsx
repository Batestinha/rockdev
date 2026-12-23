import { Alert, BodyParagraph, Button, Descriptions, Heading, Skeleton, Space, Tag } from "@topomare/ui";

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
  return <Alert tone="info" withIcon title={t(to==='ARCHIVED'?'Archiving hides this place from the viewer. Its history remains available in Rockdev.':
    'The new stage is shared across apps.')} />;
}

export function PublicationPanel({placeId,online,revision=0,review}:{placeId:string;online:boolean;revision?:number;review?:'PENDING'|undefined}){
  const {t,tm}=useLanguage(),{status,error,loading}=usePublicationStatus(placeId,online,revision);
  if(!online)return <Alert tone="info" title={t('Connect to check access to this place in RockDB.')} />;
  if(loading&&!status)return <Skeleton role="status" />;
  if(error)return <Alert tone="warning" title={t('RockDB status is unavailable')} detail={tm(error)} />;
  if(!status)return null;
  const active=status.audiences.length>0,pending=review==='PENDING';
  const sentence=pending?(active
    ?'A change to this public record is pending review. RockDB keeps the last accepted values until you submit.'
    :'This record is pending review in Rockdev. It stays off RockDB until you submit it. Saving an edit does not submit it.')
    :'Rockdev and RockDB use the same climbing record. A saved edit of an accepted record is public. A delivery that still needs a person stays in Rockdev until you submit it.';
  const access=pending?(active?'Pending update':'Pending review'):active?'Public':'Archived';
  return <Space direction="vertical" size="middle" style={{width:'100%'}}>
    <Heading level={4}>RockDB</Heading>
    <BodyParagraph>{t(sentence)}</BodyParagraph>
    <Descriptions size="small" column={1} items={[
      {key:'access',label:t('Access'),children:<Tag>{t(access)}</Tag>},
      {key:'revision',label:t('Revision'),children:status.revision},
    ]} />
    {active?<Button icon={<ExternalLink size={16}/>} href={rockdbRecordUrl(ROCKDB_ORIGIN,status.id)} target="_blank" rel="noopener noreferrer">{t('Open in RockDB')}</Button>:null}
  </Space>;
}
