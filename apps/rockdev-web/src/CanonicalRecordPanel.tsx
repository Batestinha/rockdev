import {useRecordMediaUrls} from './record-view-media.js';
import {useEffect,useState} from 'react';
import {climbingRecordName} from '@topomare/rockexplorer/climbing/model';
import {Alert,Button} from 'antd';
import {RecordDetails,RecordNavigation,normalizePlaceSection} from '@topomare/rockexplorer';
import type {RecordViewV2} from '@topomare/rockexplorer/climbing/record-view';
import {loadClimbingAttribution} from './climbing-record-api.js';
import {useLanguage} from './language.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';

/** The adapter supplies authenticated transport and selection only. All common
 * record content, hierarchy, ratings, media and layout belong to RockExplorer. */
export function CanonicalRecordPanel({id,online,revision,section,onSection,onPlace,onRoute,onShow}:{id:string;online:boolean;revision:number;
  onRoute?:((coordinate:[number,number])=>void)|undefined;onShow:(shown:{host:string;title:string;isHost:boolean})=>void;section:string;onSection:(section:string,kind?:RecordViewV2['record']['kind'])=>void;onPlace:(id:string)=>void}){
  const {t}=useLanguage(),offline=useRockdevOffline(),[selected,setSelected]=useState(id),[loaded,setLoaded]=useState<{id:string;view:RecordViewV2}>(),[error,setError]=useState(''),[retry,setRetry]=useState(0);
  const view=loaded?.id===selected?loaded.view:undefined;
  useEffect(()=>{setSelected(id);setLoaded(undefined);},[id]);
  useEffect(()=>{if(view)onShow({host:id,title:climbingRecordName(view.record),isHost:selected===id});},[id,selected,view,onShow]);
  useEffect(()=>{let stopped=false;if(online)return;
    void offline.readRecordView(selected).then(saved=>{if(!stopped)setLoaded(current=>{
      if(current?.id===selected&&current.view.record.visibility==='PUBLIC'&&(!saved||saved.record.revision===current.view.record.revision))return current;
      return saved?{id:selected,view:saved}:undefined;
    });}).catch(()=>undefined);
    return()=>{stopped=true;};},[selected,online,offline.readRecordView,offline.unlocked]);
  useEffect(()=>{if(!online)return;const abort=new AbortController();setError('');
    void loadClimbingAttribution(selected,abort.signal).then(item=>{if(!item.view)throw Error('The shared record view is unavailable');
      if(!abort.signal.aborted){setLoaded({id:selected,view:item.view});void offline.cacheRecordView(item.view).catch(()=>undefined);}}).catch(e=>{if(!abort.signal.aborted)setError(e instanceof Error?e.message:String(e));});
    return()=>abort.abort();},[selected,online,revision,retry,offline.cacheRecordView]);
  const imageUrl=useRecordMediaUrls(view);
  if(error)return <Alert type="warning" message={error} action={<Button onClick={()=>setRetry(n=>n+1)}>{t('Retry')}</Button>}/>;
  if(!view)return <div role="status">{t(online?'Loading…':'Details are not available offline on this device.')}</div>;
  const select=(next:string)=>{
    onSection('overview');
    const related=[...view.ancestors,...view.children,...view.access].find(record=>record.id===next);
    if(related&&['REGION','AREA','SECTOR','BOULDER','CLIFF','CLIMBING_FACILITY','SEARCH_AREA'].includes(related.kind))onPlace(next);
    else setSelected(next);
  };
  return <><RecordNavigation view={view} section={normalizePlaceSection(section)} onSection={key=>onSection(key,view.record.kind)} onSelect={select}/>
    <RecordDetails onRoute={onRoute} view={view} section={normalizePlaceSection(section)} onSelect={select}
      imageUrl={imageUrl}/></>;
}
