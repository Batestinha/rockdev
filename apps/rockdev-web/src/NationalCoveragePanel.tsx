import {useEffect,useState} from "react";
import {Alert,Button,Collapse,InputNumber,Space,Tag,Typography} from "antd";
import {RockdevCoverageResponseV4Schema,RockdevDetectorStatusV4ResponseSchema,type RockdevDetectorStatusV4Response,type RockdevCoverageResponseV4} from "@topomare/rockdev-contracts";
import {apiRequest} from "@topomare/rockdev-web-ui";
const names={MAINLAND:"Portugal continental",MADEIRA:"Madeira",AZORES:"Açores"};
export function NationalCoveragePanel({online,canAdmin}:{online:boolean;canAdmin:boolean}) {
  const [data,setData]=useState<RockdevCoverageResponseV4>();const [error,setError]=useState<string>();
  const [progress,setProgress]=useState<RockdevDetectorStatusV4Response["territories"]>([]);
  const [revision,setRevision]=useState(0),[busy,setBusy]=useState(false);
  useEffect(()=>{
    if(!online)return;const controller=new AbortController();
    const load=async()=>{try {const response=await apiRequest("/v4/rockdev/coverage",{signal:controller.signal});
      if(!response.ok)throw new Error(`Coverage unavailable (${response.status})`);
      const next=RockdevCoverageResponseV4Schema.parse(await response.json());if(!controller.signal.aborted){setData(next);setError(undefined);}
      const detector=await apiRequest("/v4/rockdev/detector/status",{signal:controller.signal});
      if(detector.ok){const status=RockdevDetectorStatusV4ResponseSchema.parse(await detector.json());if(!controller.signal.aborted)setProgress(status.territories);}
    }catch(cause){if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:"Coverage unavailable");}};
    void load();const timer=setInterval(()=>void load(),30000);return()=>{controller.abort();clearInterval(timer);};
  },[online,revision]);
  const update=async(control:RockdevCoverageResponseV4["controls"][number])=>{
    setBusy(true);try{const response=await apiRequest(`/v4/rockdev/coverage/processing/${control.territory}`,{method:"PUT",
      headers:{"content-type":"application/json"},body:JSON.stringify({paused:control.paused,priority:control.priority})});
      if(!response.ok)throw new Error(`Processing update failed (${response.status})`);setRevision(n=>n+1);
    }catch(cause){setError(cause instanceof Error?cause.message:"Processing update failed");}finally{setBusy(false);}
  };
  return <Collapse size="small" items={[{key:"coverage",label:"National coverage",children:<Space direction="vertical" style={{width:"100%"}}>
    <Typography.Text type="secondary">Maps and LiDAR processing follow available data. Places and groupings are optional.</Typography.Text>
    {!online?<Alert type="info" message="Connect to refresh coverage and processing status."/>:null}
    {error?<Alert type="warning" message={error}/>:null}
    {data?.controls.map(control=><div key={control.territory}>
      <Typography.Text strong>{names[control.territory]}</Typography.Text> <Tag>{control.paused?"Processing paused":"Gradual processing enabled"}</Tag>
      {progress.filter(p=>p.territory===control.territory).map(p=><div key={p.territory}><Typography.Text type="secondary">
        {p.total===0?"No verified fine-terrain inputs queued.":`${p.completed} of ${p.total} cells processed · ${p.active} running${p.failed?` · ${p.failed} waiting to retry`:""}`}
      </Typography.Text></div>)}
      {canAdmin&&online?<Space wrap>
        <Button size="small" disabled={busy} onClick={()=>void update({...control,paused:!control.paused})}>{control.paused?"Resume":"Pause"}</Button>
        <InputNumber key={`${control.territory}:${control.priority}`} size="small" aria-label={`${names[control.territory]} priority`} min={0} max={100} defaultValue={control.priority}
          disabled={busy} onBlur={event=>{const priority=Number(event.target.value);if(Number.isInteger(priority)&&priority>=0&&priority<=100&&priority!==control.priority)void update({...control,priority});}}/>
        <Typography.Text type="secondary">Priority</Typography.Text>
      </Space>:null}
      {data.coverage.filter(source=>source.territory===control.territory).map(source=>{
        const failure=data.health.find(item=>item.source_id===source.sourceId)?.failure_code;
        return <div key={source.sourceId} style={{marginTop:8}}><Typography.Text>{source.title}</Typography.Text>{" "}
          <Tag color={failure||source.state==="FAILED"?"red":source.state==="READY"?"green":source.state==="PROCESSING"?"blue":"default"}>{failure?"Unavailable":source.state.toLowerCase()}</Tag>
          <div><Typography.Text type="secondary">{source.acquiredAt?.slice(0,source.datePrecision==="YEAR"?4:10)??"Acquisition date unknown"}{source.resolutionMetres!==null?` · ${source.resolutionMetres} m`:""} · {source.horizontalCrs}{source.verticalDatum?` · ${source.verticalDatum}`:""}</Typography.Text></div>
          {source.product==="DSM"?<div><Typography.Text type="secondary">Surface model for visualization; not LiDAR.</Typography.Text></div>:null}
          {failure||source.stateReason?<div><Typography.Text type="secondary">{failure?`Provider error: ${failure}. Retrying automatically.`:source.stateReason}</Typography.Text></div>:null}
          <Typography.Link href={source.metadataUrl} target="_blank" rel="noreferrer">{source.attribution.text}</Typography.Link>
        </div>;
      })}
    </div>)}
    <Button size="small" disabled={!online} onClick={()=>setRevision(n=>n+1)}>Refresh coverage</Button>
  </Space>}]} />;
}
