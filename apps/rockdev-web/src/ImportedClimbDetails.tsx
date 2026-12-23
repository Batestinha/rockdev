import { Alert, Button } from "@topomare/ui";
import {useRecordMediaUrls} from './record-view-media.js';
import {RecordDetails,RecordNavigation,normalizeRecordSection,type RecordSectionContent} from '@topomare/rockexplorer';
import type {RecordViewV2} from '@topomare/rockexplorer/climbing/record-view';
import {useEffect,useState,type ReactNode} from 'react';

import {IngestionDetails,ClimbDeliveryDetails,ExplorerProvider,PlaceSections,useExplorerLanguage,type PlaceSection} from '@topomare/rockexplorer';

/** A draft's sections in the shared panel's own words (Rockexplorer translates them, as on the record itself). */
function DraftSections({kind,items,active,onChange}:{kind:string;items:readonly {key:string;label:string}[];active:string;onChange:(key:string)=>void}){
 const {t}=useExplorerLanguage();
 return <PlaceSections kind={kind} items={items.map(item=>({key:item.key,label:t(item.label)}))} active={active} onChange={onChange}/>;
}
import {ClimbingInformationEditor} from './ClimbingInformationEditor.js';
import {type ClimbingRecord,type RecordPatch} from '@topomare/rockexplorer/climbing/model';
import {loadClimbingAttribution} from './climbing-record-api.js';
import {useLanguage} from './language.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {RecordSourceCredits} from './RecordSourceCredits.js';

export function ImportedClimbDetails({id,record,online=true,children,sources,onDraftChange,savedDetails}:{id:string;savedDetails?:boolean;record?:ClimbingRecord|undefined;online?:boolean|undefined;children?:ReactNode|((section:PlaceSection)=>ReactNode);
 /* A function child receives the section shown: details, climbing (the topo structure) or sources. */sources?:ReactNode;onDraftChange?:((patch:RecordPatch)=>void)|undefined}){
 const {t,dateLocale}=useLanguage(),offline=useRockdevOffline(),[selected,setSelected]=useState(id),[loaded,setLoaded]=useState<{forId:string;record:ClimbingRecord;view?:RecordViewV2}>(),[version,setVersion]=useState(0),[section,setSection]=useState<string>();
 const [error,setError]=useState<string>(),[loading,setLoading]=useState(false);
 useEffect(()=>{setSelected(id);setSection(undefined);setLoaded(undefined);},[id]);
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
 // Rockexplorer 2.7.0: the climb shows its own sections; this caller's content goes into the climb's Details (or, given as a
 // function, into the section shown). A related record opens on its first section.
 if(loaded?.forId===selected&&loaded.view&&!onDraftChange){
  const view=loaded.view,shown=normalizeRecordSection(section,view);
  const content:RecordSectionContent|undefined=selected!==id||!children?undefined:typeof children==='function'?{[shown]:children(shown)}:{details:children};
  return <ExplorerProvider t={t} locale={dateLocale}>
   <RecordNavigation view={view} section={section} onSection={setSection} onSelect={next=>{setSelected(next);setSection(undefined);}} content={content}/>
   <RecordDetails view={view} section={section} imageUrl={imageUrl} onSelect={next=>{setSelected(next);setSection(undefined);}} content={content}/>
  </ExplorerProvider>;
 }
 // Earlier offline packs retain the editable problem even when the owner
 // view was never cached. Never substitute it for another selected climb.
 if(savedDetails&&!online&&offline.unlocked&&selected===id&&!onDraftChange&&typeof children!=='function')return <>{children}</>;
 if(!onDraftChange)return error?<Alert tone="warning" title={t('Could not refresh the selected place')} action={<Button onClick={()=>setVersion(v=>v+1)}>{t('Retry')}</Button>} />:<div role="status">{t(online?'Loading…':'Details are not available offline on this device.')}</div>;
 // Authoring drafts are deliberately separate from accepted owner records. A draft has the shared sections a climb or cliff
 // has: Details (the editable facts and statements), its topo structure, and Sources.
 const draftSections:readonly {key:PlaceSection;label:string}[]=[{key:'details',label:'Details'},
  ...(typeof children==='function'||value?.climb?[{key:'climbing',label:value?.kind==='CLIFF'?'Topos':'Topo'} as const]:[]),{key:'sources',label:'Sources'}];
 const active:PlaceSection=draftSections.find(item=>item.key===section)?.key??'details';
 return <ExplorerProvider t={t} locale={dateLocale}>
  <DraftSections kind={value?.kind??'PROBLEM'} items={draftSections} active={active} onChange={setSection}/>
  <RecordSourceCredits id={id} record={value} online={online&&(!onDraftChange||Boolean(value?.revision))}/>
  {loading?<div role="status">{t('Loading…')}</div>:null}
  {error?<Alert tone="warning" title={t('Could not refresh the selected place')} action={<Button onClick={()=>setVersion(v=>v+1)}>{t('Retry')}</Button>} />:null}
  {typeof children==='function'?children(active):active==='details'?children??<p style={{whiteSpace:'pre-wrap'}}>{value?.description||t('Not recorded')}</p>:null}
  {value&&active==='details'?<ClimbingInformationEditor record={value} online={online} section="details" onDraftChange={onDraftChange} onChanged={()=>setVersion(v=>v+1)}/>:null}
  {active==='sources'?<>{sources}{value?<><IngestionDetails topos={value.media.flatMap(m=>m.preparation?[m.preparation]:[])}/>
   {value.sources.map(source=><p key={source.sourceId+source.subjectId}>{source.url&&/^https?:/u.test(source.url)?<a href={source.url} target="_blank" rel="noreferrer">{source.title??source.url}</a>:source.title}</p>)}</>:null}</>:null}
  {active==='climbing'&&value?.climb?<ClimbDeliveryDetails nameKnown={Boolean(value.name)} name={value.name} details={value.climb} media={value.media} sources={value.sources} verification={value.verification} locationKnown={Boolean(value.spatial.point&&['PRECISE','APPROXIMATE'].includes(value.spatial.precision))}
  lineKnown={value.media.some(m=>m.kind==='TOPO'&&m.status==='READY'&&m.presentation?.sha256===m.sha256&&m.presentation?.routes.some(r=>r.problemId===value.id))}
  imageUrl={photo=>{const ref=value.media.find(m=>m.id===photo.id&&m.sha256===photo.sha256);return ref?
   `/api/v1/rockdev/places/${encodeURIComponent(value.id)}/source-maps/${encodeURIComponent(ref.assetId)}/${photo.sha256}`:undefined;}}/>:null}
 </ExplorerProvider>;
}
