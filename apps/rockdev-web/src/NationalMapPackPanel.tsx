import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Button, Checkbox, Collapse, InputNumber, List, Modal, Progress, Select, Space, Steps, Tag, Typography } from "antd";
import { Download, Upload } from "lucide-react";
import { ORTHOPHOTO_SELECTION_POLICY,NationalMapPackRequestSchema, NationalMapPackStatusSchema, type MapLayerDescriptor, type NationalMapPackRequest, type NationalMapPackStatus, type RockdevNationalMapCatalog } from "@topomare/rockdev-contracts";
import { createNationalMapPack, loadNationalMapPack } from "./national-map-pack-api.js";
import { type MountedNationalMapPack } from "./offline-pmtiles.js";
import { downloadAndInstallMapPack, installMapPackFromFile, installedMapPacks, openInstalledMapPack, reopenInstalledMapPacks,
  removeInstalledMapPack } from "./saved-map-packs.js";
import type { RockdevMapViewport } from "./RockdevOfflinePanel.js";
import { removeGeographicSearchRegions } from "./geographic-search-offline.js";
import {useLanguage} from "./language.js";
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {sharedApproachesEnabled} from './combined-features.js';
import {themedConfirm} from './antd-feedback.js';

/** One retained request moves through these phases; a reload resumes the same request without duplicate jobs. */
type FlowPhase='PREPARING'|'DOWNLOADING'|'PHOTOS'|'DONE'|'FAILED';
interface AreaFlow {version:2;request:NationalMapPackRequest;includePhotos:boolean;phase:FlowPhase;status?:NationalMapPackStatus|undefined;
  error?:string|undefined;photos?:{photos:number;bytes:number}|undefined;photosError?:string|undefined}
const flowKey=(actorId:string)=>`rockdev-area-flow-v2:${actorId}`;
function readFlow(actorId:string):AreaFlow|undefined{
  try{const value=JSON.parse(localStorage.getItem(flowKey(actorId))??'null') as AreaFlow|null;
    if(!value||value.version!==2)return undefined;
    return {...value,request:NationalMapPackRequestSchema.parse(value.request),...(value.status?{status:NationalMapPackStatusSchema.parse(value.status)}:{})};}
  catch{return undefined;}
}
function writeFlow(actorId:string,flow:AreaFlow|undefined){
  try{if(flow)localStorage.setItem(flowKey(actorId),JSON.stringify(flow));else localStorage.removeItem(flowKey(actorId));}catch{/* The server retains the request; only automatic resume is lost. */}
}
const megabytes=(bytes:number)=>(bytes/1024**2).toFixed(0);
const onCellular=()=>(navigator as Navigator&{connection?:{type?:string}}).connection?.type==='cellular';

