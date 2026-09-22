import {useEffect,useMemo,useRef,useState,type Key,type ReactNode} from 'react';
import {Alert,Button,Checkbox,Collapse,Empty,InputNumber,Segmented,Select,Skeleton,Space,Table,Tag,Typography} from 'antd';
import type {GeologyContextResponse,PlaceCharacteristicFilter,RockdevBrowsePathRow,RockdevBrowseTreeNode,RockdevPlaceInventoryItem,RockdevPlaceInventoryQuery,RockdevPlaceKind,RockdevPlaceLifecycle,RockdevPlaceV5} from '@topomare/rockdev-contracts';
import {loadBrowsePaths,loadBrowseTreeChildren,loadPlaceInventory} from './place-api.js';
import {loadGeologyContext} from './geology-context-api.js';
import {loadActorLabels} from './actor-labels-api.js';
import {inventoryCoordinate,inventoryGeology,inventoryProvenance} from './inventory-row-model.js';
import {inventorySections,inventoryTrail,offlineInventory} from './place-inventory-model.js';
import {candidatePresentation,candidateStatusPresentation,lifecyclePresentation} from './presentation-registry.js';
import {CharacteristicTags} from './TopoProblemDetails.js';
import {RockdevMediaPanel} from './RockdevMediaPanel.js';

type InventoryKind=RockdevPlaceKind|'LOW_CLIFF'|'CLIFF_TO_APRON';
type BrowseMode='flat'|'tree';
type BrowseSort='path'|'last-edit'|'grade';
type BrowseArchive='ACTIVE'|'ARCHIVED'|'ALL';

function BrowseTreeChildren({parentKind,parentId,archive,refreshVersion,onBoulder}:{
  parentKind:'ROOT'|'REGION'|'AREA'|'SECTOR'|'BOULDER';parentId?:string;archive:BrowseArchive;refreshVersion:number;
  onBoulder:(id:string|undefined)=>void;
}) {
  const [nodes,setNodes]=useState<RockdevBrowseTreeNode[]>(),[error,setError]=useState<string>();
  useEffect(()=>{const controller=new AbortController();setNodes(undefined);setError(undefined);
    void loadBrowseTreeChildren({parentKind,...(parentId?{parentId}:{}),archive,limit:100},controller.signal)
      .then(page=>{if(!controller.signal.aborted)setNodes(page.children);})
      .catch(caught=>{if(!controller.signal.aborted)setError(caught instanceof Error?caught.message:'Tree unavailable');});
    return()=>controller.abort();},[parentKind,parentId,archive,refreshVersion]);
  if(error)return <Alert type="error" message="Tree branch unavailable" description={error}/>;
  if(!nodes)return <Skeleton active paragraph={{rows:2}}/>;
  if(!nodes.length)return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No children"/>;
  return <Space direction="vertical" className="site-detail-stack" size="small">{nodes.map(node=><BrowseTreeNodeView key={node.id}
    node={node} archive={archive} refreshVersion={refreshVersion} onBoulder={onBoulder}/>)}</Space>;
}

function BrowseTreeNodeView({node,archive,refreshVersion,onBoulder}:{node:RockdevBrowseTreeNode;archive:BrowseArchive;
  refreshVersion:number;onBoulder:(id:string|undefined)=>void}) {
  const [open,setOpen]=useState(false);
  const toggle=()=>{setOpen(value=>!value);onBoulder(!open&&node.kind==='BOULDER'?node.id:undefined);};
  return <div className="browse-tree-node">
    <Button type="text" onClick={toggle} aria-expanded={open}>{open?'▾':'▸'} {node.name}</Button>
    <Space size={4}><Tag>{node.kind.toLowerCase()}</Tag>{node.archiveState==='ARCHIVED'?<Tag>Archived</Tag>:null}
      {node.kind==='BOULDER'?<Tag>{node.photoCount} photos · {node.problemCount} problems</Tag>:null}
      {node.archivedProblemCount?<Tag>{node.archivedProblemCount} archived</Tag>:null}</Space>
    {open?<div className="browse-tree-children">{node.kind==='BOULDER'
      ?<RockdevMediaPanel placeId={node.id} compact includeArchived={archive!=='ACTIVE'} refreshVersion={refreshVersion}/>
      :<BrowseTreeChildren parentKind={node.kind} parentId={node.id} archive={archive} refreshVersion={refreshVersion} onBoulder={onBoulder}/>}</div>:null}
  </div>;
}

