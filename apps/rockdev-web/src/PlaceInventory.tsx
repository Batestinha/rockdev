import {RopedEditor} from './RopedEditor.js';
import {UndrawnProblemDetails} from './UndrawnProblemDetails.js';
import {CanonicalRecordPanel} from './CanonicalRecordPanel.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {useCallback,useEffect,useMemo,useRef,useState} from "react";
import {Alert,Button,Modal,Space,Typography} from "antd";
import {sourceAssessmentPending,climbLinePendingReason,fieldVerification,ExplorerProvider,ListView,useExplorerBrowse,explorerTree,type ExplorerDataSource,type ExplorerNode,type ExplorerTreeItem} from "@topomare/rockexplorer";
import "@topomare/rockexplorer/styles.css";
import {characteristicFiltersRequireRemoteSubjects,matchesCharacteristicPath,shouldIncludeBusted,type CharacteristicFilterQueryV2,type RockdevBrowseNodeV2} from '@topomare/rockdev-contracts';
import {type RockdevPlaceV5} from './current-places.js';
import {loadPlaceDetail,loadUnifiedBrowse} from "./place-api.js";
import {loadGeologyContext} from "./geology-context-api.js";
import {inventoryGeology} from "./inventory-row-model.js";
import {useBrowsePage} from "./use-browse-page.js";
import type {BrowseArchive,BrowseMode,BrowseSort} from "./workspace-location.js";
import {useLanguage} from "./language.js";
import {facilitySearchText} from '@topomare/rockexplorer/climbing/facility';
import {placePendingReview} from './pending-review.js';

type Kind="CLIMBING_FACILITY"|"REGION"|"AREA"|"SECTOR"|"BOULDER"|"SEARCH_AREA"|"BOULDER"|"CLIFF_TO_APRON"|"PHOTO"|"PROBLEM"|"CLIFF"|"ROUTE"|"PITCH"|"CANDIDATE";
type Props={online:boolean;active?:boolean;selectedPlaceId?:string|undefined;selectedCandidateId?:string|undefined;offlinePlaces:RockdevPlaceV5[];draftIds?:ReadonlySet<string>;query:string;kind?:Kind;stage?:string;includeBusted?:boolean;pendingReview?:boolean;archive:BrowseArchive;
  mode:BrowseMode;sort:BrowseSort;characteristicFilters:CharacteristicFilterQueryV2;refreshVersion:number;
  onMode:(mode:BrowseMode)=>void;onSort:(sort:BrowseSort)=>void;
  onOpenPlace:(id:string)=>void;onOpenCandidate:(id:string)=>void;onShowMedia:(boulderId:string)=>void;
  onShowMap:(id:string)=>void;};

function GeologyCell({placeId}:{placeId:string}){
  const {t,tm}=useLanguage();
  const [value,setValue]=useState<string>();
  const [loading,setLoading]=useState(false);
  const controller=useRef<AbortController|undefined>(undefined);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const load=async()=>{
    controller.current?.abort();
    const current=new AbortController();controller.current=current;setLoading(true);
    try{
      const {place}=await loadPlaceDetail(placeId,current.signal);
      const point="labelPoint" in place?place.labelPoint:place.location;
      if(!point){setValue(t("Not located"));return;}
      const context=await loadGeologyContext([point.coordinates],current.signal);
      if(!current.signal.aborted)setValue(inventoryGeology(context.samples[0]));
    }catch(error){
      if(!current.signal.aborted)setValue(error instanceof Error?error.message:t("Geology unavailable"));
    }finally{if(!current.signal.aborted)setLoading(false);}
  };
  return <Space size="small"><Button size="small" loading={loading} onClick={()=>void load()}>{t("Show mapped unit")}</Button>
    {value?<Typography.Text>{value}</Typography.Text>:null}</Space>;
}

