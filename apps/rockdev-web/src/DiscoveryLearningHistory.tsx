import {useLanguage} from './language.js';
import {useEffect,useState} from "react";
import {Alert,Collapse,Space,Table,Tag,Typography} from "antd";
import {DiscoveryLearningHistorySchema,type DiscoveryLearningHistory} from "@topomare/rockdev-contracts";
import {discoveryJson} from "./detector-review-api.js";

const percent=(value:number)=>`${(value*100).toFixed(1)}%`;
const label=(value:string)=>value.toLowerCase().replaceAll("_"," ").replaceAll(":"," · ");
export function DiscoveryLearningHistoryPanel({revision}:{revision:number}) {
  const {t,tm}=useLanguage();
  const humanKind=(kind:string)=>kind==='BOULDER'?t("Boulders"):t("Short cliffs");
  const [history,setHistory]=useState<DiscoveryLearningHistory>(),[error,setError]=useState<string>();
  useEffect(()=>{
    const controller=new AbortController();
    const load=async()=>{try {
      const next=DiscoveryLearningHistorySchema.parse(await discoveryJson("/v5/rockdev/detector/learning/history",{signal:controller.signal}));
      if(!controller.signal.aborted){setHistory(next);setError(undefined);}
    }catch(e){if(!controller.signal.aborted)setError(e instanceof Error?e.message:"Evaluation history unavailable");}};
    void load();const timer=setInterval(()=>void load(),30000);
    return()=>{controller.abort();clearInterval(timer);};
  },[revision]);
  return <Space direction="vertical" style={{width:"100%"}}>
    {error?<Alert type="warning" message={tm(error)}/>:null}
    {history&&!history.evaluations.length&&!history.pointEvaluations.length?<Typography.Paragraph type="secondary">{t("No held-out evaluations yet. Models activate only after enough reviewed examples pass the quality checks.")}</Typography.Paragraph>:null}
    <Collapse items={(history?.pointEvaluations??[]).map(e=>({key:e.sha256,label:<Space wrap>{humanKind(e.kind)} · {new Date(e.createdAt).toLocaleString()}<Tag>{e.active?t("Active ranking"):e.invalidated?t("Invalidated by correction"):e.accepted?t("Quality gate passed"):t("Not promoted")}</Tag></Space>,children:<Space direction="vertical">
      <Typography.Text>{t("Point-cloud community ranking. AUC compares ordering at explicitly recorded locations; unreviewed areas remain unknown.")}</Typography.Text>
      {Object.entries(e.metrics).map(([partition,m])=><Typography.Text key={partition}>{partition}: AUC {m.auc?.toFixed(3)??'—'} · {t("Previous")} {m.baselineAuc?.toFixed(3)??'—'} · {m.positives} / {m.negatives} · {m.areas} {t("Geographic areas")}</Typography.Text>)}
      <Typography.Text code copyable>{e.sha256}</Typography.Text>
      {e.reasonCodes.length?<Typography.Text>{e.reasonCodes.map(label).join('; ')}</Typography.Text>:null}
    </Space>}))}/>
    <Collapse items={(history?.evaluations??[]).map(e=>({key:e.id,label:<Space wrap><Tag>{e.modality==="LIDAR" ? t("LiDAR") : t("Visual")}</Tag>
      {new Date(e.createdAt).toLocaleString()}<Tag color={e.gatePassed?"green":"orange"}>{e.gatePassed ? t("Quality gate passed") : t("Not promoted")}</Tag></Space>,children:<Space direction="vertical" style={{width:"100%"}}>
        <Typography.Text>{e.sceneCount}{t(" test source windows. Model ")}<Typography.Text code copyable>{e.modelSha256}</Typography.Text></Typography.Text>
        <Table pagination={false} size="small" rowKey="kind" dataSource={Object.entries(e.current.byKind).map(([kind,metrics])=>({kind,metrics,baseline:e.baseline.byKind[kind as "BOULDER"|"LOW_CLIFF"]}))}
          columns={[{title:t("Candidate"),dataIndex:"kind",render:label},{title:t("Objects / areas"),render:(_,row)=>`${row.metrics.positiveObjects} / ${row.metrics.areas}`},
            {title:t("Recall · previous"),render:(_,row)=>`${percent(row.metrics.recall)} · ${percent(row.baseline?.recall??0)}`},
            {title:t("Reviewed-location precision · previous"),render:(_,row)=>`${percent(row.metrics.precision)} · ${percent(row.baseline?.precision??0)}`},
            {title:t("F2 · previous"),render:(_,row)=>`${row.metrics.f2.toFixed(3)} · ${(row.baseline?.f2??0).toFixed(3)}`}]} scroll={{x:640}}/>
        {e.reasonCodes.length?<Typography.Text>{e.reasonCodes.map(label).join("; ")}</Typography.Text>:null}
        <Table pagination={false} size="small" rowKey="context" dataSource={Object.entries(e.current.byContext).map(([context,metrics])=>({context,...metrics}))}
          columns={[{title:t("Recorded geological context"),dataIndex:"context",render:label},{title:t("Visible objects"),dataIndex:"positiveObjects"},
            {title:t("Detected"),dataIndex:"truePositives"},{title:t("Recall"),dataIndex:"recall",render:percent}]}/>
        <Typography.Text type="secondary">{t("Context groups use the frozen observations and may overlap. Precision uses reviewed locations; unreviewed surroundings remain unknown. Each test area is excluded from training.")}</Typography.Text>
      </Space>}))}/>
    {history?.activations.length?<Collapse items={[{key:"activations",label:t("Model activation and rollback history"),children:<Space direction="vertical">
      {history.activations.map(a=><Typography.Paragraph key={a.id}>{new Date(a.createdAt).toLocaleString()} · {a.modality} · {label(a.reason)}
        <br/><Typography.Text code copyable={Boolean(a.modelSha256)}>{a.modelSha256??"Bootstrap detector active"}</Typography.Text></Typography.Paragraph>)}
    </Space>}]}/>:null}
  </Space>;
}
