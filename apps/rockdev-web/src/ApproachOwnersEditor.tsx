import {type RockdevOfflineWorkspaceManifestV16} from '@topomare/rockdev-contracts';
import {ApproachEditorSurface} from './workspace-approach-map.js';
import {useLanguage} from './language.js';
import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Select,Space,Typography} from 'antd';
import {approachLength,joinApproachCoordinates,type ApproachRecordV3,type ApproachSection,type ApproachOwnerContextV3Schema,
  type ApproachNetworkBindingSchema,type ApproachSegmentInputSchema,type ApproachPathInputV3Schema,
  type RockdevOfflineWorkspaceManifestV14,type RockdevOfflineWorkspaceManifestV15,type RockdevOfflineApproachOperationV11,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
import {loadUnifiedBrowse,loadPlaceDetail} from './place-api.js';
import {ApproachDrawingEditor} from './ApproachDrawingEditor.js';
import type {ApproachDrawingHistory} from './approach-drawing.js';

type Choice={value:string;label:string};
type Owner={sectorId:string;pathId:string};
type Segment=z.infer<typeof ApproachSegmentInputSchema>;
type Path=z.infer<typeof ApproachPathInputV3Schema>;
type Context=z.infer<typeof ApproachOwnerContextV3Schema>;
const ownerKey=(owner:Owner)=>`${owner.sectorId}:${owner.pathId}`;

export function SectorPicker({online,workspace,excluded,onChange}:{online:boolean;workspace?:RockdevOfflineWorkspaceManifestV14|RockdevOfflineWorkspaceManifestV15|RockdevOfflineWorkspaceManifestV16;
  excluded:string[];onChange:(id:string,label:string)=>void}) {
  const {t,tm}=useLanguage();
  const [q,setQuery]=useState(''),[choices,setChoices]=useState<Choice[]>([]),[cursor,setCursor]=useState<string|null>(null),
    [loading,setLoading]=useState(false),[error,setError]=useState<string>();
  const generation=useRef(0),request=useRef<AbortController|undefined>(undefined);
  const load=async(append=false)=>{
    request.current?.abort();const current=++generation.current,controller=new AbortController();request.current=controller;
    setLoading(true);setError(undefined);
    try {const result=await loadUnifiedBrowse({mode:'FLAT',kind:'SECTOR',q,limit:100,...(append&&cursor?{cursor}:{})},controller.signal);
      if(current!==generation.current)return;
      const next=result.nodes.filter(node=>node.kind==='SECTOR'&&node.placeId).map(node=>({value:node.placeId!,label:node.path.map(p=>p.name).join(' / ')}));
      setChoices(previous=>append?[...previous,...next.filter(node=>!previous.some(item=>item.value===node.value))]:next);setCursor(result.nextCursor);
    }catch(cause){if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:String(cause));}
    finally{if(current===generation.current)setLoading(false);}
  };
  useEffect(()=>{if(!online)return;const timer=setTimeout(()=>void load(),200);
    return()=>{clearTimeout(timer);request.current?.abort();generation.current++;};},[online,q]);
  const options=online?choices:(workspace?.placeHierarchy.places.filter(place=>place.kind==='SECTOR').map(place=>({value:place.placeId,label:place.name}))??[]);
  return <Space direction="vertical" style={{width:'100%'}}>
    {error?<Alert type="error" message={tm(error)}/>:null}
    <Select<string|null> aria-label={t('Add owning Sector')} placeholder={t('Choose a Sector')} showSearch filterOption={!online}
      optionFilterProp="label" value={null} loading={loading} style={{width:'100%'}} onSearch={setQuery}
      options={options.filter(choice=>!excluded.includes(choice.value))} onChange={value=>{if(value!==null)onChange(value,options.find(choice=>choice.value===value)!.label);}}/>
    {online&&cursor?<Button disabled={loading||choices.length>=500} onClick={()=>void load(true)}>
      {choices.length>=500?t('Narrow the Sector search'):t('More Sectors')}</Button>:null}
  </Space>;
}

