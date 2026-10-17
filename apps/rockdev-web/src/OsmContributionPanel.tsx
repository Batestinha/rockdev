import {osmReviewDisplay} from './osm-review-display.js';
import {useContext,useEffect,useState} from 'react';
import {z} from 'zod';
import {Alert,Button,Card,Checkbox,Collapse,Input,Modal,Select,Space,Table,Tag,Typography} from 'antd';
import {OsmCandidateSchema,OsmPresetSchema,PathSegmentRecordSchema,osmFeatureTags,type OsmCandidate,type PathSegmentRecord,type PathSectionMetadata,type OsmPreset} from '@topomare/rockdev-contracts';
import {osmRequest} from './osm-api.js';
import {useLanguage} from './language.js';
import {PathEvidenceForm} from './PathEvidenceForm.js';
import {PathAuthoringContext} from './path-authoring-context.js';
import {ApproachMap} from './ApproachMap.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
export function OsmContributionPanel(){
 const {t}=useLanguage(),offline=useRockdevOffline(),authoring=useContext(PathAuthoringContext);
 const [items,setItems]=useState<OsmCandidate[]>([]),[sections,setSections]=useState<PathSegmentRecord[]>([]),[selected,setSelected]=useState<string>(),[section,setSection]=useState<PathSegmentRecord>(),
  [error,setError]=useState<string>(),[busy,setBusy]=useState(false),[open,setOpen]=useState(false),[cap,setCap]=useState({canReview:false,canPublish:false,publishingEnabled:false,origin:''}),
  [account,setAccount]=useState<{connected:boolean;configured:boolean;displayName?:string|undefined}>(),[comment,setComment]=useState(''),[release,setRelease]=useState(false),[target,setTarget]=useState<string>('NEW'),[junctions,setJunctions]=useState<Record<number,number>>({}),[message,setMessage]=useState(''),[sourceReference,setSourceReference]=useState(''),[sourceIndex,setSourceIndex]=useState(0),[sourceRevision,setSourceRevision]=useState(0);
 const [point,setPoint]=useState<{id:string;coordinate?:[number,number];preset:OsmPreset;metadata:PathSectionMetadata}>();
 const [sources,setSources]=useState<Array<{sourceId:string;edition:string;revision:number}>>([]),[upstream,setUpstream]=useState<string>();
 const current=items.find(v=>v.id===selected);
 useEffect(()=>{const source=current?.feature.metadata.sources[sourceIndex];setSourceRevision(sources.find(s=>s.sourceId===source?.sourceId&&s.edition===source.edition)?.revision??0);},[selected,sourceIndex,sources]);
 const reload=async()=>{const [list,paths,capabilities]=await Promise.all([osmRequest('osm/candidates'),osmRequest('path-segments'),osmRequest('osm/capabilities')]);
  setSources(z.array(z.object({sourceId:z.string(),edition:z.string(),revision:z.number()})).parse(await osmRequest('osm/sources')));
  setItems(z.array(OsmCandidateSchema).parse(list));setSections(z.array(PathSegmentRecordSchema).parse(paths));
  const c=z.object({canReview:z.boolean(),canPublish:z.boolean(),publishingEnabled:z.boolean(),origin:z.string()}).parse(capabilities);setCap(c);
  if(c.canPublish)setAccount(z.object({connected:z.boolean(),configured:z.boolean(),displayName:z.string().optional()}).parse(await osmRequest('osm/account')));
 };
 const attempt=(action:()=>Promise<unknown>)=>{setBusy(true);setError(undefined);void action().then(()=>reload()).catch(e=>setError(e instanceof Error?e.message:String(e))).finally(()=>setBusy(false));};
 useEffect(()=>{if(open&&offline.online)attempt(reload);},[open,offline.online]);
 useEffect(()=>{const u=new URL(window.location.href);if(u.pathname!=='/osm-callback')return;u.pathname='/';
  const code=u.searchParams.get('code'),state=u.searchParams.get('state');u.searchParams.delete('code');u.searchParams.delete('state');u.searchParams.delete('osm_callback');window.history.replaceState(null,'',u);
  setOpen(true);if(code&&state)attempt(()=>osmRequest('osm/callback',{code,state}));else setError('The OSM connection was cancelled.');
 },[]);
 const update=(value:unknown)=>{const item=OsmCandidateSchema.parse(value);setItems(v=>[item,...v.filter(i=>i.id!==item.id)]);setSelected(item.id);if(item.id!==selected||!item.review&&item.publishedObject){setTarget(item.publishedObject?item.publishedObject.type+':'+item.publishedObject.id:'NEW');setJunctions({});setRelease(false);}};
 const prepared=current?.review,baseline=prepared?.baseline??[],objects=baseline.filter(v=>current?.feature.preset==='PATH'?v.type==='way':v.type==='node'),nodes=baseline.filter(v=>v.type==='node');
 const display=prepared?osmReviewDisplay(prepared):undefined;
 const pendingReview=!!prepared&&(comment!==prepared.input.comment||!release||target!==(prepared.input.target?prepared.input.target.type+':'+prepared.input.target.id:'NEW')||JSON.stringify(Object.entries(junctions).map(([vertex,nodeId])=>({vertex:Number(vertex),nodeId})))!==JSON.stringify(prepared.input.junctions));
 const pointMetadata=():PathSectionMetadata=>({schemaVersion:1,segmentId:crypto.randomUUID(),revision:1,classification:'UNVERIFIED',sources:authoring.sources??[authoring.source],evidence:{method:'UNKNOWN',notes:'',photoIds:[]},attributes:{},derivedFrom:[]});
 return <Collapse activeKey={open?['osm']:[]} onChange={keys=>setOpen(keys.includes('osm'))} items={[{key:'osm',label:t('OpenStreetMap contributions'),children:<Space direction="vertical" style={{width:'100%'}}>
  <Typography.Text>{t('Save your work in RockDev first. Contributing to OSM is a separate public release of reviewed facts and geometry.')}</Typography.Text>
  {error?<Alert type="error" message={error}/>:null}
  {!offline.online?<Alert type="info" message={t('Reconnect to review current OSM data. Your trails remain available offline.')}/>:null}
  <Space wrap><Button loading={busy} onClick={()=>attempt(reload)}>{t('Refresh')}</Button>
   {cap.canPublish?<><Button disabled={busy||!account?.configured} onClick={()=>attempt(async()=>{const {url}=z.object({url:z.string().url()}).parse(await osmRequest('osm/connect',{}));window.location.assign(url);})}>{account?.connected?t('Reconnect OSM account'):t('Connect OSM account')}</Button>
    {account?.connected?<><Typography.Text>{account.displayName}</Typography.Text><Button onClick={()=>attempt(()=>osmRequest('osm/account',{},'DELETE'))}>{t('Disconnect')}</Button></>:null}</>:null}</Space>
  {!cap.canReview?<Alert type="info" message={t('A designated OSM curator must review and publish contributions.')}/>:null}
  {cap.canPublish&&!account?.configured?<Alert type="info" message={t('An OSM OAuth application must be configured before accounts can connect.')}/>:null}
  {!cap.publishingEnabled?<Alert type="info" message={t('Publishing is disabled while the OSM integration is being commissioned. Reviews can be prepared and retained.')}/>:null}
  {cap.origin==='https://master.apis.dev.openstreetmap.org'?<Alert type="warning" message={t('OSM test server: contributions here only change the sandbox map.')}/>:null}
  <Select aria-label={t('Reusable trail section')} placeholder={t('Choose a trail section to verify')} style={{width:'100%'}} value={section?.metadata.segmentId}
   options={sections.map(v=>({value:v.metadata.segmentId,label:`${v.metadata.attributes.realName??t('Unnamed trail')} · ${v.metadata.segmentId.slice(0,8)} · r${v.metadata.revision}`}))} onChange={id=>setSection(sections.find(v=>v.metadata.segmentId===id))}/>
  {section?<><PathEvidenceForm value={section.metadata} onChange={metadata=>setSection({...section,metadata})}/>
   <Space wrap><Button disabled={busy} onClick={()=>attempt(async()=>{const result=PathSegmentRecordSchema.parse(await osmRequest(`path-segments/${section.metadata.segmentId}/evidence`,{
    expectedRevision:section.metadata.revision,classification:section.metadata.classification,evidence:section.metadata.evidence,attributes:section.metadata.attributes}));setSection(result);})}>{t('Save evidence as a new revision')}</Button>
    <Button disabled={busy} onClick={()=>attempt(async()=>update(await osmRequest('osm/candidates',{kind:'PATH',segmentId:section.metadata.segmentId,revision:section.metadata.revision})))}>{t('Request OSM review')}</Button></Space></>:null}
  <Button onClick={()=>setPoint({id:crypto.randomUUID(),preset:'PARKING',metadata:pointMetadata()})}>{t('Contribute a surveyed access or climbing point')}</Button>
  {point?<Card size="small" title={t('Surveyed physical feature')}>
   <Select value={point.preset} style={{width:'100%'}} options={OsmPresetSchema.options.filter(v=>v!=='PATH').map(v=>({value:v,label:t(v.replaceAll('_',' '))}))} onChange={preset=>setPoint({...point,preset})}/>
   <ApproachMap online={offline.online} center={point.coordinate??[-9,38.5]} endpoints={point.coordinate?[{id:point.id,name:'Surveyed point',coordinate:point.coordinate}]:[]} onPick={coordinate=>setPoint({...point,coordinate,metadata:{...point.metadata,sources:[...new Map([...point.metadata.sources,...(authoring.sources??[authoring.source])].map(s=>[s.sourceId+':'+s.edition,s])).values()]}})}/>
   <Button disabled={!authoring.location} onClick={()=>authoring.location?.geolocation.getCurrentPosition(position=>setPoint(current=>current?{...current,
     coordinate:[position.coords.longitude,position.coords.latitude],metadata:{...current.metadata,sources:[{sourceId:'own-gps',edition:'original',kind:'GPS',permission:'ALLOWED',recordedAt:new Date(position.timestamp).toISOString()}],
       evidence:{...current.metadata.evidence,method:'GPS',surveyedAt:new Date(position.timestamp).toISOString().slice(0,10)}}}:current),e=>setError(e.message))}>{t('Place using a fresh GPS observation')}</Button>
   <PathEvidenceForm kind="point" value={point.metadata} onChange={metadata=>setPoint({...point,metadata})}/>
   <Button disabled={!point.coordinate||busy} onClick={()=>attempt(async()=>{if(point.coordinate)update(await osmRequest('osm/candidates',{kind:'POINT',feature:{featureKey:'point:'+point.id,revision:1,preset:point.preset,coordinates:[point.coordinate],metadata:point.metadata}}));setPoint(undefined);})}>{t('Save contribution candidate')}</Button>
  </Card>:null}
  <Select aria-label={t('OSM contribution')} style={{width:'100%'}} placeholder={t('Choose a contribution')} value={selected}
   options={items.map(v=>({value:v.id,label:`${v.feature.metadata.attributes.realName??t(v.feature.preset)} · ${v.state}`}))}
   onChange={id=>{setSelected(id);setRelease(false);const bound=items.find(v=>v.id===id)?.publishedObject;setTarget(bound?bound.type+':'+bound.id:'NEW');setJunctions({});setComment('');setUpstream(undefined);}}/>
  {current?<Card size="small" title={t('Contribution review')}><Space direction="vertical" style={{width:'100%'}}>
   <Tag>{t(current.state)}</Tag>{current.issues.map((v,i)=><Alert key={i} type="info" message={v}/>)}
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
      placeholder={t('No confirmed junction')} options={nodes.map(n=>({value:n.id,label:`OSM node ${n.id}`}))} onChange={id=>setJunctions(v=>{const next={...v};if(id)next[vertex]=id;else delete next[vertex];return next;})}/></label>)}</Space>:null}</>:null}
    <Button loading={busy} disabled={!release||comment.trim().length<10} onClick={()=>attempt(async()=>{const [type,id]=target.split(':');update(await osmRequest(`osm/candidates/${current.id}/prepare`,{expectedRevision:current.revision,comment,publicRelease:true,target:target==='NEW'?null:{type,id:Number(id)},junctions:Object.entries(junctions).map(([vertex,nodeId])=>({vertex:Number(vertex),nodeId})),tagChanges:{}}));})}>{t(prepared?'Refresh exact changes':'Prepare exact changes')}</Button>
    {prepared?<><Typography.Text>{t('Review includes current OSM versions, retained tags, connections and source permissions. Any subsequent change requires a new review.')}</Typography.Text>
     <Table size="small" pagination={{pageSize:5}} rowKey={e=>e.type+e.id} columns={[{title:t('Affected context'),render:(_v,e)=>e.type+' '+e.id},{title:t('Version'),dataIndex:'version'}]} dataSource={prepared.baseline}/>
     <Button disabled={busy||pendingReview||current.state==='APPROVED'} onClick={()=>Modal.confirm({title:t('Approve these exact public changes?'),content:t('This approves the retained review. Publishing remains a separate action.'),onOk:()=>osmRequest(`osm/candidates/${current.id}/approve`,{expectedRevision:current.revision,approvalSha256:prepared.approvalSha256}).then(update)})}>{t('Approve reviewed changes')}</Button></>:null}
    <Input placeholder={t('Changes requested')} value={message} onChange={e=>setMessage(e.target.value)}/><Button disabled={!message.trim()} onClick={()=>attempt(async()=>update(await osmRequest(`osm/candidates/${current.id}/request-changes`,{expectedRevision:current.revision,message})))}>{t('Request changes')}</Button>
   </>:null}
   {cap.canPublish&&prepared&&current.state==='APPROVED'?<Button type="primary" disabled={busy||!cap.publishingEnabled||!account?.connected} onClick={()=>Modal.confirm({title:t('Publish these reviewed changes to OpenStreetMap?'),content:`${account?.displayName??''} · ${cap.origin}`,onOk:()=>osmRequest(`osm/candidates/${current.id}/publish`,{expectedRevision:current.revision,approvalSha256:prepared.approvalSha256}).then(update)})}>{t('Publish to OSM')}</Button>:null}
   {cap.canPublish&&prepared&&['UNCERTAIN','PUBLISHING'].includes(current.state)?<Button loading={busy} onClick={()=>attempt(async()=>update(await osmRequest(`osm/candidates/${current.id}/reconcile`,{expectedRevision:current.revision,approvalSha256:prepared.approvalSha256})))}>{t('Reconcile upload outcome')}</Button>:null}
   {current.publishedObject?<Space direction="vertical"><a href={`${current.publishedObject.origin}/${current.publishedObject.type}/${current.publishedObject.id}`} target="_blank" rel="noreferrer">{t('Linked OSM object')} · {current.publishedObject.type} {current.publishedObject.id}</a><Button onClick={()=>attempt(async()=>{const status=z.object({changed:z.boolean(),currentVersion:z.number()}).parse(await osmRequest(`osm/candidates/${current.id}/upstream`));setUpstream(status.changed?'The OSM object has changed since publication. Prepare a fresh review before editing it.':'The OSM object still matches the published version.');})}>{t('Check upstream version')}</Button>{upstream?<Typography.Text>{t(upstream)}</Typography.Text>:null}</Space>:null}
   {current.changesetId?<a href={`${current.origin}/changeset/${current.changesetId}`} target="_blank" rel="noreferrer">{t('View OSM changeset')} {current.changesetId}</a>:null}
  </Space></Card>:null}
 </Space>}]} />;
}
