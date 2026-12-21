import { Alert, BodyText, Button, Empty, ListRow, ListRowContent, RecordList, Space, Tag } from "@topomare/ui";
import {ListQuickViews} from '@topomare/rockexplorer';

import type {WorkItemV1} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
import {useWorkFeed} from './MyWorkPanel.js';
import {requestWorkspaceOpen,workItemOpenRequest} from './workspace-open.js';

export type QuickView='all'|'recent'|'started'|'advanced'|'needs-photos'|'incomplete-topos';
/** Work-oriented entry points into the List; the full hierarchy remains the All places view. */
export function ExploreQuickViews({value,onChange}:{value:QuickView;onChange:(view:QuickView)=>void}){
  const {t}=useLanguage();
  return <ListQuickViews value={value} onChange={onChange} extra={[
    {value:'started',label:'Development started'},{value:'advanced',label:'Development advanced'},
    {value:'needs-photos',label:'Needs photos'},{value:'incomplete-topos',label:'Incomplete topos'}]}/>;
}

/** Places from the work feed that need photos or have unfinished topos. */
export function WorkFeedList({kind,online,active}:{kind:Extract<WorkItemV1['kind'],'NEEDS_PHOTOS'|'INCOMPLETE_TOPO'>;online:boolean;active:boolean}){
  const {t,dateLocale,tm}=useLanguage(),work=useWorkFeed(online,active);
  const items=(work.feed?.items??[]).filter(item=>item.kind===kind);
  if(!online)return <Alert tone="info" title={t('Connect to see places that need photos or topo work.')} />;
  return <Space direction="vertical" style={{width:'100%'}} className="work-feed-list">
    {work.error?<Alert tone="warning" title={tm(work.error)} action={<Button size="small" onClick={work.refresh}>{t('Retry')}</Button>} />:null}
    {items.length?<RecordList records={items} renderRow={item=><ListRow key={item.id} actions={[<Button key="open" onClick={()=>requestWorkspaceOpen(workItemOpenRequest(item.resume))}>{t('Open')}</Button>]}>
      <ListRowContent title={<Space wrap>{item.title}<Tag>{t(kind==='NEEDS_PHOTOS'?'Needs photos':'Incomplete topo')}</Tag></Space>} description={<>{item.detail?<span>{item.detail} · </span>:null}<time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleDateString(dateLocale)}</time></>} /></ListRow>} />
      :<Empty description={t(kind==='NEEDS_PHOTOS'?'No places need photos.':'No unfinished topos.')} />}
    {work.feed?.limited?<BodyText type="secondary">{t('Showing the most recent items.')}</BodyText>:null}
  </Space>;
}
