import {Alert,Button,Empty,List,Modal,Space,Tag,Typography} from 'antd';
import {useEffect,useState,type ReactNode} from 'react';
import type {WorkFeedV1,WorkItemV1} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
import {loadWorkFeed} from './publication-api.js';
import {discardWorkspaceDraft,listWorkspaceDrafts,subscribeWorkspaceDrafts,type DraftDescriptor,type DraftTaskKind} from './workspace-draft-registry.js';
import {requestWorkspaceOpen,workItemOpenRequest} from './workspace-open.js';
import {themedConfirm} from './antd-feedback.js';

/** A draft held by a live editor in this tab; it resumes through the owning editor. */
export interface LiveDraft {id:string;kind:DraftTaskKind;title:string;detail?:string;onResume:()=>void;onDiscard?:()=>void}
export const draftKindLabel:Record<DraftTaskKind,string>={PLACE_CREATE:'New place',POSITION:'Boulder position',BOUNDARY:'Boundary',APPROACH:'Approach',
  TRAIL:'Trail drawing',OSM_POINT:'OSM contribution',PHOTO:'Photos',PROBLEM:'Problem'};
const itemKindLabel:Record<WorkItemV1['kind'],string>={RECENT_EDIT:'Edited',NEEDS_PHOTOS:'Needs photos',INCOMPLETE_TOPO:'Incomplete topo',
  OSM_CONTRIBUTION:'OSM contribution',OSM_DETAILS_MISSING:'OSM details missing',PUBLICATION:'RockDB',SCAN:'Scan',DRAWING_VERIFICATION:'Drawing'};

export function useRegisteredDrafts(actorId:string|undefined){
  const [drafts,setDrafts]=useState<DraftDescriptor[]>([]),[damaged,setDamaged]=useState(0),[error,setError]=useState<string>();
  useEffect(()=>{setDrafts([]);setDamaged(0);if(!actorId)return;let active=true;
    const load=()=>void listWorkspaceDrafts(actorId).then(result=>{if(active){setDrafts(result.drafts);setDamaged(result.damaged);setError(undefined);}})
      .catch(caught=>{if(active)setError(caught instanceof Error?caught.message:'Drafts on this device are unavailable');});
    load();const unsubscribe=subscribeWorkspaceDrafts(load);return()=>{active=false;unsubscribe();};},[actorId]);
  return {drafts,damaged,error};
}
export function useWorkFeed(online:boolean,active:boolean){
  const [feed,setFeed]=useState<WorkFeedV1>(),[error,setError]=useState<string>(),[version,setVersion]=useState(0);
  useEffect(()=>{if(!online||!active)return;const controller=new AbortController();
    void loadWorkFeed(controller.signal).then(value=>{if(!controller.signal.aborted){setFeed(value);setError(undefined);}})
      .catch(caught=>{if(!controller.signal.aborted)setError(caught instanceof Error?caught.message:'Work list unavailable');});
    const timer=window.setInterval(()=>setVersion(value=>value+1),60_000);return()=>{controller.abort();window.clearInterval(timer);};},[online,active,version]);
  return {feed,error,refresh:()=>setVersion(value=>value+1)};
}

function Section({title,count,children}:{title:string;count:number;children:ReactNode}){
  return <section className="my-work-section" aria-label={title}><Typography.Title level={5}>{title} <Tag>{count}</Tag></Typography.Title>{children}</section>;
}

