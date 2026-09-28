import {CandidatePlaceReview} from "./CandidatePlaceReview.js";
import type {RockdevPlaceV4} from "@topomare/rockdev-contracts";
import { type DiscoveryCandidate, type DiscoveryStatus } from "@topomare/rockdev-contracts";
import { Alert, Button, Collapse, Space, Tag, Typography } from "antd";
import { useEffect, useState } from "react";
import { loadDetectorStatus } from "./detector-review-api.js";
import { candidateGroupPresentation, candidatePresentation, candidateStatusPresentation } from "./presentation-registry.js";
import { discoveryReviewReason } from "./discovery-review-presentation.js";
const human=(s:string)=>s.toLowerCase().replaceAll("_"," ");
export function DiscoveryStatusSummary({status}:{status:DiscoveryStatus}) {
  return <Space direction="vertical" size="small" style={{width:"100%"}}>
    <Typography.Text>{status.candidateCount.toLocaleString()} discovery candidates · {status.completed.toLocaleString()} completed jobs · {status.queued.toLocaleString()} queued</Typography.Text>
    {status.failed?<Alert type="warning" message={`${status.failed} jobs awaiting retry`}/>:null}
    {status.learning.filter(item=>item.modality==='LIDAR').map(l=><div key={l.modality}><Typography.Text strong>{l.modality==="LIDAR"?"LiDAR learning":"Visual learning"}</Typography.Text>{" "}
      <Tag color={l.activeModel?"green":"default"}>{l.paused?"Paused":l.activeModel?"Trained model active":"Initial detector"}</Tag>
      <Typography.Paragraph type="secondary">{l.positives} positives · {l.negatives} negatives · {l.trainingAreas} training areas. {l.message}</Typography.Paragraph></div>)}
    <Typography.Text type="secondary">Geology rejects only a strongly evidenced unsuitable context. Missing or inconclusive geology adds no confidence.</Typography.Text>
  </Space>;
}
export function DetectorReviewPanel({online,status:supplied,candidate,onInspect,onNavigate,onPlaceSaved,onOpenPlace,canReview=false,canTransition=false,canAddPhoto=false,drawpileClientOrigin,drawpileConfigurationError,embedded=false}:{
  online:boolean;status?:DiscoveryStatus;candidate?:DiscoveryCandidate;onInspect?:(coordinate:[number,number],sourceSha256?:string)=>void;
  onNavigate?:(coordinate:[number,number])=>void;onPlaceSaved?:(place:RockdevPlaceV4)=>void;onOpenPlace?:(id:string)=>void;canReview?:boolean;canTransition?:boolean;canAddPhoto?:boolean;drawpileClientOrigin?:string;drawpileConfigurationError?:string;embedded?:boolean;
}) {
  const [loaded,setLoaded]=useState<DiscoveryStatus>(),[error,setError]=useState<string>();
  const status=supplied??loaded;
  useEffect(()=>{if(!online||supplied)return;const c=new AbortController();void loadDetectorStatus(c.signal).then(setLoaded).catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>c.abort();},[online,supplied]);
  const metric=(value:number|null,suffix:string)=>value===null?"Unverified":`${value.toFixed(1)}${suffix}`;
  return <Space direction="vertical" className="site-detail-stack" size="middle" style={{width:"100%"}}>
    {status&&(embedded||!candidate)?<DiscoveryStatusSummary status={status}/>:null}
    {error?<Alert type="warning" showIcon message={error}/>:null}
    {!online?<Alert type="info" message="Connect to review this candidate and save a development place."/>:null}
    {candidate?<>
      <Typography.Text strong>{candidateGroupPresentation[candidatePresentation[candidate.candidateKind].group].label}</Typography.Text>
      <Typography.Text type="secondary">{candidateGroupPresentation[candidatePresentation[candidate.candidateKind].group].description}</Typography.Text>
      <Space wrap><Tag color={candidatePresentation[candidate.candidateKind].color}>{candidatePresentation[candidate.candidateKind].label}</Tag>
        <Tag color={candidateStatusPresentation[candidate.status].color}>{candidateStatusPresentation[candidate.status].label}</Tag>
        {candidate.modalities.map(m=><Tag key={m}>{m==="LIDAR"?"LiDAR":"Imagery"}</Tag>)}<Tag>Ranking score {candidate.score.toFixed(2)}</Tag></Space>
      <Typography.Text type="secondary">Scores rank proposals; they are not calibrated probabilities or a judgement of climbing suitability.</Typography.Text>
      {candidate.rockfallFeedback?<Typography.Paragraph>{candidate.rockfallFeedback.boulderCount} boulders created within {candidate.rockfallFeedback.radiusMetres} m since this area was predicted.
        {candidate.rockfallFeedback.boulderCount>0?` Positive search feedback adds ${candidate.rockfallFeedback.scoreContribution.toFixed(2)} to its ranking.`:' No finds yet; the area remains untested.'}</Typography.Paragraph>:null}
      <Space wrap><Button onClick={()=>onInspect?.(candidate.location.coordinates)}>Locate on map</Button>
        {onNavigate?<Button onClick={()=>onNavigate(candidate.location.coordinates)}>Navigate</Button>:null}
</Space>
      <table className="discovery-metrics"><tbody>
        <tr><th>{candidate.candidateKind==="CLIFF_TO_APRON"?"Source cliff height":"Exposed height"}</th><td>{metric(candidate.metrics.heightMetres," m")} · {candidate.metrics.heightUncertaintyMetres===null?"uncertainty unverified":`±${candidate.metrics.heightUncertaintyMetres.toFixed(1)} m`}</td></tr>
        <tr><th>Face slope</th><td>{metric(candidate.metrics.faceSlopeDegrees,"°")}</td></tr>
        <tr><th>{candidate.candidateKind==="CLIFF_TO_APRON"?"Apron slope":"Base slope"}</th><td>{metric(candidate.metrics.baseMeanSlopeDegrees,"°")} mean · {metric(candidate.metrics.baseP90SlopeDegrees,"°")} p90</td></tr>
        <tr><th>{candidate.candidateKind==="CLIFF_TO_APRON"?"Apron step":"Base step"}</th><td>{metric(candidate.metrics.baseMaxStepMetres," m")}</td></tr>
      </tbody></table>
      {candidate.candidateKind==="BOULDER"||candidate.candidateKind==="LOW_CLIFF"?<Typography.Text type="secondary">
        {candidate.candidateKind==="BOULDER"?"Boulder":"Short-cliff"} predictions require an exposed height of 2–10 m. The measured value and its uncertainty are shown above.
      </Typography.Text>:<Typography.Text type="secondary">Source cliff over 20 m: rockfall search locations require a measured source cliff height strictly above 20 m. The source cliff height is not the height of a detected boulder. Record individual boulders separately when found.</Typography.Text>}
      {candidate.reviewFlags.length?<Alert type="info" message={candidate.reviewFlags.map(human).join(" · ")}/>:null}
      {candidate.excluded?<Alert type="warning" message={candidate.exclusionReasons.includes("BOOTSTRAP_VISUAL_REVIEW_REQUIRED")?"Unverified imagery lead":"Prediction requires review or is excluded"}
        description={[...candidate.exclusionReasons,...(candidate.geologicalDecision==="REJECT"?candidate.geologicalGate.reasonCodes:[])].map(discoveryReviewReason).join(" · ")}/>:null}
      <Collapse items={[{key:"geology",label:`Geology · ${candidate.geologicalDecision==="REJECT"?"unsuitable context veto":"no veto"}`,children:<Space direction="vertical">
        <Typography.Text>Rock types: {candidate.geology.lithologies.map(l=>human(l.id)).join(", ")||"Unknown"}</Typography.Text>
        <Typography.Text>Deposits / contexts: {candidate.geology.contexts.map(c=>`${human(c.kind)} (${human(c.target)})`).join(", ")||"Unknown"}</Typography.Text>
        <Typography.Text>Behaviour: {candidate.geology.behavior.map(b=>`${human(b.attribute)}: ${human(b.value)}`).join(" · ")||"Unmeasured"}</Typography.Text>
        <Typography.Text type="secondary">{human(candidate.geology.coverage)} · {human(candidate.geology.composition)}. No veto contributes zero confidence.</Typography.Text>
        {candidate.geology.lithologies.map((l,i)=><Typography.Text type="secondary" key={`${l.id}:${i}`}>{l.originalTerm} · {l.evidence.sourceId} · {l.evidence.scaleDenominator?`1:${l.evidence.scaleDenominator.toLocaleString()}`:human(l.evidence.scope)}</Typography.Text>)}
      </Space>},{key:"evidence",label:"Detection evidence",children:candidate.evidence.map(e=><Typography.Paragraph key={e.candidateId}>{e.modality} · {human(e.engine)} · {e.sourceId} · score {e.score.toFixed(2)}<br/>
        <Button size="small" onClick={()=>onInspect?.(candidate.location.coordinates,e.modality==='VISUAL'?e.sourceSha256:undefined)}>{e.modality==='LIDAR'?'Locate this LiDAR detection':'Inspect source image'}</Button></Typography.Paragraph>)}]}/>
      <CandidatePlaceReview key={candidate.objectId} candidate={candidate} online={online} canReview={canReview} canTransition={canTransition}
        canAddPhoto={canAddPhoto}
        {...(drawpileClientOrigin?{drawpileClientOrigin}:{})} {...(drawpileConfigurationError?{drawpileConfigurationError}:{})}
        {...(onPlaceSaved?{onSaved:onPlaceSaved}:{})} {...(onOpenPlace?{onOpen:onOpenPlace}:{})}/>
    </>:null}
  </Space>;
}
