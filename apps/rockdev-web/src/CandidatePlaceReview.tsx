import {opportunityDefinition} from '@topomare/rockexplorer/climbing/place-domain';
import {loadRopedSectors} from './roped-api.js';
import {useLanguage} from './language.js';
import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Input,Select,Space,Typography} from 'antd';
import type {DiscoveryCandidate,DiscoveryPlaceReviewRequest} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV4,RockdevPlaceLifecycle} from './current-places.js';
import {candidateDisplay,lifecyclePresentation} from './presentation-registry.js';
import {PhotoPicker,usePhotoUploads} from './PhotoUploads.js';
import {candidatePhotoKey,pendingPhotos} from './photo-upload-queue.js';
import {RockdevMediaPanel} from './DeferredMediaPanel.js';
import {bustOpportunity,reviewCandidateAsPlace} from './detector-review-api.js';
export function CandidatePlaceReview({candidate,online,canReview,canTransition,canAddPhoto=false,drawpileClientOrigin,drawpileConfigurationError,onSaved,onOpen,onConsumed}:{candidate:DiscoveryCandidate;online:boolean;canReview:boolean;canTransition:boolean;canAddPhoto?:boolean;drawpileClientOrigin?:string;drawpileConfigurationError?:string;
  onConsumed?:()=>void;onSaved?:(place:RockdevPlaceV4)=>void;onOpen?:(id:string)=>void}) {
  const {t,tm}=useLanguage();
  const draftKey=candidatePhotoKey(candidate.objectId),{queue,draft}=usePhotoUploads(draftKey);
  const saving=useRef(false);
  const [savedPlace,setSavedPlace]=useState<RockdevPlaceV4>();
  const [stage,setStage]=useState<DiscoveryPlaceReviewRequest['lifecycle']>('DEVELOPMENT_STARTED'),[name,setName]=useState('');
  const [parentId,setParentId]=useState<string>(),[sectors,setSectors]=useState<{value:string;label:string}[]>([]);
  useEffect(()=>{if(candidate.candidateKind!=='POTENTIAL_CLIFF'||!online)return;const c=new AbortController();void loadRopedSectors(c.signal).then(p=>setSectors(p.items.map(i=>({value:i.id,label:i.path.map(p=>p.name).join(' / ')})))).catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>c.abort();},[candidate.objectId,online]);
  const [consumed,setConsumed]=useState(false);
  const definition=opportunityDefinition(candidate.candidateKind);
  const bustId=useRef<string|undefined>(undefined);
  const bust=async()=>{if(busy)return;setBusy(true);setError(undefined);try{bustId.current??=crypto.randomUUID();await bustOpportunity(candidate.candidateId,{requestId:bustId.current,outcome:'BUSTED',expectedObservationRevision:candidate.observationRevision});setConsumed(true);onConsumed?.();}catch(error){setError(error instanceof Error?error.message:String(error));}finally{setBusy(false);}};
  const [busy,setBusy]=useState(false),[error,setError]=useState<string>();
  const retry=useRef<{signature:string;request:DiscoveryPlaceReviewRequest}|undefined>(undefined);
  useEffect(()=>{setStage('DEVELOPMENT_STARTED');setError(undefined);setSavedPlace(undefined);setConsumed(false);bustId.current=undefined;retry.current=undefined;
    setName(`${candidate.origin?.label??candidateDisplay(candidate).label} · ${candidate.location.coordinates[1].toFixed(5)}, ${candidate.location.coordinates[0].toFixed(5)}`);
  },[candidate.objectId]);
  const savedId=candidate.reviewedPlaceId??draft.placeId;
  if(savedId)return <section aria-label={t("Saved development place")} className="candidate-place-review">
    <Alert type="success" message={t("Place stage: {value1}", {value1: lifecyclePresentation[(savedPlace?.lifecycle??candidate.status) as RockdevPlaceLifecycle]?.label??'Saved'})}
      description={t("This candidate is now a development place. Add photos and topos here or return later.")}
      action={<Button onClick={()=>onOpen?.(savedId)}>{t("Open place")}</Button>}/>
    {!['CLIFF_TO_APRON','SCOUTING_AREA'].includes(candidate.candidateKind)?<RockdevMediaPanel placeId={savedId} {...(candidate.candidateKind==='POTENTIAL_CLIFF'?{placeKind:'CLIFF'}:{})} compact
      {...(drawpileClientOrigin?{drawpileClientOrigin}:{})} {...(drawpileConfigurationError?{drawpileConfigurationError}:{})}/>:null}
  </section>;
  if(candidate.superseded)return null;
  if(consumed||candidate.status==='BUSTED')return <Alert type="info" message={t('Busted opportunity')} description={t('This opportunity was consumed negatively. It is hidden unless busted opportunities are shown.')}/>;
  if(definition.scope==='AREA')return <section aria-label={t('Area opportunity')}><Typography.Paragraph>{t('Creating or importing a boulder inside this area consumes it successfully. The new boulder retains its opportunity provenance.')}</Typography.Paragraph><Button disabled={!online||!canReview} loading={busy} onClick={()=>void bust()}>{t('Mark opportunity busted')}</Button>{error?<Alert type="error" message={tm(error)}/>:null}</section>;
  const blockedPhotos=pendingPhotos(draft).length>0&&(stage==='BUSTED'||['CLIFF_TO_APRON','SCOUTING_AREA'].includes(candidate.candidateKind));
  const save=async()=>{
    if(saving.current||blockedPhotos)return;
    saving.current=true;setBusy(true);setError(undefined);
    try{
      const data={expectedObservationRevision:candidate.observationRevision,lifecycle:stage,name,...(candidate.candidateKind==='POTENTIAL_CLIFF'?{parentId}:{})};
      const signature=JSON.stringify(data);if(retry.current?.signature!==signature)retry.current={signature,request:{...data,requestId:crypto.randomUUID()}};
      const result=await reviewCandidateAsPlace(candidate.candidateId,retry.current.request);
      queue.bind(draftKey,result.place.placeId);setSavedPlace(result.place);onSaved?.(result.place);
      if(canAddPhoto&&['BOULDER','CLIFF'].includes(result.place.kind)&&result.place.lifecycle!=='BUSTED')void queue.upload(draftKey);
    }catch(e){setError(e instanceof Error?e.message:'Could not review this candidate');}
    finally{saving.current=false;setBusy(false);}
  };
  return <section aria-label={t("Review candidate into place")} className="candidate-place-review">
    <Typography.Title level={5}>{t("Review into a development place")}</Typography.Title>
    <Typography.Paragraph>{t('Convert this direct opportunity into its corresponding climbing place. The opportunity disappears and its provenance stays with the place.')}{['CLIFF_TO_APRON','SCOUTING_AREA'].includes(candidate.candidateKind) ? t(" This will be saved as a search area. It identifies a place to look for boulders.") : null}</Typography.Paragraph>
    <Space direction="vertical" className="site-detail-stack">
      <label>{t("Place name")}<Input aria-label={t("Reviewed place name")} value={name} maxLength={240} disabled={busy} onChange={e=>setName(e.target.value)}/></label>
      {candidate.candidateKind==='POTENTIAL_CLIFF'?<label>{t('Sector')}<Select aria-label={t('Cliff sector')} showSearch optionFilterProp="label" value={parentId} options={sectors} onChange={setParentId}/></label>:null}
      <label>{t("Place stage")}<Select aria-label={t("Reviewed place stage")} className="site-detail-stack" value={stage} disabled={busy} onChange={setStage}
        options={Object.entries(lifecyclePresentation).filter(([value])=>value==='DEVELOPMENT_STARTED').map(([value,item])=>({value,label:t(item.label),disabled:value!=='DEVELOPMENT_STARTED'&&!canTransition}))}/></label>
      {!['CLIFF_TO_APRON','SCOUTING_AREA'].includes(candidate.candidateKind)?<PhotoPicker draftKey={draftKey} canAdd={canAddPhoto} disabled={busy} selectDisabled={stage==='BUSTED'} online={online}/>:null}
      {blockedPhotos?<Alert type="warning" message={t("Remove the selected photos before saving this place as Busted.")}/>:null}
      {error?<Alert type="error" message={tm(error)}/>:null}
      <Button type="primary" loading={busy} disabled={!online||!canReview||!name.trim()||blockedPhotos||candidate.candidateKind==='POTENTIAL_CLIFF'&&!parentId} onClick={()=>void save()}>{t("Save")}</Button>
      <Button disabled={!online||!canReview||busy} onClick={()=>void bust()}>{t('Mark opportunity busted')}</Button>
      {!canReview?<Typography.Text type="secondary">{t("Place creation permission is required to review candidates.")}</Typography.Text>:null}
      <Typography.Text type="secondary">{["CLIFF_TO_APRON","SCOUTING_AREA"].includes(candidate.candidateKind) ? t("A search area does not assert that an individual boulder exists.") : candidate.candidateKind==='POTENTIAL_CLIFF'?t('This is a scanner lead. Record an independent field observation before treating it as established.'): t("The first saved photo moves the boulder into early development automatically.")}</Typography.Text>
    </Space>
  </section>;
}
