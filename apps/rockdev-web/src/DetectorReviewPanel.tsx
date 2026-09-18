import {CandidatePlaceReview} from "./CandidatePlaceReview.js";
import type {RockdevPlaceV4} from "@topomare/rockdev-contracts";
import { RockdevDetectorEvidenceIntentRequestSchema, RockBehaviorAttributeSchema, type DiscoveryCandidate, type DiscoveryStatus, type GeologicalAssessment } from "@topomare/rockdev-contracts";
import { Alert, Button, Checkbox, Collapse, Input, Select, Space, Tag, Typography } from "antd";
import { useEffect, useState } from "react";
import { loadDetectorStatus, submitDetectorReview, uploadDetectorEvidence } from "./detector-review-api.js";
import { photoDeclaration } from "./media-api.js";
import { candidateGroupPresentation, candidatePresentation, candidateStatusPresentation } from "./presentation-registry.js";
import { discoveryReviewReason } from "./discovery-review-presentation.js";
const human=(s:string)=>s.toLowerCase().replaceAll("_"," ");
type Gps={location:{type:"Point";coordinates:[number,number]};accuracyMetres:number;observedAt:string};
export function DiscoveryStatusSummary({status}:{status:DiscoveryStatus}) {
  return <Space direction="vertical" size="small" style={{width:"100%"}}>
    <Typography.Text>{status.candidateCount.toLocaleString()} discovery candidates · {status.completed.toLocaleString()} completed jobs · {status.queued.toLocaleString()} queued</Typography.Text>
    {status.failed?<Alert type="warning" message={`${status.failed} jobs awaiting retry`}/>:null}
    {status.learning.map(l=><div key={l.modality}><Typography.Text strong>{l.modality==="LIDAR"?"LiDAR learning":"Visual learning"}</Typography.Text>{" "}
      <Tag color={l.activeModel?"green":"default"}>{l.paused?"Paused":l.activeModel?"Trained model active":"Initial detector"}</Tag>
      <Typography.Paragraph type="secondary">{l.positives} positives · {l.negatives} negatives · {l.trainingAreas} training areas. {l.message}</Typography.Paragraph></div>)}
    <Typography.Text type="secondary">Geology rejects only a strongly evidenced unsuitable context. Missing or inconclusive geology adds no confidence.</Typography.Text>
  </Space>;
}
export function DetectorReviewPanel({online,status:supplied,candidate,onInspect,onNavigate,onPlaceSaved,onOpenPlace,canReview=false,canTransition=false,onReviewed,onEvidenceChanged,embedded=false}:{
  online:boolean;status?:DiscoveryStatus;candidate?:DiscoveryCandidate;onInspect?:(coordinate:[number,number],sourceSha256?:string)=>void;
  onNavigate?:(coordinate:[number,number])=>void;onPlaceSaved?:(place:RockdevPlaceV4)=>void;onOpenPlace?:(id:string)=>void;canReview?:boolean;canTransition?:boolean;onReviewed?:()=>void|Promise<void>;onEvidenceChanged?:()=>void|Promise<void>;embedded?:boolean;
}) {
  const [loaded,setLoaded]=useState<DiscoveryStatus>(),[photo,setPhoto]=useState<File>(),[gps,setGps]=useState<Gps>();
  const [notes,setNotes]=useState(""),[error,setError]=useState<string>(),[busy,setBusy]=useState(false),[gpsBusy,setGpsBusy]=useState(false);
  const [suitability,setSuitability]=useState<"POTENTIAL"|"UNSUITABLE"|"UNKNOWN">("UNKNOWN");
  const [observedKind,setObservedKind]=useState<DiscoveryCandidate["candidateKind"]>(candidate?.candidateKind??"BOULDER");
  const [base,setBase]=useState<"GENTLE"|"OBSTRUCTED"|"UNKNOWN">("UNKNOWN"),[access,setAccess]=useState<"ACCESSIBLE"|"RESTRICTED"|"UNKNOWN">("UNKNOWN");
  const [behaviors,setBehaviors]=useState<Record<string,"LOW"|"MEDIUM"|"HIGH"|"UNKNOWN">>({});
  const [unsuitableContext,setUnsuitableContext]=useState(false);
  const status=supplied??loaded;
  useEffect(()=>{setPhoto(undefined);setGps(undefined);setNotes("");setError(undefined);setBehaviors({});setUnsuitableContext(false);setSuitability("UNKNOWN");setObservedKind(candidate?.candidateKind??"BOULDER");setBase("UNKNOWN");setAccess("UNKNOWN");},[candidate?.candidateId,candidate?.candidateKind]);
  useEffect(()=>{if(!online||supplied)return;const c=new AbortController();void loadDetectorStatus(c.signal).then(setLoaded).catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>c.abort();},[online,supplied]);
  const captureGps=()=>{
    if(!navigator.geolocation){setError("Live geolocation is unavailable.");return;}
    setGpsBusy(true);navigator.geolocation.getCurrentPosition(p=>{setGpsBusy(false);if(p.coords.accuracy>30){setError("Wait for a GPS fix within 30 m accuracy.");return;}
      setGps({location:{type:"Point",coordinates:[p.coords.longitude,p.coords.latitude]},accuracyMetres:p.coords.accuracy,observedAt:new Date(p.timestamp).toISOString()});setError(undefined);
    },e=>{setGpsBusy(false);setError(e.message);},{enableHighAccuracy:true,maximumAge:0,timeout:20000});
  };
  const review=async(presence:"PRESENT"|"ABSENT"|"UNCERTAIN")=>{
    if(!candidate)return;setBusy(true);setError(undefined);
    try {
      const common={requestId:crypto.randomUUID(),objectId:candidate.objectId,expectedRevision:candidate.observationRevision,presence,kind:candidate.candidateKind,location:candidate.location,suitability,baseSuitability:base,access,notes};
      if(presence==="UNCERTAIN") await submitDetectorReview({...common,method:"REVIEW",observedAt:new Date().toISOString()});
      else {
        if(!photo||!gps)throw new Error("Add a current field photo and capture GPS before confirming presence or absence.");
        if(presence==="ABSENT"&&!notes.trim())throw new Error("Describe what is present at this location instead.");
        if(unsuitableContext&&(presence!=="ABSENT"||notes.trim().length<20))throw new Error("An unsuitable-only context needs an absence observation and a description of the whole inspected footprint.");
        const declaration=await photoDeclaration(photo),capturedAt=new Date(photo.lastModified).toISOString();
        const evidence=await uploadDetectorEvidence(candidate.objectId,photo,{mutationId:crypto.randomUUID(),fileName:photo.name||"field-photo.jpg",byteSize:photo.size,mimeType:RockdevDetectorEvidenceIntentRequestSchema.shape.mimeType.parse(photo.type),...declaration,capturedAt});
        const geologicalAssessment:GeologicalAssessment={coverage:"MISSING",composition:"UNSPECIFIED",conflictingObjectEvidence:false,lithologies:[],contexts:[],
          ...(unsuitableContext?{coverage:"COVERED" as const,composition:"SINGLE" as const,conflictingObjectEvidence:false,
            contexts:[{kind:"VERIFIED_UNSUITABLE_ONLY" as const,suitability:"UNSUITABLE" as const,target:observedKind==="BOULDER"?"OBJECT" as const:"SOURCE_FACE" as const,
              completeMaterialCharacterization:true,evidence:[{evidenceId:evidence.evidenceId,sourceId:`field:${evidence.evidenceId}`,sourceSha256:evidence.blobSha256,
                method:"FIELD_OBSERVATION" as const,scope:observedKind==="BOULDER"?"OBJECT" as const:"EXPOSURE" as const,strength:"STRONG" as const,
                description:notes,observedAt:gps.observedAt,scaleDenominator:null,uncertainty:"Observer checked the entire predicted footprint / source exposure for coherent rock; field photo retained."}]}]}:{}),behavior:[...Object.entries(behaviors).filter(([,v])=>v!=="UNKNOWN").map(([attribute,value])=>({attribute:RockBehaviorAttributeSchema.parse(attribute),value,
          evidence:{evidenceId:evidence.evidenceId,sourceId:`field:${evidence.evidenceId}`,sourceSha256:evidence.blobSha256,method:"FIELD_OBSERVATION" as const,scope:"OBJECT" as const,strength:"LIMITED" as const,
            description:notes||"Observer-recorded material behaviour",observedAt:gps.observedAt,scaleDenominator:null,uncertainty:"Visual field assessment; no laboratory measurement."}}))].slice(-128)};
        await submitDetectorReview({...common,kind:observedKind,method:"FIELD",observedAt:gps.observedAt,gps,evidenceId:evidence.evidenceId,geologicalAssessment});
      }
      await onReviewed?.();
    }catch(e){setError(e instanceof Error?e.message:"Could not save observation");}finally{setBusy(false);}
  };
  const metric=(value:number|null,suffix:string)=>value===null?"Unverified":`${value.toFixed(1)}${suffix}`;
  return <Space direction="vertical" className="site-detail-stack" size="middle" style={{width:"100%"}}>
    {status&&(embedded||!candidate)?<DiscoveryStatusSummary status={status}/>:null}
    {error?<Alert type="warning" showIcon message={error}/>:null}
    {!online?<Alert type="info" message="Connect to review source evidence and save observations."/>:null}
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
        {candidate.candidateKind==="BOULDER"?"Boulder":"Short-cliff"} predictions require an exposed height of 2–5 m. The measured value and its uncertainty are shown above.
      </Typography.Text>:<Typography.Text type="secondary">Source cliff over 5 m: rockfall search locations require a measured source cliff height strictly above 5 m. The source cliff height is not the height of a detected boulder. Record individual boulders separately when found.</Typography.Text>}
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
      <CandidatePlaceReview candidate={candidate} online={online} canReview={canReview} canTransition={canTransition}
        {...(onPlaceSaved?{onSaved:onPlaceSaved}:{})} {...(onOpenPlace?{onOpen:onOpenPlace}:{})}/>
      {candidate.candidateKind!=="CLIFF_TO_APRON"?<details><summary>Field observations</summary>
      <Typography.Title level={5}>Field observation</Typography.Title>
      {observedKind==="CLIFF_TO_APRON"?<Typography.Text type="secondary">Review the source cliff over 5 m high and ground below it. Record individual boulders separately when found.</Typography.Text>:null}
      <label>Current field photo <input type="file" accept="image/jpeg,image/png,image/webp" capture="environment" disabled={!online||busy} onChange={e=>setPhoto(e.target.files?.[0])}/></label>
      <Button loading={gpsBusy} disabled={!online||busy} onClick={captureGps}>{gps?`GPS · ±${Math.round(gps.accuracyMetres)} m`:"Capture GPS"}</Button>
      <label>Observed feature <Select aria-label="Observed feature" style={{width:"100%"}} value={observedKind} onChange={setObservedKind}
        options={Object.values(candidateGroupPresentation).filter(group=>group===candidateGroupPresentation.DIRECT).map(group=>({label:group.label,
          options:group.kinds.map(kind=>({value:kind,label:candidatePresentation[kind].observedLabel}))}))}/></label>
      <label>Bouldering suitability <Select style={{width:"100%"}} value={suitability} onChange={setSuitability} options={[{value:"UNKNOWN",label:"Not assessed"},{value:"POTENTIAL",label:"Potentially suitable"},{value:"UNSUITABLE",label:"Unsuitable"}]}/></label>
      <label>Base <Select style={{width:"100%"}} value={base} onChange={setBase} options={[{value:"UNKNOWN",label:"Not assessed"},{value:"GENTLE",label:"Gentle"},{value:"OBSTRUCTED",label:"Obstructed"}]}/></label>
      <label>Access <Select style={{width:"100%"}} value={access} onChange={setAccess} options={[{value:"UNKNOWN",label:"Not assessed"},{value:"ACCESSIBLE",label:"Accessible"},{value:"RESTRICTED",label:"Restricted"}]}/></label>
      <Collapse items={[{key:"behavior",label:"Record observed rock behaviour (optional)",children:<Space direction="vertical" style={{width:"100%"}}>{RockBehaviorAttributeSchema.options.map(attribute=><label key={attribute}>{human(attribute)}<Select style={{width:"100%"}} value={behaviors[attribute]??"UNKNOWN"} onChange={value=>setBehaviors(current=>({...current,[attribute]:value}))} options={["UNKNOWN","LOW","MEDIUM","HIGH"].map(value=>({value,label:human(value)}))}/></label>)}</Space>}]}/>
      <Checkbox checked={unsuitableContext} onChange={e=>setUnsuitableContext(e.target.checked)}>I inspected the whole predicted object / source face: only unsuitable material is present, with no coherent rock or contradictory evidence</Checkbox>
      {unsuitableContext?<Typography.Text type="secondary">Describe the material in your notes and save an absence observation with photo and GPS. A beach, sand or mud map label alone does not establish this.</Typography.Text>:null}
      <Input.TextArea rows={3} aria-label="Field observation notes" value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Presence, material condition, landing or reason for correction"/>
      <Space wrap><Button type="primary" disabled={!online||busy} onClick={()=>void review("PRESENT")}>{observedKind==="CLIFF_TO_APRON"?"Rockfall setting is present":"Object is present"}</Button><Button disabled={!online||busy} onClick={()=>void review("ABSENT")}>{observedKind==="CLIFF_TO_APRON"?"Rockfall setting is absent":"Object is absent"}</Button><Button disabled={!online||busy} onClick={()=>void review("UNCERTAIN")}>Save uncertain observation</Button></Space>
      <Typography.Text type="secondary">A correction creates a new observation revision. Rejecting this {observedKind==="CLIFF_TO_APRON"?"setting":"object"} does not suppress neighbouring boulders.</Typography.Text>
      </details>:null}
    </>:null}
  </Space>;
}
