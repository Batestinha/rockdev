import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Segmented,Select,Space} from 'antd';
import type {OverlayFeature,OverlayLayer,OverlayLayerState,OverlayObjectPreview,ScanningSelection} from '@topomare/rockdev-contracts';
import {identifyDatasetItems,previewDatasetItems,searchDatasetItems} from './overlay-api.js';
import {commandScanningSelection} from './scanning-selections-api.js';
import type {MapPickInput} from './workspace-map-types.js';
import {useLanguage} from './language.js';

export type OverlayPickerContext={layers:readonly OverlayLayer[];states:readonly OverlayLayerState[];
  coordinate?:{point:[number,number];revision:number;input?:MapPickInput};picking:boolean;onPicking:(value:boolean)=>void;
  onEnableLayer:(id:string)=>void;geologyVisible?:boolean;geologyRevision?:string;zoom?:number;
  onPreview:(preview:OverlayObjectPreview|undefined)=>void;onLocate:(point:[number,number])=>void};
type Props=OverlayPickerContext&{online:boolean;disabled:boolean;drafts:readonly ScanningSelection[];
  onPendingCells?:(count:number|undefined)=>void;
  embedded?:boolean;onDraftReady?:(item:ScanningSelection)=>Promise<void>;kind:'FRESH'|'MAINTENANCE';createDraft:(fallbackName:string)=>Promise<ScanningSelection>;onChanged:()=>Promise<void>};
