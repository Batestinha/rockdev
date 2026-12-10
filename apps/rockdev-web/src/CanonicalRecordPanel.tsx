import {useRecordMediaUrls} from './record-view-media.js';
import {useEffect,useState,type ReactNode} from 'react';
import {Alert,Button,Space,Tag} from 'antd';
import {PendingReviewButton} from './PendingReviewButton.js';
import {ClimbingInformationEditor} from './ClimbingInformationEditor.js';
import {recordDisplayName,useExplorerLanguage,RecordDetails,RecordNavigation,normalizeRecordSection,type RecordSection,type RecordSectionContent} from '@topomare/rockexplorer';
import type {RecordViewV2} from '@topomare/rockexplorer/climbing/record-view';
import type {ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';
import {loadClimbingAttribution} from './climbing-record-api.js';
import {useLanguage} from './language.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';

/** The adapter supplies authenticated transport and selection only. All common record content, hierarchy, ratings, media,
 * sections and layout belong to RockExplorer (2.7.0): the record shows its own sections; Rockdev's editors go into the
 * section slots (`content`) and its record actions into the heading (`actions`). A related record (a climb on this rock,
 * the rock's sector) opens through the workspace's normal selection, so Back returns here. */
export function CanonicalRecordPanel({id,online,revision,section,onSection,onPlace,onRoute,onShow,onShownSection,onView,actions,content,onReviewChange,canEditClimb}:{id:string;online:boolean;revision:number;
  /** The loaded record view and, online, the owner's explorer item for it (2.8.2): the workspace frames the record where the
   * owner places it (a climb on its rock) and stops asking its place API for climb ids. */
  onView?:((view:RecordViewV2,item?:ClimbingExplorerItem)=>void)|undefined;
  onRoute?:((coordinate:[number,number])=>void)|undefined;onShow:(shown:{host:string;title:string;isHost:boolean})=>void;
  /** The requested section (undefined: the record's first). */
  section:string|undefined;onSection:(section:string,kind?:RecordViewV2['record']['kind'])=>void;onPlace:(id:string)=>void;
  /** The section the record actually shows, so the workspace can react (map access layers). */
  onShownSection?:((section:RecordSection|undefined)=>void)|undefined;
  onReviewChange?:((accepted?:boolean)=>void)|undefined;canEditClimb?:boolean|undefined;actions?:ReactNode;content?:RecordSectionContent|undefined}){
  const {t}=useLanguage(),offline=useRockdevOffline(),[loaded,setLoaded]=useState<{id:string;view:RecordViewV2;item?:ClimbingExplorerItem}>(),[error,setError]=useState(''),[retry,setRetry]=useState(0);
  const view=loaded?.id===id?loaded.view:undefined;
  // An approach without a name of its own is titled "Aproximação desde <parking>", as in RockDB (core 2.8.2).
  const explorerT=useExplorerLanguage().t,title=view?recordDisplayName(view,explorerT):undefined;
  useEffect(()=>{if(title)onShow({host:id,title,isHost:true});},[id,title,onShow]);
  const ownerItem=loaded?.id===id?loaded.item:undefined;
  useEffect(()=>{if(view)onView?.(view,ownerItem);},[view,ownerItem,onView]);
  useEffect(()=>{let stopped=false;if(online)return;
    void offline.readRecordView(id).then(saved=>{if(!stopped)setLoaded(current=>{
      if(current?.id===id&&current.view.record.visibility==='PUBLIC'&&(!saved||saved.record.revision===current.view.record.revision))return current;
      return saved?{id,view:saved}:undefined;
    });}).catch(()=>undefined);
    return()=>{stopped=true;};},[id,online,offline.readRecordView,offline.unlocked]);
  useEffect(()=>{if(!online)return;const abort=new AbortController();setError('');
    void loadClimbingAttribution(id,abort.signal).then(item=>{if(!item.view)throw Error('The shared record view is unavailable');
      if(!abort.signal.aborted){setLoaded({id,view:item.view,item});void offline.cacheRecordView(item.view).catch(()=>undefined);}}).catch(e=>{if(!abort.signal.aborted)setError(e instanceof Error?e.message:String(e));});
    return()=>abort.abort();},[id,online,revision,retry,offline.cacheRecordView]);
  const pending=view?.record.review==='PENDING'&&onReviewChange;
  const marked=String(view?.record.review)==='MARKED_PENDING';
  const reviewEdit=(pending||marked)&&onReviewChange;
  const cliff=view?.record.parentId===view?.record.climb?.rockId?
    view?.ancestors.find(place=>place.id===view.record.parentId&&place.kind==='CLIFF'):undefined;
  const climbEditor=reviewEdit&&view&&online&&canEditClimb&&['PROBLEM','ROUTE','PITCH'].includes(view.record.kind)?
    <details className="rockdev-record-authoring"><summary>{t('Edit facts and drawings')}</summary>
      <ClimbingInformationEditor record={view.record} section="details" online onChanged={reviewEdit} cliffPlacementName={cliff?.name}/></details>:null;
  const sections=climbEditor?{...content,details:<>{content?.details}{climbEditor}</>}:content;
  const filled=Object.entries(sections??{}).flatMap(([key,node])=>node?[key as RecordSection]:[]);
  const shown=view?normalizeRecordSection(section,view,{filled}):undefined;
  useEffect(()=>{onShownSection?.(shown);},[shown,onShownSection]);
  const imageUrl=useRecordMediaUrls(view);
  if(error)return <Alert type="warning" message={error} action={<Button onClick={()=>setRetry(n=>n+1)}>{t('Retry')}</Button>}/>;
  if(!view)return <div role="status">{t(online?'Loading…':'Details are not available offline on this device.')}</div>;
  return <><RecordNavigation view={view} section={section} onSection={key=>onSection(key,view.record.kind)} onSelect={onPlace} actions={pending?<Space wrap><Tag color="gold">{t('Pending review')}</Tag>
      <PendingReviewButton key={view.record.id} id={view.record.id} revision={view.record.revision} onAccepted={()=>pending(true)}/>{actions}</Space>:actions} content={sections}/>
    <RecordDetails onRoute={onRoute} view={view} section={section} onSelect={onPlace} imageUrl={imageUrl} content={sections}
      guideOriginalPath={online?'/api/v1/rockdev/climbing/explorer/guide-original':undefined}/></>;
}
