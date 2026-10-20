import {osmReviewDisplay} from './osm-review-display.js';
import {useCallback,useContext,useEffect,useRef,useState} from 'react';
import {z} from 'zod';
import {Alert,Button,Card,Checkbox,Collapse,Input,Modal,Select,Space,Steps,Table,Tag,Typography} from 'antd';
import {OsmCandidateSchema,OsmPresetSchema,osmFeatureTags,type OsmCandidate,type OsmSubject,type PathSectionMetadata,type OsmPreset} from '@topomare/rockdev-contracts';
import {osmRequest} from './osm-api.js';
import {useLanguage} from './language.js';
import {PathEvidenceForm} from './PathEvidenceForm.js';
import {PathAuthoringContext} from './path-authoring-context.js';
import {ApproachMap} from './ApproachMap.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {discardWorkspaceDraft,readWorkspaceDraft,saveWorkspaceDraft} from './workspace-draft-registry.js';
import {themedConfirm} from './antd-feedback.js';

export type OsmCapabilities={canReview:boolean;canPublish:boolean;publishingEnabled:boolean;origin:string};
export type OsmAccount={connected:boolean;configured:boolean;accountMode?:'SHARED'|undefined;displayName?:string|undefined};
const NO_CAPABILITIES:OsmCapabilities={canReview:false,canPublish:false,publishingEnabled:false,origin:''};
/** Who may review and publish here, and the shared publishing account. */
export function useOsmCapabilities(online:boolean){
 const [cap,setCap]=useState(NO_CAPABILITIES),[account,setAccount]=useState<OsmAccount>(),[error,setError]=useState<string>();
 const reload=useCallback(async()=>{
  const c=z.object({canReview:z.boolean(),canPublish:z.boolean(),publishingEnabled:z.boolean(),origin:z.string()}).parse(await osmRequest('osm/capabilities'));setCap(c);
  if(c.canPublish)setAccount(z.object({connected:z.boolean(),configured:z.boolean(),accountMode:z.literal('SHARED'),displayName:z.string().optional()}).parse(await osmRequest('osm/account')));
 },[]);
 useEffect(()=>{if(online)void reload().then(()=>setError(undefined)).catch(e=>setError(e instanceof Error?e.message:String(e)));},[online,reload]);
 return {cap,account,error,reload};
}
export function OsmStatusAlerts({cap,account,online}:{cap:OsmCapabilities;account:OsmAccount|undefined;online:boolean}){
 const {t,tm}=useLanguage();return <>
  {!online?<Alert type="info" message={t('Reconnect to review current OSM data. Your trails remain available offline.')}/>:null}
  {cap.canPublish?<Typography.Text type="secondary">{t('Shared OSM account')}: {account?.displayName??t('Unavailable')}</Typography.Text>:null}
  {online&&cap.origin&&!cap.canReview?<Alert type="info" message={t('A designated OSM curator must review and publish contributions.')}/>:null}
  {cap.canPublish&&account&&!account.connected?<Alert type="info" message={t('The shared OSM account is unavailable. Contact the RockDev administrator.')}/>:null}
  {online&&!cap.publishingEnabled&&cap.origin?<Alert type="info" message={t('OSM publishing is disabled. Reviews can be prepared and retained.')}/>:null}
  {cap.origin==='https://master.apis.dev.openstreetmap.org'?<Alert type="warning" message={t('OSM test server: contributions here only change the sandbox map.')}/>:null}
 </>;
}