export function offlineBrowseNodes(props:Pick<Props,"offlinePlaces"|"query"|"kind"|"stage"|"includeBusted"|"archive"|"sort"|"characteristicFilters"|"pendingReview">):RockdevBrowseNodeV2[]{
  const byId=new Map(props.offlinePlaces.map(place=>[place.placeId,place]));
  const visible=props.offlinePlaces.filter(place=>shouldIncludeBusted(props.includeBusted,props.stage)||place.lifecycle!=="BUSTED");
  const parentIds=new Set(visible.flatMap(place=>place.parentPlaceId?[place.parentPlaceId]:[]));
  const nodes:RockdevBrowseNodeV2[]=[];
  for(const place of visible){
    const ancestors:RockdevPlaceV5[]=[];let parent=place.parentPlaceId?byId.get(place.parentPlaceId):undefined;
    const seen=new Set<string>();
    while(parent&&!seen.has(parent.placeId)&&ancestors.length<32){seen.add(parent.placeId);ancestors.unshift(parent);parent=parent.parentPlaceId?byId.get(parent.parentPlaceId):undefined;}
    const chain=[...ancestors,place],root=chain[0];
    if(!shouldIncludeBusted(props.includeBusted,props.stage)&&chain.some(item=>item.lifecycle==="BUSTED"))continue;
    const prefix=root?.kind==="REGION"?[]:[{nodeId:"branch:ungrouped",name:"Ungrouped",kind:"BRANCH" as const}];
    const identity=(item:RockdevPlaceV5)=>(item.kind==='PLACE'?'landmark:':'place:')+item.placeId;
    const path=[...prefix,...chain.map(item=>{
      const mark='record' in item?fieldVerification(item.record,'name'):undefined;
      const guideMaps='record' in item&&item.record?.container?.guideMaps.status==='PENDING'?item.record.container.guideMaps:undefined;
      return {nodeId:identity(item),name:item.name,kind:item.kind==='PLACE'?'LANDMARK' as const:item.kind,
        ...(mark?{verification:{unverified:[mark]}}:{}),...(guideMaps?{guideMaps}:{})};
    })];
    const archiveState=chain.some(item=>item.lifecycle==='ARCHIVED')?'ARCHIVED' as const:'ACTIVE' as const;
    if(props.archive!=="ALL"&&props.archive!==archiveState)continue;
    if(props.kind&&props.kind!==place.kind&&(place.kind!=="BOULDER"||place.featureKind!==props.kind))continue;
    if(props.stage&&props.stage!==place.lifecycle)continue;
    const facility=place.kind==='CLIMBING_FACILITY'?place.facility:undefined;
    if(props.query&&!`${place.name} ${facilitySearchText(facility)}`.normalize("NFKC").toLowerCase().includes(props.query.normalize("NFKC").toLowerCase()))continue;
    if(!matchesCharacteristicPath({places:chain.map(item=>item.characteristics),problems:[],approaches:[]},props.characteristicFilters))continue;
    const record='record' in place?place.record:undefined;
    nodes.push({nodeId:identity(place),parentNodeId:path.at(-2)?.nodeId??null,kind:place.kind==='PLACE'?'LANDMARK':place.kind,
      name:place.name,path,placeId:place.placeId,candidateId:null,photoId:null,problemId:null,mapPlaceId:place.placeId,
      facility,stage:place.lifecycle,archiveState,lastEditedAt:place.updatedAt,grade:null,description:null,
      characteristics:place.characteristics,matched:true,hasChildren:parentIds.has(place.placeId),
      ...(record?.verification?{verification:record.verification}:{}),...(record?.container?.guideMaps.status==='PENDING'?{guideMaps:record.container.guideMaps}:{}),...(record?.review==='MARKED_PENDING'?{review:record.review}:{}),
      ...(placePendingReview(place)?{pendingReview:true as const}:{})});
  }
  const pendingIds=props.pendingReview?new Set(nodes.filter(item=>item.pendingReview).flatMap(item=>item.path.map(part=>part.nodeId))):undefined;
  const listed=pendingIds?nodes.filter(node=>pendingIds.has(node.nodeId)):nodes;
  return listed.sort((a,b)=>props.sort==="last-edit"?b.lastEditedAt.localeCompare(a.lastEditedAt):
    a.path.map(item=>item.name).join("/").localeCompare(b.path.map(item=>item.name).join("/")));
}

