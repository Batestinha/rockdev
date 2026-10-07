import {ApproachEditorSurface} from './workspace-approach-map.js';
import {useLanguage} from './language.js';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Alert,Button,Card,Checkbox,Empty,Input,InputNumber,Modal,Popconfirm,Select,Space,Tag,Typography} from 'antd';
import {ArrowDownToLine,MapPin,ParkingCircle,Pencil,RefreshCw,Share2,Trash2} from 'lucide-react';
import {RockdevOfflineApproachOperationSchema,approachLength,approachDistanceCharacteristic,matchesApproachPathFilters,type ApproachRecord,type ApproachCoordinate,
  type RockdevAccessEndpointContextV2Schema,
  type ApproachSection,type CharacteristicStars,type RockdevPlaceV5,type RockdevAccessPlaceResponseV2,type RockdevMapCatalog,
  type RockdevOfflineApproachOperation} from '@topomare/rockdev-contracts';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {approachJournalDrafts} from './offline-approach-drafts.js';
import {ApproachMap} from './ApproachMap.js';
import {ApproachDrawingEditor} from './ApproachDrawingEditor.js';
import {ApproachOwnersEditor} from './ApproachOwnersEditor.js';
import {HistoricalApproaches} from './HistoricalApproaches.js';
import type {ApproachDrawingHistory} from './approach-drawing.js';
import {loadSharedPlaceAccess,loadSharedEndpointContext,submitSharedApproachOperation} from './shared-access-api.js';
import type {z} from 'zod';
import {loadMapCatalog} from './map-catalog-api.js';
import {downloadApproachFile,exportApproachGpx,parkingDrivingLinks,shareApproachFile} from './approach-export.js';
import {characteristicStarOptions} from './TopoProblemDetails.js';

