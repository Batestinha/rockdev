import {useRecordMediaUrls} from './record-view-media.js';
import {RecordDetails,RecordNavigation} from '@topomare/rockexplorer';
import type {RecordViewV2} from '@topomare/rockexplorer/climbing/record-view';
import {useEffect,useState,type ReactNode} from 'react';
import {Alert,Button} from 'antd';
import {IngestionDetails,ClimbDeliveryDetails,ExplorerProvider,PlaceSections,RopedDetails,type PlaceSection} from '@topomare/rockexplorer';
import {ClimbingInformationEditor} from './ClimbingInformationEditor.js';
import {type ClimbingRecord,type RecordPatch} from '@topomare/rockexplorer/climbing/model';
import {loadClimbingAttribution} from './climbing-record-api.js';
import {useLanguage} from './language.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {RecordSourceCredits} from './RecordSourceCredits.js';

export function ImportedClimbDetails({id,record,online=true,children,sources,onDraftChange}:{id:string;record?:ClimbingRecord|undefined;online?:boolean|undefined;children?:ReactNode|((section:PlaceSection)=>ReactNode);sources?:ReactNode;onDraftChange?:((patch:RecordPatch)=>void)|undefined}){
 const {t,dateLocale}=useLanguage(),offline=useRockdevOffline(),[selected,setSelected]=useState(id),[loaded,setLoaded]=useState<{forId:string;record:ClimbingRecord;view?:RecordViewV2}>(),[version,setVersion]=useState(0),[section,setSection]=useState<PlaceSection>('overview');
 const [error,setError]=useState<string>(),[loading,setLoading]=useState(false);
 useEffect(()=>{setSelected(id);setSection('overview');setLoaded(undefined);},[id]);
 useEffect(()=>{if(online||onDraftChange)return;let stopped=false;
  void offline.readRecordView(selected).then(view=>{if(!stopped&&view)setLoaded({forId:selected,record:view.record,view});}).catch(()=>undefined);
  return()=>{stopped=true;};},[selected,online,onDraftChange,offline.readRecordView,offline.unlocked]);
 useEffect(()=>{if(record&&onDraftChange&&!version||!online)return;const controller=new AbortController();setError(undefined);setLoading(true);
  void loadClimbingAttribution(selected,controller.signal).then(item=>{if(!item.view)throw Error('The shared record view is unavailable');
    if(!controller.signal.aborted){setLoaded({forId:selected,record:item.view.record,view:item.view});void offline.cacheRecordView(item.view).catch(()=>undefined);}})
   .catch(caught=>{if(!controller.signal.aborted)setError(caught instanceof Error?caught.message:String(caught));})
   .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
  return()=>controller.abort();
 },[selected,record,onDraftChange,online,version,offline.cacheRecordView]);
 const imageUrl=useRecordMediaUrls(loaded?.view);
 const value=onDraftChange?record:loaded?.forId===id?loaded.record:record;
 if(loaded?.forId===selected&&loaded.view&&!onDraftChange)return <ExplorerProvider t={t} locale={dateLocale}>
  <RecordNavigation view={loaded.view} section={section} onSection={setSection} onSelect={next=>{setSelected(next);setSection('overview');}}/>
  <RecordDetails view={loaded.view} section={section} imageUrl={imageUrl}
    onSelect={next=>{setSelected(next);setSection('overview');}}
    actions={selected===id?(typeof children==='function'?children(section):section==='overview'?children:undefined):undefined}/>
 </ExplorerProvider>;
 if(!onDraftChange)return error?<Alert type="warning" message={t('Could not refresh the selected place')} action={<Button onClick={()=>setVersion(v=>v+1)}>{t('Retry')}</Button>}/>:<div role="status">{t(online?'Loading…':'Details are not available offline on this device.')}</div>;
 // Authoring drafts are deliberately separate from accepted owner records.
 return <ExplorerProvider t={t} locale={dateLocale}>
  <PlaceSections kind={value?.kind??'PROBLEM'} active={section} onChange={key=>setSection(key as PlaceSection)}/>
  <RecordSourceCredits id={id} record={value} online={online&&(!onDraftChange||Boolean(value?.revision))}/>
  {loading?<div role="status">{t('Loading…')}</div>:null}
  {error?<Alert type="warning" message={t('Could not refresh the selected place')} action={<Button onClick={()=>setVersion(v=>v+1)}>{t('Retry')}</Button>}/>:null}
  {typeof children==='function'?children(section):section==='overview'?children??<p style={{whiteSpace:'pre-wrap'}}>{value?.description||t('Not recorded')}</p>:null}
  {value&&section!=='overview'?<ClimbingInformationEditor record={value} online={online} section={section} onDraftChange={onDraftChange} onChanged={()=>setVersion(v=>v+1)}/>:null}
  {section==='history'&&value&&!onDraftChange?<RopedDetails item={{id:value.id,kind:value.kind,name:value.name,details:{roped:value.roped}}} section="history"/>:null}
  {section==='sources'?<>{sources}{value?<><IngestionDetails topos={value.media.flatMap(m=>m.preparation?[m.preparation]:[])}/>
   {value.sources.map(source=><p key={source.sourceId+source.subjectId}>{source.url&&/^https?:/u.test(source.url)?<a href={source.url} target="_blank" rel="noreferrer">{source.title??source.url}</a>:source.title}</p>)}</>:null}</>:null}
  {section==='climbing'&&value?.climb?<ClimbDeliveryDetails nameKnown={Boolean(value.name)} name={value.name} details={value.climb} media={value.media} sources={value.sources} locationKnown={Boolean(value.spatial.point&&['PRECISE','APPROXIMATE'].includes(value.spatial.precision))}
  lineKnown={value.media.some(m=>m.kind==='TOPO'&&m.status==='READY'&&m.presentation?.sha256===m.sha256&&m.presentation?.routes.some(r=>r.problemId===value.id))}
  imageUrl={photo=>{const ref=value.media.find(m=>m.id===photo.id&&m.sha256===photo.sha256);return ref?
   `/api/v1/rockdev/places/${encodeURIComponent(value.id)}/source-maps/${encodeURIComponent(ref.assetId)}/${photo.sha256}`:undefined;}}/>:null}
 </ExplorerProvider>;
}
