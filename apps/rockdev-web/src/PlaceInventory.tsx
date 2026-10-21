import {useCallback,useEffect,useMemo,useRef,useState,type ReactNode} from "react";
import {Alert,Button,Empty,Segmented,Select,Skeleton,Space,Table,Tag,Tooltip,Typography} from "antd";
import {ChevronDown,ChevronRight,Dot,Images,MapPin} from "lucide-react";
import {characteristicFiltersRequireRemoteSubjects,matchesCharacteristicPath,shouldIncludeBusted,type CharacteristicFilterQueryV2,
  type RockdevBrowseNodeV2,type RockdevPlaceV5} from "@topomare/rockdev-contracts";
import {loadPlaceDetail,loadUnifiedBrowse} from "./place-api.js";
import {loadGeologyContext} from "./geology-context-api.js";
import {inventoryGeology} from "./inventory-row-model.js";
import {useBrowsePage} from "./use-browse-page.js";
import type {BrowseArchive,BrowseMode,BrowseSort} from "./workspace-location.js";
import {useLanguage} from "./language.js";

type Kind="REGION"|"AREA"|"SECTOR"|"BOULDER"|"SEARCH_AREA"|"LOW_CLIFF"|"CLIFF_TO_APRON"|"PHOTO"|"PROBLEM"|"CANDIDATE";
type Props={online:boolean;active?:boolean;selectedPlaceId?:string|undefined;selectedCandidateId?:string|undefined;offlinePlaces:RockdevPlaceV5[];draftIds?:ReadonlySet<string>;query:string;kind?:Kind;stage?:string;includeBusted?:boolean;archive:BrowseArchive;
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

export function offlineBrowseNodes(props:Pick<Props,"offlinePlaces"|"query"|"kind"|"stage"|"includeBusted"|"archive"|"sort"|"characteristicFilters">):RockdevBrowseNodeV2[]{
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
    const path=[...prefix,...chain.map(item=>({nodeId:`place:${item.placeId}`,name:item.name,kind:item.kind}))];
    const archiveState="ACTIVE" as const;
    if(props.archive!=="ALL"&&props.archive!==archiveState)continue;
    if(props.kind&&props.kind!==place.kind&&(place.kind!=="BOULDER"||place.featureKind!==props.kind))continue;
    if(props.stage&&props.stage!==place.lifecycle)continue;
    if(props.query&&!place.name.normalize("NFKC").toLowerCase().includes(props.query.normalize("NFKC").toLowerCase()))continue;
    if(!matchesCharacteristicPath({places:chain.map(item=>item.characteristics),problems:[],approaches:[]},props.characteristicFilters))continue;
    nodes.push({nodeId:`place:${place.placeId}`,parentNodeId:path.at(-2)?.nodeId??null,kind:place.kind,
      name:place.name,path,placeId:place.placeId,candidateId:null,photoId:null,problemId:null,mapPlaceId:place.placeId,
      stage:place.lifecycle,archiveState,lastEditedAt:place.updatedAt,grade:null,description:null,
      characteristics:place.characteristics,matched:true,hasChildren:parentIds.has(place.placeId)});
  }
  return nodes.sort((a,b)=>props.sort==="last-edit"?b.lastEditedAt.localeCompare(a.lastEditedAt):
    a.path.map(item=>item.name).join("/").localeCompare(b.path.map(item=>item.name).join("/")));
}

type TreeItem={nodeId:string;name:string;kind:string;matched:boolean;record?:RockdevBrowseNodeV2;children:TreeItem[]};
export function browseTreeFromMatches(nodes:readonly RockdevBrowseNodeV2[]):TreeItem[]{
  const byId=new Map<string,TreeItem>(),roots:TreeItem[]=[];
  for(const node of nodes)for(const [index,part] of node.path.entries()){
    let item=byId.get(part.nodeId);
    if(!item){item={nodeId:part.nodeId,name:part.name,kind:part.kind,matched:false,children:[]};byId.set(part.nodeId,item);
      const parent=index?byId.get(node.path[index-1]!.nodeId):undefined;
      if(parent)parent.children.push(item);else roots.push(item);
    }
    if(part.nodeId===node.nodeId){item.matched=true;item.record=node;}
  }
  return roots;
}