type EditPath={approach:ApproachRecord;segmentId:string;selectedPathIds:string[];history?:ApproachDrawingHistory};
type NewPath={approachId:string;pathId:string;segmentId:string;name:string;parkingId?:string|undefined;entryPointId?:string|undefined;history?:ApproachDrawingHistory|undefined};
type PointEdit={kind:'PARKING'|'ENTRY_POINT';id:string;name:string;coordinate?:ApproachCoordinate;notes:string;revision?:number};
export function SharedApproachPanel({place,online,canEdit,onChanged}:{place:RockdevPlaceV5;online:boolean;canEdit:boolean;onChanged:()=>void}){
  const {t,tm}=useLanguage();
  const offline=useRockdevOffline(),[server,setServer]=useState<RockdevAccessPlaceResponseV2>(),[catalog,setCatalog]=useState<RockdevMapCatalog>();
  const [error,setError]=useState<string>(),[notice,setNotice]=useState<string>(),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false);
  const [newPath,setNewPath]=useState<NewPath>(),[editing,setEditing]=useState<EditPath>(),[point,setPoint]=useState<PointEdit>();
  const [openDrawing,setOpenDrawing]=useState(false),[openPoint,setOpenPoint]=useState(false),[rankOpen,setRankOpen]=useState(false),[tiers,setTiers]=useState<Record<string,number|null>>({});
  const [details,setDetails]=useState<{approachId:string;pathId:string;name:string;notes:string;steepness?:CharacteristicStars|undefined;safety?:CharacteristicStars|undefined}>();
  const [retry,setRetry]=useState<RockdevOfflineApproachOperation>();
  const [membership,setMembership]=useState<ApproachRecord>(),[membershipOpen,setMembershipOpen]=useState(false);
  const [pointContext,setPointContext]=useState<z.infer<typeof RockdevAccessEndpointContextV2Schema>>(),[pointLoading,setPointLoading]=useState(false);
  const [pathFilters,setPathFilters]=useState<Partial<Record<'APPROACH_DISTANCE'|'APPROACH_STEEPNESS'|'APPROACH_SAFETY',CharacteristicStars[]>>>({});
  const workspace=offline.snapshot?.workspace,saved=workspace?.schemaVersion===13?workspace:undefined;
  const drafts=useMemo(()=>saved?approachJournalDrafts(saved.access,offline.queue,offline.actorId):undefined,[saved,offline.queue,offline.actorId]);
  const relatedDrafts=drafts?.retained.filter(r=>{const op=r.operation;return op.kind==='APPROACH_CREATE'?op.owners.some(o=>o.sectorId===place.placeId):
    'approachId' in op?drafts.access.approaches.some(a=>a.approachId===op.approachId&&a.owners.some(o=>o.sectorId===place.placeId)):
    op.kind==='APPROACH_PREFERENCES'?op.sectorId===place.placeId:true;})??[];
  const local=!online||relatedDrafts.length>0;
  const access=local?drafts?.access:undefined;
  const approaches=(access?.approaches??server?.approaches??[]).filter(a=>!a.retiredAt&&a.owners.some(o=>o.sectorId===place.placeId&&!o.retiredAt));
  const visibleApproaches=approaches.filter(a=>matchesApproachPathFilters(a.paths.find(p=>p.pathId===a.owners.find(o=>o.sectorId===place.placeId)!.pathId)!,
    (['APPROACH_DISTANCE','APPROACH_STEEPNESS','APPROACH_SAFETY'] as const).flatMap(key=>pathFilters[key]?.length?[{key,acceptedStars:pathFilters[key]!}]:[])));
  const parkings=(access?.parkings??server?.parkings??[]).filter(p=>!p.tombstonedAt);
  const entries=(access?.entryPoints??server?.accessPoints??[]).filter(e=>e.sectorId===place.placeId&&!e.tombstonedAt);
  const contexts=access?.ownerContext??server?.ownerContext??[];
  const preferenceRevision=access?.sectorPreferences.find(p=>p.sectorId===place.placeId)?.revision??server?.preferenceRevision??undefined;
  const network=online&&server?server.network:saved?.access.currentNetwork??null;
  const mapCatalog=catalog??saved?.mapCatalog??undefined;
  const editable=online?canEdit:offline.canCapture('rockdev.curate');
  const alive=useRef(true),reloadGeneration=useRef(0),reloadAbort=useRef<AbortController|undefined>(undefined);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;reloadAbort.current?.abort();};},[]);
  const reload=useCallback(async()=>{
    reloadAbort.current?.abort();const generation=++reloadGeneration.current;
    if(!online)return;const controller=new AbortController();reloadAbort.current=controller;setLoading(true);
    try{const value=await loadSharedPlaceAccess(place.placeId,controller.signal);if(alive.current&&generation===reloadGeneration.current)setServer(value);}
    catch(e){if(alive.current&&!controller.signal.aborted)setError(e instanceof Error?e.message:String(e));}
    finally{if(alive.current&&generation===reloadGeneration.current)setLoading(false);}
  },[online,place.placeId]);
  useEffect(()=>{void reload();},[reload]);
  useEffect(()=>{
    setPointContext(undefined);setPointLoading(false);
    if(!online||!openPoint||!point?.revision)return;
    const controller=new AbortController();setPointLoading(true);
    void loadSharedEndpointContext(point.id,point.kind,controller.signal).then(context=>{if(!controller.signal.aborted)setPointContext(context);})
      .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:String(e));})
      .finally(()=>{if(!controller.signal.aborted)setPointLoading(false);});
    return()=>controller.abort();
  },[online,openPoint,point?.id,point?.revision]);
  useEffect(()=>{if(!online)return;const controller=new AbortController();void loadMapCatalog(controller.signal).then(setCatalog).catch(()=>undefined);
    return()=>controller.abort();},[online]);
  const common=()=>({operationId:crypto.randomUUID(),observedAt:new Date().toISOString()});
  const submit=async(input:RockdevOfflineApproachOperation)=>{
    const op=RockdevOfflineApproachOperationSchema.parse(input);setBusy(true);setError(undefined);setNotice(undefined);
    try{
      if(!online||relatedDrafts.length){
        const journalDependencies=drafts?.retained.map(r=>({batchId:r.batchId,operationId:r.operation.operationId}));
        await offline.queueOperations([{...op,...(journalDependencies?.length?{journalDependencies}:{})}]);
        setNotice('Approach draft saved on this device.');
      }else{
        setRetry(op);await submitSharedApproachOperation(op);setRetry(undefined);setNotice('Approach saved.');await reload();
        if(offline.unlocked)await offline.cacheWorkspace();
      }
      onChanged();return true;
    }catch(e){setError(e instanceof Error?e.message:String(e));throw e;}finally{if(alive.current)setBusy(false);}
  };
  const saveDrawing=async(sections:ApproachSection[])=>{
    if(editing){const a=editing.approach,segment=a.segments.find(s=>s.segmentId===editing.segmentId)!;
      await submit({...common(),kind:'APPROACH_SEGMENT',approachId:a.approachId,segmentId:segment.segmentId,expectedSegmentRevision:segment.revision,
        selectedPathIds:editing.selectedPathIds,ownerContext:contexts.filter(c=>c.approachId===a.approachId&&editing.selectedPathIds.includes(c.pathId)),sections});
    }else if(newPath){
      if(!newPath.name.trim()||!newPath.parkingId||!newPath.entryPointId)throw Error('Name the approach and choose parking and a named entry.');
      await submit({...common(),kind:'APPROACH_CREATE',approachId:newPath.approachId,name:newPath.name,parkingId:newPath.parkingId,
        segments:[{segmentId:newPath.segmentId,sections}],paths:[{pathId:newPath.pathId,entryPointId:newPath.entryPointId,segmentIds:[newPath.segmentId],notes:'',characteristics:[]}],
        owners:[{sectorId:place.placeId,pathId:newPath.pathId}]});
    }
    setOpenDrawing(false);setEditing(undefined);setNewPath(undefined);
  };
  const editHistory=useCallback((history:ApproachDrawingHistory)=>{
    if(editing)setEditing(e=>e?{...e,history}:e);else setNewPath(n=>n?{...n,history}:n);
  },[Boolean(editing)]);
  const savePoint=async()=>{
    if(!point?.coordinate||!point.name.trim())throw Error('Choose a map position and name for this point.');
    const fields={...common(),name:point.name,notes:point.notes,location:{type:'Point' as const,coordinates:point.coordinate},provenance:{source:'MANUAL' as const}};
    if(online&&point.revision&&pointContext?.endpointRevision!==point.revision)
      throw Error('Refresh this endpoint before saving; its revision or shared editing context is unavailable.');
    const ownerContext=online&&point.revision?pointContext!.ownerContext:contexts;
    if(point.kind==='PARKING')await submit(point.revision?{...fields,kind:'APPROACH_PARKING_UPDATE',parkingId:point.id,
      expectedRevision:point.revision,placeIds:parkings.find(p=>p.parkingId===point.id)!.placeIds,ownerContext}:
      {...fields,kind:'APPROACH_PARKING_CREATE',parkingId:point.id,placeIds:[place.placeId]});
    else await submit(point.revision?{...fields,kind:'APPROACH_ENTRY_UPDATE',entryPointId:point.id,expectedRevision:point.revision,ownerContext}:
      {...fields,kind:'APPROACH_ENTRY_CREATE',entryPointId:point.id,sectorId:place.placeId});
    setOpenPoint(false);setPoint(undefined);
  };
  const retirePoint=async(id:string,kind:'PARKING'|'ENTRY_POINT',revision:number)=>{
    const ownerContext=online?(await loadSharedEndpointContext(id,kind)).ownerContext:contexts;
    await submit({...common(),kind:'APPROACH_ENDPOINT_RETIRE',endpointId:id,endpointKind:kind,expectedRevision:revision,
      reason:'Retired unused endpoint from Sector approach editor',ownerContext});
  };
  const drawingSegment=editing?.approach.segments.find(s=>s.segmentId===editing.segmentId);
  const start=drawingSegment?.sections[0]?.coordinates[0]??parkings.find(p=>p.parkingId===newPath?.parkingId)?.location.coordinates;
  const end=drawingSegment?.sections.at(-1)?.coordinates.at(-1)??entries.find(e=>e.accessPointId===newPath?.entryPointId)?.location.coordinates;
  const mapCenter=point?.coordinate??(place.kind==='BOULDER'?place.location?.coordinates:place.labelPoint.coordinates)??start??[-9,38.5] as ApproachCoordinate;
  const fileFor=(a:ApproachRecord)=>{const owner=a.owners.find(o=>o.sectorId===place.placeId)!,path=a.paths.find(p=>p.pathId===owner.pathId)!;
    const parking=parkings.find(p=>p.parkingId===a.parkingId),entry=entries.find(e=>e.accessPointId===path.entryPointId);
    if(!parking||!entry)throw Error('Save this complete path’s exact parking and entry before exporting.');return exportApproachGpx(a,place.placeId,parking,entry);};
  const attempt=(action:()=>Promise<unknown>)=>void action().catch(e=>setError(e instanceof Error?e.message:String(e)));
  return <Space direction="vertical" style={{width:'100%'}}>
    {error?<Alert type="error" showIcon message={tm(error)} action={retry&&online?<Button size="small" onClick={()=>attempt(()=>submit(retry))}>{t("Retry original edit")}</Button>:undefined}/>:null}
    {notice?<Alert type="success" showIcon message={tm(notice)}/>:null}
    {drafts?.issues.length?<Alert type="warning" message={t("Some saved approach drafts need comparison")} description={drafts.issues.map(i=>i.message).join(' ')}/>:null}
    {!openDrawing&&!openPoint&&!membershipOpen?<><Space wrap><Button icon={<RefreshCw size={14}/>} loading={loading} disabled={!online} onClick={()=>void reload()}>{t("Refresh access")}</Button>
      {editable&&place.kind==='SECTOR'?<Button icon={<ParkingCircle size={15}/>} onClick={()=>{setPoint({kind:'PARKING',id:crypto.randomUUID(),name:'',notes:''});setOpenPoint(true);}}>{t("Add parking")}</Button>:null}
      {editable&&place.kind==='SECTOR'?<>
        <Button icon={<MapPin size={15}/>} onClick={()=>{setPoint({kind:'ENTRY_POINT',id:crypto.randomUUID(),name:'',notes:''});setOpenPoint(true);}}>{t("Add named entry")}</Button>
        <Button type="primary" disabled={!parkings.length||!entries.length} onClick={()=>{setEditing(undefined);setNewPath(n=>n??{approachId:crypto.randomUUID(),pathId:crypto.randomUUID(),segmentId:crypto.randomUUID(),name:''});setOpenDrawing(true);}}>{t("Draw approach")}</Button>
        <Button disabled={!approaches.length} onClick={()=>{setTiers(Object.fromEntries(approaches.map(a=>[a.approachId,a.owners.find(o=>o.sectorId===place.placeId)!.preferenceTier])));setRankOpen(true);}}>{t("Order preferences")}</Button>
      </>:null}
    </Space>
    {!online&&!saved?<Alert type="info" message={t("Unlock a saved workspace with these Sector approaches before editing offline.")}/>:null}
    {parkings.map(p=>{const links=parkingDrivingLinks(p.location.coordinates);return <Card size="small" key={p.parkingId} title={p.name}
      extra={editable?<Space wrap><Button size="small" icon={<Pencil size={14}/>} onClick={()=>{setPoint({kind:'PARKING',id:p.parkingId,name:p.name,notes:p.notes??'',coordinate:p.location.coordinates,revision:p.aggregateRevision});setOpenPoint(true);}}>{t("Edit")}</Button>
        <Popconfirm title={t("Retire this parking? Every approach that uses it must be reassigned or retired first.")} onConfirm={()=>attempt(()=>retirePoint(p.parkingId,'PARKING',p.aggregateRevision))}>
          <Button size="small" danger icon={<Trash2 size={14}/>} disabled={busy}>{t("Retire parking")}</Button></Popconfirm></Space>:null}>
      {p.notes?<Typography.Paragraph style={{whiteSpace:'pre-wrap'}}>{p.notes}</Typography.Paragraph>:null}
      <Space wrap><Typography.Text type="secondary">{t("Drive to parking:")}</Typography.Text><a href={links.google} target="_blank" rel="noopener noreferrer">{t("Google Maps")}</a><a href={links.apple} target="_blank" rel="noopener noreferrer">{t("Apple Maps")}</a></Space>
    </Card>;})}
    {entries.map(e=><Card size="small" key={e.accessPointId} title={e.name} extra={editable?<Space wrap><Button size="small" icon={<Pencil size={14}/>}
      onClick={()=>{setPoint({kind:'ENTRY_POINT',id:e.accessPointId,name:e.name,notes:e.notes??'',coordinate:e.location.coordinates,revision:e.aggregateRevision});setOpenPoint(true);}}>{t("Edit entry")}</Button>
      <Popconfirm title={t("Retire this entry? Every approach that uses it must be reassigned or retired first.")} onConfirm={()=>attempt(()=>retirePoint(e.accessPointId,'ENTRY_POINT',e.aggregateRevision))}>
        <Button size="small" danger disabled={busy}>{t("Retire entry")}</Button></Popconfirm></Space>:null}>
      {e.notes?<Typography.Text>{e.notes}</Typography.Text>:null}</Card>)}
    {place.kind==='SECTOR'&&!loading&&!approaches.length?<Empty description={t("No complete approaches saved for this Sector.")}/>:null}
    {place.kind==='SECTOR'&&approaches.length?<Space wrap>{(['APPROACH_DISTANCE','APPROACH_STEEPNESS','APPROACH_SAFETY'] as const).map(key=>
      <label key={key}>{key==='APPROACH_DISTANCE' ? t("Distance") : key==='APPROACH_SAFETY' ? t("Safety") : t("Steepness")}
        <Select mode="multiple" aria-label={t("Filter {value1}", {value1: key==='APPROACH_DISTANCE'?'distance':key==='APPROACH_SAFETY'?'safety':'steepness'})} style={{minWidth:170}}
          placeholder={t("Any")} allowClear value={pathFilters[key]??[]} options={characteristicStarOptions(key)}
          onChange={value=>setPathFilters(current=>({...current,[key]:value}))}/></label>)}</Space>:null}
    {approaches.length&&!visibleApproaches.length?<Empty description={t("No complete Sector path matches these characteristics.")}/>:null}
    {visibleApproaches.map(a=>{const owner=a.owners.find(o=>o.sectorId===place.placeId)!,path=a.paths.find(p=>p.pathId===owner.pathId)!;
      return <Card size="small" key={a.approachId} title={<Space wrap>{a.name}{owner.preferred?<Tag color="green">{t("Preferred")}</Tag>:null}<Tag>{owner.preferenceTier===null ? t("Unranked") : t("Tier {value1}", {value1: owner.preferenceTier})}</Tag></Space>}>
        <Space wrap><Typography.Text>{t("{value1} metres", {value1: Math.round(path.distanceMetres)})}</Typography.Text><Tag>{t("Distance: {value1}", {value1: approachDistanceCharacteristic(path.distanceMetres).stars})}</Tag>
          {path.characteristics.map(c=><Tag key={c.key} {...(c.status==='NEEDS_REVIEW'?{color:'orange'}:{})}>{c.key==='APPROACH_SAFETY' ? t("Safety") : t("Steepness")}: {c.value.stars}{c.status==='NEEDS_REVIEW' ? t(" · review geometry") : ''}</Tag>)}</Space>
        {path.notes?<Typography.Paragraph style={{whiteSpace:'pre-wrap'}}>{path.notes}</Typography.Paragraph>:null}
        <Space wrap><Button icon={<ArrowDownToLine size={14}/>} onClick={()=>{try{downloadApproachFile(fileFor(a));}catch(e){setError(e instanceof Error?e.message:String(e));}}}>{t("Export GPX")}</Button>
          <Button icon={<Share2 size={14}/>} onClick={()=>attempt(async()=>shareApproachFile(fileFor(a)))}>{t("Share walking path")}</Button>
          {editable?<><Button icon={<Pencil size={14}/>} onClick={()=>{setNewPath(undefined);setEditing({approach:a,segmentId:path.segmentIds[0]!,selectedPathIds:[path.pathId]});setOpenDrawing(true);}}>{t("Edit geometry")}</Button>
            <Button onClick={()=>setDetails({approachId:a.approachId,pathId:path.pathId,name:a.name,notes:path.notes,
              ...(path.characteristics.find(c=>c.key==='APPROACH_STEEPNESS')?{steepness:path.characteristics.find(c=>c.key==='APPROACH_STEEPNESS')!.value.stars}:{}),
              ...(path.characteristics.find(c=>c.key==='APPROACH_SAFETY')?{safety:path.characteristics.find(c=>c.key==='APPROACH_SAFETY')!.value.stars}:{})})}>{t("Edit details")}</Button>
            <Button onClick={()=>{if(membership?.approachId!==a.approachId||membership.membershipRevision!==a.membershipRevision)setMembership(a);setMembershipOpen(true);}}>{t("Edit owning Sectors")}</Button>
            <Popconfirm title={t("Retire this shared approach for every owner?")} onConfirm={()=>attempt(()=>submit({...common(),kind:'APPROACH_RETIRE',approachId:a.approachId,
              expectedIdentityRevision:a.identityRevision,expectedMembershipRevision:a.membershipRevision,reason:'Retired from Sector approach editor',ownerContext:contexts.filter(c=>c.approachId===a.approachId)}))}>
              <Button danger icon={<Trash2 size={14}/>}>{t("Retire")}</Button></Popconfirm></>:null}
        </Space>
      </Card>;
    })}
    {server?.historicalRoutes?<HistoricalApproaches records={server.historicalRoutes} online={online} canEdit={canEdit}
      {...(mapCatalog?{catalog:mapCatalog}:{})} onChanged={()=>{void reload();onChanged();}}/>:null}
    </>:null}
    {membership?<ApproachOwnersEditor key={`${membership.approachId}:${membership.membershipRevision}`} open={membershipOpen} approach={membership}
      contexts={contexts} online={online} network={network} {...(saved?{workspace:saved}:{})} {...(mapCatalog?{catalog:mapCatalog}:{})}
      radius={offline.snapshot?.approachSnapRadiusMetres??server?.snapRadiusMetres??25} onRadiusSave={offline.rememberApproachSnapRadius}
      onSubmit={async op=>{await submit(op);setMembership(undefined);}} onClose={()=>setMembershipOpen(false)}/>:null}
    <ApproachEditorSurface open={openDrawing} title={editing ? t("Edit shared approach geometry") : t("Draw a complete Sector approach")} width="min(1100px, 96vw)" footer={null} onCancel={()=>setOpenDrawing(false)}>
      {editing?<>
        <Select aria-label={t("Shared segment")} value={editing.segmentId} style={{width:'100%'}} options={editing.approach.segments.filter(s=>editing.approach.paths.some(p=>p.segmentIds.includes(s.segmentId))).map((s,i)=>({value:s.segmentId,label:t("Segment {value1} · {value2} m", {value1: i+1, value2: Math.round(approachLength(s.sections.flatMap(s=>s.coordinates)))})}))}
          onChange={segmentId=>setEditing(e=>e?{approach:e.approach,segmentId,selectedPathIds:e.approach.paths.filter(p=>p.segmentIds.includes(segmentId)&&e.approach.owners.some(o=>o.pathId===p.pathId&&o.sectorId===place.placeId)).map(p=>p.pathId)}:e)}/>
        <Typography.Paragraph>{t("Choose the Sector paths to change. Paths excluded here keep their geometry through a fork.")}</Typography.Paragraph>
        <Checkbox.Group value={editing.selectedPathIds} options={editing.approach.owners.filter(o=>editing.approach.paths.find(p=>p.pathId===o.pathId)!.segmentIds.includes(editing.segmentId)).map(o=>({value:o.pathId,
          label:workspace?.placeHierarchy.places.find(p=>p.placeId===o.sectorId)?.name??`Sector ${o.sectorId.slice(0,8)}`}))}
          onChange={selected=>setEditing(e=>e?{...e,selectedPathIds:selected as string[]}:e)}/>
      </>:newPath?<Space direction="vertical" style={{width:'100%'}}>
        <label>{t("Approach name")}<Input value={newPath.name} maxLength={240} onChange={e=>setNewPath(n=>n?{...n,name:e.target.value}:n)}/></label>
        <Select aria-label={t("Parking")} placeholder={t("Choose parking")} value={newPath.parkingId??null} options={parkings.map(p=>({value:p.parkingId,label:p.name}))}
          onChange={parkingId=>setNewPath(n=>n?{...n,parkingId,history:undefined}:n)}/>
        <Select aria-label={t("Named Sector entry")} placeholder={t("Choose named entry")} value={newPath.entryPointId??null} options={entries.map(e=>({value:e.accessPointId,label:e.name}))}
          onChange={entryPointId=>setNewPath(n=>n?{...n,entryPointId,history:undefined}:n)}/>
      </Space>:null}
      {openDrawing&&start&&end?<ApproachDrawingEditor key={`${editing?.segmentId??newPath?.segmentId}:${newPath?.parkingId??''}:${newPath?.entryPointId??''}`} {...(mapCatalog?{catalog:mapCatalog}:{})}
        online={online} network={network} start={start} end={end} initialSections={drawingSegment?.sections??[]}
        initialRadius={offline.snapshot?.approachSnapRadiusMetres??server?.snapRadiusMetres??saved?.access.snapRadiusMetres??25}
        {...(editing?.history??newPath?.history?{initialHistory:(editing?.history??newPath?.history)!}:{})}
        onHistory={editHistory} onRadiusSave={offline.rememberApproachSnapRadius} onSave={saveDrawing}/>:null}
    </ApproachEditorSurface>
    <ApproachEditorSurface open={openPoint} title={point?.revision ? t("Edit saved point") : point?.kind==='PARKING' ? t("Place parking") : t("Place named Sector entry")} width="min(900px, 96vw)"
      onCancel={()=>setOpenPoint(false)} onOk={()=>attempt(savePoint)} confirmLoading={busy}
      okButtonProps={{disabled:busy||!point?.coordinate||!point.name.trim()||pointLoading||online&&Boolean(point?.revision)&&!pointContext}}>
      {point?<Space direction="vertical" style={{width:'100%'}}><label>{t("Name")}<Input value={point.name} maxLength={240} onChange={e=>setPoint(p=>p?{...p,name:e.target.value}:p)}/></label>
        <Typography.Text>{t("Select its exact position on the map.")}</Typography.Text>
        {pointContext?.ownerContext.length?<Alert type="info" message={t("Moving this point affects {value1} complete Sector paths.", {value1: pointContext.ownerContext.length})}
          description={pointContext.sectorNames.map(s=>s.name).join(', ')}/>:null}
        <ApproachMap {...(mapCatalog?{catalog:mapCatalog}:{})} online={online} center={mapCenter} readOnly={busy}
          endpoints={point.coordinate?[{id:point.id,name:point.name||'Selected position',coordinate:point.coordinate}]:[]}
          {...(place.kind==='SECTOR'&&place.footprint?{footprint:place.footprint as GeoJSON.Polygon}:{})} onPick={coordinate=>setPoint(p=>p?{...p,coordinate}:p)}/>
        {point.coordinate?<Typography.Text type="secondary">{point.coordinate[1]}, {point.coordinate[0]}</Typography.Text>:null}
        <label>{t("Notes")}<Input.TextArea value={point.notes} maxLength={10000} onChange={e=>setPoint(p=>p?{...p,notes:e.target.value}:p)}/></label>
      </Space>:null}
    </ApproachEditorSurface>
    <Modal open={rankOpen} title={t("Sector approach preferences")} confirmLoading={busy} onCancel={()=>setRankOpen(false)} onOk={()=>attempt(async()=>{
      if(!preferenceRevision)throw Error('Refresh this Sector preference revision before saving.');
      await submit({...common(),kind:'APPROACH_PREFERENCES',sectorId:place.placeId,expectedRevision:preferenceRevision,
        preferences:approaches.map(a=>({approachId:a.approachId,tier:tiers[a.approachId]??null}))});setRankOpen(false);})}>
      <Typography.Paragraph>{t("Lowest assigned tier is preferred. Ties are allowed. Leave blank for an unranked alternative.")}</Typography.Paragraph>
      {approaches.map(a=><label key={a.approachId} className="approach-preference-row">{a.name}<InputNumber min={1} max={Number.MAX_SAFE_INTEGER} precision={0}
        aria-label={t("Preference tier for {value1}", {value1: a.name})} value={tiers[a.approachId]??null} placeholder={t("Unranked")} onChange={tier=>setTiers(current=>({...current,[a.approachId]:tier}))}/></label>)}
    </Modal>
    <Modal open={Boolean(details)} title={t("Approach identity and path details")} onCancel={()=>setDetails(undefined)} confirmLoading={busy} onOk={()=>attempt(async()=>{
      if(!details)return;const a=approaches.find(a=>a.approachId===details.approachId),path=a?.paths.find(p=>p.pathId===details.pathId);if(!a||!path)throw Error('Refresh this approach before saving details.');
      if(details.name!==a.name)await submit({...common(),kind:'APPROACH_IDENTITY',approachId:a.approachId,expectedIdentityRevision:a.identityRevision,name:details.name,ownerContext:[]});
      const value=[...(details.steepness===undefined?[]:[{key:'APPROACH_STEEPNESS' as const,valueSchemaVersion:1 as const,value:{stars:details.steepness}}]),
        ...(details.safety===undefined?[]:[{key:'APPROACH_SAFETY' as const,valueSchemaVersion:1 as const,value:{stars:details.safety}}])];
      await submit({...common(),kind:'APPROACH_PATH',approachId:a.approachId,pathId:path.pathId,ownerContext:contexts.filter(c=>c.approachId===a.approachId&&c.pathId===path.pathId),
        notes:{expectedRevision:path.notesRevision,value:details.notes},characteristics:{expectedRevision:path.characteristicsRevision,expectedGeometryRevision:path.geometryRevision,value}});setDetails(undefined);})}>
      {details?<Space direction="vertical" style={{width:'100%'}}><label>{t("Shared approach name")}<Input maxLength={240} value={details.name} onChange={e=>setDetails(d=>d?{...d,name:e.target.value}:d)}/></label>
        <label>{t("Sector path notes")}<Input.TextArea maxLength={10000} value={details.notes} onChange={e=>setDetails(d=>d?{...d,notes:e.target.value}:d)}/></label>
        <label>{t("Steepness")}<Select allowClear value={details.steepness??null} options={characteristicStarOptions('APPROACH_STEEPNESS')} onChange={steepness=>setDetails(d=>d?{...d,steepness}:d)}/></label>
        <label>{t("Safety")}<Select allowClear value={details.safety??null} options={characteristicStarOptions('APPROACH_SAFETY')} onChange={safety=>setDetails(d=>d?{...d,safety}:d)}/></label>
      </Space>:null}
    </Modal>
  </Space>;
}
