import { Accordion, Alert, BodyParagraph, BodyText, DataTable, Space, Tag } from "@topomare/ui";
import {useLanguage} from './language.js';
import {useEffect,useState} from "react";

import {DiscoveryLearningHistorySchema,type DiscoveryLearningHistory} from "@topomare/rockdev-contracts";
import {discoveryJson} from "./detector-review-api.js";

const percent=(value:number)=>`${(value*100).toFixed(1)}%`;
const label=(value:string)=>value.toLowerCase().replaceAll("_"," ").replaceAll(":"," · ");
export function DiscoveryLearningHistoryPanel({revision}:{revision:number}) {
  const {t,tm}=useLanguage();
  const humanKind=(kind:string)=>kind==='BOULDER'?t("Boulder class · earlier scanner"):t("Short-cliff class · earlier scanner");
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
    {error?<Alert tone="warning" title={tm(error)} />:null}
    {history&&!history.evaluations.length&&!history.pointEvaluations.length?<BodyParagraph type="secondary">{t("No earlier scanner evaluations have been retained.")}</BodyParagraph>:null}
    <Accordion sections={(history?.pointEvaluations??[]).map(e=>({key:e.sha256,label:<Space wrap>{humanKind(e.kind)} · {new Date(e.createdAt).toLocaleString()}<Tag>{e.active?t("Active ranking"):e.invalidated?t("Inactive ranking"):e.accepted?t("Quality gate passed"):t("Not promoted")}</Tag></Space>,children:<Space direction="vertical">
      <BodyText>{t("Point-cloud community ranking. AUC compares ordering at explicitly recorded locations; unreviewed areas remain unknown.")}</BodyText>
      {Object.entries(e.metrics).map(([partition,m])=><BodyText key={partition}>{partition}: AUC {m.auc?.toFixed(3)??'—'} · {t("Previous")} {m.baselineAuc?.toFixed(3)??'—'} · {m.positives} / {m.negatives} · {m.areas} {t("Geographic areas")}</BodyText>)}
      <BodyText code copyable>{e.sha256}</BodyText>
      {e.reasonCodes.length?<BodyText>{e.reasonCodes.map(label).join('; ')}</BodyText>:null}
    </Space>}))} />
    <Accordion sections={(history?.evaluations??[]).map(e=>({key:e.id,label:<Space wrap><Tag>{e.modality==="LIDAR" ? t("LiDAR") : t("Visual")}</Tag>
      {new Date(e.createdAt).toLocaleString()}<Tag color={e.gatePassed?"green":"orange"}>{e.gatePassed ? t("Quality gate passed") : t("Not promoted")}</Tag></Space>,children:<Space direction="vertical" style={{width:"100%"}}>
        <BodyText>{e.sceneCount}{t(" test source windows. Model ")}<BodyText code copyable>{e.modelSha256}</BodyText></BodyText>
        <DataTable size="small" getRowKey="kind" records={Object.entries(e.current.byKind).map(([kind,metrics])=>({kind,metrics,baseline:e.baseline.byKind[kind as "BOULDER"]}))} columns={[{title:t("Candidate"),field:"kind",render:label},{title:t("Objects / areas"),render:(_,row)=>`${row.metrics.positiveObjects} / ${row.metrics.areas}`},
            {title:t("Recall · previous"),render:(_,row)=>`${percent(row.metrics.recall)} · ${percent(row.baseline?.recall??0)}`},
            {title:t("Reviewed-location precision · previous"),render:(_,row)=>`${percent(row.metrics.precision)} · ${percent(row.baseline?.precision??0)}`},
            {title:t("F2 · previous"),render:(_,row)=>`${row.metrics.f2.toFixed(3)} · ${(row.baseline?.f2??0).toFixed(3)}`}]} minTableWidth={640} />
        {e.reasonCodes.length?<BodyText>{e.reasonCodes.map(label).join("; ")}</BodyText>:null}
        <DataTable size="small" getRowKey="context" records={Object.entries(e.current.byContext).map(([context,metrics])=>({context,...metrics}))} columns={[{title:t("Recorded geological context"),field:"context",render:label},{title:t("Visible objects"),field:"positiveObjects"},
            {title:t("Detected"),field:"truePositives"},{title:t("Recall"),field:"recall",render:percent}]} />
        <BodyText type="secondary">{t("Context groups use the frozen observations and may overlap. Precision uses reviewed locations; unreviewed surroundings remain unknown. Each test area is excluded from training.")}</BodyText>
      </Space>}))} />
    {history?.activations.length?<Accordion sections={[{key:"activations",label:t("Model activation and rollback history"),children:<Space direction="vertical">
      {history.activations.map(a=><BodyParagraph key={a.id}>{new Date(a.createdAt).toLocaleString()} · {a.modality} · {label(a.reason)}
        <br/><BodyText code copyable={Boolean(a.modelSha256)}>{a.modelSha256??t('Earlier scanner geometry')}</BodyText></BodyParagraph>)}
    </Space>}]} />:null}
  </Space>;
}