const hoverTooltips=typeof window!=="undefined"&&window.matchMedia?.("(hover: hover) and (pointer: fine)").matches===true;
/** Compact row action: an icon with its name, so rows stay on one line on phones. */
function RowAction({label,icon,onClick}:{label:string;icon:ReactNode;onClick:()=>void}){
  const button=<Button size="small" type="text" className="browse-row-action" aria-label={label} icon={icon} onClick={onClick}/>;
  return hoverTooltips?<Tooltip title={label}>{button}</Tooltip>:button;
}
function TreeRow({item,onOpen,onMedia,onShowMap,onLoadMore,canLoadMore,draftIds,isSelected,filtering,depth=0}:{item:TreeItem;onOpen:(node:RockdevBrowseNodeV2)=>void;
  onMedia:(id:string)=>void;onShowMap:(id:string)=>void;onLoadMore:()=>void;canLoadMore:boolean;draftIds?:ReadonlySet<string>|undefined;isSelected:(node:RockdevBrowseNodeV2)=>boolean;filtering:boolean;depth?:number}){
  const [expanded,setExpanded]=useState(depth<2);
  const {t,tm}=useLanguage();
  const hasChildren=item.children.length>0||item.record?.hasChildren;
  const selected=!!item.record&&isSelected(item.record);
  return <div className="unified-browse-tree-row" style={{paddingLeft:depth?18:0}} data-selected={selected} data-node-id={item.nodeId}>
    <div><Button type="text" size="small" aria-label={`${t(expanded?"Collapse":"Expand")} ${item.name}`} disabled={!hasChildren}
      icon={hasChildren?expanded?<ChevronDown size={16} aria-hidden="true"/>:<ChevronRight size={16} aria-hidden="true"/>:<Dot size={16} aria-hidden="true"/>}
      onClick={()=>setExpanded(value=>!value)}/>
      <Button type="link" size="small" aria-current={selected?'true':undefined} disabled={!item.record} onClick={()=>item.record&&onOpen(item.record)}>{item.kind==="BRANCH"?t(item.name):item.name}</Button>
      {item.kind!=="BRANCH"?<Tag>{t(item.kind.toLowerCase().replaceAll("_"," "))}</Tag>:null}{filtering&&item.matched?<Tag color="green">{t("Match")}</Tag>:null}
      {item.record?.placeId&&draftIds?.has(item.record.placeId)?<Tag color="orange">{t("Device draft")}</Tag>:null}
      {item.record?.grade?<Tag>{item.record.grade}</Tag>:null}
      {item.record?.archiveState==="ARCHIVED"?<Tag>{t("Archived")}</Tag>:null}
      <span className="browse-row-actions">
        {item.record?.mapPlaceId?<RowAction label={t("Show on map")} icon={<MapPin size={16}/>} onClick={()=>onShowMap(item.record!.mapPlaceId!)}/>:null}
        {item.record?.kind==="BOULDER"?<RowAction label={t("Media and editing")} icon={<Images size={16}/>} onClick={()=>onMedia(item.record!.placeId!)}/>:null}</span></div>
    {expanded?item.children.map(child=><TreeRow key={child.nodeId} item={child} depth={depth+1} draftIds={draftIds} onOpen={onOpen} onMedia={onMedia} onShowMap={onShowMap}
      onLoadMore={onLoadMore} canLoadMore={canLoadMore} isSelected={isSelected} filtering={filtering}/>):null}
    {expanded&&item.record?.hasChildren&&item.children.length===0&&canLoadMore?<Button size="small" onClick={onLoadMore}>{t("Load children")}</Button>:null}
  </div>;
}