type PointDraft={id:string;coordinate?:[number,number];preset:OsmPreset;metadata:PathSectionMetadata;subject?:OsmSubject|undefined};
const POINT_DRAFT_ID='osm-point';
/** A point seeded from a RockDev place or parking: where it is, what it is and what it describes. */
export type OsmPointSeed={key:string;coordinate?:[number,number];preset:OsmPreset;subject?:OsmSubject;name?:string};
/** A surveyed physical point to add to OpenStreetMap; the unsaved draft is kept on this device. */
export function OsmPointCreator({canEdit,seed,onSaved}:{canEdit:boolean;seed?:OsmPointSeed|undefined;onSaved:(candidate:OsmCandidate)=>void}){
 const {t,tm}=useLanguage(),offline=useRockdevOffline(),authoring=useContext(PathAuthoringContext);
 const [point,setPoint]=useState<PointDraft>(),[pointStored,setPointStored]=useState<'restoring'|'saved'|'unsaved'|'failed'>('restoring'),[error,setError]=useState<string>(),[busy,setBusy]=useState(false);
 const actorId=offline.actorId,restoredFor=useRef<string|undefined>(undefined),seeded=useRef<string|undefined>(undefined);
 const pointMetadata=(name?:string):PathSectionMetadata=>({schemaVersion:1,segmentId:crypto.randomUUID(),revision:1,classification:'UNVERIFIED',sources:authoring.sources??[authoring.source],
  evidence:{method:'UNKNOWN',notes:'',photoIds:[]},attributes:name?{realName:name.slice(0,240)}:{},derivedFrom:[]});
 // The unsaved point is device-retained per account; review inputs stay bound to the current revision only.
 useEffect(()=>{if(!actorId||restoredFor.current===actorId)return;restoredFor.current=actorId;setPoint(undefined);setPointStored('restoring');
  void readWorkspaceDraft<PointDraft>(actorId,POINT_DRAFT_ID).then(draft=>{if(restoredFor.current!==actorId)return;
   if(draft?.payload)setPoint(current=>current??draft.payload);setPointStored('saved');}).catch(()=>setPointStored('failed'));},[actorId]);
 useEffect(()=>{if(!seed||seeded.current===seed.key||pointStored==='restoring')return;seeded.current=seed.key;
  const start=()=>setPoint({id:crypto.randomUUID(),preset:seed.preset,metadata:pointMetadata(seed.name),...(seed.coordinate?{coordinate:seed.coordinate}:{}),...(seed.subject?{subject:seed.subject}:{})});
  if(point)themedConfirm({title:t('Replace the unsaved OSM point?'),okText:t('Start the new point'),cancelText:t('Keep editing'),onOk:start});else start();},[seed,pointStored]);
 useEffect(()=>{if(!actorId||pointStored==='restoring')return;
  if(!point){void discardWorkspaceDraft(actorId,POINT_DRAFT_ID).catch(()=>undefined);return;}
  setPointStored('unsaved');const timer=window.setTimeout(()=>void saveWorkspaceDraft({id:POINT_DRAFT_ID,actorId,kind:'OSM_POINT',
   title:`OSM ${point.preset.replaceAll('_',' ').toLowerCase()}`,updatedAt:new Date().toISOString(),resume:{panel:'osm'},payload:point})
   .then(()=>setPointStored('saved')).catch(()=>setPointStored('failed')),400);
  return()=>window.clearTimeout(timer);},[point,actorId]);
 useEffect(()=>{if(pointStored!=='failed'&&pointStored!=='unsaved'||!point)return;
  const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();};window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);},[pointStored,point]);
 const save=()=>{if(!point?.coordinate)return;setBusy(true);setError(undefined);
  void osmRequest('osm/candidates',{kind:'POINT',feature:{featureKey:'point:'+point.id,revision:1,preset:point.preset,coordinates:[point.coordinate],metadata:point.metadata},...(point.subject?{subject:point.subject}:{})})
   .then(value=>{const candidate=OsmCandidateSchema.parse(value);setPoint(undefined);onSaved(candidate);}).catch(e=>setError(e instanceof Error?e.message:String(e))).finally(()=>setBusy(false));};
 if(!point)return <Button disabled={!canEdit} onClick={()=>setPoint({id:crypto.randomUUID(),preset:'PARKING',metadata:pointMetadata()})}>{t('Contribute a surveyed access or climbing point')}</Button>;
 return <Card size="small" title={t('Surveyed physical feature')} extra={<Space><Tag>{t(pointStored==='saved'?'Draft saved on this device':pointStored==='failed'?'Not saved on this device':'Draft')}</Tag>
   <Button size="small" danger onClick={()=>themedConfirm({title:t('Discard this surveyed point?'),okText:t('Discard draft'),cancelText:t('Keep editing'),onOk:()=>setPoint(undefined)})}>{t('Discard draft')}</Button></Space>}>
  <Space direction="vertical" style={{width:'100%'}}>
   {error?<Alert type="error" message={error}/>:null}
   {pointStored==='failed'?<Alert type="warning" message={t('This draft could not be saved on this device. Keep this tab open until you save the contribution candidate.')}/>:null}
   {point.subject?<Tag color="blue">{t(point.subject.kind==='PARKING'?'Linked to a RockDev parking':'Linked to a RockDev place')}</Tag>:null}
   <Select aria-label={t('OSM feature type')} value={point.preset} style={{width:'100%'}} options={OsmPresetSchema.options.filter(v=>v!=='PATH').map(v=>({value:v,label:t(v.replaceAll('_',' '))}))} onChange={preset=>setPoint({...point,preset})}/>
   <ApproachMap online={offline.online} center={point.coordinate??[-9,38.5]} endpoints={point.coordinate?[{id:point.id,name:'Surveyed point',coordinate:point.coordinate}]:[]} onPick={coordinate=>setPoint({...point,coordinate,metadata:{...point.metadata,sources:[...new Map([...point.metadata.sources,...(authoring.sources??[authoring.source])].map(s=>[s.sourceId+':'+s.edition,s])).values()]}})}/>
   <Button disabled={!authoring.location} onClick={()=>authoring.location?.geolocation.getCurrentPosition(position=>setPoint(current=>current?{...current,
     coordinate:[position.coords.longitude,position.coords.latitude],metadata:{...current.metadata,sources:[{sourceId:'own-gps',edition:'original',kind:'GPS',permission:'ALLOWED',recordedAt:new Date(position.timestamp).toISOString()}],
       evidence:{...current.metadata.evidence,method:'GPS',surveyedAt:new Date(position.timestamp).toISOString().slice(0,10)}}}:current),e=>setError(e.message))}>{t('Place using a fresh GPS observation')}</Button>
   <PathEvidenceForm kind="point" value={point.metadata} onChange={metadata=>setPoint({...point,metadata})}/>
   <Button type="primary" disabled={!point.coordinate||busy} loading={busy} onClick={save}>{t('Save contribution candidate')}</Button>
  </Space></Card>;
}