type TreeItem={nodeId:string;name:string;kind:string;matched:boolean;record?:RockdevBrowseNodeV2;children:TreeItem[]};
export function browseTreeFromMatches(nodes:readonly RockdevBrowseNodeV2[]):TreeItem[]{
  const byId=new Map(nodes.map(node=>[node.nodeId,node]));
  const adapt=(item:ExplorerTreeItem):TreeItem=>({nodeId:item.id,name:item.name,kind:item.kind,matched:Boolean(item.record),
    ...(item.record?{record:byId.get(item.id)!}:{}),children:item.children.map(adapt)});
  return explorerTree(nodes.map(node=>explorerInventoryNode(node))).map(adapt);
}

export function explorerInventoryNode(node:RockdevBrowseNodeV2,draftIds?:ReadonlySet<string>):ExplorerNode {
  const review='review' in node&&typeof node.review==='string'?node.review:undefined;
  const linePendingReason=climbLinePendingReason(node);
  const sourceAssessments=sourceAssessmentPending(node,node.path);
  const relatedClimb=fieldVerification(node,'climb','rockId')||sourceAssessments.some(p=>p.element==='location')?node.problemId:undefined;
  return {id:node.nodeId,parentId:node.parentNodeId,name:node.name,kind:node.kind,
    // The owner's unverified marks (core 2.6.1): the shared list tags the row's name and grade.
    ...(node.verification?{verification:node.verification}:{}),
    path:node.path.map(part=>({id:part.nodeId,...part,sourceAssessments:sourceAssessmentPending(part)})),updatedAt:node.lastEditedAt,
    facility:node.facility,grade:node.grade,description:node.description??undefined,mapTargetId:relatedClimb??node.mapPlaceId,
    mediaTargetId:relatedClimb??(['BOULDER','PHOTO','PROBLEM'].includes(node.kind)?node.mapPlaceId:null),hasChildren:node.hasChildren,matched:node.matched,
    linePendingReason,sourceAssessments,review,
    badges:[...(node.placeId&&draftIds?.has(node.placeId)?[{label:'Device draft',color:'orange'}]:[]),
      ...(node.pendingReview&&review!=='MARKED_PENDING'?[{label:'Pending review',color:'gold'}]:[]),
      ...(node.archiveState==='ARCHIVED'?[{label:'Archived'}]:[])]};
}

function BrowseClimbDetails({id,name,online,revision,onClose,onPlace,onEdit}:{
  id:string;name:string;online:boolean;revision:number;onClose:()=>void;onPlace:(id:string)=>void;onEdit:()=>void;
}){
  const {t}=useLanguage();
  const [section,setSection]=useState('overview');
  const [shown,setShown]=useState<{host:string;title:string;isHost:boolean}>();
  return <Modal open destroyOnClose title={shown?.title??name} onCancel={onClose}
    footer={shown?.isHost===false?null:<Button onClick={onEdit}>{t('Media and editing')}</Button>}>
    <CanonicalRecordPanel id={id} online={online} revision={revision} section={section} onSection={setSection}
      onShow={setShown} onPlace={next=>{onClose();onPlace(next);}}/>
  </Modal>;
}