export function MyWorkPanel({actorId,online,active,liveDrafts,queueAttention,onOpenOffline}:{actorId:string|undefined;online:boolean;active:boolean;
  liveDrafts:readonly LiveDraft[];queueAttention:number;onOpenOffline:()=>void}){
  const {t,dateLocale,tm}=useLanguage();
  const registered=useRegisteredDrafts(actorId),work=useWorkFeed(online,active);
  const items=work.feed?.items??[];
  const attention=items.filter(item=>item.status==='NEEDS_ATTENTION'),todo=items.filter(item=>item.status!=='NEEDS_ATTENTION'&&['NEEDS_PHOTOS','INCOMPLETE_TOPO','OSM_DETAILS_MISSING'].includes(item.kind));
  const recent=items.filter(item=>item.kind==='RECENT_EDIT'&&item.status!=='NEEDS_ATTENTION'),osm=items.filter(item=>item.kind==='OSM_CONTRIBUTION'&&item.status!=='NEEDS_ATTENTION');
  const liveIds=new Set(liveDrafts.map(draft=>draft.id)),stored=registered.drafts.filter(draft=>!liveIds.has(draft.id));
  const workItem=(item:WorkItemV1)=><List.Item key={item.id} actions={[<Button key="open" size="small" onClick={()=>requestWorkspaceOpen(workItemOpenRequest(item.resume))}>{t('Open')}</Button>]}>
    <List.Item.Meta title={<Space wrap><span>{item.title}</span><Tag>{t(itemKindLabel[item.kind])}</Tag></Space>}
      description={<>{item.detail?<span>{item.detail} · </span>:null}<time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString(dateLocale)}</time></>}/></List.Item>;
  const draftCount=liveDrafts.length+stored.length;
  return <Space direction="vertical" size="middle" style={{width:'100%'}} className="my-work">
    <Section title={t('Drafts')} count={draftCount}>
      {registered.error?<Alert type="warning" message={tm(registered.error)}/>:null}
      {registered.damaged?<Alert type="warning" message={t('{count} saved drafts could not be read. They are kept on this device for recovery.',{count:registered.damaged})}/>:null}
      {draftCount?<List size="small" dataSource={[...liveDrafts.map(draft=>({live:draft})),...stored.map(draft=>({stored:draft}))]} renderItem={entry=>'live' in entry&&entry.live?
        <List.Item key={entry.live.id} actions={[<Button key="resume" size="small" type="primary" onClick={entry.live.onResume}>{t('Resume')}</Button>,
          ...(entry.live.onDiscard?[<Button key="discard" size="small" danger onClick={()=>themedConfirm({title:t('Discard this draft?'),okText:t('Discard draft'),cancelText:t('Keep draft'),onOk:()=>entry.live!.onDiscard?.()})}>{t('Discard')}</Button>]:[])]}>
          <List.Item.Meta title={<Space wrap><span>{t(entry.live.title)}</span><Tag>{t(draftKindLabel[entry.live.kind])}</Tag></Space>} description={entry.live.detail?t(entry.live.detail):t('Open in this tab')}/></List.Item>
        :'stored' in entry&&entry.stored?<List.Item key={entry.stored.id} actions={[<Button key="resume" size="small" type="primary" onClick={()=>requestWorkspaceOpen(entry.stored!.resume)}>{t('Resume')}</Button>,
          <Button key="discard" size="small" danger onClick={()=>themedConfirm({title:t('Discard this draft?'),okText:t('Discard draft'),cancelText:t('Keep draft'),
            onOk:()=>actorId?discardWorkspaceDraft(actorId,entry.stored!.id):undefined})}>{t('Discard')}</Button>]}>
          <List.Item.Meta title={<Space wrap><span>{t(entry.stored.title)}</span><Tag>{t(draftKindLabel[entry.stored.kind])}</Tag></Space>}
            description={<>{t('Saved on this device')} · <time dateTime={entry.stored.updatedAt}>{new Date(entry.stored.updatedAt).toLocaleString(dateLocale)}</time></>}/></List.Item>:null}/>
        :<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('No unfinished drafts. Unfinished edits appear here when you switch tasks.')}/>}
    </Section>
    <Section title={t('Needs attention')} count={attention.length+(queueAttention?1:0)}>
      {queueAttention?<Alert type="warning" showIcon message={t('{count} saved changes could not be synchronized.',{count:queueAttention})}
        action={<Button size="small" onClick={onOpenOffline}>{t('Review')}</Button>}/>:null}
      {attention.length?<List size="small" dataSource={attention} renderItem={workItem}/>:!queueAttention?<Typography.Text type="secondary">{t('Nothing needs your attention.')}</Typography.Text>:null}
    </Section>
    {!online?<Alert type="info" message={t('Connect to see recent work, unfinished topos and places that need photos. Drafts on this device remain available.')}/>:null}
    {work.error?<Alert type="warning" message={tm(work.error)} action={<Button size="small" onClick={work.refresh}>{t('Retry')}</Button>}/>:null}
    {online?<>
      <Section title={t('To do')} count={todo.length}>{todo.length?<List size="small" dataSource={todo} renderItem={workItem}/>:<Typography.Text type="secondary">{t('Nothing to do: no places need photos or topo work, and your trails have their OpenStreetMap details.')}</Typography.Text>}</Section>
      <Section title={t('Recent work')} count={recent.length}>{recent.length?<List size="small" dataSource={recent} renderItem={workItem}/>:<Typography.Text type="secondary">{t('Places you edit appear here.')}</Typography.Text>}</Section>
      <Section title={t('OSM contributions')} count={osm.length}>{osm.length?<List size="small" dataSource={osm} renderItem={workItem}/>:<Typography.Text type="secondary">{t('No open OSM contributions.')}</Typography.Text>}</Section>
      {work.feed?.limited?<Typography.Text type="secondary">{t('Showing the most recent items.')}</Typography.Text>:null}
    </>:null}
  </Space>;
}
