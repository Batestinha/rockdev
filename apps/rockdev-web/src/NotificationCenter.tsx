import {useEffect,useState} from 'react';
import {Alert,Badge,Button,Drawer,List,Space,Typography} from 'antd';
import {Bell} from 'lucide-react';
import type {z} from 'zod';
import type {ScanningNotificationSchema,ScanningPlanStatus} from '@topomare/rockdev-contracts';
import {loadScanningNotifications,loadScanningPlan,scanningRequest} from './scanning-plan-api.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';

type Notification=z.infer<typeof ScanningNotificationSchema>;
export function NotificationCenter({canAdmin}:{canAdmin:boolean}){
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
    <Badge count={unread}><Button aria-label={`Notifications, ${unread} unread`} icon={<Bell size={19}/>} onClick={()=>setOpen(true)}/></Badge>
    <Drawer title="Notifications" open={open} onClose={()=>setOpen(false)} width={440}>
      {!online?<Alert type="info" message="Connect to refresh your inbox."/>:null}
      {error?<Alert type="error" message={error}/>:null}
      <Button disabled={!online||busy||unread===0} onClick={()=>void act(()=>scanningRequest('/v1/rockdev/notifications/read',{throughSequence:highWater}))}>Mark all read</Button>
      <List dataSource={items} locale={{emptyText:'Stage and manual-selection completions will appear here.'}} renderItem={item=><List.Item key={item.id}>
        <Space direction="vertical" style={{width:'100%'}}>
          <Typography.Text strong={!item.read}>{item.name} completed</Typography.Text>
          <time dateTime={item.completedAt}>{new Date(item.completedAt).toLocaleString()}</time>
          <Typography.Text>{item.counts.resolved} / {item.counts.total} resolved · {item.counts.skipped} skipped · {item.counts.unavailable} unavailable</Typography.Text>
          {item.counts.partial>0?<Typography.Text>{item.counts.partial} partly masked cells · {(item.counts.excludedSquareMetres/1e6).toFixed(2)} km² excluded</Typography.Text>:null}
          <Typography.Text>{item.paused?'Progression paused at completion':'Progression continued'}</Typography.Text>
          <Space wrap><a href={item.href}>Open stage and map</a>
            {!item.read?<Button size="small" disabled={!online||busy} onClick={()=>void act(()=>scanningRequest('/v1/rockdev/notifications/read',{ids:[item.id]}))}>Mark read</Button>:null}
            {canAdmin&&plan?.paused&&item.pauseGeneration===plan.pauseGeneration?<Button size="small" disabled={!online||busy}
              onClick={()=>void act(()=>scanningRequest('/v1/rockdev/scanning-plan/resume',{requestId:crypto.randomUUID(),expectedGeneration:plan.pauseGeneration}))}>Resume progression</Button>:null}
          </Space>
        </Space>
      </List.Item>}/>
      <Space>{pageBefore?<Button disabled={!online||busy} onClick={()=>setPageBefore(undefined)}>Latest notifications</Button>:null}
        {before?<Button loading={busy} disabled={!online} onClick={()=>setPageBefore(before)}>Older notifications</Button>:null}</Space>
    </Drawer>
  </>;
}
