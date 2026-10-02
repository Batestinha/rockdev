import {useLanguage} from './language.js';
import {useEffect,useState} from 'react';
import {Alert,Badge,Button,Drawer,List,Space,Typography} from 'antd';
import {Bell} from 'lucide-react';
import type {z} from 'zod';
import type {ScanningNotificationSchema,ScanningPlanStatus} from '@topomare/rockdev-contracts';
import {loadScanningNotifications,loadScanningPlan,scanningRequest} from './scanning-plan-api.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';

type Notification=z.infer<typeof ScanningNotificationSchema>;
export function NotificationCenter({canAdmin}:{canAdmin:boolean}){
  const {t,dateLocale,tm}=useLanguage();
  const {online}=useRockdevOffline();
  const [open,setOpen]=useState(false),[items,setItems]=useState<Notification[]>([]),[unread,setUnread]=useState(0);
  const [highWater,setHighWater]=useState(0),[before,setBefore]=useState<number|null>(null),[version,setVersion]=useState(0);
  const [pageBefore,setPageBefore]=useState<number>();
  const [plan,setPlan]=useState<ScanningPlanStatus>(),[error,setError]=useState<string>(),[busy,setBusy]=useState(false);
  useEffect(()=>{
    if(!online)return;const ac=new AbortController();let running=false;
    const refresh=async()=>{
      if(running||document.visibilityState==='hidden')return;running=true;
      try{
        const data=await loadScanningNotifications(pageBefore,ac.signal);if(ac.signal.aborted)return;
        setUnread(data.unread);setHighWater(data.highWater);
        setItems(data.items);setBefore(data.nextBefore);setError(undefined);
        if(canAdmin){const status=await loadScanningPlan(undefined,ac.signal);if(!ac.signal.aborted)setPlan(status);}
      }catch(e){if(!ac.signal.aborted)setError(e instanceof Error?e.message:'Could not load notifications');}
      finally{running=false;}
    };
    void refresh();const timer=setInterval(()=>void refresh(),15000);
    const returned=()=>void refresh();document.addEventListener('visibilitychange',returned);
    return()=>{ac.abort();clearInterval(timer);document.removeEventListener('visibilitychange',returned);};
  },[online,canAdmin,version,pageBefore]);
  const act=async(work:()=>Promise<unknown>)=>{setBusy(true);try{await work();setVersion(v=>v+1);}
    catch(e){setError(e instanceof Error?e.message:'Could not update notifications');}finally{setBusy(false);}};
  return <>
    <Badge count={unread}><Button aria-label={t("Notifications, {value1} unread", {value1: unread})} icon={<Bell size={19}/>} onClick={()=>setOpen(true)}/></Badge>
    <Drawer title={t("Notifications")} open={open} onClose={()=>setOpen(false)} width={440}>
      {!online?<Alert type="info" message={t("Connect to refresh your inbox.")}/>:null}
      {error?<Alert type="error" message={tm(error)}/>:null}
      <Button disabled={!online||busy||unread===0} onClick={()=>void act(()=>scanningRequest('/v1/rockdev/notifications/read',{throughSequence:highWater}))}>{t("Mark all read")}</Button>
      <List dataSource={items} locale={{emptyText:t('Stage and manual-selection completions will appear here.')}} renderItem={item=><List.Item key={item.id}>
        <Space direction="vertical" style={{width:'100%'}}>
          <Typography.Text strong={!item.read}>{t("{value1} completed", {value1: item.name})}</Typography.Text>
          <time dateTime={item.completedAt}>{new Date(item.completedAt).toLocaleString(dateLocale)}</time>
          <Typography.Text>{t("{value1} / {value2} resolved · {value3} skipped · {value4} unavailable", {value1: item.counts.resolved, value2: item.counts.total, value3: item.counts.skipped, value4: item.counts.unavailable})}</Typography.Text>
          {item.counts.partial>0?<Typography.Text>{t("{value1} partly masked cells · {value2} km² excluded", {value1: item.counts.partial, value2: (item.counts.excludedSquareMetres/1e6).toFixed(2)})}</Typography.Text>:null}
          <Typography.Text>{item.paused ? t("Progression paused at completion") : t("Progression continued")}</Typography.Text>
          <Space wrap><a href={item.href}>{t("Open stage and map")}</a>
            {!item.read?<Button size="small" disabled={!online||busy} onClick={()=>void act(()=>scanningRequest('/v1/rockdev/notifications/read',{ids:[item.id]}))}>{t("Mark read")}</Button>:null}
            {canAdmin&&plan?.paused&&item.pauseGeneration===plan.pauseGeneration?<Button size="small" disabled={!online||busy}
              onClick={()=>void act(()=>scanningRequest('/v1/rockdev/scanning-plan/resume',{requestId:crypto.randomUUID(),expectedGeneration:plan.pauseGeneration}))}>{t("Resume progression")}</Button>:null}
          </Space>
        </Space>
      </List.Item>}/>
      <Space>{pageBefore?<Button disabled={!online||busy} onClick={()=>setPageBefore(undefined)}>{t("Latest notifications")}</Button>:null}
        {before?<Button loading={busy} disabled={!online} onClick={()=>setPageBefore(before)}>{t("Older notifications")}</Button>:null}</Space>
    </Drawer>
  </>;
}
