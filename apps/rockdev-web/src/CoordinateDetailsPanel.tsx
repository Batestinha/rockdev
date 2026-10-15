import {useEffect,useState,type ReactNode} from 'react';
import {Alert,Button,Space,Typography} from 'antd';
import type {IcnfIdentifyResponse,LandRecord} from '@topomare/rockdev-contracts';
import {WorkspacePanel} from './WorkspacePanel.js';
import {loadIcnfContext,loadLandContext,loadCadastralContext} from './coordinate-context-api.js';
import {useLanguage} from './language.js';
import type {MapCoordinate} from './map-distance.js';

function useDetails<T>(coordinate:MapCoordinate,online:boolean,read:(signal:AbortSignal)=>Promise<T>){
  const key=JSON.stringify(coordinate),[state,setState]=useState<{key:string;value?:T;error?:string;loading:boolean}>({key,loading:false}),[retry,setRetry]=useState(0);
  useEffect(()=>{
    if(!online){setState(s=>s.key===key?{...s,loading:false}:{key,loading:false,error:'Details unavailable offline'});return;}
    const controller=new AbortController();setState(s=>({key,loading:true,...(s.key===key&&s.value?{value:s.value}:{})}));
    void read(controller.signal).then(value=>{if(!controller.signal.aborted)setState({key,value,loading:false});})
      .catch(error=>{if(!controller.signal.aborted)setState(s=>({...s,loading:false,error:error instanceof Error?error.message:'Details unavailable'}));});
    return()=>controller.abort();
  // A section owns its retry and abort lifecycle; coordinates are the request identity.
  },[key,online,retry]);
  return {...(state.key===key?state:{key,loading:true}),retry:()=>setRetry(v=>v+1)};
}
function Section({title,loading,error,online,retry,children}:{title:string;loading:boolean;error?:string|undefined;online:boolean;retry:()=>void;children:ReactNode}){
  const {t}=useLanguage();return <section className="coordinate-detail-section"><Space><Typography.Title level={5}>{t(title)}</Typography.Title>
    <Button size="small" onClick={retry} disabled={!online||loading}>{t(error?'Retry':'Refresh')}</Button></Space>
    {loading?<p role="status">{t('Loading…')}</p>:null}{error?<Alert type="warning" message={error}/>:null}
    {!online?<small>{t('Offline · showing already loaded details where available')}</small>:null}{children}</section>;
}
function Properties({properties}:{properties:Record<string,unknown>}){
  const {t}=useLanguage();return <details><summary>{t('All source attributes')}</summary><dl>{Object.entries(properties).filter(([key])=>!key.startsWith('rockdev_')).map(([key,value])=>
    <div key={key}><dt>{key}</dt><dd>{typeof value==='string'?value:JSON.stringify(value)}</dd></div>)}</dl></details>;
}
function Evidence({record}:{record:LandRecord}){return <><small><a href={record.sourceUrl} target="_blank" rel="noreferrer">{record.source}</a> · {record.featureId} · {record.acquiredAt.slice(0,10)}</small>
  <Properties properties={record.properties}/></>;}