export function PlaceInventory(props:Props){
  const {t,dateLocale,tm}=useLanguage();
  const offline=useRockdevOffline(),[problemId,setProblemId]=useState<string>(),[ropedId,setRopedId]=useState<string>();
  const [climb,setClimb]=useState<RockdevBrowseNodeV2>();
  const {online,query,kind,stage,includeBusted=false,pendingReview=false,archive,mode,sort,characteristicFilters,refreshVersion}=props;
  const unavailable=characteristicFiltersRequireRemoteSubjects(characteristicFilters)||archive!=="ACTIVE";
  const filtering=Boolean(query.trim()||kind||stage||characteristicFilters.length||archive!=="ACTIVE"||pendingReview);
  const loadRecords=useCallback(async(records:"PLACES"|"CANDIDATES",cursor:string|undefined,signal:AbortSignal)=>{
    const page=await loadUnifiedBrowse({records,mode:mode.toUpperCase(),q:query,kind,stage,includeBusted,archive,
      ...(pendingReview?{pendingReview:true}:{}),
      sort:sort==="last-edit"?"LAST_EDIT_DESC":sort==="grade"?"GRADE_ASC":"PATH_ASC",
      characteristicFilters,limit:100,...(cursor?{cursor}:{})},signal);
    return {items:page.nodes,nextCursor:page.nextCursor};
  },[mode,query,kind,stage,includeBusted,pendingReview,archive,sort,characteristicFilters]);
  const loadCandidates=useCallback((cursor:string|undefined,signal:AbortSignal)=>loadRecords("CANDIDATES",cursor,signal),[loadRecords]);
  const records=useMemo(()=>new Map<string,RockdevBrowseNodeV2>(),[kind,stage,includeBusted,pendingReview,archive,characteristicFilters,query,mode,sort]);
  const dataSource=useMemo<ExplorerDataSource>(()=>({browse:async({query:q,mode,sort,parentId,cursor,signal})=>{
    const page=await loadUnifiedBrowse({records:'PLACES',landmarks:'INCLUDE',mode:mode.toUpperCase(),q,kind,stage,includeBusted,archive,
      ...(pendingReview?{pendingReview:true}:{}),
      sort:sort==='last-edit'?'LAST_EDIT_DESC':sort==='grade'?'GRADE_ASC':'PATH_ASC',characteristicFilters,limit:100,
      ...(parentId?{parentNodeId:parentId}:{}),...(cursor?{cursor}:{})},signal);
    if(!signal.aborted)for(const node of page.nodes)records.set(node.nodeId,node);
    return {nodes:page.nodes.map(node=>explorerInventoryNode(node,props.draftIds)),nextCursor:page.nextCursor};
  }}),[records,kind,stage,includeBusted,pendingReview,archive,characteristicFilters,props.draftIds]);
  const places=useExplorerBrowse(dataSource,{query,mode,sort},online&&(props.active??true),refreshVersion);
  const candidates=useBrowsePage(loadCandidates,online,props.active??true,refreshVersion);
  const onlineRows=useMemo(()=>places.nodes||candidates.items?[...(places.nodes?.flatMap(node=>records.has(node.id)?[records.get(node.id)!]:[])??[]),...(candidates.items??[])].sort((a,b)=>{
    if(sort==='last-edit')return b.lastEditedAt.localeCompare(a.lastEditedAt)||a.nodeId.localeCompare(b.nodeId);
    if(sort==='grade'&&a.grade!==b.grade)return a.grade===null?1:b.grade===null?-1:a.grade.localeCompare(b.grade);
    return a.path.map(p=>p.kind==='BRANCH'?'~ '+p.name:p.name).join('/').localeCompare(b.path.map(p=>p.kind==='BRANCH'?'~ '+p.name:p.name).join('/'))||a.nodeId.localeCompare(b.nodeId);
  }):undefined,[places.nodes,candidates.items,sort]);
  const {error,next,loading,loadMore,retry}=places;
  const offlineRows=useMemo(()=>!online&&!unavailable?offlineBrowseNodes(props):[],[props,online,unavailable]);
  const offlineParents=useMemo(()=>{
    const {kind:_kind,...context}=props;
    return new Map((!online&&!unavailable?offlineBrowseNodes({...context,query:''}):[]).map(node=>[node.placeId,node]));
  },[props,online,unavailable]);
  const metadataProblems=offline.snapshot?.workspace.schemaVersion===16?offline.snapshot.workspace.undrawnProblems:[];
  const problemRows:RockdevBrowseNodeV2[]=metadataProblems.filter(p=>!p.archived&&(!kind||kind==='PROBLEM')&&(!query||p.name.toLowerCase().includes(query.toLowerCase()))&&
    ((p.boulderId??p.containerPlaceId)?offlineParents.has(p.boulderId??p.containerPlaceId):!stage&&!characteristicFilters.length)).map(p=>{
    const parent=offlineParents.get(p.boulderId??p.containerPlaceId);
    const path=[...(parent?.path??[{nodeId:'branch:ungrouped',name:'Ungrouped',kind:'BRANCH' as const}]),{nodeId:`problem:${p.problemId}`,name:p.name,kind:'PROBLEM' as const}];
    return {nodeId:`problem:${p.problemId}`,parentNodeId:path.at(-2)!.nodeId,kind:'PROBLEM',name:p.name,path,placeId:p.boulderId??p.containerPlaceId,candidateId:null,photoId:null,problemId:p.problemId,
      mapPlaceId:p.boulderId??p.containerPlaceId,stage:parent?.stage??'DEVELOPMENT_STARTED',archiveState:'ACTIVE',lastEditedAt:p.updatedAt,grade:p.grade,description:p.description,characteristics:[],matched:true,hasChildren:false};
  });
  const rows=online?onlineRows:[...offlineRows,...(!unavailable?problemRows:[])];
  const byId=useMemo(()=>new Map((rows??[]).map(node=>[node.nodeId,node])),[rows]);
  const sharedRows=useMemo(()=>rows?.map(node=>explorerInventoryNode(node,props.draftIds)),[rows,props.draftIds]);
  const isSelected=(node:RockdevBrowseNodeV2)=>Boolean(props.selectedPlaceId&&node.mapPlaceId===props.selectedPlaceId||props.selectedCandidateId&&node.candidateId===props.selectedCandidateId);
  const open=(node:RockdevBrowseNodeV2)=>{
    if(node.problemId&&['PROBLEM','ROUTE','PITCH'].includes(node.kind))setClimb(node);
    else if(node.kind==='PHOTO'&&node.mapPlaceId)props.onShowMedia(node.mapPlaceId);
    else if(node.candidateId)props.onOpenCandidate(node.candidateId);
    else if(node.mapPlaceId)props.onOpenPlace(node.mapPlaceId);
  };
  const editClimb=(node:RockdevBrowseNodeV2)=>{
    if(!node.problemId)return;
    setClimb(undefined);
    if(node.kind!=='PROBLEM')setRopedId(node.problemId);
    else if(node.photoId&&node.mapPlaceId)props.onShowMedia(node.mapPlaceId);
    else setProblemId(node.problemId);
  };
  return <ExplorerProvider t={t} locale={dateLocale}><ListView nodes={sharedRows} active={props.active} mode={mode} sort={sort}
    loading={loading||candidates.loading} error={error?tm(error):undefined} filtering={filtering}
    onMode={props.onMode} onSort={props.onSort} onRetry={retry}
    isSelected={node=>Boolean(byId.get(node.id)&&isSelected(byId.get(node.id)!))}
    onOpen={node=>{const record=byId.get(node.id);if(record)open(record);}}
    onShowMap={props.onShowMap} onShowMedia={props.onShowMedia} mediaLabel="Media and editing"
    {...(next?{onLoadMore:loadMore}:{})}
    {...(online?{expandedIds:places.expandedIds,onExpandedIds:places.setExpandedIds,onLoadChildren:places.loadChildren,childHasMore:places.childHasMore}:{})}
    columns={[{key:'geology',title:t('Geology'),render:node=>online&&node.mapTargetId?<GeologyCell placeId={node.mapTargetId}/>:"—"}]}
    footer={candidates.next?<Button loading={candidates.loading} onClick={candidates.loadMore}>{t('Load more opportunities')}</Button>:null}
    notice={<>{candidates.loading?<Typography.Paragraph role="status" type="secondary">{t('Loading unreviewed opportunities…')}</Typography.Paragraph>:null}
      {candidates.error?<Alert className="candidate-list-alert" type="warning" message={t('Opportunities unavailable')} description={tm(candidates.error)}
        action={<Button onClick={candidates.retry}>{t('Retry opportunities')}</Button>}/>:null}
      {!online?<Alert type="info" message={unavailable?t("Reconnect for problem, approach or archive filters"):
      t("Showing downloaded places and recorded characteristics. Reconnect for photos, problems and candidates.")}/>:null}</>}
  />{climb?.problemId?<BrowseClimbDetails key={climb.problemId} id={climb.problemId} name={climb.name} online={online}
    revision={refreshVersion} onPlace={props.onOpenPlace} onClose={()=>setClimb(undefined)} onEdit={()=>editClimb(climb)}/>:null}
    {ropedId?<RopedEditor id={ropedId} onClose={()=>setRopedId(undefined)} onSaved={()=>{setRopedId(undefined);retry();}}/>:null}
    {problemId?<UndrawnProblemDetails id={problemId} onClose={()=>setProblemId(undefined)}/>:null}</ExplorerProvider>;
}
