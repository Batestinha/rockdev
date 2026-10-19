import {useLanguage} from './language.js';
import {useEffect,useState} from 'react';
import {Alert,Badge,Button,Drawer,List,Space,Tag,Typography} from 'antd';
import {Activity} from 'lucide-react';
import type {z} from 'zod';
import type {ScanningNotificationSchema,WorkItemV1} from '@topomare/rockdev-contracts';
import {loadScanningNotifications,scanningRequest} from './scanning-plan-api.js';
import {loadScanningSelections} from './scanning-selections-api.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import type {RockdevOfflineQueueEntry} from './offline-storage.js';
import {useWorkFeed} from './MyWorkPanel.js';
import {requestWorkspaceOpen,workItemOpenRequest} from './workspace-open.js';

type Notification=z.infer<typeof ScanningNotificationSchema>;
type Bucket='attention'|'running'|'recent';
const attentionStages=new Set(['FAILED','QUARANTINED','NEEDS_REVIEW']);
export function offlineEntryStage(entry:RockdevOfflineQueueEntry):string|undefined{
  return entry.receipt&&'stage' in entry.receipt?String(entry.receipt.stage):undefined;
}
/** Failed, quarantined or review-blocked device changes, and repeated submission errors without a receipt. */
export function offlineEntryNeedsAttention(entry:RockdevOfflineQueueEntry):boolean{
  const stage=offlineEntryStage(entry);return stage?attentionStages.has(stage):!!entry.error&&entry.attempts>0;
}
const workKindLabel:Record<WorkItemV1['kind'],string>={RECENT_EDIT:'Edited',NEEDS_PHOTOS:'Needs photos',INCOMPLETE_TOPO:'Incomplete topo',
  OSM_CONTRIBUTION:'OSM contribution',PUBLICATION:'RockDB',SCAN:'Scan',DRAWING_VERIFICATION:'Drawing'};
const activityKinds=new Set<WorkItemV1['kind']>(['PUBLICATION','SCAN','DRAWING_VERIFICATION']);

