import {ScannerDetectorsPanel} from './ScannerDetectorsPanel.js';
import {LidarPipelineHealthPanel} from './LidarPipelineHealthPanel.js';
import {useLanguage} from './language.js';
import {useEffect,useState} from "react";
import {Alert,Button,Card,Collapse,Input,Space,Table,Tag,Typography} from "antd";
import {ROCKDEV_LITHOLOGY_REFERENCE,ROCKDEV_DEPOSIT_CONTEXT_REFERENCE,RockBehaviorAttributeSchema,type DiscoveryLearningEvidenceV1,type DiscoveryStatus} from "@topomare/rockdev-contracts";
import {z} from "zod";
import {discoveryJson,discoveryPost,loadDetectorStatus,loadLearningEvidence} from "./detector-review-api.js";
import {DiscoveryStatusSummary} from "./DetectorReviewPanel.js";
import {DiscoveryLearningHistoryPanel} from "./DiscoveryLearningHistory.js";
import {DiscoveryFeedbackSettings} from './DiscoveryFeedbackSettings.js';
const Acquisitions=z.object({plans:z.array(z.object({planId:z.string().uuid(),createdAt:z.string(),cells:z.number().int(),completed:z.number().int(),
  unavailable:z.number().int(),active:z.number().int(),failed:z.number().int()}).strict()).max(10)}).strict();