export function PlaceInventory(props:Props){
  const {t,dateLocale,tm}=useLanguage();
  const {online,query,kind,stage,includeBusted=false,archive,mode,sort,characteristicFilters,refreshVersion}=props;
  const unavailable=characteristicFiltersRequireRemoteSubjects(characteristicFilters)||archive!=="ACTIVE";
  const filtering=Boolean(query.trim()||kind||stage||characteristicFilters.length||archive!=="ACTIVE");
  const loadRecords=useCallback(async(records:"PLACES"|"CANDIDATES",cursor:string|undefined,signal:AbortSignal)=>{
    const page=await loadUnifiedBrowse({records,mode:mode.toUpperCase(),q:query,kind,stage,includeBusted,archive,
      sort:sort==="last-edit"?"LAST_EDIT_DESC":sort==="grade"?"GRADE_ASC":"PATH_ASC",
      characteristicFilters,limit:100,...(cursor?{cursor}:{})},signal);
    return {items:page.nodes,nextCursor:page.nextCursor};
  },[mode,query,kind,stage,includeBusted,archive,sort,characteristicFilters]);
  const loadPlaces=useCallback((cursor:string|undefined,signal:AbortSignal)=>loadRecords("PLACES",cursor,signal),[loadRecords]);
  const loadCandidates=useCallback((cursor:string|undefined,signal:AbortSignal)=>loadRecords("CANDIDATES",cursor,signal),[loadRecords]);
  const places=useBrowsePage(loadPlaces,online,props.active??true,refreshVersion);
  const candidates=useBrowsePage(loadCandidates,online,props.active??true,refreshVersion);
  const onlineRows=useMemo(()=>places.items||candidates.items?[...(places.items??[]),...(candidates.items??[])].sort((a,b)=>{
    if(sort==='last-edit')return b.lastEditedAt.localeCompare(a.lastEditedAt)||a.nodeId.localeCompare(b.nodeId);
    if(sort==='grade'&&a.grade!==b.grade)return a.grade===null?1:b.grade===null?-1:a.grade.localeCompare(b.grade);
    return a.path.map(p=>p.kind==='BRANCH'?'~ '+p.name:p.name).join('/').localeCompare(b.path.map(p=>p.kind==='BRANCH'?'~ '+p.name:p.name).join('/'))||a.nodeId.localeCompare(b.nodeId);
  }):undefined,[places.items,candidates.items,sort]);
  const {error,next,loading,loadMore,retry}=places;
  const offlineRows=useMemo(()=>!online&&!unavailable?offlineBrowseNodes(props):[],[props,online,unavailable]);
  const rows=online?onlineRows:offlineRows;
  const tree=useMemo(()=>browseTreeFromMatches(rows??[]),[rows]);
  const isSelected=(node:RockdevBrowseNodeV2)=>Boolean(props.selectedPlaceId&&node.mapPlaceId===props.selectedPlaceId||props.selectedCandidateId&&node.candidateId===props.selectedCandidateId);
  const open=(node:RockdevBrowseNodeV2)=>{
    if(node.candidateId)props.onOpenCandidate(node.candidateId);
    else if(node.mapPlaceId)props.onOpenPlace(node.mapPlaceId);
  };
  return <section className="place-inventory" hidden={props.active===false} aria-label={t("List places, photos, problems and candidates")}>
    <div className="place-inventory-heading"><div>
      {rows?<Typography.Text type="secondary" role="status">{loading?t('Refreshing list…'):t('{count} records loaded',{count:rows.length})}</Typography.Text>:null}</div>
      <Space wrap><Segmented aria-label={t("List mode")} value={mode} options={[{value:"tree",label:t("Tree")},{value:"flat",label:t("Flat")}]}
        onChange={value=>props.onMode(value as BrowseMode)}/>
        <Select aria-label={t("List sort")} value={sort} style={{width:200}} onChange={props.onSort} options={[
          {value:"path",label:t("Order by place")},{value:"last-edit",label:t("Order by last edit")},{value:"grade",label:t("Order by grade")}]}/></Space></div>
    <div className="place-inventory-body" aria-busy={loading}>
    {!online?<Alert type="info" message={unavailable?t("Reconnect for problem, approach or archive filters"):
      t("Showing downloaded places and recorded characteristics. Reconnect for photos, problems and candidates.")}/>:null}
    {error?<Alert type="error" message={t("List unavailable")} description={tm(error)} action={<Button onClick={retry}>{t("Retry")}</Button>}/>:null}
    {candidates.loading?<Typography.Paragraph role="status" type="secondary">{t('Loading unreviewed opportunities…')}</Typography.Paragraph>:null}
    {candidates.error?<Alert type="warning" message={t('Opportunities unavailable')} description={tm(candidates.error)}
      action={<Button onClick={candidates.retry}>{t('Retry opportunities')}</Button>}/>:null}
    {loading&&!rows?<Skeleton active/>:null}
    {rows?.length===0&&!loading&&!candidates.loading?<Empty description={t("No matching records")}/>:null}
    {mode==="tree"?tree.map(item=><TreeRow key={item.nodeId} item={item} draftIds={props.draftIds} onOpen={open} onMedia={props.onShowMedia} onShowMap={props.onShowMap}
      onLoadMore={loadMore} canLoadMore={!!next} isSelected={isSelected} filtering={filtering}/>):null}
    {mode==="flat"?<><div className="place-inventory-mobile-cards">
      {(rows??[]).map(node=><article className="place-inventory-mobile-card" key={node.nodeId} data-selected={isSelected(node)} data-node-id={node.nodeId}>
        <div className="place-inventory-mobile-card-heading"><Button type="link" aria-current={isSelected(node)?'true':undefined} onClick={()=>open(node)}>{node.name}</Button>
          <Tag>{t(node.kind.toLowerCase())}</Tag></div>
        <Typography.Text type="secondary">{node.path.slice(0,-1).map(part=>part.kind==="BRANCH"?t(part.name):part.name).join(" › ")||t("Root")}</Typography.Text>
        <Space wrap>{node.grade?<Tag>{node.grade}</Tag>:null}
          {node.placeId&&props.draftIds?.has(node.placeId)?<Tag color="orange">{t("Device draft")}</Tag>:null}
          {node.archiveState==="ARCHIVED"?<Tag>{t("Archived")}</Tag>:null}</Space>
        <Typography.Text type="secondary">{new Date(node.lastEditedAt).toLocaleString(dateLocale)}</Typography.Text>
        <Space wrap>{node.mapPlaceId?<><Button onClick={()=>open(node)}>{t("Open")}</Button>
          <Button onClick={()=>props.onShowMap(node.mapPlaceId!)}>{t("Show on map")}</Button></>
          :node.candidateId?<Button onClick={()=>props.onOpenCandidate(node.candidateId!)}>{t("Review")}</Button>:null}</Space>
      </article>)}
    </div><Table<RockdevBrowseNodeV2> className="place-inventory-desktop-table" rowKey="nodeId" size="small" scroll={{x:900}} pagination={false}
      dataSource={rows??[]} rowClassName={node=>isSelected(node)?'place-inventory-selected':''}
      onRow={node=>({'data-node-id':node.nodeId,'aria-selected':isSelected(node)})} columns={[
        {title:t("Record"),render:(_:unknown,node:RockdevBrowseNodeV2)=><Space><Button type="link" aria-current={isSelected(node)?'true':undefined} onClick={()=>open(node)}>{node.name}</Button><Tag>{t(node.kind.toLowerCase())}</Tag>
          {node.placeId&&props.draftIds?.has(node.placeId)?<Tag color="orange">{t("Device draft")}</Tag>:null}</Space>},
        {title:t("Place path"),render:(_:unknown,node:RockdevBrowseNodeV2)=>node.path.slice(0,-1).map(part=>part.kind==="BRANCH"?t(part.name):part.name).join(" › ")||t("Root")},
        {title:t("Grade"),dataIndex:"grade",render:(grade:string|null)=>grade??"—"},
        {title:t("Geology"),render:(_:unknown,node:RockdevBrowseNodeV2)=>online&&node.mapPlaceId
          ?<GeologyCell placeId={node.mapPlaceId}/>:"—"},
        {title:t("Last edit"),dataIndex:"lastEditedAt",render:(date:string)=>new Date(date).toLocaleString(dateLocale)},
        {title:t("Actions"),render:(_:unknown,node:RockdevBrowseNodeV2)=>node.mapPlaceId?<Space>
          <Button size="small" onClick={()=>{
            props.onOpenPlace(node.mapPlaceId!);if(node.kind==="BOULDER"||node.kind==="PHOTO"||node.kind==="PROBLEM")props.onShowMedia(node.mapPlaceId!);
          }}>{t("Open")}</Button><Button size="small" onClick={()=>props.onShowMap(node.mapPlaceId!)}>{t("Show on map")}</Button></Space>
          :node.candidateId?<Button size="small" onClick={()=>props.onOpenCandidate(node.candidateId!)}>{t("Review")}</Button>:null},
      ]}/></>:null}
    <Space wrap>{next?<Button loading={loading} onClick={loadMore}>{t("Load more results")}</Button>:null}
      {candidates.next?<Button loading={candidates.loading} onClick={candidates.loadMore}>{t('Load more opportunities')}</Button>:null}</Space>
    </div>
  </section>;
}
