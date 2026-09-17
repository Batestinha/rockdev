import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Input,Select,Space,Typography} from 'antd';
import type {DiscoveryCandidate,DiscoveryPlaceReviewRequest,RockdevPlaceV3,RockdevPlaceLifecycle} from '@topomare/rockdev-contracts';
import {candidatePresentation,lifecyclePresentation} from './presentation-registry.js';
import {reviewCandidateAsPlace} from './detector-review-api.js';
export function CandidatePlaceReview({candidate,online,canReview,canTransition,onSaved,onOpen}:{candidate:DiscoveryCandidate;online:boolean;canReview:boolean;canTransition:boolean;
  onSaved?:(place:RockdevPlaceV3)=>void;onOpen?:(id:string)=>void}) {
  const [stage,setStage]=useState<RockdevPlaceLifecycle>('POTENTIAL_UNVISITED'),[name,setName]=useState(''),[reason,setReason]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState<string>();
  const retry=useRef<{signature:string;request:DiscoveryPlaceReviewRequest}|undefined>(undefined);
  useEffect(()=>{setStage('POTENTIAL_UNVISITED');setReason('');setError(undefined);retry.current=undefined;
    setName(`${candidatePresentation[candidate.candidateKind].observedLabel} · ${candidate.location.coordinates[1].toFixed(5)}, ${candidate.location.coordinates[0].toFixed(5)}`);
  },[candidate.objectId]);
  if(candidate.reviewedPlaceId)return <Alert type="info" message={`Place stage: ${lifecyclePresentation[candidate.status as RockdevPlaceLifecycle].label}`}
    description="This candidate is now a development place. Change its stage in Places."
    action={<Button onClick={()=>onOpen?.(candidate.reviewedPlaceId!)}>Open place</Button>}/>;
  const save=async()=>{setBusy(true);setError(undefined);try{
    const data={expectedObservationRevision:candidate.observationRevision,lifecycle:stage,name,reason};
    const signature=JSON.stringify(data);if(retry.current?.signature!==signature)retry.current={signature,request:{...data,requestId:crypto.randomUUID()}};
    const result=await reviewCandidateAsPlace(candidate.candidateId,retry.current.request);onSaved?.(result.place);
  }catch(e){setError(e instanceof Error?e.message:'Could not review this candidate');}finally{setBusy(false);}};
  return <section aria-label="Review candidate into place" className="candidate-place-review">
    <Typography.Title level={5}>Review into a development place</Typography.Title>
    <Typography.Paragraph>Choose its place stage. It will leave the unreviewed candidate layer and appear in Places with its scan evidence attached.
      {candidate.candidateKind!=='BOULDER'?' This lead describes a search area; it will be saved as a Region, without claiming an individual boulder exists.':null}</Typography.Paragraph>
    <Space direction="vertical" className="site-detail-stack">
      <label>Place name<Input aria-label="Reviewed place name" value={name} maxLength={240} disabled={busy} onChange={e=>setName(e.target.value)}/></label>
      <label>Place stage<Select aria-label="Reviewed place stage" className="site-detail-stack" value={stage} disabled={busy} onChange={setStage}
        options={Object.entries(lifecyclePresentation).map(([value,item])=>({value,label:item.label,disabled:value!=='POTENTIAL_UNVISITED'&&!canTransition}))}/></label>
      <Input.TextArea aria-label="Place review reason" placeholder="Reason for this stage" value={reason} disabled={busy} maxLength={10000} onChange={e=>setReason(e.target.value)}/>
      {error?<Alert type="error" message={error}/>:null}
      <Button type="primary" loading={busy} disabled={!online||!canReview||!name.trim()||!reason.trim()} onClick={()=>void save()}>Save as development place</Button>
      {!canReview?<Typography.Text type="secondary">Place creation permission is required to review candidates.</Typography.Text>:null}
      <Typography.Text type="secondary">A place stage does not assert physical presence. Record field or source observations below when evidence supports them.</Typography.Text>
    </Space>
  </section>;
}