const human=(value:string)=>value.toLowerCase().replaceAll("_"," ");
export function NationalDetectorAdminPanel({online=true}:{online?:boolean}) {
  const {t,tm}=useLanguage();
  const [status,setStatus]=useState<DiscoveryStatus>(),[error,setError]=useState<string>(),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0),[query,setQuery]=useState("");
  const [acquisitions,setAcquisitions]=useState<ReturnType<typeof Acquisitions.parse>>();
  const [evidence,setEvidence]=useState<DiscoveryLearningEvidenceV1>();
  useEffect(()=>{const c=new AbortController();const load=async()=>{
    try {const [next,plans,nextEvidence]=await Promise.all([loadDetectorStatus(c.signal),discoveryJson("/v5/rockdev/detector/acquisition",{signal:c.signal}),loadLearningEvidence(c.signal)]);
      if(!c.signal.aborted){setStatus(next);setAcquisitions(Acquisitions.parse(plans));setEvidence(nextEvidence);setError(undefined);}
    }catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"Discovery status unavailable");}
  };void load();const timer=setInterval(()=>void load(),30000);return()=>{c.abort();clearInterval(timer);};},[revision]);
  const action=async(path:string,body:unknown)=>{setBusy(true);try{await discoveryPost(`/v5/rockdev/detector/${path}`,body);setRevision(n=>n+1);}
    catch(e){setError(e instanceof Error?e.message:"Discovery action failed");}finally{setBusy(false);}};
  return <Card title={t("Discovery pipelines and qualification")} extra={<Button onClick={()=>setRevision(n=>n+1)}>{t("Refresh")}</Button>} style={{marginBottom:16}}>
    <Space direction="vertical" style={{width:"100%"}} size="middle">
      <Typography.Paragraph>{t("LiDAR detectors are qualified and enabled here. espeleoPT and OpenStreetMap are imported pipelines. Their records show the published fields and the attribution required by that source.")}</Typography.Paragraph>
      <LidarPipelineHealthPanel online={online}/>
      <ScannerDetectorsPanel online={online} canAdmin/>
      {error?<Alert type="warning" message={tm(error)}/>:null}
      {status?<DiscoveryStatusSummary status={status} {...(evidence?{evidence}:{})}/>:null}
      <details><summary>{t('Earlier scanner learning and feedback')}</summary>
      <Typography.Paragraph>{t('These controls apply to the earlier scanner and its community ranking. They do not qualify or enable the six climbing-feature and environment detectors.')}</Typography.Paragraph>
      {status?.learning.filter(item=>item.modality==='LIDAR').map(item=><Card key={item.modality} size="small" title={item.modality==="LIDAR" ? t("LiDAR learning") : t("Visual learning")}>
        <Space direction="vertical" style={{width:"100%"}}>
          {evidence?<Table size="small" pagination={false} rowKey={row=>`${row.kind}:${row.partition}`}
            dataSource={evidence.classes.flatMap(entry=>(["TRAIN","VALIDATION","TEST"] as const).map(partition=>({kind:entry.kind,partition,...entry.partitions[partition],ready:entry.ready})))}
            columns={[{title:t("Class"),dataIndex:"kind",render:human},{title:t("Partition"),dataIndex:"partition"},
              {title:t("Positive objects"),dataIndex:"positiveObjects"},{title:t("Negative objects"),dataIndex:"negativeObjects"},
              {title:t("Geographic areas"),dataIndex:"geographicAreas"}]}/>:null}
          <Typography.Text type="secondary">{t("APPLIED counts feedback workflow events. Model evidence counts are deduplicated usable examples. Only TRAIN evidence advances the activation limits of 50 positive objects, 50 negative objects, and 3 areas per class; VALIDATION and TEST remain held out.")}</Typography.Text>
          {evidence?<Typography.Text type="secondary">{t("Delivery: {value1} applied · {value2} waiting for source · {value3} near candidate · {value4} held out · {value5} unusable",{value1:evidence.delivery.APPLIED,value2:evidence.delivery.WAITING_SOURCE,value3:evidence.delivery.NEAR_CANDIDATE,value4:evidence.delivery.HELD_OUT,value5:evidence.delivery.UNUSABLE})}</Typography.Text>:null}
          <Typography.Text type="secondary">{t("{value1} changed examples since {value2}. {value3} training/evaluation jobs pending.", {value1: item.changedExamples, value2: item.lastTrainingAt ? new Date(item.lastTrainingAt).toLocaleString() : t("the first snapshot"), value3: item.pendingJobs})}</Typography.Text>
          {item.learningMode==='POINT_COMMUNITY'?<Typography.Paragraph>{tm(item.message)}</Typography.Paragraph>:null}
          {item.areaEvidence?<Typography.Paragraph>{t("Area evidence: {value1} established places retained; {value2} with assessed scan coverage; {value3} usable for training; {value4} with no detected candidates.",{
            value1:item.areaEvidence.retainedPlaces,value2:item.areaEvidence.coveredPlaces,value3:item.areaEvidence.trainingPlaces,value4:item.areaEvidence.emptyPlaces})}</Typography.Paragraph>:null}
          <Space wrap>
            <Button disabled={busy||!online} onClick={()=>void action("learning/pause",{modality:item.modality,paused:!item.paused})}>{item.paused ? t("Resume automatic learning") : t("Pause automatic learning")}</Button>
            <Button disabled={busy||!online||!item.activeModel} onClick={()=>void action("learning/rollback",{modality:item.modality})}>{t("Roll back and pause")}</Button></Space>
          <Typography.Text type="secondary">{item.learningMode==='POINT_COMMUNITY'?t("Point-cloud ranking learns from normal use. Promotion needs 10 positive and 10 negative decisions across at least two separate evaluation areas per partition, with ranking AUC at least 0.75 and improved by 0.01. These partial labels do not establish area precision or recall."):t("Activation requires at least 100 positive and 50 negative held-out objects from 5 areas per class, 85% recall, 60% precision at reviewed locations, correct rejection of 80% of busted objects, improved F2 and no recall regression. Human corrections invalidate affected models.")}</Typography.Text>
          {item.activeModel?<Typography.Text code copyable>{item.activeModel}</Typography.Text>:null}
        </Space>
      </Card>)}
      <DiscoveryFeedbackSettings online={online}/>
      <DiscoveryLearningHistoryPanel revision={revision}/>
      </details>
      {acquisitions?.plans.map(p=><Card key={p.planId} size="small" title={t("Native source acquisition")}>
        <Typography.Paragraph>{t("{value1} of {value2} areas acquired · {value3} active · {value4} without source coverage · {value5} awaiting retry", {value1: p.completed, value2: p.cells, value3: p.active, value4: p.unavailable, value5: p.failed})}</Typography.Paragraph>
        <Typography.Text type="secondary">{t("Manage queued areas in Discovery → Scans. Use Activity to inspect source acquisition and retries.")}</Typography.Text>
        {p.failed>0?<Button disabled={busy||!online} onClick={()=>void action("acquisition/retry",{planId:p.planId})}>{t("Retry failed areas")}</Button>:null}
      </Card>)}
      <Collapse style={{width:"100%"}} items={[{key:"sources",label:t("Analysis sources ({value1})", {value1: status?.sources.length??0}),children:<Space direction="vertical">
        {status?.sources.filter(source=>source.modality==='LIDAR').map((source,i)=><Typography.Text key={`${source.sourceId}:${i}`}>{t("{value1} · {value2} · {value3} · {value4} m", {value1: source.sourceId, value2: source.modality, value3: source.territory, value4: source.resolutionMetres})}</Typography.Text>)}
      </Space>},{key:"geology",label:t("Geological reference and filtering rules"),children:<Space direction="vertical" style={{width:"100%"}}>
        <Alert type="info" message={t("Only a strongly evidenced unsuitable geological context vetoes a prediction.")} description={t("Unknown, mixed or coarse geology does not veto and contributes no confidence. Transported blocks may occur on beaches, alluvium and other deposits. Artificial structures are separate detector exclusions.")}/>
        <Typography.Text>{t("{value1} active geological sources · {value2} mapped units.", {value1: status?.geology.sources??0, value2: status?.geology.units??0})}</Typography.Text>
        <Typography.Title level={5}>{t("Rock types potentially suitable for bouldering")}</Typography.Title>
        <Typography.Text type="secondary">{t("Generally viable means this lithology is not filtered out. It is not an assessment of climbing safety or the condition of a particular block.")}</Typography.Text>
        <Input aria-label={t("Filter rock types")} placeholder={t("Search English or Portuguese rock names")} value={query} onChange={e=>setQuery(e.target.value)}/>
        <Table size="small" rowKey="id" pagination={{pageSize:12}} dataSource={ROCKDEV_LITHOLOGY_REFERENCE.filter(r=>`${r.name} ${r.portuguese} ${r.aliases.join(" ")}`.toLowerCase().includes(query.toLowerCase()))}
          columns={[{title:t("Rock type"),dataIndex:"name"},{title:t("Portuguese"),dataIndex:"portuguese"},{title:t("Discovery treatment"),dataIndex:"treatment",render:(v:string)=>human(v)},
            {title:t("Behaviour to assess"),dataIndex:"considerations"}]}/>
        <Typography.Title level={5}>{t("Boulder-bearing deposits / geomorphic contexts")}</Typography.Title>
        <Table size="small" rowKey="kind" pagination={false} dataSource={[...ROCKDEV_DEPOSIT_CONTEXT_REFERENCE]} columns={[{title:t("Context"),dataIndex:"name"},{title:t("Interpretation"),dataIndex:"interpretation"}]}/>
        <Typography.Text>{t("Rock behaviour is recorded separately: {value1}. Unknown composition and artificial origin are control states.", {value1: RockBehaviorAttributeSchema.options.map(human).join(", ")})}</Typography.Text>
      </Space>}]}/>
    </Space>
  </Card>;
}