/** Review, approval and publishing of one surveyed point. */
export function OsmCandidateReview({id,cap,account,onChanged}:{id:string;cap:OsmCapabilities;account:OsmAccount|undefined;onChanged?:()=>void}){
 const {t,tm}=useLanguage(),offline=useRockdevOffline();
 const [current,setCurrent]=useState<OsmCandidate>(),[error,setError]=useState<string>(),[busy,setBusy]=useState(false);
 const [comment,setComment]=useState(''),[release,setRelease]=useState(false),[target,setTarget]=useState<string>('NEW'),[junctions,setJunctions]=useState<Record<number,number>>({}),[message,setMessage]=useState('');
 const [sourceReference,setSourceReference]=useState(''),[sourceIndex,setSourceIndex]=useState(0),[sourceRevision,setSourceRevision]=useState(0),[sources,setSources]=useState<Array<{sourceId:string;edition:string;revision:number}>>([]),[upstream,setUpstream]=useState<string>();
 const reload=useCallback(async()=>{const [list,registry]=await Promise.all([osmRequest('osm/candidates'),osmRequest('osm/sources')]);
  setSources(z.array(z.object({sourceId:z.string(),edition:z.string(),revision:z.number()})).parse(registry));
  const item=z.array(OsmCandidateSchema).parse(list).find(v=>v.id===id);if(!item)throw Error('This contribution was not found.');
  setCurrent(previous=>{if(!previous){setTarget(item.publishedObject?item.publishedObject.type+':'+item.publishedObject.id:'NEW');setComment(item.review?.input.comment??'');}return item;});},[id]);
 const attempt=(action:()=>Promise<unknown>)=>{setBusy(true);setError(undefined);void action().then(()=>reload()).then(()=>onChanged?.()).catch(e=>setError(e instanceof Error?e.message:String(e))).finally(()=>setBusy(false));};
 useEffect(()=>{setCurrent(undefined);if(offline.online)attempt(reload);},[id,offline.online]);
 useEffect(()=>{const source=current?.feature.metadata.sources[sourceIndex];setSourceRevision(sources.find(s=>s.sourceId===source?.sourceId&&s.edition===source.edition)?.revision??0);},[current,sourceIndex,sources]);
 const update=(value:unknown)=>setCurrent(OsmCandidateSchema.parse(value));
 if(!current)return error?<Alert type="error" message={error}/>:<Typography.Text>{t('Loading…')}</Typography.Text>;
 const prepared=current.review,baseline=prepared?.baseline??[],objects=baseline.filter(v=>current.feature.preset==='PATH'?v.type==='way':v.type==='node'),nodes=baseline.filter(v=>v.type==='node');
 const display=prepared?osmReviewDisplay(prepared):undefined;
 const pendingReview=!!prepared&&(comment!==prepared.input.comment||!release||target!==(prepared.input.target?prepared.input.target.type+':'+prepared.input.target.id:'NEW')||JSON.stringify(Object.entries(junctions).map(([vertex,nodeId])=>({vertex:Number(vertex),nodeId})))!==JSON.stringify(prepared.input.junctions));
 return <Card size="small" title={current.feature.metadata.attributes.realName??t(current.feature.preset.replaceAll('_',' '))}><Space direction="vertical" style={{width:'100%'}}>
  {error?<Alert type="error" message={error}/>:null}
  {/* Saving a candidate, reviewing exact changes and publishing to OSM are separate, visible steps. */}
  <Steps size="small" current={current.state==='PUBLISHED'?3:current.state==='APPROVED'||current.state==='PUBLISHING'||current.state==='UNCERTAIN'?2:prepared?1:0}
   status={current.state==='CHANGES_REQUESTED'||current.state==='NEEDS_EVIDENCE'||current.state==='UNCERTAIN'?'error':'process'} items={[
   {title:t('Saved in Rockdev')},{title:t('Exact changes reviewed')},{title:t('Approved')},{title:t('Published to OSM')}]}/>
  <Tag>{t(current.state)}</Tag>{current.issues.map((v,i)=><Alert key={i} type="info" message={tm(v)}/>)}
  <Typography.Text>{t('Sources')}: {current.feature.metadata.sources.map(v=>`${v.sourceId} (${v.edition})`).join('; ')}</Typography.Text>
  {cap.canReview?<Collapse items={[{key:'source',label:t('Review source permission'),children:<Space direction="vertical">
   <Select value={sourceIndex} onChange={setSourceIndex} options={current.feature.metadata.sources.map((v,i)=>({value:i,label:`${v.sourceId} · ${v.edition}`}))}/>
   <Typography.Text>{t('Approve only the exact dataset edition after verifying its OSM-compatible permission. Public availability alone is insufficient.')}</Typography.Text>
   <Input aria-label={t('Source permission reference')} value={sourceReference} onChange={e=>setSourceReference(e.target.value)} placeholder={t('Permission or licence reference')}/>
   <Button disabled={sourceReference.trim().length<10||/google/i.test(current.feature.metadata.sources[sourceIndex]?.sourceId??'')} onClick={()=>attempt(async()=>{
    const source=current.feature.metadata.sources[sourceIndex];if(!source)return;const result=await osmRequest('osm/sources',{sourceId:source.sourceId,edition:source.edition,expectedRevision:sourceRevision,permission:'ALLOWED',permissionReference:sourceReference});setSourceRevision(z.object({revision:z.number()}).parse(result).revision);
   })}>{t('Record verified source permission')}</Button>
  </Space>}]} />:null}
  <ApproachMap online={offline.online} center={current.feature.coordinates[0]!} readOnly {...(current.feature.preset==='PATH'?{drawing:{sections:(display?.paths.length?display.paths:[current.feature.coordinates]).map(coordinates=>({mode:'FREE' as const,coordinates})),anchors:[]}}:{})}
   endpoints={current.feature.preset!=='PATH'?[{id:current.id,name:current.feature.preset,coordinate:current.feature.coordinates[0]!}]:[]} onPick={()=>undefined}/>
  <Table size="small" pagination={false} rowKey="key" columns={[{title:t('OSM tag'),dataIndex:'key'},{title:t('Value'),dataIndex:'value'}]} dataSource={Object.entries(osmFeatureTags(current.feature)).map(([key,value])=>({key,value}))}/>
  {display?<><Typography.Text>{display.createdNodes} {t('new OSM nodes; connections use the explicitly selected existing nodes.')}</Typography.Text><Table size="small" pagination={{pageSize:6}} rowKey="key" columns={[{title:t('Object'),dataIndex:'object'},{title:t('Tag'),dataIndex:'field'},{title:t('Before'),dataIndex:'before'},{title:t('After'),dataIndex:'after'}]} dataSource={display.rows}/></>:null}
  {cap.canReview&&['READY','NEEDS_EVIDENCE','CHANGES_REQUESTED','APPROVED'].includes(current.state)?<>
   <Input.TextArea aria-label={t('Changeset comment')} placeholder={t('Describe what was surveyed and changed')} value={comment} maxLength={255} onChange={e=>setComment(e.target.value)}/>
   <Checkbox checked={release} onChange={e=>setRelease(e.target.checked)}>{t('I may release these facts and this geometry publicly under the OSM contributor terms. Private notes, photographs and raw tracks are excluded.')}</Checkbox>
   {prepared?<><Select style={{width:'100%'}} aria-label={t('Existing OSM object')} value={target} onChange={setTarget} options={[{value:'NEW',label:t('Create a new physical feature')},...objects.map(e=>({value:e.type+':'+e.id,label:`${e.type} ${e.id} · ${e.tags?.name??e.tags?.highway??e.tags?.natural??''}`}))]}/>
    {current.feature.preset==='PATH'&&target==='NEW'?<Space direction="vertical">{[0,current.feature.coordinates.length-1].map(vertex=><label key={vertex}>{t(vertex===0?'Start junction':'End junction')}<Select allowClear style={{width:'100%'}} value={junctions[vertex]??null}
     placeholder={t('No confirmed junction')} options={nodes.map(n=>({value:n.id,label:`OSM node ${n.id}`}))} onChange={nodeId=>setJunctions(v=>{const next={...v};if(nodeId)next[vertex]=nodeId;else delete next[vertex];return next;})}/></label>)}</Space>:null}</>:null}
   <Button loading={busy} disabled={!release||comment.trim().length<10} onClick={()=>attempt(async()=>{const [type,objectId]=target.split(':');update(await osmRequest(`osm/candidates/${current.id}/prepare`,{expectedRevision:current.revision,comment,publicRelease:true,target:target==='NEW'?null:{type,id:Number(objectId)},junctions:Object.entries(junctions).map(([vertex,nodeId])=>({vertex:Number(vertex),nodeId})),tagChanges:{}}));})}>{t(prepared?'Refresh exact changes':'Prepare exact changes')}</Button>
   {prepared?<><Typography.Text>{t('Review includes current OSM versions, retained tags, connections and source permissions. Any subsequent change requires a new review.')}</Typography.Text>
    <Table size="small" pagination={{pageSize:5}} rowKey={e=>e.type+e.id} columns={[{title:t('Affected context'),render:(_v,e)=>e.type+' '+e.id},{title:t('Version'),dataIndex:'version'}]} dataSource={prepared.baseline}/>
    <Button disabled={busy||pendingReview||current.state==='APPROVED'} onClick={()=>themedConfirm({title:t('Approve these exact public changes?'),content:t('This approves the retained review. Publishing remains a separate action.'),onOk:()=>osmRequest(`osm/candidates/${current.id}/approve`,{expectedRevision:current.revision,approvalSha256:prepared.approvalSha256}).then(update).then(()=>onChanged?.())})}>{t('Approve reviewed changes')}</Button></>:null}
   <Input placeholder={t('Changes requested')} value={message} onChange={e=>setMessage(e.target.value)}/><Button disabled={!message.trim()} onClick={()=>attempt(async()=>update(await osmRequest(`osm/candidates/${current.id}/request-changes`,{expectedRevision:current.revision,message})))}>{t('Request changes')}</Button>
  </>:null}
  {cap.canPublish&&prepared&&current.state==='APPROVED'?<Button type="primary" disabled={busy||!cap.publishingEnabled||!account?.connected} onClick={()=>themedConfirm({title:t('Publish these reviewed changes to OpenStreetMap?'),content:`${account?.displayName??''} · ${cap.origin}`,onOk:()=>osmRequest(`osm/candidates/${current.id}/publish`,{expectedRevision:current.revision,approvalSha256:prepared.approvalSha256}).then(update).then(()=>onChanged?.())})}>{t('Publish to OSM')}</Button>:null}
  {cap.canPublish&&prepared&&['UNCERTAIN','PUBLISHING'].includes(current.state)?<Button loading={busy} onClick={()=>attempt(async()=>update(await osmRequest(`osm/candidates/${current.id}/reconcile`,{expectedRevision:current.revision,approvalSha256:prepared.approvalSha256})))}>{t('Reconcile upload outcome')}</Button>:null}
  {current.publishedObject?<Space direction="vertical"><a href={`${current.publishedObject.origin}/${current.publishedObject.type}/${current.publishedObject.id}`} target="_blank" rel="noreferrer">{t('Linked OSM object')} · {current.publishedObject.type} {current.publishedObject.id}</a><Button onClick={()=>attempt(async()=>{const status=z.object({changed:z.boolean(),currentVersion:z.number()}).parse(await osmRequest(`osm/candidates/${current.id}/upstream`));setUpstream(status.changed?'The OSM object has changed since publication. Prepare a fresh review before editing it.':'The OSM object still matches the published version.');})}>{t('Check upstream version')}</Button>{upstream?<Typography.Text>{tm(upstream)}</Typography.Text>:null}</Space>:null}
  {current.changesetId?<a href={`${current.origin}/changeset/${current.changesetId}`} target="_blank" rel="noreferrer">{t('View OSM changeset')} {current.changesetId}</a>:null}
 </Space></Card>;
}
