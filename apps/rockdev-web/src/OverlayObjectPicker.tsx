import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Input,Select,Space} from 'antd';
import type {OverlayFeature,OverlayLayer,OverlayLayerState,OverlayObjectPreview,ScanningSelection} from '@topomare/rockdev-contracts';
import {identifyOverlayObjects,previewOverlayObjects,searchOverlayObjects} from './overlay-api.js';
import {commandScanningSelection} from './scanning-selections-api.js';
import {useLanguage} from './language.js';

export type OverlayPickerContext={layers:readonly OverlayLayer[];states:readonly OverlayLayerState[];
  coordinate?:{point:[number,number];revision:number};picking:boolean;onPicking:(value:boolean)=>void;
  geologyRevision?:string;zoom?:number;onPreview:(preview:OverlayObjectPreview|undefined)=>void;onLocate:(point:[number,number])=>void};
type Props=OverlayPickerContext&{online:boolean;disabled:boolean;drafts:readonly ScanningSelection[];
  kind:'FRESH'|'MAINTENANCE';createDraft:(fallbackName:string)=>Promise<ScanningSelection>;onChanged:()=>Promise<void>};
const identity=(feature:OverlayFeature)=>JSON.stringify(feature.ref);
export function OverlayObjectPicker(props:Props){
  const {t,tm,dateLocale}=useLanguage();
  const [query,setQuery]=useState(''),[source,setSource]=useState<string>(),[cursor,setCursor]=useState<string|null>(null);
  const [results,setResults]=useState<OverlayFeature[]>([]),[chosen,setChosen]=useState<OverlayFeature[]>([]);
  const [targetId,setTargetId]=useState<string>(),[preview,setPreview]=useState<OverlayObjectPreview>();
  const [geology,setGeology]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState<string>(),[notice,setNotice]=useState<string>();
  const [expanded,setExpanded]=useState(false);
  const request=useRef<AbortController|undefined>(undefined),mounted=useRef(true),mutation=useRef(false);
  const target=props.drafts.find(d=>d.id===targetId),binding=JSON.stringify([chosen.map(c=>c.ref),targetId,target?.revision,props.kind]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;request.current?.abort();};},[]);
  useEffect(()=>{if(props.picking)setExpanded(true);},[props.picking]);
  useEffect(()=>{request.current?.abort();setPreview(undefined);props.onPreview(undefined);if(!mutation.current)setBusy(false);},[binding]);
  const run=async(work:(signal:AbortSignal)=>Promise<void>)=>{
    if(mutation.current)return;request.current?.abort();const controller=new AbortController();request.current=controller;
    setBusy(true);setError(undefined);setNotice(undefined);
    try{await work(controller.signal);}catch(e){if(!controller.signal.aborted&&mounted.current)setError(e instanceof Error?e.message:'Map object request failed');}
    finally{if(!controller.signal.aborted&&mounted.current)setBusy(false);}
  };
  const search=(next?:string)=>void run(async signal=>{
    const layer=props.layers.find(l=>l.id===source);
    const found=await searchOverlayObjects({q:query,...(source?{sourceId:source}:{}),...(layer?.snapshotId?{snapshotId:layer.snapshotId}:{}),...(next?{cursor:next}:{})},signal);
    if(signal.aborted)return;setResults(found.items);setCursor(found.nextCursor);
  });
  useEffect(()=>{
    if(!props.coordinate||!props.picking||!props.online)return;
    void run(async signal=>{
      const layers=props.layers.filter(l=>l.snapshotId&&props.states.some(s=>s.id===l.id&&s.visible)).map(l=>({sourceId:l.id,snapshotId:l.snapshotId!}));
      const found=await identifyOverlayObjects({coordinate:props.coordinate!.point,layers,
        pointToleranceMetres:Math.min(2000,8*78271.516964*Math.cos(props.coordinate!.point[1]*Math.PI/180)/2**(props.zoom??14)),
        ...(geology&&props.geologyRevision?{geologyRevision:props.geologyRevision}:{})},signal);
      if(signal.aborted)return;setResults(found.items);setCursor(null);
      if(!found.items.length)setNotice(t('No visible map objects at this point.'));
      else if(found.truncated)setNotice(t('More objects overlap here. Search by name to narrow the results.'));
    });
  },[props.coordinate?.revision]);
  const review=()=>void run(async signal=>{
    const value=await previewOverlayObjects({objects:chosen.map(c=>c.ref),kind:props.kind,
      ...(target?{selectionId:target.id,expectedRevision:target.revision}:{})},signal);
    if(signal.aborted)return;setPreview(value);props.onPreview(value);
  });
  const add=async()=>{
    if(!preview||mutation.current)return;mutation.current=true;request.current?.abort();setBusy(true);setError(undefined);
    try{
      const selected=target??await props.createDraft(chosen.map(c=>c.name).join(' + ').slice(0,200));
      if(!mounted.current)return;setTargetId(selected.id);
      const result=await commandScanningSelection({action:'ADD_OBJECTS',requestId:crypto.randomUUID(),selectionId:selected.id,
        expectedRevision:selected.revision,objects:preview.objects.map(o=>o.ref)});
      if(mounted.current){setNotice(t('Objects saved to draft. Review the cells, then queue the selection.'));setPreview(undefined);setChosen([]);props.onPreview(undefined);setTargetId(result.selection.id);}
    }catch(e){if(mounted.current)setError(e instanceof Error?e.message:'Could not add map objects');}
    finally{try{await props.onChanged();}catch(e){if(mounted.current)setError(e instanceof Error?e.message:'Could not refresh selections');}
      mutation.current=false;if(mounted.current)setBusy(false);}
  };
  const disabled=props.disabled||!props.online||busy;
  return <details className="overlay-object-picker" open={expanded} onToggle={event=>setExpanded(event.currentTarget.open)}>
    <summary>{t('Select map objects')}</summary><Space direction="vertical" style={{width:'100%'}}>
      <p>{t('Pick a protected area, forest or connected geological patch. Add adjacent patches to the same draft.')}</p>
      <Button type={props.picking?'primary':'default'} disabled={!props.online||props.disabled} onClick={()=>props.onPicking(!props.picking)}>{t(props.picking?'Finish picking objects':'Pick objects on map')}</Button>
      <Checkbox checked={geology} disabled={!props.geologyRevision} onChange={e=>setGeology(e.target.checked)}>{t('Include geological patches')}</Checkbox>
      <Select aria-label={t('Map layer')} allowClear placeholder={t('All available layers')} value={source} onChange={value=>{setSource(value);setResults([]);setCursor(null);}}
        options={props.layers.filter(l=>l.snapshotId).map(l=>({value:l.id,label:l.title}))}/>
      <Input.Search aria-label={t('Search map objects')} placeholder={t('Arrábida, Monsanto…')} value={query} maxLength={200}
        disabled={disabled} onChange={e=>setQuery(e.target.value)} onSearch={()=>search()} enterButton={t('Search')}/>
      {results.map(item=><div key={identity(item)}>
        <Checkbox checked={chosen.some(c=>identity(c)===identity(item))} disabled={disabled||!item.selectable||chosen.length>=32&&!chosen.some(c=>identity(c)===identity(item))}
          onChange={e=>setChosen(current=>e.target.checked?[...current,item]:current.filter(c=>identity(c)!==identity(item)))}>{item.name}</Checkbox>
        <small> {item.layerTitle}{item.designation?' · '+item.designation:''}</small>
        <Button size="small" type="link" onClick={()=>props.onLocate([(item.bounds[0]+item.bounds[2])/2,(item.bounds[1]+item.bounds[3])/2])}>{t('Locate')}</Button>
        <details><summary>{t('Source details')}</summary><a href={item.sourceUrl} target="_blank" rel="noreferrer">{t('Source')}</a>
          <small> · {item.acquiredAt.slice(0,10)}</small>
          {!item.selectable?<p>{t('Point objects can be inspected but cannot select scan cells.')}</p>:null}
          <dl>{Object.entries(item.properties).map(([key,value])=><div key={key}><dt>{key}</dt><dd>{typeof value==='object'?JSON.stringify(value):String(value??'')}</dd></div>)}</dl>
        </details>
      </div>)}
      {cursor?<Button disabled={disabled} onClick={()=>search(cursor)}>{t('More results')}</Button>:null}
      {chosen.length?<><strong>{t('{count} objects selected',{count:chosen.length})}</strong>
        {chosen.map(item=><div key={identity(item)}>{item.name} <Button size="small" disabled={disabled} onClick={()=>setChosen(c=>c.filter(v=>identity(v)!==identity(item)))}>{t('Remove')}</Button>
          <small>{item.layerTitle} · {item.acquiredAt.slice(0,10)}</small></div>)}
        <Select aria-label={t('Target draft')} value={targetId??'NEW'} disabled={disabled} onChange={value=>setTargetId(value==='NEW'?undefined:value)}
          options={[{value:'NEW',label:t('New draft with the filters above')},...props.drafts.map(d=>({value:d.id,label:d.name}))]}/>
        <Button disabled={disabled||!!targetId&&!target} onClick={review}>{t('Preview scan cells')}</Button>
        {preview?<><p>{t('{count} intersecting cells; {added} new cells.',{count:preview.cellCount.toLocaleString(dateLocale),added:preview.newCellCount.toLocaleString(dateLocale)})}</p>
          <p>{t('Whole 512 m mainland cells are selected. Geology and settlement filters apply when queued.')}</p>
          {preview.outsideMainland?<Alert type="info" message={t('These objects do not intersect mainland Portugal.')}/>:null}
          {preview.truncated?<small>{t('The map shows the first 200 preview cells; the count includes all cells.')}</small>:null}
          <Button type="primary" disabled={disabled||!preview.newCellCount} onClick={()=>void add()}>{t('Add objects to draft')}</Button></>:null}
      </>:null}
      {busy?<span role="status">{t('Loading…')}</span>:null}
      {error?<Alert type="error" message={tm(error)}/>:null}{notice?<Alert type="info" message={notice}/>:null}
    </Space>
  </details>;
}
