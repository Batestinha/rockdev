import {useEffect,useState} from 'react';
import {Alert,Button,Table,Tag} from 'antd';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {DatasetRefreshStatusSchema,type DatasetRefreshSource} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
const states:Record<string,string>={CURRENT:'Current',DUE:'Due',QUEUED:'Queued',CHECKING:'Checking',BUILDING:'Building',READY:'Ready to publish',PUBLISHING:'Publishing',FAILED:'Failed',DEFERRED:'Waiting for resources',DISABLED:'Disabled',MANUAL:'Manual upload'};

export function DatasetRefreshAdminPanel({online,active}:{online:boolean;active:boolean}){
  const {t,tm}=useLanguage(),[sources,setSources]=useState<DatasetRefreshSource[]>([]),[error,setError]=useState<string>(),[busy,setBusy]=useState<string>();
  const [revision,setRevision]=useState(0);
  useEffect(()=>{if(!online||!active)return;const controller=new AbortController();let loading=false;
    const load=async()=>{if(loading)return;loading=true;try{
      const r=await apiRequest('/v1/rockdev/dataset-refresh',{signal:controller.signal});if(!r.ok)throw Error('Could not load dataset refresh status');
      const data=DatasetRefreshStatusSchema.parse(await r.json());if(!controller.signal.aborted){setSources(data.sources);setError(undefined);}
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:String(e));}finally{loading=false;}};
    void load();const timer=setInterval(()=>void load(),15000);return()=>{controller.abort();clearInterval(timer);};
  },[active,online,revision]);
  const date=(value:string|null)=>value?new Date(value).toLocaleString():t('Unknown');
  return <section aria-label={t('Dataset refresh schedules')}><h4>{t('Dataset refresh schedules')}</h4>
    <p>{t('Checks look for new source data. Published dates describe the source; imported dates describe the version available in Rockdev.')}</p>
    {error?<Alert type="error" message={tm(error)}/>:null}
    <Table<DatasetRefreshSource> rowKey="key" dataSource={sources} pagination={false} size="small" scroll={{x:950}} columns={[
      {title:t('Dataset'),dataIndex:'title'},
      {title:t('Check interval'),render:(_,s)=>s.intervalDays?t('Every {count} days',{count:s.intervalDays}):t('Manual upload')},
      {title:t('Status'),render:(_,s)=><><Tag color={s.state==='FAILED'?'error':s.state==='CURRENT'?'success':'default'}>{t(states[s.state]??s.state)}</Tag>{s.failure||s.deferredReason?<p>{s.failure??s.deferredReason}</p>:null}</>},
      {title:t('Source published'),render:(_,s)=>s.sourcePublishedAt??t('Unknown')},
      {title:t('Last checked'),render:(_,s)=>date(s.lastCheckedAt)},
      {title:t('Last imported'),render:(_,s)=>date(s.lastImportedAt)},
      {title:t('Next check'),render:(_,s)=>s.state==='MANUAL'?t('Manual upload'):date(s.nextCheckAt)},
      {title:t('Actions'),render:(_,s)=><Button size="small" loading={busy===s.key} disabled={!online||!!busy||!s.enabled||s.state==='MANUAL'||s.key==='dgt-catalog'} onClick={()=>{
        setBusy(s.key);void apiRequest(`/v1/rockdev/dataset-refresh/${encodeURIComponent(s.key)}/check`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({requestId:crypto.randomUUID()})})
          .then(r=>{if(!r.ok)throw Error('Could not queue dataset check');setRevision(v=>v+1);}).catch(e=>setError(String(e))).finally(()=>setBusy(undefined));
      }}>{t('Check now')}</Button>},
    ]}/>
  </section>;
}
