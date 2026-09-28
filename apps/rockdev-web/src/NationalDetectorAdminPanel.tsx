import {useEffect,useState} from "react";
import {Alert,Button,Card,Collapse,Input,Space,Table,Tag,Typography} from "antd";
import {ROCKDEV_LITHOLOGY_REFERENCE,ROCKDEV_DEPOSIT_CONTEXT_REFERENCE,RockBehaviorAttributeSchema,type DiscoveryStatus} from "@topomare/rockdev-contracts";
import {z} from "zod";
import {discoveryJson,discoveryPost,loadDetectorStatus} from "./detector-review-api.js";
import {DiscoveryStatusSummary} from "./DetectorReviewPanel.js";
import {DiscoveryLearningHistoryPanel} from "./DiscoveryLearningHistory.js";
import {DiscoveryFeedbackSettings} from './DiscoveryFeedbackSettings.js';
const Acquisitions=z.object({plans:z.array(z.object({planId:z.string().uuid(),createdAt:z.string(),cells:z.number().int(),completed:z.number().int(),
  unavailable:z.number().int(),active:z.number().int(),failed:z.number().int()}).strict()).max(10)}).strict();
const human=(value:string)=>value.toLowerCase().replaceAll("_"," ");
export function NationalDetectorAdminPanel() {
  const [status,setStatus]=useState<DiscoveryStatus>(),[error,setError]=useState<string>(),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0),[query,setQuery]=useState("");
  const [acquisitions,setAcquisitions]=useState<ReturnType<typeof Acquisitions.parse>>();
  useEffect(()=>{const c=new AbortController();const load=async()=>{
    try {const [next,plans]=await Promise.all([loadDetectorStatus(c.signal),discoveryJson("/v5/rockdev/detector/acquisition",{signal:c.signal})]);
      if(!c.signal.aborted){setStatus(next);setAcquisitions(Acquisitions.parse(plans));setError(undefined);}
    }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Discovery status unavailable");}
  };void load();const timer=setInterval(()=>void load(),30000);return()=>{c.abort();clearInterval(timer);};},[revision]);
  const action=async(path:string,body:unknown)=>{setBusy(true);try{await discoveryPost(`/v5/rockdev/detector/${path}`,body);setRevision(n=>n+1);}
    catch(e){setError(e instanceof Error?e.message:"Discovery action failed");}finally{setBusy(false);}};
  return <Card title="Boulder discovery" extra={<Button onClick={()=>setRevision(n=>n+1)}>Refresh</Button>} style={{marginBottom:16}}>
    <Space direction="vertical" style={{width:"100%"}} size="middle">
      <Typography.Paragraph>Direct boulder detection identifies candidates for boulders and short cliffs with a gentle base, between 2 and 10 m high. LiDAR provides evidence for review. Plausible locations to find boulders are identified separately: rockfall from an adjacent source cliff over 20 m high onto gentle ground suggests a place to search, without establishing that a boulder is present.</Typography.Paragraph>
      {error?<Alert type="warning" message={error}/>:null}
      {status?<DiscoveryStatusSummary status={status}/>:null}
      {status?.learning.filter(item=>item.modality==='LIDAR').map(item=><Card key={item.modality} size="small" title={item.modality==="LIDAR"?"LiDAR learning":"Visual learning"}>
        <Space direction="vertical" style={{width:"100%"}}>
          {item.classes.map(c=><Typography.Text key={c.kind}>{human(c.kind)}: {c.positives} positives · {c.negatives} negatives · {c.trainingAreas} training areas · {c.ready?"ready for training":"collecting evidence"}</Typography.Text>)}
          <Typography.Text type="secondary">{item.changedExamples} changed examples since {item.lastTrainingAt?new Date(item.lastTrainingAt).toLocaleString():"the first snapshot"}. {item.pendingJobs} training/evaluation jobs pending.</Typography.Text>
          <Space wrap>
            <Button disabled={busy} onClick={()=>void action("learning/pause",{modality:item.modality,paused:!item.paused})}>{item.paused?"Resume automatic learning":"Pause automatic learning"}</Button>
            <Button disabled={busy||!item.activeModel} onClick={()=>void action("learning/rollback",{modality:item.modality})}>Roll back and pause</Button></Space>
          <Typography.Text type="secondary">Activation requires at least 100 positive and 50 negative held-out objects from 5 areas per class, 85% recall, 60% precision at reviewed locations, correct rejection of 80% of busted objects, improved F2 and no recall regression. Human corrections invalidate affected models.</Typography.Text>
          {item.activeModel?<Typography.Text code copyable>{item.activeModel}</Typography.Text>:null}
        </Space>
      </Card>)}
      <DiscoveryFeedbackSettings/>
      <DiscoveryLearningHistoryPanel revision={revision}/>
      {acquisitions?.plans.map(p=><Card key={p.planId} size="small" title="Native source acquisition">
        <Typography.Paragraph>{p.completed} of {p.cells} areas acquired · {p.active} active · {p.unavailable} without source coverage · {p.failed} awaiting retry</Typography.Paragraph>
        <Typography.Text type="secondary">Use National coverage in Work to pause or prioritize a territory. Scanning acquires native LiDAR terrain data.</Typography.Text>
        {p.failed>0?<Button disabled={busy} onClick={()=>void action("acquisition/retry",{planId:p.planId})}>Retry failed areas</Button>:null}
      </Card>)}
      <Collapse style={{width:"100%"}} items={[{key:"sources",label:`Analysis sources (${status?.sources.length??0})`,children:<Space direction="vertical">
        {status?.sources.filter(source=>source.modality==='LIDAR').map((source,i)=><Typography.Text key={`${source.sourceId}:${i}`}>{source.sourceId} · {source.modality} · {source.territory} · {source.resolutionMetres} m</Typography.Text>)}
      </Space>},{key:"geology",label:"Geological reference and filtering rules",children:<Space direction="vertical" style={{width:"100%"}}>
        <Alert type="info" message="Only a strongly evidenced unsuitable geological context vetoes a prediction." description="Unknown, mixed or coarse geology does not veto and contributes no confidence. Transported blocks may occur on beaches, alluvium and other deposits. Artificial structures are separate detector exclusions."/>
        <Typography.Text>{status?.geology.sources??0} active geological sources · {status?.geology.units??0} mapped units.</Typography.Text>
        <Typography.Title level={5}>Rock types potentially suitable for bouldering</Typography.Title>
        <Typography.Text type="secondary">Generally viable means this lithology is not filtered out. It is not an assessment of climbing safety or the condition of a particular block.</Typography.Text>
        <Input aria-label="Filter rock types" placeholder="Search English or Portuguese rock names" value={query} onChange={e=>setQuery(e.target.value)}/>
        <Table size="small" rowKey="id" pagination={{pageSize:12}} dataSource={ROCKDEV_LITHOLOGY_REFERENCE.filter(r=>`${r.name} ${r.portuguese} ${r.aliases.join(" ")}`.toLowerCase().includes(query.toLowerCase()))}
          columns={[{title:"Rock type",dataIndex:"name"},{title:"Portuguese",dataIndex:"portuguese"},{title:"Discovery treatment",dataIndex:"treatment",render:(v:string)=>human(v)},
            {title:"Behaviour to assess",dataIndex:"considerations"}]}/>
        <Typography.Title level={5}>Boulder-bearing deposits / geomorphic contexts</Typography.Title>
        <Table size="small" rowKey="kind" pagination={false} dataSource={[...ROCKDEV_DEPOSIT_CONTEXT_REFERENCE]} columns={[{title:"Context",dataIndex:"name"},{title:"Interpretation",dataIndex:"interpretation"}]}/>
        <Typography.Text>Rock behaviour is recorded separately: {RockBehaviorAttributeSchema.options.map(human).join(", ")}. Unknown composition and artificial origin are control states.</Typography.Text>
      </Space>}]}/>
    </Space>
  </Card>;
}
