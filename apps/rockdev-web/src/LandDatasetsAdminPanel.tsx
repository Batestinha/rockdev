import { Alert, Button } from "@topomare/ui";
import {useEffect,useState} from 'react';

import {coordinateRequest,loadLandDatasets} from './coordinate-context-api.js';
import {useLanguage} from './language.js';
export function LandDatasetsAdminPanel({online,active}:{online:boolean;active:boolean}){
  const {t}=useLanguage(),[data,setData]=useState<Awaited<ReturnType<typeof loadLandDatasets>>>(),[error,setError]=useState<string>(),[revision,setRevision]=useState(0),[busy,setBusy]=useState(false);
  useEffect(()=>{if(!active||!online)return;const controller=new AbortController();
    const load=()=>void loadLandDatasets(controller.signal).then(r=>{if(!controller.signal.aborted){setData(r);setError(undefined);}}).catch(e=>{if(!controller.signal.aborted)setError(String(e));});
    load();const timer=setInterval(load,15000);return()=>{controller.abort();clearInterval(timer);};
  },[active,online,revision]);
  return <section><h4>{t('Land context datasets')}</h4>{error?<Alert tone="error" title={error} />:null}
    {data?.sources.map(s=><article key={s.key}><strong>{s.title}</strong><p>{t(s.state)}{s.release?` · ${s.release.featureCount.toLocaleString()} · ${s.release.acquiredAt.slice(0,10)}`:''}</p>
      {s.nextRefreshAt?<p>{t('Next refresh')}: {new Date(s.nextRefreshAt).toLocaleString()}</p>:null}{s.failure?<small>{s.failure}</small>:null}<Button disabled={!online||busy||s.state==='BUILDING'||s.state==='PENDING'} onClick={()=>{
        setBusy(true);void coordinateRequest('land-datasets/refresh',{key:s.key},undefined,2).then(()=>setRevision(v=>v+1)).catch(e=>setError(String(e))).finally(()=>setBusy(false));
      }}>{t(s.state==='UNCONFIGURED'?'Acquire dataset':'Refresh dataset')}</Button></article>)}
  </section>;
}
