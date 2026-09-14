import {useEffect,useState} from "react";
import {Alert,Button,Card,Space,Tag,Typography} from "antd";
import {apiRequest} from "@topomare/rockdev-web-ui";
import {z} from "zod";
const Model=z.object({snapshotId:z.string().uuid(),modelVersion:z.string().nullable(),precision:z.number(),predictedPositives:z.number().int(),
  gatePassed:z.boolean(),active:z.boolean(),stale:z.boolean()}).strict();
const Response=z.object({profiles:z.array(z.object({profileId:z.string().uuid(),title:z.string(),territory:z.string(),
  sourceManifestSha256:z.string(),profileSha256:z.string(),examples:z.number().int(),positive:z.number().int(),negative:z.number().int(),
  manualBoulders:z.number().int(),trainingReady:z.boolean(),models:z.array(Model).max(5)}).strict()).max(100)}).strict();
const Acquisitions=z.object({plans:z.array(z.object({planId:z.string().uuid(),createdAt:z.string(),cells:z.number().int(),completed:z.number().int(),
  unavailable:z.number().int(),active:z.number().int(),failed:z.number().int()}).strict()).max(10)}).strict();
export function NationalDetectorAdminPanel() {
  const [data,setData]=useState<z.infer<typeof Response>>(),[error,setError]=useState<string>(),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0);
  const [acquisitions,setAcquisitions]=useState<z.infer<typeof Acquisitions>>();
  useEffect(()=>{const controller=new AbortController();
    const load=async()=>{try{const r=await apiRequest("/v4/rockdev/detector/administration",{signal:controller.signal});
      if(!r.ok)throw new Error(`LiDAR administration unavailable (${r.status})`);
      const next=Response.parse(await r.json());if(!controller.signal.aborted){setData(next);setError(undefined);}
      const progress=await apiRequest("/v4/rockdev/detector/acquisition",{signal:controller.signal});
      if(!progress.ok)throw new Error(`Acquisition progress unavailable (${progress.status})`);
      const value=Acquisitions.parse(await progress.json());if(!controller.signal.aborted)setAcquisitions(value);
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:"LiDAR administration unavailable");}};
    void load();const timer=setInterval(()=>void load(),30000);return()=>{controller.abort();clearInterval(timer);};
  },[revision]);
  const action=async(path:string,body:object)=>{setBusy(true);try{
    const r=await apiRequest(`/v4/rockdev/detector/${path}`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
    if(!r.ok){const detail=z.object({message:z.string().max(1000).optional()}).passthrough().parse(await r.json());throw new Error(detail.message??`LiDAR action failed (${r.status})`);}
    setRevision(n=>n+1);
  }catch(e){setError(e instanceof Error?e.message:"LiDAR action failed");}finally{setBusy(false);}};
  return <Card title="National LiDAR" style={{marginBottom:16}} extra={<Button onClick={()=>setRevision(n=>n+1)}>Refresh</Button>}>
    <Space direction="vertical" style={{width:"100%"}}>
      <Typography.Paragraph>Verified terrain is processed in fixed geographic cells. Use National coverage in Work to pause or prioritize a territory. Places and their groupings are optional.</Typography.Paragraph>
      <Typography.Text type="secondary">Candidates need field review. Models learn from photo and GPS observations and independently recorded boulders within the same source geography. Training requires 300 examples, at least 60 of each class, and separate geographic holdout blocks.</Typography.Text>
      {error?<Alert type="warning" message={error}/>:null}
      {acquisitions?.plans.map(p=><Card key={p.planId} size="small" title="Mainland acquisition">
        <Typography.Paragraph>{p.completed} of {p.cells} cells acquired · {p.active} active · {p.unavailable} without available source data · {p.failed} awaiting retry</Typography.Paragraph>
        <Typography.Paragraph type="secondary">Downloads follow the reviewed national boundary and wait for the detector backlog. Territory pause controls apply to downloads and scans; an active file download can finish before pausing.</Typography.Paragraph>
        {p.failed>0?<Button disabled={busy} onClick={()=>void action("acquisition/retry",{planId:p.planId})}>Retry failed cells</Button>:null}
      </Card>)}
      {data?.profiles.length===0?<Alert type="info" message="No verified fine-terrain source is registered yet."/>:null}
      {data?.profiles.map(p=><Card size="small" key={p.profileId} title={p.title} extra={<Tag>{p.territory}</Tag>}>
        <Space direction="vertical">
          <Typography.Text>{p.examples} eligible examples · {p.positive} positive · {p.negative} negative · {p.manualBoulders} independent boulders</Typography.Text>
          <Button disabled={busy||!p.trainingReady} onClick={()=>void action("train",{profileId:p.profileId})}>Freeze examples and train</Button>
          {p.models.map(m=><div key={m.snapshotId}>
            <Typography.Text>{m.modelVersion??"Training queued"}</Typography.Text>{" "}
            <Tag>{m.stale?"Evidence changed":m.active?"Active":m.gatePassed?"Ready for activation":"Awaiting quality gate"}</Tag>
            {m.modelVersion?<Typography.Paragraph type="secondary">{m.predictedPositives} holdout predictions · {(100*m.precision).toFixed(1)}% precision. Activation requires 100 predictions and 75% precision.</Typography.Paragraph>:null}
            <Button size="small" disabled={busy||!m.gatePassed||m.stale||m.active} onClick={()=>void action("activate",{snapshotId:m.snapshotId})}>Activate for this geography</Button>
          </div>)}
        </Space>
      </Card>)}
    </Space>
  </Card>;
}
