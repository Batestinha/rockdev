import { useEffect, useRef, useState } from "react";
import { Alert, Button, Card, InputNumber, Space, Tag, Typography } from "antd";
import { Download, Upload } from "lucide-react";
import { NationalMapPackRequestSchema, type NationalMapPackRequest, type NationalMapPackStatus, type RockdevMapCatalogV4 } from "@topomare/rockdev-contracts";
import { createNationalMapPack, loadNationalMapPack } from "./national-map-pack-api.js";
import { verifyAndMountNationalMapPack, type MountedNationalMapPack } from "./offline-pmtiles.js";
import type { RockdevMapViewport } from "./RockdevOfflinePanel.js";
import { removeGeographicSearchRegions } from "./geographic-search-offline.js";

export function NationalMapPackPanel({catalog,sourceIds,layerIds,mapRevision,sourceSha256,viewport,online,onMounted}:{
  catalog:RockdevMapCatalogV4;sourceIds:string[];layerIds:string[];viewport?:RockdevMapViewport|undefined;online:boolean;
  mapRevision?:string|undefined;sourceSha256?:string|undefined;
  onMounted:(pack:MountedNationalMapPack)=>void;
}) {
  const [zoom,setZoom]=useState<number>();const [status,setStatus]=useState<NationalMapPackStatus>();
  const [error,setError]=useState<string>();const [busy,setBusy]=useState(false);const [progress,setProgress]=useState<number>();
  const [mounted,setMounted]=useState<MountedNationalMapPack>();const input=useRef<HTMLInputElement>(null);
  const retainedRequest=useRef<NationalMapPackRequest | undefined>(undefined);
  const maximumZoom=zoom??Math.min(19,Math.max(8,Math.ceil(viewport?.zoom??14)+1));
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
      const selection={schemaVersion:7 as const,layerIds:[...new Set([...layerIds,'lneg-geological-sheets'])],mapRevision,sourceSha256,catalogVersion:catalog.catalogVersion,bounds:{west,south,east,north},maximumZoom,
        sourceIds:sourceIds.length>1?sourceIds.filter(id=>!catalog.sources.some(source=>source.sourceId===id&&source.kind==="VECTOR_PMTILES"&&source.role==="VECTOR_BASEMAP"&&source.vectorSchema==="PROTOMAPS")):sourceIds,
        includeRouting:sourceIds.some(id=>catalog.sources.some(s=>s.sourceId===id&&s.kind==="VECTOR_TRAILS_PMTILES"))};
      const previous=retainedRequest.current;
      const candidate=NationalMapPackRequestSchema.parse({...selection,requestId:previous?.requestId??crypto.randomUUID()});
      if(previous&&JSON.stringify({...previous,requestId:""})!==JSON.stringify({...candidate,requestId:""}))candidate.requestId=crypto.randomUUID();
      retainedRequest.current=candidate;
      setStatus(await createNationalMapPack(candidate));
      retainedRequest.current=undefined;
    }catch(e){setError(e instanceof Error?e.message:"Could not request the selected map");}finally{setBusy(false);}
  };
  const mount=async(file:File)=>{
    setBusy(true);setError(undefined);setProgress(0);
    try{const pack=await verifyAndMountNationalMapPack(file,catalog,(n,total)=>setProgress(Math.round(n/total*100)));onMounted(pack);setMounted(pack);}
    catch(e){setError(e instanceof Error?e.message:"Could not open this map bundle");}
    finally{setBusy(false);setProgress(undefined);if(input.current)input.current.value="";}
  };
  return <Card size="small" title="Download selected map">
    <Space direction="vertical" className="site-detail-stack">
      <Typography.Text type="secondary">Includes the visible extent, active layers, place names, POIs and geographic search. Trail downloads include nearby routing data. Published terrain rasters include numeric samples and a dated coverage snapshot. Locally retained LNEG sheets, printed legends and mapped geological context are included for the downloaded extent.</Typography.Text>
      <Space wrap><Typography.Text>Maximum zoom</Typography.Text><InputNumber min={8} max={19} value={maximumZoom} onChange={v=>{if(v!==null)setZoom(v);}}/>
        <Button type="primary" loading={busy} disabled={!online||!viewport||!sourceIds.length||status?.state==="QUEUED"||status?.state==="BUILDING"} onClick={()=>void request()}>Prepare download</Button></Space>
      {status?<Space wrap><Tag color={status.state==="READY"?"green":status.state==="FAILED"?"red":"blue"}>{status.state}</Tag>
        {status.state==="BUILDING"?<Typography.Text>{status.completedFiles} / {status.totalFiles} map files ready</Typography.Text>:null}
        {status.state==="READY"?<Button icon={<Download size={15}/>} href={`/api/v${status.schemaVersion}/rockdev/map-packs/${status.packId}/file`}>Download map bundle</Button>:null}
        {status.failureCode?<Typography.Text type="secondary">{status.state==="FAILED"?"The download could not be completed. Request it again after checking source availability.":"Processing was interrupted. Progress is retained for retry."}</Typography.Text>:null}
      </Space>:null}
      <input ref={input} type="file" hidden accept=".rockdev-map-pack" onChange={event=>{const file=event.currentTarget.files?.[0];if(file)void mount(file);}}/>
      <Space wrap><Button icon={<Upload size={15}/>} loading={busy} onClick={()=>input.current?.click()}>Open downloaded map</Button>
        {progress!==undefined?<Typography.Text>Verifying {progress}%</Typography.Text>:null}{mounted?<Tag color="green">Downloaded map open</Tag>:null}</Space>
      <Typography.Text type="secondary">Keep the bundle file for offline use and reopen it after restarting the browser. Server downloads expire after seven days.</Typography.Text>
      <Typography.Text type="secondary">Offline place search covers downloaded regions only. Source: OpenStreetMap contributors, ODbL 1.0.</Typography.Text>
      <Button size="small" disabled={busy} onClick={()=>{void removeGeographicSearchRegions().catch(e=>setError(e instanceof Error?e.message:"Could not remove downloaded search"));}}>Remove downloaded place search</Button>
      {mounted?<Typography.Text type="secondary">The open bundle covers {mounted.manifest.plan.request.bounds.south.toFixed(3)}–{mounted.manifest.plan.request.bounds.north.toFixed(3)}° N, {Math.abs(mounted.manifest.plan.request.bounds.east).toFixed(3)}–{Math.abs(mounted.manifest.plan.request.bounds.west).toFixed(3)}° W. Downloaded layers are available within this extent.</Typography.Text>:null}
      {error?<Alert type="error" showIcon message={error}/>:null}
    </Space>
  </Card>;
}
