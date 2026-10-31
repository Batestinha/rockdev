import {useLanguage} from './language.js';
import {useEffect,useState,useRef} from "react";
import {Alert,Button,Collapse,InputNumber,Space,Tag,Typography} from "antd";
import {RockdevCoverageResponseV4Schema,RockdevCoverageStatusV4Schema,type DiscoveryStatus,type RockdevCoverageStatusV4,type RockdevCoverageResponseV4} from "@topomare/rockdev-contracts";
import {apiRequest} from "@topomare/rockdev-web-ui";
import {savedGeographyProfile} from './geography-profile.js';
const regionName=(id:string)=>savedGeographyProfile()?.regions.find(r=>r.id===id)?.label??id;
export function NationalCoveragePanel({online,canAdmin,viewport,onImageryRetry,discoveryStatus,imageryVisible=false}:{online:boolean;canAdmin:boolean;imageryVisible?:boolean;
  discoveryStatus?:DiscoveryStatus;
  viewport?:{west:number;south:number;east:number;north:number;zoom?:number};onImageryRetry?:()=>void}) {
  const {t,tm}=useLanguage();
  const [data,setData]=useState<RockdevCoverageResponseV4>();const [error,setError]=useState<string>();
  const [status,setStatus]=useState<RockdevCoverageStatusV4>();
  const retries=useRef(new Map<string,string>());
  const [revision,setRevision]=useState(0),[busy,setBusy]=useState(false);
  useEffect(()=>{
    if(!online)return;const controller=new AbortController();
    void apiRequest('/v4/rockdev/coverage',{signal:controller.signal}).then(async response=>{
      if(!response.ok)throw new Error(`Coverage unavailable (${response.status})`);
      const next=RockdevCoverageResponseV4Schema.parse(await response.json());
      if(!controller.signal.aborted)setData(next);
    }).catch(cause=>{if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'Coverage unavailable');});
    return()=>controller.abort();
  },[online]);
  const viewportQuery=viewport&&viewport.east-viewport.west<=5&&viewport.north-viewport.south<=5
    ?new URLSearchParams(Object.fromEntries(Object.entries(viewport).filter(([key])=>['west','south','east','north'].includes(key)).map(([key,value])=>[key,String(value)]))).toString():'';
  useEffect(()=>{
    if(!online)return;const controller=new AbortController();let timer:ReturnType<typeof setTimeout>;
    const load=async()=>{
      try {
        const response=await apiRequest(`/v4/rockdev/coverage/status${viewportQuery?'?'+viewportQuery:''}`,{signal:controller.signal});
        if(!response.ok)throw new Error(`Coverage status unavailable (${response.status})`);
        const next=RockdevCoverageStatusV4Schema.parse(await response.json());
        if(controller.signal.aborted)return;
        setStatus(next);setError(undefined);
        let retry=false;
        for(const provider of next.health) {
          if(provider.failure_code&&provider.retry_after&&Date.parse(provider.retry_after)<=Date.now()&&retries.current.get(provider.source_id)!==provider.retry_after) {
            retries.current.set(provider.source_id,provider.retry_after);retry=true;
          }else if(!provider.failure_code&&retries.current.has(provider.source_id)) {
            retries.current.delete(provider.source_id);retry=true;
          }
        }
        if(retry)onImageryRetry?.();
      }catch(cause){if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:'Coverage unavailable');}
      finally {if(!controller.signal.aborted)timer=setTimeout(()=>void load(),30000);}
    };
    void load();return()=>{controller.abort();clearTimeout(timer);};
  },[online,revision,viewportQuery,onImageryRetry]);
  const update=async(control:RockdevCoverageResponseV4["controls"][number])=>{
    setBusy(true);try{const response=await apiRequest(`/v4/rockdev/coverage/processing/${control.territory}`,{method:"PUT",
      headers:{"content-type":"application/json"},body:JSON.stringify({paused:control.paused,priority:control.priority})});
      if(!response.ok)throw new Error(`Processing update failed (${response.status})`);setRevision(n=>n+1);
    }catch(cause){setError(cause instanceof Error?cause.message:"Processing update failed");}finally{setBusy(false);}
  };
  const overview=data?.coverage.find(source=>source.sourceId==='dgt-ortofotos-2018-overview');
  const detail=data?.coverage.find(source=>source.sourceId==='dgt-ortofotos-2025');
  const detailFailure=status?.health.find(item=>item.source_id==='dgt-ortofotos-2025')?.failure_code;
  const mainlandView=viewport&&viewport.east>-9.6&&viewport.west<-6.1&&viewport.north>36.9&&viewport.south<42.2;
  return <section aria-label={t("Map sources")}>
    {imageryVisible&&mainlandView&&overview?<div className="imagery-source-status" role="status">
      <Typography.Text strong>{(viewport.zoom??0)<(detail?.online?.minimumZoom??14) ? t("DGT 2018 overview") : t("DGT 2025 detail · DGT 2018 overview fallback")}</Typography.Text>
      <Typography.Text type={detailFailure?'warning':'secondary'}>{detailFailure ? t("2025 imagery service is unavailable. The map uses the 2018 imagery service where available.") : t("Both sources are delivered on demand. The overview uses older photography; zoom in for 2025 detail where available.")}</Typography.Text>
    </div>:null}
    <Collapse size="small" items={[{key:"coverage",label:t("Map sources & provider health"),children:<Space direction="vertical" style={{width:"100%"}}>
    <Typography.Text type="secondary">{t("Mainland discovery expands in stages as DGT LiDAR elevation data is acquired and scanned. Areas awaiting scans may have no candidates yet.")}</Typography.Text>
    {discoveryStatus?<Typography.Text>{t("{value1} registered discovery sources · {value2} discovery jobs queued.", {value1: discoveryStatus.sources.length, value2: discoveryStatus.queued})}</Typography.Text>:null}
    {!online?<Alert type="info" message={t("Connect to refresh coverage and processing status.")}/>:null}
    {error?<Alert type="warning" message={tm(error)}/>:null}
    <Typography.Text type="secondary">{t("The base map fills gaps in national imagery.")}</Typography.Text>
    {status?.acquisition.total?<Typography.Text type="secondary">{t("Mainland acquisition: {value1} of {value2} areas registered for discovery · {value3} acquiring · {value4} without provider coverage{value5}.", {value1: status.acquisition.completed, value2: status.acquisition.total, value3: status.acquisition.active, value4: status.acquisition.unavailable, value5: status.acquisition.failed ? t(" · {value1} need acquisition retry", {value1: status.acquisition.failed}) : ""})}</Typography.Text>:null}
    {(status?.controls??data?.controls)?.map(control=><div key={control.territory}>
      <Typography.Text strong>{regionName(control.territory)}</Typography.Text> <Tag>{control.paused ? t("Processing paused") : t("Gradual processing enabled")}</Tag>
      {status?.territories.filter(p=>p.territory===control.territory).map(p=><div key={p.territory}><Typography.Text type="secondary">
        {p.total===0 ? t("No discovery scan jobs registered.") : t("{value1} of {value2} registered scan jobs completed · {value3} running{value4}", {value1: p.completed, value2: p.total, value3: p.active, value4: p.failed?t(" · {value1} waiting to retry",{value1:p.failed}):""})}
      </Typography.Text></div>)}
      {canAdmin&&online?<Space wrap>
        <Button size="small" disabled={busy} onClick={()=>void update({...control,paused:!control.paused})}>{control.paused ? t("Resume") : t("Pause")}</Button>
        <InputNumber key={`${control.territory}:${control.priority}`} size="small" aria-label={t("{value1} priority", {value1: regionName(control.territory)})} min={0} max={100} defaultValue={control.priority}
          disabled={busy} onBlur={event=>{const priority=Number(event.target.value);if(Number.isInteger(priority)&&priority>=0&&priority<=100&&priority!==control.priority)void update({...control,priority});}}/>
        <Typography.Text type="secondary">{t("Priority")}</Typography.Text>
      </Space>:null}
      {data?.coverage.filter(source=>source.territory===control.territory).map(source=>{
        const failure=(status?.health??data.health).find(item=>item.source_id===source.sourceId)?.failure_code;
        return <div key={source.sourceId} style={{marginTop:8}}><Typography.Text>{source.title}</Typography.Text>{" "}
          <Tag color={failure||source.state==="FAILED"?"red":source.state==="READY"?"green":source.state==="PROCESSING"?"blue":"default"}>{failure ? t("Source unavailable") : t("Source {value1}", {value1: source.state.toLowerCase()})}</Tag>
          <div><Typography.Text type="secondary">{source.acquiredAt?.slice(0,source.datePrecision==="YEAR"?4:10)??t("Acquisition date unknown")}{source.resolutionMetres!==null ? t(" · {value1} m", {value1: source.resolutionMetres}) : ""} · {source.horizontalCrs}{source.verticalDatum?` · ${source.verticalDatum}`:""}</Typography.Text></div>
          {source.product==="DSM"?<div><Typography.Text type="secondary">{t("Surface model for visualization; not LiDAR.")}</Typography.Text></div>:null}
          {failure||source.stateReason?<div><Typography.Text type="secondary">{failure ? t("Imagery provider unavailable. Local imagery and the base map remain available; retrying automatically.") : tm(source.stateReason!)}</Typography.Text></div>:null}
          <Typography.Link href={source.metadataUrl} target="_blank" rel="noreferrer">{source.attribution.text}</Typography.Link>
        </div>;
      })}
    </div>)}
    <Button size="small" disabled={!online} onClick={()=>setRevision(n=>n+1)}>{t("Refresh coverage")}</Button>
  </Space>}]} /></section>;
}
