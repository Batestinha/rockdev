import {SectionNavigation} from './SectionNavigation.js';
import {AccessibleTag} from './AccessibleTag.js';
import {CatalogScoutingContextPanel} from './CatalogScoutingContextPanel.js';
import {detectorLabels} from './ScannerDetectorsPanel.js';
import {PointCloudEvidence} from './PointCloudEvidence.js';
import {useLanguage} from './language.js';
import {CandidatePlaceReview} from "./CandidatePlaceReview.js";
import type {RockdevPlaceV4} from './current-places.js';
import {type DiscoveryCandidate,type DiscoveryLearningEvidenceV1,type DiscoveryStatus} from "@topomare/rockdev-contracts";
import { Alert, Button, Collapse, Space, Tag, Typography } from "antd";
import { useEffect, useState } from "react";
import {loadDetectorStatus,loadLearningEvidence} from "./detector-review-api.js";
import { candidateDisplay, candidateGroupPresentation, candidatePresentation, candidateStageLabel, candidateStatusPresentation } from "./presentation-registry.js";
import { CandidateOriginSummary, candidateSources } from "./CandidateOriginSummary.js";
import { discoveryReviewReason } from "./discovery-review-presentation.js";
const human=(s:string)=>s.toLowerCase().replaceAll("_"," ");
function pipelineName(pipeline?:string){return pipeline==="ESPELEO_PT"?"espeleoPT":pipeline==="OSM_FEATURES"?"OpenStreetMap":undefined;}
function modalityLabel(modality:string,pipeline?:string){
  if(modality==="LIDAR")return "LiDAR";
  if(modality==="EXTERNAL")return pipelineName(pipeline)??"Imported record";
  return "Imagery";
}
export function DiscoveryStatusSummary({status,evidence:suppliedEvidence}:{status:DiscoveryStatus;evidence?:DiscoveryLearningEvidenceV1}) {
  const {t,tm}=useLanguage();
  const [loadedEvidence,setLoadedEvidence]=useState<DiscoveryLearningEvidenceV1>();
  useEffect(()=>{if(suppliedEvidence)return;const controller=new AbortController();
    void loadLearningEvidence(controller.signal).then(value=>{if(!controller.signal.aborted)setLoadedEvidence(value);}).catch(()=>undefined);
    return()=>controller.abort();},[suppliedEvidence]);
  const evidence=suppliedEvidence??loadedEvidence;
  const heldOut=evidence?.classes.reduce((total,item)=>total+item.partitions.VALIDATION.positiveObjects+
    item.partitions.VALIDATION.negativeObjects+item.partitions.TEST.positiveObjects+item.partitions.TEST.negativeObjects,0);
  return <Space direction="vertical" size="small" style={{width:"100%"}}>
    <Typography.Text>{t("{value1} discovery candidates · {value2} completed jobs · {value3} queued", {value1: status.candidateCount.toLocaleString(), value2: status.completed.toLocaleString(), value3: status.queued.toLocaleString()})}</Typography.Text>
    {status.failed?<Alert type="warning" message={t("{value1} jobs awaiting retry", {value1: status.failed})}/>:null}
    <details><summary>{t('Earlier scanner ranking status')}</summary>
    <Typography.Paragraph>{t('Community ranking is separate from independent field qualification of the six detectors.')}</Typography.Paragraph>
    {status.learning.filter(item=>item.modality==='LIDAR').map(l=><div key={l.modality}><Typography.Text strong>{l.modality==="LIDAR" ? t("LiDAR learning") : t("Visual learning")}</Typography.Text>{" "}
      <Tag color={l.activeModel?"green":"default"}>{l.paused ? t("Paused") : l.activeModel ? t("Earlier ranking active") : t("Earlier scanner geometry")}</Tag>
      <Typography.Paragraph type="secondary">{t("{value1} positives · {value2} negatives · {value3} training areas. {value4}", {value1: l.positives, value2: l.negatives, value3: l.trainingAreas, value4: l.message})}</Typography.Paragraph></div>)}
    {heldOut!==undefined?<Typography.Text type="secondary">{t("{value1} held-out labels validate or test the model; they do not advance TRAIN activation limits.",{value1:heldOut.toLocaleString()})}</Typography.Text>:null}
    </details>
    <Typography.Text type="secondary">{t("Geology rejects only a strongly evidenced unsuitable context. Missing or inconclusive geology adds no confidence.")}</Typography.Text>
  </Space>;
}
export function DetectorReviewPanel({online,status:supplied,candidate,onInspect,onPlaceSaved,onOpenPlace,onConsumed,canReview=false,canTransition=false,canAddPhoto=false,drawpileClientOrigin,drawpileConfigurationError,embedded=false,initialSection='review'}:{
  /** The section a newly shown opportunity opens on (Review; tests render the others). */initialSection?:'review'|'evidence'|'sources'|undefined;
  online:boolean;status?:DiscoveryStatus;candidate?:DiscoveryCandidate;onInspect?:(coordinate:[number,number],sourceSha256?:string)=>void;
onConsumed?:()=>void;onPlaceSaved?:(place:RockdevPlaceV4)=>void;onOpenPlace?:(id:string)=>void;canReview?:boolean;canTransition?:boolean;canAddPhoto?:boolean;drawpileClientOrigin?:string;drawpileConfigurationError?:string;embedded?:boolean;
}) {
  const {t,tm}=useLanguage();
  const [loaded,setLoaded]=useState<DiscoveryStatus>(),[error,setError]=useState<string>();
  const status=supplied??loaded;
  useEffect(()=>{if(!online||supplied)return;const c=new AbortController();void loadDetectorStatus(c.signal).then(setLoaded).catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>c.abort();},[online,supplied]);
  const metric=(value:number|null,suffix:string)=>value===null?t("Unverified"):`${value.toFixed(1)}${suffix}`;
  const sources=candidate?candidateSources(candidate):[];
  // Review (what it is, the warnings and the decision) · Evidence · Sources; a new opportunity opens on Review (2026-11-20).
  const [section,setSection]=useState<'review'|'evidence'|'sources'>(initialSection);
  useEffect(()=>setSection(initialSection),[candidate?.objectId,initialSection]);
  return <Space direction="vertical" className="site-detail-stack" size="middle" style={{width:"100%"}}>
    {status&&(embedded||!candidate)?<DiscoveryStatusSummary status={status}/>:null}
    {error?<Alert type="warning" showIcon message={tm(error)}/>:null}
    {!online?<Alert type="info" message={t("Connect to review this candidate and save a development place.")}/>:null}
    {candidate?<>
      <SectionNavigation label={t('Opportunity sections')} active={section} onChange={key=>setSection(key as typeof section)}
        items={[{key:'review',label:t('Review')},{key:'evidence',label:t('Evidence')},...(sources.length||(!candidate.detectionEvidence&&!candidate.origin)?[{key:'sources',label:t('Sources')}]:[])]}/>
      {section==='review'?<>
      <Typography.Text strong>{t(candidateGroupPresentation[candidatePresentation[candidate.candidateKind].group].label)}</Typography.Text>
      <Typography.Text type="secondary">{t(candidateGroupPresentation[candidatePresentation[candidate.candidateKind].group].description)}</Typography.Text>
      <Space wrap><AccessibleTag color={candidateDisplay(candidate).color}>{t(candidateDisplay(candidate).label)}</AccessibleTag>
        <AccessibleTag color={candidateStatusPresentation[candidate.status].color}>{t(candidateStageLabel(candidate.status))}</AccessibleTag>
        {candidate.modalities.filter(m=>!(m==="EXTERNAL"&&sources.length)).map(m=><Tag key={m}>{t(modalityLabel(m,candidate.origin?.pipeline??candidate.pipeline))}</Tag>)}
        {sources.map(source=><Tag key={source.candidateId}>{t(pipelineName(source.origin.pipeline)??"Imported record")}</Tag>)}
        <Tag>{t("Ranking score {value1}", {value1: candidate.score.toFixed(2)})}</Tag></Space>
      {candidate.scannerRevision&&!candidate.scannerRevision.current&&!candidate.superseded?<Alert type="warning" message={t('Older scanner result. Prefer a current scan before creating a place.')}/>:null}
      {candidate.superseded?<Alert type="info" message={t('Superseded by newer scan evidence. This historical detection is read-only.')}/>:null}
      {candidate.scanFreshness==='STALE'?<Alert type="info" message={t("Previous scan result — this area has not been fully reassessed.")}/>:null}
      {candidate.scanFreshness==='NOT_REDETECTED'&&candidate.reviewedPlaceId?<Alert type="info" message={t("Not detected in the latest scan. Your place and review history are preserved.")}/>:null}
      {candidate.scanFreshness==='POLICY_EXCLUDED'?<Alert type="info" message={t("Excluded by the latest verified scanning rules. Historical evidence is preserved.")}/>:null}
      <Space wrap><Button onClick={()=>onInspect?.(candidate.location.coordinates)}>{t("Locate on map")}</Button>
</Space>
      {candidate.metrics?<table className="discovery-metrics"><tbody>
        <tr><th>{candidate.candidateKind==="CLIFF_TO_APRON" ? t("Source cliff height") : t("Exposed height")}</th><td>{metric(candidate.metrics.heightMetres," m")} · {candidate.metrics.heightUncertaintyMetres===null ? t("uncertainty unverified") : t("±{value1} m", {value1: candidate.metrics.heightUncertaintyMetres.toFixed(1)})}</td></tr>
        <tr><th>{t("Face slope")}</th><td>{metric(candidate.metrics.faceSlopeDegrees,"°")}</td></tr>
        <tr><th>{candidate.candidateKind==="CLIFF_TO_APRON" ? t("Apron slope") : t("Base slope")}</th><td>{t("{value1} mean · {value2} p90", {value1: metric(candidate.metrics.baseMeanSlopeDegrees,"°"), value2: metric(candidate.metrics.baseP90SlopeDegrees,"°")})}</td></tr>
        <tr><th>{candidate.candidateKind==="CLIFF_TO_APRON" ? t("Apron step") : t("Base step")}</th><td>{metric(candidate.metrics.baseMaxStepMetres," m")}</td></tr>
      </tbody></table>:null}
      {candidate.origin?null:candidate.detectionEvidence?<Typography.Text type="secondary">{t(candidate.detectionEvidence.scope==='AREA'?'Individual boulders and their heights remain unverified in this scouting area.':'Visible geometry generates this candidate; unresolved faces or landings remain unknown.')}</Typography.Text>:<details><summary>{t('Earlier scanner height rules')}</summary><Typography.Paragraph>{t(candidate.candidateKind==='CLIFF_TO_APRON'?'This earlier result used a source cliff over 20 m as a rockfall lead. That source height is not a boulder height, and a receiving area still needs its own evidence.':'This earlier result used a 2–10 m exposed-height filter. The new detectors evaluate height without this fixed boulder or cliff classification.')}</Typography.Paragraph></details>}

      {candidate.reviewFlags.length?<Alert type="info" message={candidate.reviewFlags.map(human).join(" · ")}/>:null}
      {candidate.excluded?<Alert type="warning" message={candidate.exclusionReasons.includes("BOOTSTRAP_VISUAL_REVIEW_REQUIRED") ? t("Unverified imagery lead") : t("Prediction requires review or is excluded")}
        description={[...candidate.exclusionReasons,...(candidate.geologicalDecision==="REJECT"?candidate.geologicalGate.reasonCodes:[])].map(reason=>t(discoveryReviewReason(reason))).join(" · ")}/>:null}
      <CandidatePlaceReview key={candidate.objectId} candidate={candidate} online={online} canReview={canReview} canTransition={canTransition}
        {...(onConsumed?{onConsumed}:{})}
        canAddPhoto={canAddPhoto}
        {...(drawpileClientOrigin?{drawpileClientOrigin}:{})} {...(drawpileConfigurationError?{drawpileConfigurationError}:{})}
        {...(onPlaceSaved?{onSaved:onPlaceSaved}:{})} {...(onOpenPlace?{onOpen:onOpenPlace}:{})}/>
      </>:null}
      {section==='evidence'?<>
      <Typography.Text type="secondary">{t("Scores rank proposals; they are not calibrated probabilities or a judgement of climbing suitability.")}</Typography.Text>
      {candidate.detectionEvidence?<Alert type={candidate.detectionEvidence.observation==='INFERRED_ENVIRONMENT'?'info':'success'}
        message={t(candidate.detectionEvidence.observation==='INFERRED_ENVIRONMENT'?'Environment prospect':'Observed climbing geometry')}
        description={<Space direction="vertical"><span>{candidate.detectionEvidence.detectors.map(d=>t(detectorLabels[d])).join(' · ')}</span>
          <span>{t(candidate.detectionEvidence.sourceSupport.extent==='PARTIAL'?'Partial surface extent':candidate.detectionEvidence.sourceSupport.extent==='INFERRED'?'Inferred area extent':'Observed surface extent')} · {t(candidate.detectionEvidence.evaluation.landing==='MEASURED'?'Landing geometry measured':'Landing unresolved')} · {t('Access unknown')}</span>
          <span>{t('Geometry evidence score')} {candidate.detectionEvidence.evaluation.geometryConfidence.toFixed(2)} · {t('Climbing suitability needs field review')}</span>
          {candidate.sourceFace?<span>{t('The source cliff and the receiving area are separate geometries.')}</span>:null}
        </Space>}/>:null}
      {candidate.scannerRevision?<Typography.Text>{t('Scanner revision')}: {t(candidate.scannerRevision.label)} · {candidate.scannerRevision.id.slice(0,12)}</Typography.Text>:null}
      {candidate.areaFeedback?<Typography.Paragraph>{candidate.areaFeedback.geometryBasis==='FOOTPRINT'
        ?t("{value1} boulders found inside this area since it was proposed.",{value1:candidate.areaFeedback.boulderCount})
        :t("{value1} boulders created within {value2} m since this area was predicted.",{value1:candidate.areaFeedback.boulderCount,value2:candidate.areaFeedback.radiusMetres??0})}
        {candidate.areaFeedback.boulderCount>0?t(" Positive search feedback adds {value1} to its ranking.",{value1:candidate.areaFeedback.scoreContribution.toFixed(2)}):t(" No finds yet; the area remains untested.")}</Typography.Paragraph>
      :candidate.rockfallFeedback?<Typography.Paragraph>{t("{value1} boulders created within {value2} m since this area was predicted.{value3}", {value1: candidate.rockfallFeedback.boulderCount, value2: candidate.rockfallFeedback.radiusMetres, value3: candidate.rockfallFeedback.boulderCount>0 ? t(" Positive search feedback adds {value1} to its ranking.", {value1: candidate.rockfallFeedback.scoreContribution.toFixed(2)}) : t(" No finds yet; the area remains untested.")})}</Typography.Paragraph>:null}
      {candidate.measurementStatus?<Typography.Paragraph type="secondary">
        {t(candidate.measurementStatus.height==='LOWER_BOUND'?'Height is a lower bound from the observed face; the cliff may extend farther.':'Height is an estimate from local point relief.')}<br/>
        {t('Base measurements do not determine whether a rock is detected.')}
        {candidate.measurementStatus.base==='UNRESOLVED'?<> {t(candidate.candidateKind==='CLIFF_TO_APRON'?'Source cliff detected; an apron has not been established.':'Base not resolved in the source points.')}</>:null}
      </Typography.Paragraph>:null}
      {candidate.pointEvidence?<Collapse items={[{key:"points",label:t("Raw point-cloud evidence"),children:<PointCloudEvidence candidate={candidate}/>}]} />:null}
      <Collapse items={[{key:"geology",label:t("Geology · {value1}", {value1: candidate.geologicalDecision==="REJECT"?"unsuitable context veto":"no veto"}),children:<Space direction="vertical">
        <Typography.Text>{t("Rock types: {value1}", {value1: candidate.geology.lithologies.map(l=>human(l.id)).join(", ")||"Unknown"})}</Typography.Text>
        <Typography.Text>{t("Deposits / contexts: {value1}", {value1: candidate.geology.contexts.map(c=>`${human(c.kind)} (${human(c.target)})`).join(", ")||"Unknown"})}</Typography.Text>
        <Typography.Text>{t("Behaviour: {value1}", {value1: candidate.geology.behavior.map(b=>`${human(b.attribute)}: ${human(b.value)}`).join(" · ")||"Unmeasured"})}</Typography.Text>
        <Typography.Text type="secondary">{t("{value1} · {value2}. No veto contributes zero confidence.", {value1: human(candidate.geology.coverage), value2: human(candidate.geology.composition)})}</Typography.Text>
        {candidate.geology.lithologies.map((l,i)=><Typography.Text type="secondary" key={`${l.id}:${i}`}>{l.originalTerm} · {l.evidence.sourceId} · {l.evidence.scaleDenominator?`1:${l.evidence.scaleDenominator.toLocaleString()}`:human(l.evidence.scope)}</Typography.Text>)}
      </Space>},{key:"evidence",label:t("Detection evidence"),children:candidate.evidence.map(e=><Typography.Paragraph key={e.candidateId}>{e.modality==="EXTERNAL"?t(modalityLabel(e.modality,e.pipeline??e.engine)):`${e.modality} · ${human(e.engine)}`} · {e.sourceId}{t(" · score ")}{e.score.toFixed(2)}<br/>
        <Button size="small" onClick={()=>onInspect?.(candidate.location.coordinates,e.modality==='VISUAL'?e.sourceSha256:undefined)}>{e.modality==='LIDAR' ? t("Locate this LiDAR detection") : e.modality==='EXTERNAL' ? t("Locate this imported record") : t("Inspect source image")}</Button></Typography.Paragraph>)}]}/>
      <CatalogScoutingContextPanel candidate={candidate} online={online} onLocate={onInspect}/>
      </>:null}
      {section==='sources'?<>
      {sources.map(source=><CandidateOriginSummary key={source.candidateId} origin={source.origin} candidateId={source.candidateId} online={online}/>)}
      {!candidate.detectionEvidence&&!candidate.origin&&sources.length===0? <Alert type="info" message={t('Earlier scanner result')} description={t('This result retains the earlier scanner interpretation. It is not evidence that any of the six new detectors has been qualified.')}/>:null}
      </>:null}
    </>:null}
  </Space>;
}
