import {useLanguage} from './language.js';
import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Input,Select,Space,Typography} from 'antd';
import type {DiscoveryCandidate,DiscoveryPlaceReviewRequest,RockdevPlaceV4,RockdevPlaceLifecycle} from '@topomare/rockdev-contracts';
import {candidatePresentation,lifecyclePresentation} from './presentation-registry.js';
import {PhotoPicker,usePhotoUploads} from './PhotoUploads.js';
import {candidatePhotoKey,pendingPhotos} from './photo-upload-queue.js';
import {RockdevMediaPanel} from './DeferredMediaPanel.js';
import {reviewCandidateAsPlace} from './detector-review-api.js';
export function CandidatePlaceReview({candidate,online,canReview,canTransition,canAddPhoto=false,drawpileClientOrigin,drawpileConfigurationError,onSaved,onOpen}:{candidate:DiscoveryCandidate;online:boolean;canReview:boolean;canTransition:boolean;canAddPhoto?:boolean;drawpileClientOrigin?:string;drawpileConfigurationError?:string;
  onSaved?:(place:RockdevPlaceV4)=>void;onOpen?:(id:string)=>void}) {
  const {t,tm}=useLanguage();
  const draftKey=candidatePhotoKey(candidate.objectId),{queue,draft}=usePhotoUploads(draftKey);
  const saving=useRef(false);
  const [savedPlace,setSavedPlace]=useState<RockdevPlaceV4>();
  const [stage,setStage]=useState<RockdevPlaceLifecycle>('POTENTIAL_UNVISITED'),[name,setName]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState<string>();
  const retry=useRef<{signature:string;request:DiscoveryPlaceReviewRequest}|undefined>(undefined);
  useEffect(()=>{setStage('POTENTIAL_UNVISITED');setError(undefined);setSavedPlace(undefined);retry.current=undefined;
    setName(`${candidatePresentation[candidate.candidateKind].observedLabel} · ${candidate.location.coordinates[1].toFixed(5)}, ${candidate.location.coordinates[0].toFixed(5)}`);
  },[candidate.objectId]);
  const savedId=candidate.reviewedPlaceId??draft.placeId;
  if(savedId)return <section aria-label={t("Saved development place")} className="candidate-place-review">
    <Alert type="success" message={t("Place stage: {value1}", {value1: lifecyclePresentation[(savedPlace?.lifecycle??candidate.status) as RockdevPlaceLifecycle]?.label??'Saved'})}
      description={t("This candidate is now a development place. Add photos and topos here or return later.")}
      action={<Button onClick={()=>onOpen?.(savedId)}>{t("Open place")}</Button>}/>
    {!['CLIFF_TO_APRON','SCOUTING_AREA'].includes(candidate.candidateKind)?<RockdevMediaPanel placeId={savedId} compact
      {...(drawpileClientOrigin?{drawpileClientOrigin}:{})} {...(drawpileConfigurationError?{drawpileConfigurationError}:{})}/>:null}
  </section>;
  if(candidate.superseded)return null;
  const blockedPhotos=pendingPhotos(draft).length>0&&(stage==='BUSTED'||['CLIFF_TO_APRON','SCOUTING_AREA'].includes(candidate.candidateKind));
  const save=async()=>{
    if(saving.current||blockedPhotos)return;
    saving.current=true;setBusy(true);setError(undefined);
    try{
      const data={expectedObservationRevision:candidate.observationRevision,lifecycle:stage,name};
      const signature=JSON.stringify(data);if(retry.current?.signature!==signature)retry.current={signature,request:{...data,requestId:crypto.randomUUID()}};
      const result=await reviewCandidateAsPlace(candidate.candidateId,retry.current.request);
      queue.bind(draftKey,result.place.placeId);setSavedPlace(result.place);onSaved?.(result.place);
      if(canAddPhoto&&result.place.kind==='BOULDER'&&result.place.lifecycle!=='BUSTED')void queue.upload(draftKey);
    }catch(e){setError(e instanceof Error?e.message:'Could not review this candidate');}
    finally{saving.current=false;setBusy(false);}
  };
  return <section aria-label={t("Review candidate into place")} className="candidate-place-review">
    <Typography.Title level={5}>{t("Review into a development place")}</Typography.Title>
    <Typography.Paragraph>{t("Choose its place stage. It will leave the machine candidate layer and appear in Places with its scan evidence attached.")}{['CLIFF_TO_APRON','SCOUTING_AREA'].includes(candidate.candidateKind) ? t(" This will be saved as a search area. It identifies a place to look for boulders.") : null}</Typography.Paragraph>
    <Space direction="vertical" className="site-detail-stack">
      <label>{t("Place name")}<Input aria-label={t("Reviewed place name")} value={name} maxLength={240} disabled={busy} onChange={e=>setName(e.target.value)}/></label>
      <label>{t("Place stage")}<Select aria-label={t("Reviewed place stage")} className="site-detail-stack" value={stage} disabled={busy} onChange={setStage}
        options={Object.entries(lifecyclePresentation).filter(([value])=>!["CLIFF_TO_APRON","SCOUTING_AREA"].includes(candidate.candidateKind)||["POTENTIAL_UNVISITED","BUSTED"].includes(value)).map(([value,item])=>({value,label:item.label,disabled:value!=='POTENTIAL_UNVISITED'&&!canTransition}))}/></label>
      {!['CLIFF_TO_APRON','SCOUTING_AREA'].includes(candidate.candidateKind)?<PhotoPicker draftKey={draftKey} canAdd={canAddPhoto} disabled={busy} selectDisabled={stage==='BUSTED'} online={online}/>:null}
      {blockedPhotos?<Alert type="warning" message={t("Remove the selected photos before saving this place as Busted.")}/>:null}
      {error?<Alert type="error" message={tm(error)}/>:null}
      <Button type="primary" loading={busy} disabled={!online||!canReview||!name.trim()||blockedPhotos} onClick={()=>void save()}>{t("Save")}</Button>
      {!canReview?<Typography.Text type="secondary">{t("Place creation permission is required to review candidates.")}</Typography.Text>:null}
      <Typography.Text type="secondary">{["CLIFF_TO_APRON","SCOUTING_AREA"].includes(candidate.candidateKind) ? t("A search area does not assert that an individual boulder exists.") : t("Potential, Early and Advanced record that this object exists. Busted records that it is absent.")}</Typography.Text>
    </Space>
  </section>;
}
