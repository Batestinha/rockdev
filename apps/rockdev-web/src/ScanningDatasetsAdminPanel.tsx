import {LandDatasetsAdminPanel} from './LandDatasetsAdminPanel.js';
import {DatasetRefreshAdminPanel} from './DatasetRefreshAdminPanel.js';
import {overlayRequest} from './overlay-api.js';
import {useCallback,useEffect,useRef,useState} from 'react';
import {Alert,Button,Input,InputNumber,Select,Space,Switch,Typography} from 'antd';
import type {ScanningSourcePackage} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
import {readScanningSourceFile} from './scanning-source-file.js';
import {completeScanningSourceRefresh,configureScanningSource,failScanningSourceRefresh,loadScanningSources,requestScanningSourceRefresh} from './scanning-selections-api.js';

export function ScanningDatasetsAdminPanel({online,active,onChanged}:{online:boolean;active:boolean;onChanged:()=>void}){
  const {t,tm}=useLanguage();
  const [sources,setSources]=useState<Awaited<ReturnType<typeof loadScanningSources>>>();
  const [error,setError]=useState<string>(),[notice,setNotice]=useState<string>(),[busy,setBusy]=useState(false);
  const [editingSource,setEditingSource]=useState<ScanningSourcePackage>(),[sourceLabel,setSourceLabel]=useState(''),[sourceKey,setSourceKey]=useState(''),[adapterKey,setAdapterKey]=useState('geojson-file');
  const [sourceConfig,setSourceConfig]=useState<Record<string,unknown>>({}),[sourceEnabled,setSourceEnabled]=useState(true);
  const [refreshDays,setRefreshDays]=useState(30),[sourceFile,setSourceFile]=useState<File>();
  const fileInput=useRef<HTMLInputElement>(null),running=useRef(false),mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const refresh=useCallback(async(signal?:AbortSignal)=>{const value=await loadScanningSources(signal);if(mounted.current&&!signal?.aborted)setSources(value);},[]);
  useEffect(()=>{if(!online||!active)return;const controller=new AbortController();
    const load=()=>{if(!running.current)void refresh(controller.signal).catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Could not load datasets');});};
    load();const timer=setInterval(load,15000);return()=>{controller.abort();clearInterval(timer);};
  },[online,active,refresh]);
  const run=async(work:()=>Promise<unknown>)=>{
    if(!online||running.current)return;running.current=true;setBusy(true);setError(undefined);setNotice(undefined);
    try{await work();if(mounted.current){await refresh();onChanged();}}
    catch(e){if(mounted.current)setError(e instanceof Error?e.message:'Could not update dataset');}
    finally{running.current=false;if(mounted.current)setBusy(false);}
  };
  const adapter=sources?.adapters.find(item=>item.key===adapterKey);
  const clearSourceEditor=()=>{setEditingSource(undefined);setSourceLabel('');setSourceKey('');setAdapterKey('geojson-file');setSourceConfig({});setRefreshDays(30);setSourceEnabled(true);};
  const editSource=(source:ScanningSourcePackage)=>{
    setEditingSource(source);setSourceLabel(source.label);setSourceKey(source.key);setAdapterKey(source.adapter.key);
    setSourceConfig(source.adapter.config);setRefreshDays(source.refreshDays);setSourceEnabled(source.enabled);
  };
  const configureSource=()=>void run(async()=>{
    if(!adapter)return;
    await configureScanningSource({requestId:crypto.randomUUID(),expectedRevision:editingSource?.revision??0,id:editingSource?.id??crypto.randomUUID(),
      key:sourceKey,label:sourceLabel,adapter:{key:adapter.key,kind:adapter.kind,config:sourceConfig},refreshDays,enabled:sourceEnabled});
    clearSourceEditor();setNotice(t('Source package saved.'));
  });
  const refreshSource=(source:ScanningSourcePackage)=>void run(async()=>{
    const capability=sources?.adapters.find(item=>item.key===source.adapter.key);
    if(capability?.mode!=='UPLOAD'){
      await requestScanningSourceRefresh({requestId:crypto.randomUUID(),sourceId:source.id,expectedRevision:source.revision,reason:'ON_DEMAND'});
      setNotice(t('{value1} refresh queued for its {value2} adapter.',{value1:source.label,value2:source.adapter.key}));return;
    }
    if(!sourceFile)return;
    const file=sourceFile,imported=await readScanningSourceFile(file,source.adapter.config);
    const snapshot=await requestScanningSourceRefresh({requestId:crypto.randomUUID(),sourceId:source.id,expectedRevision:source.revision,reason:'ON_DEMAND'}) as {snapshotId:string};
    try{await completeScanningSourceRefresh({requestId:crypto.randomUUID(),snapshotId:snapshot.snapshotId,...imported});}
    catch(caught){
      await failScanningSourceRefresh({requestId:crypto.randomUUID(),snapshotId:snapshot.snapshotId,
        failure:String(caught instanceof Error?caught.message:caught).slice(0,2000)}).catch(()=>undefined);throw caught;
    }
    setSourceFile(undefined);if(fileInput.current)fileInput.current.value='';
    setNotice(t('{value1} refreshed from {value2}; existing selections remain pinned to their reviewed snapshot.',{value1:source.label,value2:file.name}));
  });
  const disabled=!online||busy;
  return <section className="scanning-datasets-admin" aria-label={t('Dataset administration')}>
      <DatasetRefreshAdminPanel online={online} active={active}/>
      <LandDatasetsAdminPanel online={online} active={active}/>
      {sources&&sources.sources.filter(source=>source.key.startsWith('icnf.')).length<18?
        <Button disabled={disabled} onClick={()=>void run(()=>overlayRequest('/install-icnf',{}))}>{t('Set up ICNF layers')}</Button>:null}
      <Space direction="vertical" style={{width:'100%'}}>
        <Input aria-label={t('Source label')} placeholder={t('Dataset label')} value={sourceLabel} maxLength={200} onChange={event=>setSourceLabel(event.target.value)}/>
        <Input aria-label={t('Source key')} placeholder="stable.source.key" value={sourceKey} maxLength={120} onChange={event=>setSourceKey(event.target.value)}/>
        <Select aria-label={t('Source format')} value={adapterKey} onChange={key=>{setAdapterKey(key);setSourceConfig({});}}
          options={(sources?.adapters??[]).map(capability=>({value:capability.key,label:t(capability.label)}))}/>
        {adapter?.fields.map(field=><Input key={field.key} aria-label={t(field.label)} placeholder={t(field.label)+(field.required?' *':'')}
          type={field.format==='URL'?'url':'text'} value={String(sourceConfig[field.key]??'')} maxLength={field.format==='URL'?4000:200}
          onChange={event=>setSourceConfig(current=>{const next={...current};if(event.target.value)next[field.key]=event.target.value;else delete next[field.key];return next;})}/>)}
        <Typography.Text type="secondary">{t('Use GeoJSON feature IDs, or choose a stable ID field. Array positions are never used as identities.')}</Typography.Text>
        <label>{t('Refresh interval (days)')} <InputNumber min={1} max={3650} value={refreshDays} onChange={value=>setRefreshDays(value??30)}/></label>
        <label><Switch checked={sourceEnabled} onChange={setSourceEnabled}/> {t('Source enabled')}</label>
        <Space><Button disabled={disabled||!sourceLabel.trim()||!sourceKey.trim()||!adapter||adapter.fields.some(field=>field.required&&!String(sourceConfig[field.key]??'').trim())}
          onClick={configureSource}>{t(editingSource?'Save source changes':'Register source package')}</Button>
          {editingSource?<Button disabled={busy} onClick={clearSourceEditor}>{t('Cancel edit')}</Button>:null}</Space>
      </Space>
      <hr/>
      <input ref={fileInput} aria-label={t('Structured GeoJSON snapshot')} type="file" accept="application/geo+json,application/json,.geojson,.json"
        disabled={disabled} onChange={event=>setSourceFile(event.target.files?.[0])}/>
      {(sources?.sources??[]).map(source=>{
        const upload=sources?.adapters.find(capability=>capability.key===source.adapter.key)?.mode==='UPLOAD';
        return <div key={source.id} className="discovery-work-row"><span>{source.label} · {t('Every {count} days',{count:source.refreshDays})} · {t(source.refreshState)}</span>
          <Space wrap><Button size="small" disabled={disabled||!source.enabled||!!source.pendingSnapshotId||(upload&&!sourceFile)} onClick={()=>refreshSource(source)}>{t('Refresh now')}</Button>
            <Button size="small" disabled={disabled} onClick={()=>editSource(source)}>{t('Edit source')}</Button>
            {upload&&source.pendingSnapshotId?<Button size="small" disabled={disabled} onClick={()=>void run(()=>failScanningSourceRefresh({
              requestId:crypto.randomUUID(),snapshotId:source.pendingSnapshotId,failure:'Upload cancelled by administrator'}))}>{t('Discard incomplete upload')}</Button>:null}</Space>
        </div>;
      })}
    {notice?<Alert type="success" message={notice}/>:null}
    {error?<Alert type="error" message={tm(error)}/>:null}
  </section>;
}
