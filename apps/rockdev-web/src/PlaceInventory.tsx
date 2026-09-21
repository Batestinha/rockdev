import {useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {Alert,Button,Checkbox,Collapse,Empty,InputNumber,Select,Skeleton,Space,Table,Tag,Typography} from 'antd';
import type {GeologyContextResponse,PlaceCharacteristicFilter,RockdevPlaceInventoryItem,RockdevPlaceInventoryQuery,RockdevPlaceKind,RockdevPlaceLifecycle,RockdevPlaceV5} from '@topomare/rockdev-contracts';
import {loadPlaceInventory} from './place-api.js';
import {loadGeologyContext} from './geology-context-api.js';
import {loadActorLabels} from './actor-labels-api.js';
import {inventoryCoordinate,inventoryGeology,inventoryProvenance} from './inventory-row-model.js';
import {inventorySections,inventoryTrail,offlineInventory} from './place-inventory-model.js';
import {candidatePresentation,candidateStatusPresentation,lifecyclePresentation} from './presentation-registry.js';
import {CharacteristicTags} from './TopoProblemDetails.js';

type InventoryKind=RockdevPlaceKind|'LOW_CLIFF'|'CLIFF_TO_APRON';
async function inventoryPage(input:RockdevPlaceInventoryQuery,signal?:AbortSignal){
  let page=await loadPlaceInventory(input,signal);
  // Older excluded identities can occupy a raw batch; advance a few bounded
  // batches before asking the reader to press Load more.
  for(let i=0;i<4&&page.entries.length===0&&page.nextCursor;i++)
    page=await loadPlaceInventory({...input,cursor:page.nextCursor},signal);
  return page;
}
export function PlaceInventory({online,offlinePlaces,query,kind,lifecycle,includeArchived,refreshVersion,onKind,onLifecycle,onArchived,onSelectPlace,onSelectCandidate,onViewPlace,onViewCandidate,geographicResults}:{
  online:boolean;query:string;kind?:InventoryKind;lifecycle?:RockdevPlaceLifecycle|'UNREVIEWED'|'ARCHIVED';includeArchived:boolean;refreshVersion:number;
  offlinePlaces:RockdevPlaceV5[];
  geographicResults?:ReactNode;
  onKind:(kind:InventoryKind|undefined)=>void;onLifecycle:(stage:RockdevPlaceLifecycle|'UNREVIEWED'|'ARCHIVED'|undefined)=>void;onArchived:(value:boolean)=>void;
  onSelectPlace:(id:string)=>void;onSelectCandidate:(id:string)=>void;
  onViewPlace:(entry:Extract<RockdevPlaceInventoryItem,{recordType:'PLACE'}>)=>void;
  onViewCandidate:(entry:Extract<RockdevPlaceInventoryItem,{recordType:'CANDIDATE'}>)=>void;
}) {
  const [entries,setEntries]=useState<RockdevPlaceInventoryItem[]>(),[error,setError]=useState<string>(),[nextCursor,setNextCursor]=useState<string|null>(null);
  const [loadingMore,setLoadingMore]=useState(false);
  const [retry,setRetry]=useState(0);
  const [geologyByEntry,setGeologyByEntry]=useState<Map<string,GeologyContextResponse['samples'][number]>>(new Map());
  const [geologyLoading,setGeologyLoading]=useState(false),[geologyError,setGeologyError]=useState<string>();
  const [actorNames,setActorNames]=useState<Map<string,string>>(new Map());
  const [tideOnly,setTideOnly]=useState(false),[usableTideHeight,setUsableTideHeight]=useState<number>();
  const characteristicFilters=useMemo<PlaceCharacteristicFilter[]>(()=>tideOnly?[{key:'TIDE_DEPENDENT',
    ...(usableTideHeight!==undefined?{usableAtHeightMetres:usableTideHeight}:{})}]:[],[tideOnly,usableTideHeight]);
  const currentQuery=useRef(0);
  useEffect(()=>{currentQuery.current++;if(!online){setEntries(offlineInventory(offlinePlaces,query,kind,lifecycle,characteristicFilters));setNextCursor(null);setError(undefined);return;}
    const controller=new AbortController();setEntries(undefined);setNextCursor(null);setError(undefined);
    void inventoryPage({q:query,kind,lifecycle,includeArchived,includeCandidates:true,limit:500,characteristicFilters},controller.signal)
      .then(page=>{if(!controller.signal.aborted){setEntries(page.entries);setNextCursor(page.nextCursor);}})
      .catch(caught=>{if(!controller.signal.aborted)setError(caught instanceof Error?caught.message:'Could not load places');});
    return()=>controller.abort();},[online,offlinePlaces,query,kind,lifecycle,includeArchived,characteristicFilters,refreshVersion,retry]);
  useEffect(()=>{setGeologyByEntry(new Map());setGeologyError(undefined);setGeologyLoading(false);
    if(!online||!entries?.length)return;
    const located=entries.flatMap(entry=>entry.location?[{key:entry.recordType==='PLACE'?`place:${entry.placeId}`:`candidate:${entry.objectId}`,
      coordinate:entry.location.coordinates}]:[]);
    if(!located.length)return;
    const controller=new AbortController();setGeologyLoading(true);
    void Promise.all(Array.from({length:Math.ceil(located.length/100)},(_,index)=>located.slice(index*100,(index+1)*100))
      .map(async batch=>({batch,response:await loadGeologyContext(batch.map(item=>item.coordinate),controller.signal)})))
      .then(results=>{if(controller.signal.aborted)return;const mapped=new Map<string,GeologyContextResponse['samples'][number]>();
        for(const {batch,response} of results)batch.forEach((item,index)=>{const context=response.samples[index];if(context)mapped.set(item.key,context);});
        setGeologyByEntry(mapped);})
      .catch(caught=>{if(!controller.signal.aborted)setGeologyError(caught instanceof Error?caught.message:'Geology unavailable');})
      .finally(()=>{if(!controller.signal.aborted)setGeologyLoading(false);});
    return()=>controller.abort();
  },[online,entries]);
  useEffect(()=>{
    setActorNames(new Map());
    if(!online||!entries?.length)return;
    const ids=[...new Set(entries.flatMap(entry=>entry.recordType==='PLACE'
      ?[entry.createdById,entry.lastHumanEditorId].filter((id):id is string=>Boolean(id)):[]))];
    if(!ids.length)return;
    const controller=new AbortController();
    void Promise.all(Array.from({length:Math.ceil(ids.length/100)},(_,index)=>
      loadActorLabels(ids.slice(index*100,(index+1)*100),controller.signal)))
      .then(groups=>{if(!controller.signal.aborted)setActorNames(new Map(groups.flatMap(group=>[...group])));})
      .catch(()=>undefined);
    return()=>controller.abort();
  },[online,entries]);
  const loadMore=async()=>{
    if(!nextCursor||loadingMore)return;
    const cursor=nextCursor,revision=currentQuery.current;setLoadingMore(true);setError(undefined);
    try{
      const page=await inventoryPage({q:query,kind,lifecycle,includeArchived,includeCandidates:true,limit:500,cursor,characteristicFilters});
      if(revision===currentQuery.current){setEntries(current=>[...(current??[]),...page.entries]);setNextCursor(page.nextCursor);}
    }catch(caught){if(revision===currentQuery.current)setError(caught instanceof Error?caught.message:'Could not load more places');}
    finally{setLoadingMore(false);}
  };
  const sections=useMemo(()=>inventorySections(entries??[]),[entries]);
  const columns=[
    {title:'Place or candidate',key:'location',width:310,render:(_:unknown,row:RockdevPlaceInventoryItem)=>{
      const stage=row.recordType==='CANDIDATE'?candidateStatusPresentation.UNREVIEWED:row.lifecycle==='ARCHIVED'
        ?{color:'default',label:'Archived'}:lifecyclePresentation[row.lifecycle];
      return <div className="inventory-record"><Typography.Text strong>{row.name}</Typography.Text>
        <Typography.Text type="secondary">{inventoryTrail(row)}</Typography.Text>
        <Typography.Text type="secondary">{inventoryCoordinate(row)}</Typography.Text>
        <Space wrap size={[4,4]}><Tag>{row.recordType==='CANDIDATE'?candidatePresentation[row.kind].label:row.featureKind??row.kind}</Tag>
          <Tag color={stage.color}>{stage.label}</Tag>{row.recordType==='CANDIDATE'?<Tag>Score {row.score.toFixed(2)}</Tag>:null}</Space>
        {row.recordType==='PLACE'&&'characteristics' in row?<CharacteristicTags values={row.characteristics}/>:null}
      </div>;}},
    {title:'Geology and provenance',key:'context',render:(_:unknown,row:RockdevPlaceInventoryItem)=><div className="inventory-record-context">
      <div><strong>Geology at point</strong><br/>{row.location
        ?geologyLoading?'Reading mapped units…':geologyError??inventoryGeology(geologyByEntry.get(row.recordType==='PLACE'?`place:${row.placeId}`:`candidate:${row.objectId}`)):'Not located'}</div>
      <div><strong>Provenance</strong><br/><Typography.Text type="secondary">{inventoryProvenance(row,actorNames)}</Typography.Text></div>
    </div>},
    {title:'Actions',key:'actions',width:180,render:(_:unknown,row:RockdevPlaceInventoryItem)=><Space size="small" wrap><Button size="small" type="primary" onClick={()=>row.recordType==='PLACE'?onSelectPlace(row.placeId):onSelectCandidate(row.candidateId)}>{row.recordType==='PLACE'?'Open':'Review'}</Button><Button size="small" disabled={row.recordType==='PLACE'&&!row.location} onClick={()=>row.recordType==='PLACE'?onViewPlace(row):onViewCandidate(row)}>View on map</Button></Space>},
  ];
  return <main className="place-inventory" aria-label="Places and scan candidates">
    <div className="place-inventory-heading"><div><Typography.Title level={3}>Places</Typography.Title><Typography.Paragraph>Browse saved development places and unresolved scan candidates without loading the map.</Typography.Paragraph></div>
      <Space wrap><Select allowClear aria-label="Filter inventory by type" placeholder="All types" value={kind??null} style={{width:180}} onChange={onKind}
        options={['REGION','AREA','SECTOR','BOULDER','LOW_CLIFF','CLIFF_TO_APRON','SEARCH_AREA'].map(value=>({value,label:value.toLowerCase().replaceAll('_',' ')}))}/>
        <Select allowClear aria-label="Filter inventory by stage" placeholder="All stages" value={lifecycle??null} style={{width:210}} onChange={onLifecycle}
          options={[...Object.keys(lifecyclePresentation),'UNREVIEWED','ARCHIVED'].map(value=>({value,label:value.toLowerCase().replaceAll('_',' ')}))}/>
        <Checkbox checked={tideOnly} onChange={event=>{setTideOnly(event.target.checked);if(!event.target.checked)setUsableTideHeight(undefined);}}>Tide dependent</Checkbox>
        {tideOnly?<InputNumber<number> aria-label="Usable at tide height in metres" min={0} max={20} step={0.1}
          placeholder="Any tide height" value={usableTideHeight??null} onChange={value=>setUsableTideHeight(value??undefined)} addonAfter="m"/>:null}
        <Checkbox checked={includeArchived} onChange={event=>onArchived(event.target.checked)}>Archived</Checkbox></Space></div>
    {geographicResults}
    {!online?<Alert type="info" showIcon message="Showing downloaded saved places. Connect for scan candidates and the complete inventory."/>:null}
    {error?<Alert type="error" showIcon message="Place inventory unavailable" description={error}
      action={<Button size="small" onClick={()=>setRetry(value=>value+1)}>Retry</Button>}/>:null}
    {entries===undefined&&!error?<Skeleton active/>:entries!==undefined?<>
      {entries.length===0?<Empty description={nextCursor?'No matching records in this batch. Load more to continue.':'No saved places or scan candidates match these filters'}/>:null}
      {entries.length>0?<Collapse className="place-inventory-groups" defaultActiveKey={sections.map(section=>section.key)} items={sections.map(section=>({key:section.key,label:<span>{section.label} <Tag>{section.entries.length}</Tag></span>,children:
        <Table<RockdevPlaceInventoryItem> rowKey={row=>row.recordType==='PLACE'?`place-${row.placeId}`:`candidate-${row.objectId}`} size="small"
          scroll={{x:760}} pagination={false} columns={columns} dataSource={section.entries}/> }))}/>:null}
      {nextCursor?<Button loading={loadingMore} onClick={()=>void loadMore()}>Load more places and candidates</Button>:null}
    </>:null}
  </main>;
}