const identity=(feature:OverlayFeature)=>JSON.stringify(feature.ref);
const GEOLOGY='GEOLOGY';
type WholeDataset={sourceId:string;snapshotId:string;name:string};
export function OverlayObjectPicker(props:Props){
  const {t,tm,dateLocale}=useLanguage();
  const latest=useRef(props);latest.current=props;
  const [source,setSource]=useState<string>(),[query,setQuery]=useState(''),[itemsOpen,setItemsOpen]=useState(false);
  const [results,setResults]=useState<OverlayFeature[]>([]),[cursor,setCursor]=useState<string|null>(null),[searching,setSearching]=useState(false);
  const [chosen,setChosen]=useState<OverlayFeature[]>([]),[whole,setWhole]=useState<WholeDataset>();
  const [overlaps,setOverlaps]=useState<{items:OverlayFeature[];add:boolean}>(),[mapMode,setMapMode]=useState<'REPLACE'|'ADD'>('REPLACE');
  const [existing,setExisting]=useState(false),[targetId,setTargetId]=useState<string>();
  const [preview,setPreview]=useState<{binding:string;value:OverlayObjectPreview}>(),[previewing,setPreviewing]=useState(false);
  const [busy,setBusy]=useState(false),[identifying,setIdentifying]=useState(false),[expanded,setExpanded]=useState(true);
  const [error,setError]=useState<string>(),[searchError,setSearchError]=useState<string>(),[previewError,setPreviewError]=useState<string>(),[notice,setNotice]=useState<string>();
  const mounted=useRef(true),mutation=useRef(false),searchRequest=useRef<AbortController|undefined>(undefined);
  const recoveredDraft=useRef<ScanningSelection|undefined>(undefined);
  const pendingCommand=useRef<{binding:string;command:Parameters<typeof commandScanningSelection>[0]}|undefined>(undefined);
  const lastCoordinate=useRef(props.coordinate?.revision);
  useEffect(()=>{lastCoordinate.current=props.coordinate?.revision;},[props.picking,source]);
  const target=existing?props.drafts.find(d=>d.id===targetId):undefined,layer=props.layers.find(l=>l.id===source);
  const payload=whole?{wholeDataset:{sourceId:whole.sourceId,snapshotId:whole.snapshotId}}:{objects:chosen.map(c=>c.ref)};
  const binding=JSON.stringify([payload,existing,targetId,target?.revision,props.kind]);
  const available=props.layers.filter(l=>l.snapshotId&&l.selectable);
  const visible=available.filter(l=>props.states.some(s=>s.id===l.id&&s.visible));
  const hasVisible=visible.length>0||!!(props.geologyVisible&&props.geologyRevision);
  const disabled=props.disabled||!props.online||busy;
  const validPreview=preview?.binding===binding?preview.value:undefined;
  const hasSelection=!!whole||chosen.length>0;
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;searchRequest.current?.abort();latest.current.onPicking(false);latest.current.onPreview(undefined);};},[]);
  useEffect(()=>{
    if(!props.picking)return;setExpanded(true);setMapMode('REPLACE');
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){latest.current.onPicking(false);setOverlaps(undefined);}};
    window.addEventListener('keydown',escape);return()=>window.removeEventListener('keydown',escape);
  },[props.picking]);
  useEffect(()=>{
    setOverlaps(undefined);
    if(props.picking&&source)latest.current.onEnableLayer(source===GEOLOGY?'lneg-rock-types':source);
  },[source,props.picking]);
  useEffect(()=>{if(props.picking&&(props.disabled||!props.online))props.onPicking(false);},[props.disabled,props.online,props.picking]);
  // Search and preview have independent cancellation: typing cannot cancel a cell preview.
  const fetchItems=async(next?:string)=>{
    searchRequest.current?.abort();const controller=new AbortController();searchRequest.current=controller;
    setSearching(true);setSearchError(undefined);
    try{
      const found=await searchDatasetItems({q:query,...(source?{sourceId:source}:{}),
        ...(layer?.snapshotId?{snapshotId:layer.snapshotId}:{}),...(next?{cursor:next}:{})},controller.signal);
      if(controller.signal.aborted)return;
      setResults(current=>next?[...new Map([...current,...found.items].map(item=>[identity(item),item])).values()]:found.items);setCursor(found.nextCursor);
    }catch(e){if(!controller.signal.aborted&&mounted.current)setSearchError(e instanceof Error?e.message:'Map object request failed');}
    finally{if(!controller.signal.aborted&&mounted.current)setSearching(false);}
  };
  useEffect(()=>{
    searchRequest.current?.abort();setResults([]);setCursor(null);setSearching(false);setSearchError(undefined);
    if(!itemsOpen||!props.online||source===GEOLOGY)return;
    const timer=setTimeout(()=>void fetchItems(),query?200:0);
    return()=>{clearTimeout(timer);searchRequest.current?.abort();};
  },[itemsOpen,query,source,layer?.snapshotId,props.online]);
  const selectItems=(items:OverlayFeature[])=>{
    if(items.length>32){setNotice(t('Select up to 32 items at a time.'));return;}
    setChosen(items);setWhole(undefined);setNotice(undefined);setError(undefined);
    for(const item of items)latest.current.onEnableLayer(item.ref.kind==='SOURCE'?item.ref.sourceId:'lneg-rock-types');
  };
  const pick=(item:OverlayFeature,add:boolean)=>{
    selectItems(add?[...new Map([...chosen,item].map(value=>[identity(value),value])).values()]:[item]);setOverlaps(undefined);
  };
  useEffect(()=>{
    if(!props.coordinate||!props.picking||disabled||lastCoordinate.current===props.coordinate.revision)return;
    lastCoordinate.current=props.coordinate.revision;
    const controller=new AbortController(),coordinate=props.coordinate;
    const layers=(source===GEOLOGY?[]:source?available.filter(l=>l.id===source):visible).map(l=>({sourceId:l.id,snapshotId:l.snapshotId!}));
    const geology=props.geologyRevision&&(source===GEOLOGY||!source&&props.geologyVisible);
    if(!layers.length&&!geology){setNotice(t('Turn on a dataset overlay, or choose a dataset first.'));return;}
    setIdentifying(true);setError(undefined);setNotice(undefined);setOverlaps(undefined);
    const add=!!coordinate.input?.ctrlKey||!!coordinate.input?.metaKey||coordinate.input?.pointerType==='touch'&&mapMode==='ADD';
    void identifyDatasetItems({coordinate:coordinate.point,layers,
      pointToleranceMetres:Math.min(2000,8*78271.516964*Math.cos(coordinate.point[1]*Math.PI/180)/2**(props.zoom??14)),
      ...(geology?{geologyRevision:props.geologyRevision}:{})},controller.signal).then(found=>{
      if(controller.signal.aborted)return;
      const selectable=found.items.filter(item=>item.selectable);
      if(!selectable.length)setNotice(t('No selectable dataset items at this point.'));
      else if(selectable.length===1&&!found.truncated)pick(selectable[0]!,add);
      else {setOverlaps({items:selectable,add});if(found.truncated)setNotice(t('More objects overlap here. Search by name to narrow the results.'));}
    }).catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:'Map object request failed');})
      .finally(()=>{if(!controller.signal.aborted)setIdentifying(false);});
    return()=>{controller.abort();setIdentifying(false);};
    // A new coordinate is the only selection trigger. Changing filters or mode must not replay a click.
  },[props.coordinate?.revision,props.picking,source,disabled]);
  useEffect(()=>{
    const controller=new AbortController();setPreview(undefined);setPreviewError(undefined);latest.current.onPreview(undefined);setPreviewing(false);
    if(!hasSelection||!props.online||existing&&!target)return;
    setPreviewing(true);
    void previewDatasetItems({...payload,cellLimit:5000,kind:props.kind,...(target?{selectionId:target.id,expectedRevision:target.revision}:{})},controller.signal).then(value=>{
      if(controller.signal.aborted)return;setPreview({binding,value});latest.current.onPreview(value);
    }).catch(e=>{if(!controller.signal.aborted)setPreviewError(e instanceof Error?e.message:'Map object request failed');})
      .finally(()=>{if(!controller.signal.aborted)setPreviewing(false);});
    return()=>controller.abort();
  },[binding,props.online]);
  useEffect(()=>{latest.current.onPendingCells?.(validPreview?.cellCount);},[validPreview?.cellCount]);
  const save=async()=>{
    if(!validPreview||mutation.current||existing&&!target)return;
    mutation.current=true;setBusy(true);setError(undefined);
    try{
      const selected=target??recoveredDraft.current??await props.createDraft(whole?.name??chosen.map(c=>c.name).join(' + ').slice(0,200));
      if(!target)recoveredDraft.current=selected;
      // Keep the exact command on retry, including its idempotency key and pinned objects.
      if(pendingCommand.current?.binding!==binding)pendingCommand.current={binding,command:{
        requestId:crypto.randomUUID(),selectionId:selected.id,expectedRevision:selected.revision,
        ...(whole?{action:'ADD_SOURCE',snapshotId:whole.snapshotId}:
          {action:'ADD_OBJECTS',objects:chosen.map(c=>c.ref)})}};
      const saved=await commandScanningSelection(pendingCommand.current.command);
      await props.onDraftReady?.(saved.selection);
      recoveredDraft.current=undefined;pendingCommand.current=undefined;
      if(mounted.current){setChosen([]);setWhole(undefined);setPreview(undefined);props.onPreview(undefined);
        props.onPicking(false);if(!props.embedded)setNotice(t('Items saved to draft. Review the cells, then queue the selection.'));}
    }catch(e){if(mounted.current)setError(e instanceof Error?e.message:'Could not add map objects');}
    finally{try{await props.onChanged();}catch(e){if(mounted.current)setError(e instanceof Error?e.message:'Could not refresh selections');}
      mutation.current=false;if(mounted.current)setBusy(false);}
  };
  const options=[...new Map([...chosen,...results].map(item=>[identity(item),item])).values()];
  const useCells=<Button type="primary" disabled={disabled||previewing||!validPreview?.newCellCount} onClick={()=>void save()}>{t(props.embedded?'Use these cells':existing?'Add to draft':'Save as new draft')}</Button>;
  return <details className="overlay-object-picker" open={expanded} onToggle={event=>setExpanded(event.currentTarget.open)}>
    <summary>{t('Select from datasets')}</summary><Space direction="vertical" style={{width:'100%'}}>
      {props.embedded&&hasSelection?<div className="dataset-cell-preview-action">{useCells}<small>{t('Add the previewed cells, then remove any cells you do not want before queueing.')}</small></div>:null}
      <label>{t('Dataset (optional)')}
        <Select style={{width:'100%'}} aria-label={t('Dataset')} showSearch optionFilterProp="label" allowClear
          placeholder={t('All datasets')} value={source} disabled={disabled} onChange={value=>{setSource(value);setQuery('');setOverlaps(undefined);}}
          options={[{value:'',label:t('All datasets')},...available.map(l=>({value:l.id,label:l.title})),
            ...(props.geologyRevision?[{value:GEOLOGY,label:t('Rock types — select on map')}]:[])]}/>
      </label>
      {source===GEOLOGY?<p>{t('Choose a connected geological patch on the map. Geological patches are not listed by name.')}</p>:
        <label>{t('Items')}
          <Select style={{width:'100%'}} aria-label={t('Dataset items')} mode="multiple" showSearch filterOption={false} disabled={disabled}
            placeholder={t('Search or browse items from all datasets')} value={chosen.map(identity)} searchValue={query}
            onSearch={setQuery} onDropdownVisibleChange={setItemsOpen} loading={searching}
            onChange={(values:string[])=>selectItems(values.map(value=>options.find(item=>identity(item)===value)!).filter(Boolean))}
            options={options.map(item=>({value:identity(item),label:`${item.name} — ${item.layerTitle}`,disabled:!item.selectable}))}
            onPopupScroll={event=>{const el=event.currentTarget;if(cursor&&!searching&&el.scrollTop+el.clientHeight>=el.scrollHeight-24)void fetchItems(cursor);}}
            dropdownRender={menu=><>{menu}{cursor?<Button block type="link" loading={searching} onMouseDown={event=>event.preventDefault()} onClick={()=>void fetchItems(cursor)}>{t('More results')}</Button>:null}</>}/>
        </label>}
      <Space wrap><Button type={props.picking?'primary':'default'} disabled={disabled||!props.picking&&!source&&!hasVisible}
        onClick={()=>{setOverlaps(undefined);props.onPicking(!props.picking);}}>{t(props.picking?'Done':'Choose on map')}</Button>
        {props.picking?<Segmented aria-label={t('Touch map selection')} value={mapMode} onChange={setMapMode}
          options={[{value:'REPLACE',label:t('Replace')},{value:'ADD',label:t('Add')}]}/>:null}</Space>
      {!source&&!hasVisible?<small>{t('Turn on a dataset overlay, or choose a dataset first.')}</small>:null}
      {props.picking?<small>{t('Click replaces the selection; Ctrl-click adds. On touch screens, use Replace or Add. Escape finishes picking.')}</small>:null}
      {overlaps?<div aria-label={t('Overlapping items')}><strong>{t('Choose an item at this point')}</strong>
        {overlaps.items.map(item=><Button key={identity(item)} block disabled={disabled} onClick={()=>pick(item,overlaps.add)}>{item.name} — {item.layerTitle}</Button>)}
      </div>:null}
      {layer?.snapshotId&&layer.selectable?<Button type="link" disabled={disabled} onClick={()=>{
        setWhole({sourceId:layer.id,snapshotId:layer.snapshotId!,name:layer.title});setChosen([]);setNotice(undefined);props.onEnableLayer(layer.id);
      }}>{t('Select whole dataset')}</Button>:null}
      {whole?<div>{t('Whole dataset: {name}',{name:whole.name})} <Button size="small" disabled={disabled} onClick={()=>setWhole(undefined)}>{t('Remove')}</Button></div>:null}
      {chosen.length?<><strong>{t('{count} objects selected',{count:chosen.length})}</strong>
        {chosen.map(item=><div key={identity(item)}>{item.name} <small>— {item.layerTitle}</small>
          <Space><Button type="link" size="small" onClick={()=>props.onLocate([(item.bounds[0]+item.bounds[2])/2,(item.bounds[1]+item.bounds[3])/2])}>{t('Locate')}</Button>
            <Button size="small" disabled={disabled} onClick={()=>selectItems(chosen.filter(v=>identity(v)!==identity(item)))}>{t('Remove')}</Button></Space>
          <details><summary>{t('Source details')}</summary>{item.sourceUrl?<a href={item.sourceUrl} target="_blank" rel="noreferrer">{t('Source')}</a>:null}
            <small> {item.acquiredAt.slice(0,10)}</small><dl>{Object.entries(item.properties).map(([key,value])=><div key={key}><dt>{key}</dt><dd>{typeof value==='object'?JSON.stringify(value):String(value??'')}</dd></div>)}</dl>
          </details>
        </div>)}</>:null}
      {hasSelection?<>
        {existing?<Select aria-label={t('Target draft')} placeholder={t('Choose a draft')} value={targetId} disabled={disabled} onChange={setTargetId}
          options={props.drafts.map(d=>({value:d.id,label:d.name}))}/>:null}
        {validPreview?<><p>{t('{count} intersecting cells; {added} new cells.',{count:validPreview.cellCount.toLocaleString(dateLocale),added:validPreview.newCellCount.toLocaleString(dateLocale)})}</p>
          <small>{t('Whole 512 m mainland cells are selected. Geology and settlement filters apply when queued.')}</small>
          {validPreview.outsideMainland?<Alert type="info" message={t('These objects do not intersect mainland Portugal.')}/>:null}
          {validPreview.truncated?<small>{t('This area is too large to preview its full grid. Use these cells to load and edit the complete selection.')}</small>:null}
        </>:null}
        <Space wrap>{!props.embedded?useCells:null}
          {!props.embedded?<Button disabled={disabled||!existing&&!props.drafts.length||!!recoveredDraft.current} type="link" onClick={()=>setExisting(!existing)}>{t(existing?'Use a new draft':'Add to existing draft')}</Button>:null}</Space>
      </>:null}
      {previewing||identifying||busy?<span role="status">{t('Loading…')}</span>:null}
      {error||searchError||previewError?<Alert type="error" message={tm(error??searchError??previewError!)}/>:null}
      {notice?<Alert type="info" message={notice}/>:null}
    </Space>
  </details>;
}
