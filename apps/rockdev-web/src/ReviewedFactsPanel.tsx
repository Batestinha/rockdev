import {useEffect,useState} from 'react';
import {Alert,Button,Card,Checkbox,Input,Select,Space,Tag,Typography} from 'antd';
import {apiRequest,platformRequest} from '@topomare/rockdev-web-ui';
import {ReviewedPlaceDraftV1Schema,ReviewedPlaceStatusV1Schema,RockdevDeliveryAuthorizationV1Schema,SourceSpatialObservationV1Schema,type ReviewedPlaceDraftV1,type ReviewedPlaceStatusV1} from '@topomare/rockdev-contracts';
import {type RockdevPlaceV4} from './current-places.js';
import {useLanguage} from './language.js';
const factLabels:Record<string,string>={name:'Name',climbing_discipline:'Climbing discipline',subject_relation:'Parent place',spatial_observation:'Recorded location',climbing_problem:'Climbing problem',protected_source_reference:'Protected topo reference',access_context:'Access information'};
const deliveryLabels={UNSHARED:'Not shared',PENDING:'Queued for RockDB',DELIVERED:'Received by RockDB',RETRYING:'Waiting for retry'} as const;
const disciplineLabels:Record<string,string>={bouldering:'Bouldering',sport:'Sport climbing',trad:'Traditional climbing',multipitch:'Multi-pitch',ice:'Ice climbing',mixed:'Mixed climbing'};
/** The disciplines the place's own climbs establish, as shared. */
export function disciplineText(value:unknown,t:(english:string)=>string):string{
  const values=(value as {disciplines?:unknown})?.disciplines;
  return Array.isArray(values)?values.map(v=>t(disciplineLabels[String(v)]??String(v))).join(' · '):t('Climbing discipline');
}
function problemSummary(value:unknown):string{const p=value as Record<string,unknown>;return [p.name,p.gradeValue,p.description].filter(v=>typeof v==='string'&&v.trim()).join(' · ');}
async function json(response:Response){if(!response.ok){const body=await response.json().catch(()=>({}));throw new Error(body.error??`Request failed (${response.status})`);}return response.json();}
export function ReviewedFactsPanel({place}:{place:RockdevPlaceV4}){
  const {t,tm,dateLocale}=useLanguage(),[status,setStatus]=useState<ReviewedPlaceStatusV1>(),[draft,setDraft]=useState<ReviewedPlaceDraftV1>();
  const [visibility,setVisibility]=useState<'PUBLIC'|'MEMBERS'|'PRIVATE'>('PRIVATE'),[withdraw,setWithdraw]=useState(false),[reason,setReason]=useState('');
  const [checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState<string>();
  useEffect(()=>{let active=true;setDraft(undefined);setChecked(false);setStatus(undefined);setError(undefined);setWithdraw(false);setReason('');
    void jsonFetchStatus();async function jsonFetchStatus(){try{const next=ReviewedPlaceStatusV1Schema.parse(await json(await apiRequest(`/v1/rockdev/places/${place.placeId}/reviewed-facts`,{cache:'no-store'})));if(active)setStatus(next);}
      catch(e){if(active)setError(e instanceof Error?e.message:'Could not load shared facts');}}return()=>{active=false;};},[place.placeId,place.aggregateRevision]);
  useEffect(()=>{
    if(!status||!['PENDING','RETRYING'].includes(status.delivery))return;
    let active=true;const timer=setInterval(()=>{void apiRequestStatus().then(json).then(value=>{if(active)setStatus(ReviewedPlaceStatusV1Schema.parse(value));}).catch(()=>undefined);},5000);
    async function apiRequestStatus(){return apiRequest(`/v1/rockdev/places/${place.placeId}/reviewed-facts`,{cache:'no-store'});}
    return()=>{active=false;clearInterval(timer);};
  },[place.placeId,status?.delivery]);
  const run=async(fn:()=>Promise<void>)=>{setBusy(true);setError(undefined);try{await fn();}catch(e){setError(e instanceof Error?e.message:'Could not share reviewed facts');}finally{setBusy(false);}};
  const prepare=()=>run(async()=>{const next=ReviewedPlaceDraftV1Schema.parse(await json(await apiRequest(`/v1/rockdev/places/${place.placeId}/reviewed-facts/prepare`,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mutationId:crypto.randomUUID(),expectedAggregateRevision:place.aggregateRevision,visibility,withdraw,reason:reason.trim()||null})})));
    setDraft(next);setChecked(false);});
  const approve=()=>run(async()=>{if(!draft||!checked)return;
    const authorization=RockdevDeliveryAuthorizationV1Schema.parse(await json(await platformRequest('/v1/integrations/rockdev/reviewed-delivery-authorizations',{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({payloadSha256:draft.payloadSha256,idempotencyKey:draft.payload.idempotencyKey,destination:'rockdb'})})));
    const next=ReviewedPlaceStatusV1Schema.parse(await json(await apiRequest(`/v1/rockdev/reviewed-facts/${draft.snapshotId}/approve`,{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({expectedPayloadSha256:draft.payloadSha256,authorization})})));
    setStatus(next);setDraft(undefined);setChecked(false);
  });
  return <Card size="small" title={t('Reviewed facts for RockDB')}><Space direction="vertical" style={{width:'100%'}}>
    <Typography.Paragraph>{t('Share this place once. Later reviewed changes are sent automatically. Working edits remain here until reviewed.')}</Typography.Paragraph>
    {error?<Alert type="error" message={tm(error)}/>:null}
    {place.lifecycle==='BUSTED'?<Alert type="info" message={t('This place is Busted. Withdraw any facts previously shared.')}/>:null}
    {status?<Space wrap><Tag>{t(status.shared?'Shared':'Not shared')}</Tag>{status.delivery!=='UNSHARED'?<Tag>{t(deliveryLabels[status.delivery])}</Tag>:null}
      {status.changedSinceReview?<Tag color="orange">{t('Changes need review')}</Tag>:null}</Space>:null}
    {status?.receipt?<Typography.Paragraph type="secondary">{t('RockDB received {count} fact revisions at {time}.',{count:status.receipt.revisionIds.length,time:new Date(status.receipt.receivedAt).toLocaleString(dateLocale)})}</Typography.Paragraph>:null}
    {status?.lastError?<Alert type="warning" message={t('Delivery is retained for retry')} description={status.lastError}/>:null}
    <Space wrap><Select aria-label={t('Shared fact visibility')} value={visibility} disabled={busy} onChange={v=>{setVisibility(v);setDraft(undefined);setChecked(false);}}
      options={['PRIVATE','MEMBERS','PUBLIC'].map(v=>({value:v,label:t(v.toLowerCase())}))}/>
      {status?.shared?<Checkbox checked={withdraw} disabled={busy} onChange={e=>{setWithdraw(e.target.checked);setDraft(undefined);setChecked(false);}}>{t('Withdraw shared facts')}</Checkbox>:null}
      <Button loading={busy} onClick={()=>void prepare()} disabled={withdraw&&!reason.trim()||place.lifecycle==='BUSTED'&&!withdraw}>{t('Prepare facts for review')}</Button></Space>
    {withdraw?<Input.TextArea aria-label={t('Withdrawal reason')} value={reason} onChange={e=>{setReason(e.target.value);setDraft(undefined);setChecked(false);}} maxLength={2000}/>:null}
    {draft?<><Typography.Paragraph>{t('Only the following revisions will be shared. Unknown location accuracy stays unknown.')}</Typography.Paragraph>
      {draft.payload.facts.map(f=>{const location=f.field==='spatial_observation'&&f.operation==='upsert'?SourceSpatialObservationV1Schema.parse(f.value):null;
        return <div key={f.revisionId}><strong>{t(factLabels[f.field]??f.field.replaceAll('_',' '))}</strong> · {t(f.operation==='retract'?'withdraw':'update')} · {t(f.visibility.toLowerCase())}
          {location?<p>{t(location.role.replaceAll('_',' '))}: {location.normalized?.geometry.type==='Point'?`${location.normalized.geometry.coordinates[1]}, ${location.normalized.geometry.coordinates[0]}`:t('Recorded geometry')} · {t('Accuracy unknown')}{location.extent?` · ${t('Curated extent')}`:''}</p>:null}
          <Typography.Paragraph>{f.operation==='retract'?f.retractionReason:typeof f.value==='string'?f.value:f.field==='climbing_discipline'?disciplineText(f.value,t):f.field==='climbing_problem'?problemSummary(f.value):f.field==='protected_source_reference'?t('Protected topo and photo reference; media remain protected'):f.field==='access_context'?String((f.value as {name:string}).name):f.field==='subject_relation'?t('Recorded parent place'):f.field.startsWith('characteristic:')?Object.entries((f.value as {payload:Record<string,unknown>}).payload).map(([key,value])=>`${key.replaceAll('_',' ')}: ${Array.isArray(value)?value.join(', '):String(value)}`).join(' · '):null}</Typography.Paragraph>
          <Typography.Text type="secondary">{f.derivation.scannerDerived?t('Includes scanner-derived evidence'):t('Reviewed place information')} · {t('Place version')} {draft.placeRevision}</Typography.Text>
        </div>;})}
      <Checkbox checked={checked} onChange={e=>setChecked(e.target.checked)} disabled={busy}>{t('I reviewed these facts, their locations and visibility')}</Checkbox>
      <Button type="primary" loading={busy} disabled={!checked} onClick={()=>void approve()}>{t(status?.shared?'Approve changes':'Approve and share place')}</Button>
    </>:null}
  </Space></Card>;
}