const ownershipLabels={COMMUNAL:'Communal',STATE:'State',MUNICIPAL:'Municipal',OTHER_INSTITUTIONAL:'Other institutional',PRIVATE_VERIFIED:'Private verified',UNKNOWN:'Unknown',CONFLICTING:'Conflicting evidence'};
const statusLabels:Record<string,string>={STALE:'Showing the last available edition',UNAVAILABLE:'Details unavailable',NO_MATCH:'No matching records in the available sources'};
export function CoordinateDetailsPanel({coordinate,online,onClose,geology,onRetryGeology}:{coordinate:MapCoordinate;online:boolean;onClose:()=>void;geology:ReactNode;onRetryGeology:()=>void}){
  const {t}=useLanguage(),icnf=useDetails(coordinate,online,signal=>loadIcnfContext({coordinate},signal)),
    classification=useDetails(coordinate,online,signal=>loadLandContext({coordinate,section:'classification'},signal)),
    ownership=useDetails(coordinate,online,signal=>loadLandContext({coordinate,section:'ownership'},signal)),
    parcels=useDetails(coordinate,online,signal=>loadCadastralContext({coordinate},signal));
  const [more,setMore]=useState<IcnfIdentifyResponse>(),[moreBusy,setMoreBusy]=useState(false),[moreError,setMoreError]=useState<string>();
  useEffect(()=>{setMore(undefined);setMoreError(undefined);},[coordinate,icnf.value]);
  const [page,setPage]=useState(0);
  useEffect(()=>{
    const data=more??icnf.value;if(!page||!data?.nextCursor||!online)return;const controller=new AbortController();setMoreBusy(true);setMoreError(undefined);
    void loadIcnfContext({coordinate,releaseId:data.releaseId,cursor:data.nextCursor},controller.signal).then(next=>{
      if(!controller.signal.aborted)setMore({...next,items:[...data.items,...next.items]});
    }).catch(e=>{if(!controller.signal.aborted)setMoreError(String(e));}).finally(()=>{if(!controller.signal.aborted)setMoreBusy(false);});return()=>controller.abort();
  },[page,coordinate,icnf.value,online]);
  const data=more??icnf.value,cos=classification.value?.classification,owner=ownership.value?.ownership;
  return <WorkspacePanel open className="coordinate-details-panel" title={t('Coordinate details')} onClose={onClose}>
    <Typography.Paragraph copyable>{coordinate[1].toFixed(6)}, {coordinate[0].toFixed(6)}</Typography.Paragraph>
    <Section title="Geology" loading={false} online={online} retry={onRetryGeology}>{geology}</Section>
    <Section title="ICNF" {...icnf} online={online}>
      {data?<>{statusLabels[data.status]?<p>{t(statusLabels[data.status]!)}</p>:null}
        {!data.items.length&&data.status!=='UNAVAILABLE'?<p>{t('No matching ICNF records in the available sources.')}</p>:null}
        {data.items.map(item=><article key={item.ref.kind==='SOURCE'?`${item.ref.sourceId}:${item.ref.featureId}`:item.name}>
          <strong>{item.name}</strong><p>{item.layerTitle}{item.designation?` · ${item.designation}`:''}</p>
          <small><a href={item.sourceUrl??undefined} target="_blank" rel="noreferrer">ICNF</a> · {item.acquiredAt.slice(0,10)}</small><Properties properties={item.properties}/>
        </article>)}<details><summary>{t('Source release')}</summary><p>{data.sources.length}/{data.expectedSources} {t('sources')}</p><small>{data.releaseId}</small>{data.sources.map(s=><p key={s.sourceId}>
          <a href={s.sourceUrl} target="_blank" rel="noreferrer">{s.title}</a> · {s.acquiredAt.slice(0,10)} · {t('Source date')}: {s.sourceDate??t('Not reported')}</p>)}</details>
        {data.nextCursor?<Button loading={moreBusy} disabled={!online} onClick={()=>setPage(v=>v+1)}>{t('More records')}</Button>:null}{moreError?<Alert type="warning" message={moreError}/>:null}
      </>:null}
    </Section>
    <Section title="Land classification" {...classification} online={online}>
      {cos?<>{statusLabels[cos.status]?<p>{t(statusLabels[cos.status]!)}</p>:null}<p>{t(cos.estimate==='LIKELY'?'Inculto likely':cos.estimate==='NOT_INDICATED'?'Not indicated as inculto':'Inculto uncertain')}</p>
        {cos.message?<small>{t(cos.message)}</small>:null}{cos.records.map(r=><article key={r.featureId}>
          <strong>{String(r.properties.cos25v1_n4_l??r.properties.cos25v1_n1_l??t('Not reported'))}</strong>
          <p>{String(r.properties.cos25v1_n4_c??r.properties.cos25v1_n1_c??'')}</p><Evidence record={r}/></article>)}
        <small>{t('Estimate from COS land cover, rule version 1. This does not establish fiscal or legal inculto status.')}</small></>:null}
    </Section>
    <Section title="Ownership and parcels" {...ownership} online={online}>
      {owner?<><p><strong>{t(ownershipLabels[owner.category])}</strong></p>{statusLabels[owner.status]?<p>{t(statusLabels[owner.status]!)}</p>:null}{owner.message?<small>{t(owner.message)}</small>:null}
        {owner.evidence.map(r=><article key={`${r.source}:${r.featureId}`}><p>{t(ownershipLabels[r.category])} · {r.rawValue??t('Not reported')}</p><Evidence record={r}/></article>)}</>:null}
      <small>{t('Coverage is incomplete. Ownership does not establish permission to access or climb.')}</small>
      <Section title="Cadastral parcels" {...parcels} online={online}>
        {parcels.value?<>{statusLabels[parcels.value.status]?<p>{t(statusLabels[parcels.value.status]!)}</p>:null}{parcels.value.message?<small>{t(parcels.value.message)}</small>:null}
          {parcels.value.status!=='UNAVAILABLE'?<p><small>{t('Last downloaded')}: {new Date(parcels.value.observedAt).toLocaleString()}</small></p>:null}
          {parcels.value.parcels.map(p=><article key={p.reference}><Typography.Paragraph copyable>{p.reference}</Typography.Paragraph><Properties properties={p.properties}/></article>)}
          <a href={parcels.value.viewerUrl} target="_blank" rel="noreferrer">{t('Open SNIC')}</a><p><small>{t('Parcel references identify mapped parcels; they do not identify or prove the legal owner.')}</small></p></>:null}
      </Section>
    </Section>
  </WorkspacePanel>;
}