/** One place for scans, synchronization, RockDB delivery and drawing verification. Controls stay in their owning task. */
export function ActivityCenter({canAdmin}:{canAdmin:boolean}){
  const {t,dateLocale,tm}=useLanguage();
  const offline=useRockdevOffline(),online=offline.online;
  const [open,setOpen]=useState(false),[bucket,setBucket]=useState<Bucket>('attention');
  const [items,setItems]=useState<Notification[]>([]),[unread,setUnread]=useState(0),[highWater,setHighWater]=useState(0);
  const [before,setBefore]=useState<number|null>(null),[pageBefore,setPageBefore]=useState<number>(),[version,setVersion]=useState(0);
  const [queuePaused,setQueuePaused]=useState(false),[error,setError]=useState<string>(),[busy,setBusy]=useState(false);
  const work=useWorkFeed(online,true);
  useEffect(()=>{
    if(!online)return;const ac=new AbortController();let running=false;
    const refresh=async()=>{
      if(running||document.visibilityState==='hidden')return;running=true;
      try{
        const data=await loadScanningNotifications(pageBefore,ac.signal);if(ac.signal.aborted)return;
        setUnread(data.unread);setHighWater(data.highWater);setItems(data.items);setBefore(data.nextBefore);setError(undefined);
        if(canAdmin){const status=await loadScanningSelections(ac.signal);if(!ac.signal.aborted)setQueuePaused(status.queuePaused);}
      }catch(e){if(!ac.signal.aborted)setError(e instanceof Error?e.message:'Could not load activity');}
      finally{running=false;}
    };
    void refresh();const timer=setInterval(()=>void refresh(),15000);
    const returned=()=>void refresh();document.addEventListener('visibilitychange',returned);
    return()=>{ac.abort();clearInterval(timer);document.removeEventListener('visibilitychange',returned);};
  },[online,canAdmin,version,pageBefore]);
  const act=async(task:()=>Promise<unknown>)=>{setBusy(true);try{await task();setVersion(v=>v+1);}
    catch(e){setError(e instanceof Error?e.message:'Could not update activity');}finally{setBusy(false);}};
  const go=(request:Parameters<typeof requestWorkspaceOpen>[0])=>{setOpen(false);requestWorkspaceOpen(request);};
  const queueAttention=offline.queue.filter(offlineEntryNeedsAttention);
  const queueRunning=offline.queue.filter(entry=>!offlineEntryNeedsAttention(entry)&&!['APPLIED','COMMITTED'].includes(offlineEntryStage(entry)??''));
  const queueRecent=offline.queue.filter(entry=>['APPLIED','COMMITTED'].includes(offlineEntryStage(entry)??'')).slice(-10).reverse();
  const workItems=(work.feed?.items??[]).filter(item=>activityKinds.has(item.kind));
  const workBy=(status:WorkItemV1['status'])=>workItems.filter(item=>item.status===status);
  const attentionCount=queueAttention.length+workBy('NEEDS_ATTENTION').length+(canAdmin&&queuePaused?1:0);
  const badge=attentionCount||unread;
  const workRow=(item:WorkItemV1)=><List.Item key={item.id} actions={[<Button key="open" size="small" onClick={()=>go(workItemOpenRequest(item.resume))}>{t('Open')}</Button>]}>
    <List.Item.Meta title={<Space wrap><span>{item.title}</span><Tag>{t(workKindLabel[item.kind])}</Tag></Space>}
      description={<>{item.detail?<span>{item.detail} · </span>:null}<time dateTime={item.updatedAt}>{new Date(item.updatedAt).toLocaleString(dateLocale)}</time></>}/></List.Item>;
  const queueRow=(entry:RockdevOfflineQueueEntry)=><List.Item key={entry.batch.batchId} actions={[<Button key="open" size="small" onClick={()=>go({panel:'offline'})}>{t('Open')}</Button>]}>
    <List.Item.Meta title={<Space wrap><span>{t('Saved changes on this device')}</span><Tag>{t('Sync')}</Tag></Space>}
      description={<>{entry.error&&offlineEntryNeedsAttention(entry)?<span>{tm(entry.error)} · </span>:null}<time dateTime={entry.batch.createdAt}>{new Date(entry.batch.createdAt).toLocaleString(dateLocale)}</time></>}/></List.Item>;
  const scanRow=(item:Notification)=><List.Item key={item.id} actions={[<a key="open" href={item.href}>{t('Open scan and map')}</a>,
    ...(!item.read?[<Button key="read" size="small" disabled={!online||busy} onClick={()=>void act(()=>scanningRequest('/v1/rockdev/notifications/read',{ids:[item.id]}))}>{t('Mark read')}</Button>]:[])]}>
    <List.Item.Meta title={<Space wrap><Typography.Text strong={!item.read}>{t('{value1} completed',{value1:item.name})}</Typography.Text><Tag>{t('Scan')}</Tag></Space>}
      description={<><time dateTime={item.completedAt}>{new Date(item.completedAt).toLocaleString(dateLocale)}</time> · {t('{value1} / {value2} resolved · {value3} skipped · {value4} unavailable',
        {value1:item.counts.resolved,value2:item.counts.total,value3:item.counts.skipped,value4:item.counts.unavailable})}{item.paused?` · ${t('Progression paused at completion')}`:''}</>}/></List.Item>;
  return <>
    <Badge count={badge} {...(attentionCount?{color:'#cf1322'}:{})}><Button aria-label={t('Activity: {count} need attention, {unread} unread',{count:attentionCount,unread})}
      icon={<Activity size={19}/>} onClick={()=>{setBucket(attentionCount?'attention':queueRunning.length||workBy('RUNNING').length||offline.syncing?'running':'recent');setOpen(true);}}/></Badge>
    <Drawer title={t('Activity')} open={open} onClose={()=>setOpen(false)} width={460}>
      <Space direction="vertical" style={{width:'100%'}}>
        {!online?<Alert type="info" message={t('Connect to refresh scans and RockDB delivery. Changes saved on this device are listed below.')}/>:null}
        {error?<Alert type="error" message={tm(error)}/>:null}
        {work.error?<Alert type="warning" message={tm(work.error)}/>:null}
        <Space.Compact block>{(['attention','running','recent'] as const).map(key=><Button key={key} type={bucket===key?'primary':'default'} aria-pressed={bucket===key} onClick={()=>setBucket(key)}>
          {t(key==='attention'?'Needs attention':key==='running'?'Running':'Recent')}{key==='attention'&&attentionCount?` (${attentionCount})`:''}</Button>)}</Space.Compact>
        {bucket==='attention'?<>
          {canAdmin&&queuePaused?<Alert type="warning" showIcon message={t('The scan selection queue is paused.')}
            action={<Button size="small" onClick={()=>go({panel:'discovery',discoveryView:'scans'})}>{t('Open Discovery')}</Button>}/>:null}
          <List size="small" dataSource={queueAttention} renderItem={queueRow} locale={{emptyText:' '}}/>
          <List size="small" dataSource={workBy('NEEDS_ATTENTION')} renderItem={workRow} locale={{emptyText:' '}}/>
          {!attentionCount?<Typography.Text type="secondary">{t('Nothing needs your attention.')}</Typography.Text>:null}
        </>:null}
        {bucket==='running'?<>
          {offline.syncing?<Alert type="info" showIcon message={t('Sending changes saved on this device…')}/>:null}
          <List size="small" dataSource={queueRunning} renderItem={queueRow} locale={{emptyText:' '}}/>
          <List size="small" dataSource={workBy('RUNNING')} renderItem={workRow} locale={{emptyText:' '}}/>
          {!queueRunning.length&&!workBy('RUNNING').length&&!offline.syncing?<Typography.Text type="secondary">{t('Nothing is running.')}</Typography.Text>:null}
        </>:null}
        {bucket==='recent'?<>
          <Button disabled={!online||busy||unread===0} onClick={()=>void act(()=>scanningRequest('/v1/rockdev/notifications/read',{throughSequence:highWater}))}>{t('Mark all read')}</Button>
          <List size="small" dataSource={items} renderItem={scanRow} locale={{emptyText:t('Scan completions will appear here.')}}/>
          <Space>{pageBefore?<Button disabled={!online||busy} onClick={()=>setPageBefore(undefined)}>{t('Latest notifications')}</Button>:null}
            {before?<Button loading={busy} disabled={!online} onClick={()=>setPageBefore(before)}>{t('Older notifications')}</Button>:null}</Space>
          <List size="small" dataSource={[...workBy('RECENT'),]} renderItem={workRow} locale={{emptyText:' '}}/>
          <List size="small" dataSource={queueRecent} renderItem={queueRow} locale={{emptyText:' '}}/>
        </>:null}
      </Space>
    </Drawer>
  </>;
}