function TopoBrowse({online,query,mode,sort,archive,boulderId,refreshVersion,onMode,onSort,onArchive,onBoulder}:{
  online:boolean;query:string;mode:BrowseMode;sort:BrowseSort;archive:BrowseArchive;boulderId?:string;refreshVersion:number;
  onMode:(mode:BrowseMode)=>void;onSort:(sort:BrowseSort)=>void;onArchive:(archive:BrowseArchive)=>void;
  onBoulder:(id:string|undefined)=>void;
}) {
  const [rows,setRows]=useState<RockdevBrowsePathRow[]>(),[error,setError]=useState<string>(),[next,setNext]=useState<string|null>(null);
  const [expanded,setExpanded]=useState<Key[]>([]);
  useEffect(()=>{if(!online||mode!=='flat'){setRows(undefined);return;}const controller=new AbortController();setError(undefined);setRows(undefined);
    void loadBrowsePaths({q:query,sort:sort==='last-edit'?'LAST_EDIT_DESC':sort==='grade'?'GRADE_ASC':'PATH_ASC',archive,
      ...(boulderId?{boulderId}:{}),limit:100},controller.signal).then(page=>{if(!controller.signal.aborted){setRows(page.rows);setNext(page.nextCursor);}})
      .catch(caught=>{if(!controller.signal.aborted)setError(caught instanceof Error?caught.message:'Browse unavailable');});
    return()=>controller.abort();},[online,query,mode,sort,archive,boulderId,refreshVersion]);
  const loadMore=async()=>{if(!next)return;try{const page=await loadBrowsePaths({q:query,
    sort:sort==='last-edit'?'LAST_EDIT_DESC':sort==='grade'?'GRADE_ASC':'PATH_ASC',archive,...(boulderId?{boulderId}:{}),cursor:next,limit:100});
    setRows(current=>[...(current??[]),...page.rows]);setNext(page.nextCursor);}catch(caught){setError(caught instanceof Error?caught.message:'Browse unavailable');}};
  const columns=[
    {title:'Region',render:(_:unknown,row:RockdevBrowsePathRow)=>row.region?.name??'—'},
    {title:'Area',render:(_:unknown,row:RockdevBrowsePathRow)=>row.area?.name??'—'},
    {title:'Sector',render:(_:unknown,row:RockdevBrowsePathRow)=>row.sector?.name??'—'},
    {title:'Boulder',render:(_:unknown,row:RockdevBrowsePathRow)=>row.boulder?.name??'—'},
    {title:'Photo',render:(_:unknown,row:RockdevBrowsePathRow)=>row.photo?new Date(row.photo.capturedAt).toLocaleDateString():'—'},
    {title:'Problem',render:(_:unknown,row:RockdevBrowsePathRow)=>row.problem?<><Typography.Text strong>{row.problem.presentationName}</Typography.Text><br/><Typography.Text type="secondary">{row.problem.stableCode}</Typography.Text></>:'—'},
    {title:'Grade',render:(_:unknown,row:RockdevBrowsePathRow)=>row.problem?.grade??'—'},
    {title:'Description',ellipsis:true,render:(_:unknown,row:RockdevBrowsePathRow)=>row.problem?.description??'—'},
    {title:'Characteristics',render:(_:unknown,row:RockdevBrowsePathRow)=>row.problem?<CharacteristicTags values={row.problem.characteristics}/>:null},
    {title:'State',render:(_:unknown,row:RockdevBrowsePathRow)=><Space wrap><Tag>{row.lifecycleState}</Tag>{row.problem?<Tag>{row.problem.catalogState.toLowerCase().replaceAll('_',' ')}</Tag>:null}</Space>},
    {title:'Geology / provenance',render:(_:unknown,row:RockdevBrowsePathRow)=>row.geology??row.provenance??'—'},
    {title:'Last edit',render:(_:unknown,row:RockdevBrowsePathRow)=>new Date(row.lastEditedAt).toLocaleString()},
    {title:'Actions',render:(_:unknown,row:RockdevBrowsePathRow)=>row.boulder?<Button size="small" onClick={()=>{
      setExpanded(current=>current.includes(row.rowId)?current.filter(key=>key!==row.rowId):[...current,row.rowId]);onBoulder(row.boulder!.id);
    }}>Open</Button>:null},
  ];
  return <Space direction="vertical" size="middle" className="site-detail-stack">
    <Space wrap><Segmented value={mode} options={[{value:'flat',label:'Flat'},{value:'tree',label:'Tree'}]} onChange={value=>onMode(value as BrowseMode)}/>
      <Select value={sort} style={{width:160}} disabled={mode==='tree'} onChange={onSort} options={[
        {value:'path',label:'Path'},{value:'last-edit',label:'Last edit'},{value:'grade',label:'Grade'}]}/>
      <Select value={archive} style={{width:170}} onChange={onArchive} options={[
        {value:'ACTIVE',label:'Active'},{value:'ARCHIVED',label:'Archived'},{value:'ALL',label:'Active and archived'}]}/>
      {boulderId?<Button onClick={()=>onBoulder(undefined)}>Clear boulder filter</Button>:null}</Space>
    {!online?<Alert type="info" message="Offline Browse" description="Downloaded place paths remain available below. Reconnect to authorize protected topo previews and edits."/>:null}
    {error?<Alert type="error" message="Browse unavailable" description={error}/>:null}
    {online&&mode==='flat'?(rows?<><Table<RockdevBrowsePathRow> rowKey="rowId" size="small" scroll={{x:1800}} pagination={false}
      columns={columns} dataSource={rows} expandable={{expandedRowKeys:expanded,onExpand:(open,row)=>{
        setExpanded(current=>open?[...new Set([...current,row.rowId])]:current.filter(key=>key!==row.rowId));onBoulder(open?row.boulder?.id:undefined);},
        rowExpandable:row=>Boolean(row.boulder),expandedRowRender:row=><RockdevMediaPanel placeId={row.boulder!.id} compact
          includeArchived={archive!=='ACTIVE'} refreshVersion={refreshVersion}/>}}/>
      {next?<Button onClick={()=>void loadMore()}>Load more paths</Button>:null}</>:<Skeleton active/>):null}
    {online&&mode==='tree'?<BrowseTreeChildren parentKind="ROOT" archive={archive} refreshVersion={refreshVersion} onBoulder={onBoulder}/>:null}
  </Space>;
}
async function inventoryPage(input:RockdevPlaceInventoryQuery,signal?:AbortSignal){
  let page=await loadPlaceInventory(input,signal);
  // Older excluded identities can occupy a raw batch; advance a few bounded
  // batches before asking the reader to press Load more.
  for(let i=0;i<4&&page.entries.length===0&&page.nextCursor;i++)
    page=await loadPlaceInventory({...input,cursor:page.nextCursor},signal);
  return page;
}
export function PlaceInventory({online,offlinePlaces,query,kind,lifecycle,includeArchived,refreshVersion,onKind,onLifecycle,onArchived,onSelectPlace,onSelectCandidate,onViewPlace,onViewCandidate,geographicResults,
  browseMode,browseSort,browseArchive,browseBoulder,onBrowseMode,onBrowseSort,onBrowseArchive,onBrowseBoulder}:{
  online:boolean;query:string;kind?:InventoryKind;lifecycle?:RockdevPlaceLifecycle|'UNREVIEWED'|'ARCHIVED';includeArchived:boolean;refreshVersion:number;
  offlinePlaces:RockdevPlaceV5[];
  geographicResults?:ReactNode;
  onKind:(kind:InventoryKind|undefined)=>void;onLifecycle:(stage:RockdevPlaceLifecycle|'UNREVIEWED'|'ARCHIVED'|undefined)=>void;onArchived:(value:boolean)=>void;
  onSelectPlace:(id:string)=>void;onSelectCandidate:(id:string)=>void;
  onViewPlace:(entry:Extract<RockdevPlaceInventoryItem,{recordType:'PLACE'}>)=>void;
  onViewCandidate:(entry:Extract<RockdevPlaceInventoryItem,{recordType:'CANDIDATE'}>)=>void;
  browseMode:BrowseMode;browseSort:BrowseSort;browseArchive:BrowseArchive;browseBoulder?:string;
  onBrowseMode:(mode:BrowseMode)=>void;onBrowseSort:(sort:BrowseSort)=>void;onBrowseArchive:(archive:BrowseArchive)=>void;
  onBrowseBoulder:(id:string|undefined)=>void;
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
    <div className="place-inventory-heading"><div><Typography.Title level={3}>Browse</Typography.Title><Typography.Paragraph>Follow complete place, Photo, and problem paths, or expand the hierarchy without loading the map.</Typography.Paragraph></div>
      <Space wrap><Select allowClear aria-label="Filter inventory by type" placeholder="All types" value={kind??null} style={{width:180}} onChange={onKind}
        options={['REGION','AREA','SECTOR','BOULDER','LOW_CLIFF','CLIFF_TO_APRON','SEARCH_AREA'].map(value=>({value,label:value.toLowerCase().replaceAll('_',' ')}))}/>
        <Select allowClear aria-label="Filter inventory by stage" placeholder="All stages" value={lifecycle??null} style={{width:210}} onChange={onLifecycle}
          options={[...Object.keys(lifecyclePresentation),'UNREVIEWED','ARCHIVED'].map(value=>({value,label:value.toLowerCase().replaceAll('_',' ')}))}/>
        <Checkbox checked={tideOnly} onChange={event=>{setTideOnly(event.target.checked);if(!event.target.checked)setUsableTideHeight(undefined);}}>Tide dependent</Checkbox>
        {tideOnly?<InputNumber<number> aria-label="Usable at tide height in metres" min={0} max={20} step={0.1}
          placeholder="Any tide height" value={usableTideHeight??null} onChange={value=>setUsableTideHeight(value??undefined)} addonAfter="m"/>:null}
        <Checkbox checked={includeArchived} onChange={event=>{onArchived(event.target.checked);onBrowseArchive(event.target.checked?'ALL':'ACTIVE');}}>Archived</Checkbox></Space></div>
    <TopoBrowse online={online} query={query} mode={browseMode} sort={browseSort} archive={browseArchive}
      {...(browseBoulder?{boulderId:browseBoulder}:{})} refreshVersion={refreshVersion} onMode={onBrowseMode} onSort={onBrowseSort}
      onArchive={value=>{onBrowseArchive(value);onArchived(value!=='ACTIVE');}} onBoulder={onBrowseBoulder}/>
    <Typography.Title level={4}>Place and candidate review</Typography.Title>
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