export function ApproachOwnersEditor({open,approach,contexts,online,workspace,catalog,network,radius,onRadiusSave,onSubmit,onClose}:{
  open:boolean;approach:ApproachRecordV3;contexts:Context[];online:boolean;workspace?:RockdevOfflineWorkspaceManifestV14|RockdevOfflineWorkspaceManifestV15|RockdevOfflineWorkspaceManifestV16;
  catalog?:RockdevMapCatalog;network:z.infer<typeof ApproachNetworkBindingSchema>|null;radius:number;
  onRadiusSave:(radius:number)=>Promise<void>;onSubmit:(operation:RockdevOfflineApproachOperationV11)=>Promise<unknown>;onClose:()=>void;
}) {
  const {t,tm}=useLanguage();
  const active=approach.owners.filter(owner=>!owner.retiredAt),[owners,setOwners]=useState<Owner[]>(()=>active.map(({sectorId,pathId})=>({sectorId,pathId}))),
    [segments,setSegments]=useState<Segment[]>([]),[paths,setPaths]=useState<Path[]>([]),[labels,setLabels]=useState<Record<string,string>>({});
  const [sector,setSector]=useState<string>(),[reusePath,setReusePath]=useState(approach.paths[0]!.pathId),
    [reuseCount,setReuseCount]=useState(0),[history,setHistory]=useState<ApproachDrawingHistory>();
  const [busy,setBusy]=useState(false),[error,setError]=useState<string>();
  const [sectorBoundary,setSectorBoundary]=useState<{name:string;footprint:GeoJSON.Polygon|GeoJSON.MultiPolygon}>();
  useEffect(()=>{setSectorBoundary(undefined);if(!sector)return;let cancelled=false;
    if(online)void loadPlaceDetail(sector).then(({place})=>{if(!cancelled&&place.kind==='SECTOR'&&place.footprint)setSectorBoundary({name:place.name,footprint:place.footprint});}).catch(e=>setError(String(e)));
    else{const place=workspace?.placeHierarchy.places.find(p=>p.placeId===sector);if(place?.kind==='SECTOR'&&place.footprint)setSectorBoundary({name:place.name,footprint:place.footprint});}
    return()=>{cancelled=true;};
  },[sector,online,workspace]);
  const label=(id:string)=>labels[id]??workspace?.placeHierarchy.places.find(place=>place.placeId===id)?.name??`Sector ${id.slice(0,8)}`;
  const source=approach.paths.find(path=>path.pathId===reusePath)!,prefix=source.segmentIds.slice(0,reuseCount),
    start=prefix.length?approach.segments.find(segment=>segment.segmentId===prefix.at(-1))!.sections.at(-1)!.coordinates.at(-1)!:
      source.coordinates[0]!;
  const addShared=()=>{if(!sector)return;
    // A separate complete approach for this sector reuses the same segments.
    // Notes, ratings and future edits now have an unambiguous owner.
    const path:Path={pathId:crypto.randomUUID(),segmentIds:[...source.segmentIds],notes:source.notes,
      characteristics:source.characteristics.filter(item=>item.status==='ACTIVE').map(({key,value,valueSchemaVersion})=>({key,value,valueSchemaVersion}))};
    setPaths(current=>[...current,path]);setOwners(current=>[...current,{sectorId:sector,pathId:path.pathId}]);setSector(undefined);setHistory(undefined);};
  const addPath=(sections:ApproachSection[])=>{if(!sector)throw Error('Choose an owning Sector first.');
    const branch=sections.length?{segmentId:crypto.randomUUID(),sections}:undefined,path:Path={pathId:crypto.randomUUID(),
      segmentIds:[...prefix,...(branch?[branch.segmentId]:[])],notes:'',characteristics:[]};
    if(!path.segmentIds.length)throw Error('Draw a complete path before adding the association.');
    if(branch)setSegments(current=>[...current,branch]);setPaths(current=>[...current,path]);
    setOwners(current=>[...current,{sectorId:sector,pathId:path.pathId}]);setSector(undefined);setHistory(undefined);setError(undefined);};
  const save=async()=>{setBusy(true);setError(undefined);try{
    if(!owners.length)throw Error('Keep at least one Sector/path association, or retire the approach.');
    const removed=active.filter(old=>!owners.some(owner=>ownerKey(owner)===ownerKey(old))),newPaths=paths.filter(path=>owners.some(owner=>owner.pathId===path.pathId)),
      reused=new Set(newPaths.flatMap(path=>path.segmentIds).filter(id=>approach.segments.some(segment=>segment.segmentId===id)));
    await onSubmit({kind:'APPROACH_OWNERS',operationId:crypto.randomUUID(),observedAt:new Date().toISOString(),approachId:approach.approachId,
      expectedMembershipRevision:approach.membershipRevision,owners,newPaths,newSegments:segments.filter(segment=>newPaths.some(path=>path.segmentIds.includes(segment.segmentId))),
      sharedSegmentRevisions:approach.segments.filter(segment=>reused.has(segment.segmentId)).map(segment=>({segmentId:segment.segmentId,expectedRevision:segment.revision})),
      ownerContext:contexts.filter(context=>context.approachId===approach.approachId&&removed.some(owner=>ownerKey(owner)===ownerKey(context)))});onClose();
  }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}finally{setBusy(false);}};
  const unchanged=JSON.stringify([...owners].sort((a,b)=>ownerKey(a).localeCompare(ownerKey(b))))===
    JSON.stringify(active.map(({sectorId,pathId})=>({sectorId,pathId})).sort((a,b)=>ownerKey(a).localeCompare(ownerKey(b))));
  return <ApproachEditorSurface open={open} title={t('Sector/path associations · {value1}',{value1:approach.name??t('Unnamed approach')})} width="min(1100px, 96vw)"
    onCancel={onClose} onOk={()=>void save()} confirmLoading={busy} okText={t('Save associations')} okButtonProps={{disabled:unchanged||Boolean(sector)}}>
    <Space direction="vertical" style={{width:'100%'}}>
      {error?<Alert type="error" showIcon message={tm(error)}/>:null}
      <Typography.Paragraph>{t('Each complete approach belongs to one Sector. Approaches can reuse any or all of the same path segments.')}</Typography.Paragraph>
      {active.map(owner=><Checkbox key={ownerKey(owner)} checked={owners.some(item=>ownerKey(item)===ownerKey(owner))} disabled={busy}
        onChange={event=>setOwners(current=>event.target.checked?[...current,owner]:current.filter(item=>ownerKey(item)!==ownerKey(owner)))}>
        {label(owner.sectorId)} · {t('path {value1}',{value1:owner.pathId.slice(0,8)})}</Checkbox>)}
      <SectorPicker online={online} {...(workspace?{workspace}:{})} excluded={[]}
        onChange={(id,name)=>{setSector(id);setLabels(current=>({...current,[id]:name}));setReuseCount(0);setHistory(undefined);}}/>
      {sector?<>
        <Typography.Title level={5}>{t('Add path access for {value1}',{value1:label(sector)})}</Typography.Title>
        <Button onClick={()=>setSector(undefined)}>{t('Cancel')}</Button>
        <Select aria-label={t('Existing path')} value={reusePath} style={{width:'100%'}} options={approach.paths.filter(path=>!path.retiredAt)
          .map(path=>({value:path.pathId,label:t('{value1} m · path {value2}',{value1:Math.round(path.distanceMetres),value2:path.pathId.slice(0,8)})}))}
          onChange={value=>{setReusePath(value);setReuseCount(0);setHistory(undefined);}}/>
        <Button type="primary" onClick={addShared}>{t('Create approach using all these segments')}</Button>
        <Select aria-label={t('Reuse path through segment')} value={reuseCount} style={{width:'100%'}} options={[
          {value:0,label:t('Draw from parking')},...source.segmentIds.map((id,index)=>({value:index+1,label:t('Reuse through segment {value1} · {value2} m',
            {value1:index+1,value2:Math.round(approachLength(joinApproachCoordinates(approach.segments.find(segment=>segment.segmentId===id)!.sections.map(section=>section.coordinates))))})}))]}
          onChange={value=>{setReuseCount(value);setHistory(undefined);}}/>
        <ApproachDrawingEditor key={`${sector}:${reusePath}:${reuseCount}`} online={online} network={network} {...(catalog?{catalog}:{})} disabled={!sectorBoundary} {...(sectorBoundary?{sectorBoundary}:{})}
          start={start} initialRadius={radius} {...(history?{initialHistory:history}:{})} onHistory={setHistory}
          onRadiusSave={onRadiusSave} onSave={async sections=>addPath(sections)}/>
      </>:null}
    </Space>
  </ApproachEditorSurface>;
}
