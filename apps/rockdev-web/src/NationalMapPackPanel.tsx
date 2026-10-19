import { useEffect, useRef, useState } from "react";
import { Alert, Button, Card, Checkbox, InputNumber, Select, Space, Tag, Typography } from "antd";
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

export function NationalMapPackPanel({catalog,sourceIds,layerIds,layers,mapRevision,sourceSha256,basemap='PLAIN',viewport,online,actorId,onMounted,onSavePhotos,onSaveWorkspace}:{
  catalog:RockdevNationalMapCatalog;sourceIds:string[];layerIds:string[];layers:MapLayerDescriptor[];viewport?:RockdevMapViewport|undefined;online:boolean;
  actorId:string;
  mapRevision?:string|undefined;sourceSha256?:string|undefined;
  basemap?:'TOPOGRAPHIC'|'PLAIN';
  onMounted:(pack:MountedNationalMapPack)=>void;
  onSaveWorkspace?:(()=>Promise<void>)|undefined;
  onSavePhotos?:((bounds:{west:number;south:number;east:number;north:number},onProgress:(saved:number,total:number)=>void)=>Promise<{photos:number;bytes:number}>)|undefined;
}) {
  const {t,dateLocale,tm}=useLanguage();
  const offline=useRockdevOffline();
  const [savedSectorIds,setSavedSectorIds]=useState<string[]>([]);
  const savedSectors=offline.unlocked&&(offline.snapshot?.workspace.schemaVersion===14||offline.snapshot?.workspace.schemaVersion===15)?
    offline.snapshot.workspace.placeHierarchy.places.filter(p=>p.kind==='SECTOR'):[];
  const statusKey=`rockdev-area-request:${actorId}`;
  const [zoom,setZoom]=useState<number>();const [status,setStatus]=useState<NationalMapPackStatus|undefined>(()=>{
    try {const stored=localStorage.getItem(statusKey);return stored?NationalMapPackStatusSchema.parse(JSON.parse(stored)):undefined;}
    catch {return undefined;}
  });
  const [error,setError]=useState<string>();const [busy,setBusy]=useState(false);const [progress,setProgress]=useState<number>();
  const [includePhotos,setIncludePhotos]=useState(false);
  const [includeNavigation,setIncludeNavigation]=useState(true);
  const navigationArea=(catalog.schemaVersion===5||catalog.schemaVersion===6)&&viewport?catalog.navigationDatasets.find(area=>{
    const b=area.coverage;return viewport.west>=b.west&&viewport.east<=b.east&&viewport.south>=b.south&&viewport.north<=b.north;
  }):undefined;
  const [photoProgress,setPhotoProgress]=useState<{saved:number;total:number}>();
  const [photoResult,setPhotoResult]=useState<{photos:number;bytes:number}>();
  const [mounted,setMounted]=useState<MountedNationalMapPack>();const input=useRef<HTMLInputElement>(null);
  const [installed,setInstalled]=useState<Awaited<ReturnType<typeof installedMapPacks>>>([]);
  const [storage,setStorage]=useState<{available:number;quota:number}>();
  const retainedRequest=useRef<NationalMapPackRequest | undefined>(undefined);
  const maximumZoom=zoom??Math.min(19,Math.max(8,Math.ceil(viewport?.zoom??14)+1));
  useEffect(()=>{if(!onSavePhotos)setIncludePhotos(false);},[onSavePhotos]);
  useEffect(()=>{try{if(status)localStorage.setItem(statusKey,JSON.stringify(status));}
    catch{/* Area requests remain available on the server. */}},[status,statusKey]);
  useEffect(()=>{
    let active=true;
    void installedMapPacks(actorId).then(packs=>{if(active)setInstalled(packs);}).catch(()=>undefined);
    void navigator.storage.estimate().then(estimate=>{if(active&&estimate.quota!==undefined&&estimate.usage!==undefined)
      setStorage({available:Math.max(0,estimate.quota-estimate.usage),quota:estimate.quota});}).catch(()=>undefined);
    return()=>{active=false;};
  },[actorId,status?.state,mounted?.outerSha256,photoResult?.bytes]);
  useEffect(()=>{
    let active=true;
    void offline.readSavedWorkspace().then(workspace=>reopenInstalledMapPacks(actorId,catalog,pack=>{if(active){onMounted(pack);setMounted(pack);}},workspace))
      .catch(e=>{if(active)setError(e instanceof Error?e.message:"Could not reopen saved map");});
    return()=>{active=false;};
  },[actorId,catalog.catalogVersion,offline.unlocked]);
  useEffect(()=>{
    if(!online||!status||!["QUEUED","BUILDING"].includes(status.state))return;
    const controller=new AbortController();
    const timer=setInterval(()=>{void loadNationalMapPack(status,controller.signal)
      .then(next=>{if(!controller.signal.aborted)setStatus(next);}).catch((e:unknown)=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:"Map status is unavailable");});},5000);
    return()=>{controller.abort();clearInterval(timer);};
  },[online,status]);
  const request=async()=>{
    if(!viewport)return;setBusy(true);setError(undefined);
    try {
      const {west,south,east,north}=viewport;
      if(sharedApproachesEnabled&&savedSectorIds.length){await onSaveWorkspace?.();const workspace=await offline.readSavedWorkspace();
        if((workspace?.schemaVersion!==14&&workspace?.schemaVersion!==15))throw new Error('Unlock and refresh saved places before including Sector approaches.');}
      if(!mapRevision)throw Error('Wait for the map imagery publication revision before saving this area.');
      const selection={schemaVersion:catalog.schemaVersion===6?13 as const:catalog.schemaVersion===5?12 as const:11 as const,savedSectorIds:sharedApproachesEnabled?savedSectorIds:[],
        ...(includeNavigation&&navigationArea?{navigationDatasetId:navigationArea.datasetId}:{}),
        presentation:{basemap,imageryPolicy:ORTHOPHOTO_SELECTION_POLICY,localPublicationRevision:mapRevision},
        layerIds:[...new Set([...layerIds.filter(id=>id!=='ortofotos'),'lneg-geological-sheets'])],mapRevision,sourceSha256,catalogVersion:catalog.catalogVersion,bounds:{west,south,east,north},maximumZoom,
        sourceIds:sourceIds.length>1?sourceIds.filter(id=>!catalog.sources.some(source=>source.sourceId===id&&source.kind==="VECTOR_PMTILES"&&source.role==="VECTOR_BASEMAP"&&source.vectorSchema==="PROTOMAPS")):sourceIds};
      const previous=retainedRequest.current;
      const candidate=NationalMapPackRequestSchema.parse({...selection,requestId:previous?.requestId??crypto.randomUUID()});
      if(previous&&JSON.stringify({...previous,requestId:""})!==JSON.stringify({...candidate,requestId:""}))candidate.requestId=crypto.randomUUID();
      retainedRequest.current=candidate;
      setStatus(await createNationalMapPack(candidate));
      retainedRequest.current=undefined;
    }catch(e){setError(e instanceof Error?e.message:"Could not request the selected map");}finally{setBusy(false);}
  };
  const mount=async(file:File)=>{
    setBusy(true);setError(undefined);setProgress(0);setPhotoProgress(undefined);setPhotoResult(undefined);
    try{if(online)await onSaveWorkspace?.();
      const pack=await installMapPackFromFile(file,actorId,catalog,(n,total)=>setProgress(Math.round(n/total*100)),await offline.readSavedWorkspace());
      onMounted(pack);setMounted(pack);}
    catch(e){setError(e instanceof Error?e.message:"Could not open this map bundle");}
    finally{setBusy(false);setProgress(undefined);if(input.current)input.current.value="";}
  };
  const save=async()=>{
    if(!status)return;setBusy(true);setError(undefined);setProgress(0);setPhotoProgress(undefined);setPhotoResult(undefined);
    try{await onSaveWorkspace?.();
      const pack=await downloadAndInstallMapPack(status,actorId,catalog,(done,total)=>setProgress(Math.round(done/total*100)),await offline.readSavedWorkspace());
      onMounted(pack);setMounted(pack);setInstalled(await installedMapPacks(actorId));
      if(includePhotos&&onSavePhotos){
        setPhotoProgress({saved:0,total:0});
        setPhotoResult(await onSavePhotos(pack.manifest.plan.request.bounds,
          (saved,total)=>setPhotoProgress({saved,total})));
      }}
    catch(e){setError(e instanceof Error?e.message:"Could not save this area");}
    finally{setBusy(false);setProgress(undefined);}
  };
  const saveMountedPhotos=async()=>{
    if(!mounted||!onSavePhotos)return;
    setBusy(true);setError(undefined);setPhotoProgress({saved:0,total:0});
    try{await onSaveWorkspace?.();setPhotoResult(await onSavePhotos(mounted.manifest.plan.request.bounds,
      (saved,total)=>setPhotoProgress({saved,total})));}
    catch(e){setError(e instanceof Error?e.message:"Could not save protected photos");}
    finally{setBusy(false);}
  };
  return <Card size="small" title={t("Save this area")}>
    <Space direction="vertical" className="site-detail-stack">
      <Typography.Text type="secondary">{t("Includes the visible extent, active layers, place names, POIs and geographic search. A dated scan coverage snapshot is included. Locally retained LNEG sheets, printed legends and mapped geological context are included for the downloaded extent.")}</Typography.Text>
      <Space wrap>{catalog.sources.filter(source=>sourceIds.includes(source.sourceId)).map(source=><Tag key={source.sourceId} color="blue">{source.title}</Tag>)}</Space>
      {layers.map(layer=><Space key={layer.id} wrap><Typography.Text>{t(layer.title)}</Typography.Text>
        <Tag color={layerIds.includes(layer.id)?"green":"orange"}>{t(layerIds.includes(layer.id)?"Selected":"Unavailable offline")}</Tag>
        {layer.footprint?<Typography.Text type="secondary">{t("Coverage is limited to mapped source areas")}</Typography.Text>:null}
      </Space>)}
      <Space wrap><Typography.Text>{t("Maximum zoom")}</Typography.Text><InputNumber aria-label={t("Maximum zoom")} min={8} max={19} value={maximumZoom} onChange={v=>{if(v!==null)setZoom(v);}}/>
        <Button type="primary" loading={busy} disabled={!online||!viewport||!sourceIds.length||status?.state==="QUEUED"||status?.state==="BUILDING"} onClick={()=>void request()}>{t("Prepare area")}</Button></Space>
      <Checkbox checked={includePhotos} disabled={!onSavePhotos} onChange={event=>setIncludePhotos(event.target.checked)}>
        {t("Save protected photos separately with this area")}
      </Checkbox>
      <Checkbox checked={includeNavigation&&!!navigationArea} disabled={!navigationArea} onChange={event=>setIncludeNavigation(event.target.checked)}>
        {t('Include offline routing and navigation')}
      </Checkbox>
      <Typography.Text type="secondary">{navigationArea?t('Navigation data: {size} MB',{size:(navigationArea.bundle.byteSize/1024**2).toFixed(0)}):t('Offline navigation data is not yet available for this extent.')}</Typography.Text>
      {sharedApproachesEnabled?<Select mode="multiple" aria-label={t('Saved Sector approaches')} placeholder={t('Include saved Sector approaches')}
        style={{width:'100%'}} disabled={!savedSectors.length} maxCount={128} value={savedSectorIds} onChange={setSavedSectorIds}
        showSearch optionFilterProp="label" options={savedSectors.map(p=>({value:p.placeId,label:p.name??p.placeId}))}/>:null}
      {status?<Space wrap><Tag color={status.state==="READY"?"green":status.state==="FAILED"?"red":"blue"}>{t(status.state)}</Tag>
        {status.state==="BUILDING"?<Typography.Text>{t("{done} / {total} map files ready",{done:status.completedFiles,total:status.totalFiles})}</Typography.Text>:null}
        {status.state==="READY"?<><Typography.Text>{t("{size} MB estimated",{size:(status.byteSize/1024**2).toFixed(0)})}</Typography.Text>
          <Button type="primary" loading={busy} disabled={!online} onClick={()=>void save()}>{t("Save on this device")}</Button>
          <Button icon={<Download size={15}/>} href={`/api/v${status.schemaVersion}/rockdev/map-packs/${status.packId}/file`}>{t("Export file")}</Button></>:null}
        {status.failureCode?<Typography.Text type="secondary">{t(status.state==="FAILED"?"The download could not be completed. Request it again after checking source availability.":"Processing was interrupted. Progress is retained for retry.")}</Typography.Text>:null}
      </Space>:null}
      <input ref={input} type="file" hidden accept=".rockdev-map-pack" onChange={event=>{const file=event.currentTarget.files?.[0];if(file)void mount(file);}}/>
      <Space wrap><Button icon={<Upload size={15}/>} loading={busy} onClick={()=>input.current?.click()}>{t("Import file")}</Button>
        {progress!==undefined?<Typography.Text>{t("Saving and verifying {progress}%",{progress})}</Typography.Text>:null}{mounted?<Tag color="green">{t("Saved on device")}</Tag>:null}</Space>
      {mounted&&onSavePhotos?<Button loading={busy} disabled={!online} onClick={()=>void saveMountedPhotos()}>
        {t("Save or resume protected photos for this area")}</Button>:null}
      {photoProgress?<Typography.Text type="secondary">{photoProgress.total===0?t("Checking protected photos…"):
        t("Protected photos: {done} / {total} saved",{done:photoProgress.saved,total:photoProgress.total})}</Typography.Text>:null}
      {photoResult?<Typography.Text type="secondary">{t("{count} protected photos checked · {size} MB newly saved",{count:photoResult.photos,size:(photoResult.bytes/1024**2).toFixed(1)})}</Typography.Text>:null}
      {storage?<Typography.Text type="secondary">{t("Available browser storage: {size} MB.",{size:(storage.available/1024**2).toFixed(0)})}</Typography.Text>:null}
      {installed.map(pack=><Space key={pack.packId} wrap><Tag color="green">{t("Saved on device")}</Tag><Typography.Text>{t("{value1} MB · {value2}", {value1: (pack.byteSize/1024**2).toFixed(0), value2: new Date(pack.installedAt).toLocaleDateString(dateLocale)})}</Typography.Text>
        <Button size="small" loading={busy} onClick={()=>void offline.readSavedWorkspace().then(workspace=>openInstalledMapPack(pack.packId,actorId,catalog,workspace))
          .then(value=>{onMounted(value);setMounted(value);setPhotoProgress(undefined);setPhotoResult(undefined);})
          .catch(e=>setError(e instanceof Error?e.message:t("Could not open area")))}>{t("Open area")}</Button>
        <Button size="small" onClick={()=>void removeInstalledMapPack(pack.packId,actorId).then(()=>installedMapPacks(actorId)).then(setInstalled).catch(e=>setError(e instanceof Error?e.message:t("Could not remove area")))}>{t("Remove area")}</Button></Space>)}
      <Typography.Text type="secondary">{t("Only selected map sources and layers are saved. A transparent gap means that layer has no saved coverage here. Server downloads expire after seven days.")}</Typography.Text>
      <Typography.Text type="secondary">{t("Offline place search covers downloaded regions only. Source: OpenStreetMap contributors, ODbL 1.0.")}</Typography.Text>
      <Button size="small" disabled={busy} onClick={()=>{void removeGeographicSearchRegions().catch(e=>setError(e instanceof Error?e.message:t("Could not remove downloaded search")));}}>{t("Remove downloaded place search")}</Button>
      {mounted?<><Typography.Text>{t(mounted.navigation?'Map and navigation data verified on this device':'Map saved · no offline navigation data in this pack')}</Typography.Text><Typography.Text type="secondary">{t("The open bundle covers {south}–{north}° N, {east}–{west}° W. Downloaded layers are available within this extent.",{south:mounted.manifest.plan.request.bounds.south.toFixed(3),north:mounted.manifest.plan.request.bounds.north.toFixed(3),east:Math.abs(mounted.manifest.plan.request.bounds.east).toFixed(3),west:Math.abs(mounted.manifest.plan.request.bounds.west).toFixed(3)})}</Typography.Text></>:null}
      {error?<Alert type="error" showIcon message={tm(error)}/>:null}
    </Space>
  </Card>;
}