export function NationalMapPackPanel({catalog,sourceIds,layerIds,layers,mapRevision,sourceSha256,basemap='PLAIN',viewport,online,actorId,onMounted,onSavePhotos,onSaveWorkspace,onRequestUnlock}:{
  catalog:RockdevNationalMapCatalog;sourceIds:string[];layerIds:string[];layers:MapLayerDescriptor[];viewport?:RockdevMapViewport|undefined;online:boolean;
  actorId:string;
  mapRevision?:string|undefined;sourceSha256?:string|undefined;
  basemap?:'TOPOGRAPHIC'|'PLAIN';
  onMounted:(pack:MountedNationalMapPack)=>void;
  onSaveWorkspace?:(()=>Promise<void>)|undefined;
  onSavePhotos?:((bounds:{west:number;south:number;east:number;north:number},onProgress:(saved:number,total:number)=>void)=>Promise<{photos:number;bytes:number}>)|undefined;
  /** Opens inline PIN setup or unlock; the flow continues once storage is unlocked. */
  onRequestUnlock?:(()=>void)|undefined;
}) {
  const {t,dateLocale,tm}=useLanguage();
  const offline=useRockdevOffline();
  const savedSectors=offline.unlocked&&(offline.snapshot?.workspace.schemaVersion===14||(offline.snapshot?.workspace.schemaVersion===15||offline.snapshot?.workspace.schemaVersion===16))?
    offline.snapshot.workspace.placeHierarchy.places.filter(p=>p.kind==='SECTOR'):[];
  const inView=(point:readonly number[]|undefined)=>!!viewport&&!!point&&point[0]!>=viewport.west&&point[0]!<=viewport.east&&point[1]!>=viewport.south&&point[1]!<=viewport.north;
  // Approaches default to the saved sectors inside the area; Advanced can change the selection.
  const sectorsInView=savedSectors.filter(sector=>inView('labelPoint' in sector?sector.labelPoint?.coordinates:undefined)).map(sector=>sector.placeId);
  const [sectorOverride,setSectorOverride]=useState<string[]>();
  const sectorIds=sharedApproachesEnabled?(sectorOverride??sectorsInView):[];
  const [zoom,setZoom]=useState<number>();
  const [flow,setFlowState]=useState<AreaFlow|undefined>(()=>readFlow(actorId));
  const setFlow=useCallback((next:AreaFlow|undefined)=>{writeFlow(actorId,next);setFlowState(next);},[actorId]);
  const [includePhotos,setIncludePhotos]=useState(false),[includeNavigation,setIncludeNavigation]=useState(true);
  const navigationArea=(catalog.schemaVersion===5||catalog.schemaVersion===6)&&viewport?catalog.navigationDatasets.find(area=>{
    const b=area.coverage;return viewport.west>=b.west&&viewport.east<=b.east&&viewport.south>=b.south&&viewport.north<=b.north;
  }):undefined;
  const [progress,setProgress]=useState<number>(),[photoProgress,setPhotoProgress]=useState<{saved:number;total:number}>();
  const [mounted,setMounted]=useState<MountedNationalMapPack>();const input=useRef<HTMLInputElement>(null);
  const [installed,setInstalled]=useState<Awaited<ReturnType<typeof installedMapPacks>>>([]);
  const [storage,setStorage]=useState<{available:number;quota:number}>();
  const [error,setError]=useState<string>(),[busy,setBusy]=useState(false),[pendingStart,setPendingStart]=useState(false);
  const running=useRef(false);
  const maximumZoom=zoom??Math.min(19,Math.max(8,Math.ceil(viewport?.zoom??14)+1));
  useEffect(()=>{if(!onSavePhotos)setIncludePhotos(false);},[onSavePhotos]);
  const refreshStorage=useCallback(()=>{
    void installedMapPacks(actorId).then(setInstalled).catch(()=>undefined);
    void navigator.storage.estimate().then(estimate=>{if(estimate.quota!==undefined&&estimate.usage!==undefined)
      setStorage({available:Math.max(0,estimate.quota-estimate.usage),quota:estimate.quota});}).catch(()=>undefined);
  },[actorId]);
  useEffect(refreshStorage,[refreshStorage,flow?.phase,mounted?.outerSha256]);
  useEffect(()=>{
    let active=true;
    void offline.readSavedWorkspace().then(workspace=>reopenInstalledMapPacks(actorId,catalog,pack=>{if(active){onMounted(pack);setMounted(pack);}},workspace))
      .catch(e=>{if(active)setError(e instanceof Error?e.message:"Could not reopen saved map");});
    return()=>{active=false;};
  },[actorId,catalog.catalogVersion,offline.unlocked]);

  const buildRequest=():NationalMapPackRequest=>{
    if(!viewport)throw new Error('Move the map to the area you want to save.');
    if(!mapRevision)throw Error('Wait for the map imagery publication revision before saving this area.');
    const {west,south,east,north}=viewport;
    return NationalMapPackRequestSchema.parse({schemaVersion:catalog.schemaVersion===6?13:catalog.schemaVersion===5?12:11,savedSectorIds:sectorIds,
      ...(includeNavigation&&navigationArea?{navigationDatasetId:navigationArea.datasetId}:{}),
      presentation:{basemap,imageryPolicy:ORTHOPHOTO_SELECTION_POLICY,localPublicationRevision:mapRevision},
      layerIds:[...new Set([...layerIds.filter(id=>id!=='ortofotos'),'lneg-geological-sheets'])],mapRevision,sourceSha256,catalogVersion:catalog.catalogVersion,bounds:{west,south,east,north},maximumZoom,
      sourceIds:sourceIds.length>1?sourceIds.filter(id=>!catalog.sources.some(source=>source.sourceId===id&&source.kind==="VECTOR_PMTILES"&&source.role==="VECTOR_BASEMAP"&&source.vectorSchema==="PROTOMAPS")):sourceIds,
      requestId:crypto.randomUUID()});
  };

  /** Advances the retained flow as far as it can. Every step is idempotent: re-running it never duplicates a job or reinstalls verified content. */
  const advance=useCallback(async(current:AreaFlow,confirmedCellular=false)=>{
    if(running.current||!online)return;running.current=true;setBusy(true);setError(undefined);
    let next=current;
    const save=(value:AreaFlow)=>{next=value;setFlow(value);};
    try{
      if(next.phase==='PREPARING'){
        let status=next.status??await createNationalMapPack(next.request);save({...next,status});
        while(status.state==='QUEUED'||status.state==='BUILDING'){await new Promise(resolve=>setTimeout(resolve,5000));status=await loadNationalMapPack(status);save({...next,status});}
        if(status.state!=='READY'){save({...next,status,phase:'FAILED',error:'The area could not be prepared. Check source availability and try again.'});return;}
        save({...next,status,phase:'DOWNLOADING'});
      }
      if(next.phase==='DOWNLOADING'&&next.status){
        const status=next.status,packs=await installedMapPacks(actorId);
        if(!packs.some(pack=>pack.packId===status.packId&&pack.sha256===status.sha256)){
          const estimate=await navigator.storage.estimate().catch(()=>undefined);
          if(estimate?.quota!==undefined&&estimate.usage!==undefined&&estimate.quota-estimate.usage<status.byteSize){
            save({...next,phase:'FAILED',error:'There is not enough browser storage to save this area. Free space or choose a smaller area.'});return;}
          if(onCellular()&&offline.mobileDataAllowed!==true&&!confirmedCellular){
            themedConfirm({title:t('Download on mobile data?'),content:t('This area is {size} MB. Large downloads on mobile data are turned off in Preferences.',{size:megabytes(status.byteSize)}),
              okText:t('Download now'),cancelText:t('Wait for Wi-Fi'),onOk:()=>{running.current=false;void advance(next,true);}});
            return;
          }
          await onSaveWorkspace?.();
          const pack=await downloadAndInstallMapPack(status,actorId,catalog,(done,total)=>setProgress(Math.round(done/total*100)),await offline.readSavedWorkspace());
          onMounted(pack);setMounted(pack);
        }else{
          const pack=await offline.readSavedWorkspace().then(workspace=>openInstalledMapPack(status.packId,actorId,catalog,workspace));onMounted(pack);setMounted(pack);
        }
        save({...next,phase:next.includePhotos&&onSavePhotos?'PHOTOS':'DONE'});
      }
      if(next.phase==='PHOTOS'){
        try{setPhotoProgress({saved:0,total:0});
          const photos=await onSavePhotos!(next.request.bounds,(saved,total)=>setPhotoProgress({saved,total}));save({...next,phase:'DONE',photos,photosError:undefined});}
        catch(e){save({...next,phase:'DONE',photosError:e instanceof Error?e.message:'Could not save protected photos'});}
      }
    }catch(e){
      // Network and storage interruptions keep the phase so the same request resumes; the partial download is retained.
      setError(e instanceof Error?e.message:'Could not save this area');
    }finally{running.current=false;setBusy(false);setProgress(undefined);refreshStorage();}
  },[online,actorId,catalog,onSaveWorkspace,onSavePhotos,onMounted,offline.mobileDataAllowed,offline.readSavedWorkspace,setFlow,refreshStorage,t]);

  // Resume an interrupted flow after reload or reconnection.
  useEffect(()=>{if(flow&&['PREPARING','DOWNLOADING','PHOTOS'].includes(flow.phase)&&online&&!running.current)void advance(flow);},[online]);
  const start=()=>{
    if(!offline.unlocked&&offline.supported){setPendingStart(true);onRequestUnlock?.();return;}
    try{const next:AreaFlow={version:2,request:buildRequest(),includePhotos:includePhotos&&!!onSavePhotos,phase:'PREPARING'};setFlow(next);void advance(next);}
    catch(e){setError(e instanceof Error?e.message:'Could not save this area');}
  };
  useEffect(()=>{if(pendingStart&&offline.unlocked){setPendingStart(false);start();}},[pendingStart,offline.unlocked]);
  const mount=async(file:File)=>{
    setBusy(true);setError(undefined);setProgress(0);
    try{if(online)await onSaveWorkspace?.();
      const pack=await installMapPackFromFile(file,actorId,catalog,(n,total)=>setProgress(Math.round(n/total*100)),await offline.readSavedWorkspace());
      onMounted(pack);setMounted(pack);}
    catch(e){setError(e instanceof Error?e.message:"Could not open this map bundle");}
    finally{setBusy(false);setProgress(undefined);if(input.current)input.current.value="";refreshStorage();}
  };
  const [mountedPhotos,setMountedPhotos]=useState<{photos:number;bytes:number}>();
  /** Imported or reopened areas can still gain protected photos; the save resumes where it stopped. */
  const saveMountedPhotos=async()=>{
    if(!mounted||!onSavePhotos)return;setBusy(true);setError(undefined);setPhotoProgress({saved:0,total:0});
    try{await onSaveWorkspace?.();setMountedPhotos(await onSavePhotos(mounted.manifest.plan.request.bounds,(saved,total)=>setPhotoProgress({saved,total})));}
    catch(e){setError(e instanceof Error?e.message:"Could not save protected photos");}finally{setBusy(false);}
  };
  const active=!!flow&&['PREPARING','DOWNLOADING','PHOTOS'].includes(flow.phase);
  const available=!!flow&&flow.phase==='DONE'&&!!flow.status&&mounted?.manifest.plan.packId===flow.status.packId;
  const stepIndex=!flow?0:flow.phase==='PREPARING'?0:flow.phase==='DOWNLOADING'?1:flow.phase==='PHOTOS'?2:3;
  const status=flow?.status;
  return <Space direction="vertical" className="site-detail-stack offline-area-flow" style={{width:'100%'}}>
    <Typography.Title level={5} style={{margin:0}}>{t("Save area offline")}</Typography.Title>
    <Typography.Text type="secondary">{t("Makes the visible map area usable without a connection.")}</Typography.Text>
    <List size="small" header={<Typography.Text strong>{t("Included")}</Typography.Text>} dataSource={[
      {key:'area',label:t('Area'),value:viewport?`${viewport.south.toFixed(3)}–${viewport.north.toFixed(3)}° N, ${Math.abs(viewport.east).toFixed(3)}–${Math.abs(viewport.west).toFixed(3)}° W`:t('Move the map to the area you want to save.')},
      {key:'places',label:t('Places, names and search'),value:offline.unlocked||!offline.supported?t('Included'):t('Included after unlocking offline storage')},
      {key:'map',label:t('Map'),value:catalog.sources.filter(source=>sourceIds.includes(source.sourceId)).map(source=>source.title).join(', ')||t('None')},
      {key:'layers',label:t('Active layers'),value:layers.length?layers.map(layer=>`${t(layer.title)}${layerIds.includes(layer.id)?'':` (${t('unavailable offline')})`}`).join(', '):t('None')},
      ...(sharedApproachesEnabled?[{key:'approaches',label:t('Approaches'),value:t('{count} sectors in this area',{count:sectorIds.length})}]:[]),
      {key:'navigation',label:t('Routing and navigation'),value:navigationArea&&includeNavigation?t('{size} MB',{size:megabytes(navigationArea.bundle.byteSize)}):t('Not available here')},
      {key:'size',label:t('Size'),value:status?.state==='READY'?t('{size} MB',{size:megabytes(status.byteSize)}):t('Known once the area is prepared')},
      ...(storage?[{key:'storage',label:t('Free browser storage'),value:t('{size} MB',{size:megabytes(storage.available)})}]:[]),
    ]} renderItem={item=><List.Item key={item.key}><Typography.Text>{item.label}</Typography.Text><Typography.Text type="secondary">{item.value}</Typography.Text></List.Item>}/>
    <Checkbox checked={includePhotos} disabled={!onSavePhotos||active} onChange={event=>setIncludePhotos(event.target.checked)}>{t("Also save protected photos (can be large)")}</Checkbox>
    {navigationArea?<Checkbox checked={includeNavigation} disabled={active} onChange={event=>setIncludeNavigation(event.target.checked)}>{t('Include offline routing and navigation')}</Checkbox>:null}
    {!offline.unlocked&&offline.supported?<Alert type="info" showIcon message={t(offline.configured?'Unlock offline storage to include places and drafts. You will be asked for your PIN.':'Set a PIN to protect saved places on this device. You will be asked to create one.')}/>:null}
    <Button type="primary" icon={<Download size={16}/>} loading={busy&&!active} disabled={!online||!viewport||!sourceIds.length||active}
      onClick={start}>{t(flow?.phase==='DONE'||flow?.phase==='FAILED'?'Save this area offline':'Save area offline')}</Button>
    {!online?<Typography.Text type="secondary">{t('Connect to save a new area. Areas already saved stay available.')}</Typography.Text>:null}
    {flow&&flow.phase!=='FAILED'?<Steps size="small" direction="vertical" current={stepIndex} items={[
      {title:t('Prepare'),description:status?.state==='BUILDING'?t("{done} / {total} map files ready",{done:status.completedFiles,total:status.totalFiles}):undefined},
      {title:t('Download and verify'),description:progress!==undefined?<Progress percent={progress} size="small"/>:undefined},
      ...(flow.includePhotos?[{title:t('Protected photos'),description:photoProgress?.total?t("{done} / {total} saved",{done:photoProgress.saved,total:photoProgress.total}):undefined}]:[]),
      {title:t('Available offline')}]}/>:null}
    {active&&!busy&&online?<Button onClick={()=>void advance(flow)}>{t('Continue saving this area')}</Button>:null}
    {available?<Alert type="success" showIcon message={t('Available offline')} description={t(mounted?.navigation?'Map, places and navigation are verified on this device.':'Map and places are verified on this device.')}/>:null}
    {flow?.phase==='DONE'&&flow.photosError?<Alert type="warning" showIcon message={t('The area is available offline, but some protected photos were not saved.')} description={tm(flow.photosError)}
      action={<Button size="small" disabled={!online} onClick={()=>{const next={...flow,phase:'PHOTOS' as const};setFlow(next);void advance(next);}}>{t('Retry photos')}</Button>}/>:null}
    {flow?.phase==='DONE'&&flow.photos?<Typography.Text type="secondary">{t("{count} protected photos checked · {size} MB newly saved",{count:flow.photos.photos,size:(flow.photos.bytes/1024**2).toFixed(1)})}</Typography.Text>:null}
    {flow?.phase==='FAILED'?<Alert type="error" showIcon message={t(flow.error??'Could not save this area')} action={<Button size="small" onClick={()=>setFlow(undefined)}>{t('Dismiss')}</Button>}/>:null}
    {error?<Alert type="warning" showIcon message={tm(error)} description={active?t('Progress is kept. Saving continues when you retry or reconnect.'):undefined}/>:null}
    <Typography.Title level={5}>{t('Saved areas')}</Typography.Title>
    {mounted&&!available?<Tag color="green">{t("Available offline")}</Tag>:null}
    {mounted&&onSavePhotos&&!active?<Button loading={busy} disabled={!online} onClick={()=>void saveMountedPhotos()}>{t("Save or resume protected photos for this area")}</Button>:null}
    {mountedPhotos?<Typography.Text type="secondary">{t("{count} protected photos checked · {size} MB newly saved",{count:mountedPhotos.photos,size:(mountedPhotos.bytes/1024**2).toFixed(1)})}</Typography.Text>:null}
    {installed.length?installed.map(pack=><Space key={pack.packId} wrap><Tag color="green">{t("Available offline")}</Tag><Typography.Text>{t("{value1} MB · {value2}", {value1: megabytes(pack.byteSize), value2: new Date(pack.installedAt).toLocaleDateString(dateLocale)})}</Typography.Text>
      <Button size="small" loading={busy} onClick={()=>void offline.readSavedWorkspace().then(workspace=>openInstalledMapPack(pack.packId,actorId,catalog,workspace))
        .then(value=>{onMounted(value);setMounted(value);})
        .catch(e=>setError(e instanceof Error?e.message:t("Could not open area")))}>{t("Open area")}</Button>
      <Button size="small" onClick={()=>void removeInstalledMapPack(pack.packId,actorId).then(()=>installedMapPacks(actorId)).then(setInstalled).catch(e=>setError(e instanceof Error?e.message:t("Could not remove area")))}>{t("Remove area")}</Button></Space>)
      :<Typography.Text type="secondary">{t('No areas saved on this device yet.')}</Typography.Text>}
    <Collapse items={[{key:'advanced',label:t('Advanced'),children:<Space direction="vertical" style={{width:'100%'}}>
      <Space wrap><Typography.Text>{t("Maximum zoom")}</Typography.Text><InputNumber aria-label={t("Maximum zoom")} min={8} max={19} value={maximumZoom} disabled={active} onChange={v=>{if(v!==null)setZoom(v);}}/></Space>
      {sharedApproachesEnabled?<Select mode="multiple" aria-label={t('Saved Sector approaches')} placeholder={t('Include saved Sector approaches')}
        style={{width:'100%'}} disabled={!savedSectors.length||active} maxCount={128} value={sectorIds} onChange={setSectorOverride}
        showSearch optionFilterProp="label" options={savedSectors.map(p=>({value:p.placeId,label:p.name??p.placeId}))}/>:null}
      {status?.state==='READY'?<Button icon={<Download size={15}/>} href={`/api/v${status.schemaVersion}/rockdev/map-packs/${status.packId}/file`}>{t("Export file")}</Button>:null}
      <input ref={input} type="file" hidden accept=".rockdev-map-pack" onChange={event=>{const file=event.currentTarget.files?.[0];if(file)void mount(file);}}/>
      <Button icon={<Upload size={15}/>} loading={busy} onClick={()=>input.current?.click()}>{t("Import file")}</Button>
      <Typography.Text type="secondary">{t("Only selected map sources and layers are saved. A transparent gap means that layer has no saved coverage here. Server downloads expire after seven days.")}</Typography.Text>
      <Typography.Text type="secondary">{t("Offline place search covers downloaded regions only. Source: OpenStreetMap contributors, ODbL 1.0.")}</Typography.Text>
      <Button size="small" disabled={busy} onClick={()=>{void removeGeographicSearchRegions().catch(e=>setError(e instanceof Error?e.message:t("Could not remove downloaded search")));}}>{t("Remove downloaded place search")}</Button>
    </Space>}]}/>
  </Space>;
}
