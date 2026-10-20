import {useCallback,useEffect,useState} from 'react';
import {Alert,Button,Card,Checkbox,Collapse,Input,Modal,Select,Space,Steps,Table,Tag,Typography} from 'antd';
import {z} from 'zod';
import {OsmPathBundleSchema,pathSectionName,pathTags,type OsmPathBundle,type PathNetworkOwners,type PathNetworkSection} from '@topomare/rockdev-contracts';
import {listSharedPaths,loadSharedPathEntry,saveSharedFacts} from './path-network-api.js';
import {PathEvidenceForm} from './PathEvidenceForm.js';
import {osmRequest} from './osm-api.js';
import {osmReviewDisplay} from './osm-review-display.js';
import {ApproachMap} from './ApproachMap.js';
import {useLanguage} from './language.js';
import type {OsmAccount,OsmCapabilities} from './OsmContributionPanel.js';
import {themedConfirm} from './antd-feedback.js';
const request=(path:string,body?:unknown)=>osmRequest('osm/contributions'+path,body,body===undefined?'GET':'POST',2);
const download=(name:string,text:string,type:string)=>{const url=URL.createObjectURL(new Blob([text],{type})),link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
type Registry=Array<{sourceId:string;edition:string;revision:number}>;
const RegistrySchema=z.array(z.object({sourceId:z.string(),edition:z.string(),revision:z.number()}));

/** Facts of the selected sections, editable in place, with source permission review for curators. */
function SectionFacts({paths,owners,cap,canEdit,busy,dirty,onChange,onSave,attempt}:{paths:PathNetworkSection[];owners:PathNetworkOwners;cap:OsmCapabilities;canEdit:boolean;busy:boolean;dirty:string[];
 onChange:(path:PathNetworkSection)=>void;onSave:(path:PathNetworkSection)=>void;attempt:(action:()=>Promise<unknown>)=>void}){
 const {t,tm}=useLanguage(),[sources,setSources]=useState<Registry>([]),[sourceReference,setSourceReference]=useState('');
 useEffect(()=>{if(cap.canReview)attempt(async()=>setSources(RegistrySchema.parse(await osmRequest('osm/sources'))));},[cap.canReview]);
 return <Collapse items={paths.map(path=>({key:path.metadata.segmentId,label:`${t('Section facts')} · ${pathSectionName(path.metadata,owners[path.metadata.segmentId])??path.metadata.segmentId.slice(0,8)}`,children:<Space direction="vertical" style={{width:'100%'}}>
  <fieldset disabled={!canEdit||busy} style={{border:0,padding:0,width:'100%'}}><PathEvidenceForm value={path.metadata} onChange={metadata=>onChange({...path,metadata})}/></fieldset>
  <Button type="primary" disabled={!canEdit||busy||!dirty.includes(path.metadata.segmentId)} onClick={()=>onSave(path)}>{t('Save shared section facts')}</Button>
  {cap.canReview?<><Input aria-label={t('Source permission reference')} placeholder={t('Permission or licence reference')} value={sourceReference} onChange={e=>setSourceReference(e.target.value)}/>
   {path.metadata.sources.filter(s=>s.permission!=='BLOCKED'&&!/google/i.test(s.sourceId)).map(source=><Button key={source.sourceId+source.edition} disabled={busy||sourceReference.trim().length<10} onClick={()=>attempt(async()=>{
     const result={sourceId:source.sourceId,edition:source.edition,...z.object({revision:z.number()}).parse(await osmRequest('osm/sources',{sourceId:source.sourceId,edition:source.edition,expectedRevision:sources.find(s=>s.sourceId===source.sourceId&&s.edition===source.edition)?.revision??0,permission:'ALLOWED',permissionReference:sourceReference}))};
     setSources(all=>[result,...all.filter(s=>s.sourceId!==source.sourceId||s.edition!==source.edition)]);
   })}>{t('Record verified source permission')} · {source.sourceId}</Button>)}</>:null}
 </Space>}))}/>;
}

/** Choose RockDev path sections and ask for one connected OSM review. A trail's sections can be preselected. */
export function OsmPathBundleCreate({cap,canEdit,initialSegmentIds,onCreated}:{cap:OsmCapabilities;canEdit:boolean;initialSegmentIds?:readonly string[]|undefined;onCreated:(bundle:OsmPathBundle)=>void}){
 const {t,tm}=useLanguage(),[paths,setPaths]=useState<PathNetworkSection[]>([]),[owners,setOwners]=useState<PathNetworkOwners>({}),[ids,setIds]=useState<string[]>([]),[dirty,setDirty]=useState<string[]>([]),[error,setError]=useState<string>(),[busy,setBusy]=useState(false);
 const attempt=(action:()=>Promise<unknown>)=>{setError(undefined);setBusy(true);void action().catch(e=>setError(e instanceof Error?e.message:String(e))).finally(()=>setBusy(false));};
 const initialKey=JSON.stringify(initialSegmentIds??[]);
 useEffect(()=>{attempt(async()=>{const page=await listSharedPaths(),listed=page.sections,wanted=initialSegmentIds??[];
  const missing=await Promise.all(wanted.filter(id=>!listed.some(p=>p.metadata.segmentId===id)).map(loadSharedPathEntry));
  setOwners({...page.owners,...Object.fromEntries(missing.map(m=>[m.section.metadata.segmentId,m.owners]))});
  setPaths([...missing.map(m=>m.section),...listed]);setIds([...wanted]);});},[initialKey]);
 const selectedPaths=paths.filter(p=>ids.includes(p.metadata.segmentId));
 return <Card size="small" title={t('Paths from RockDev trails')}><Space direction="vertical" style={{width:'100%'}}>
  {error?<Alert type="warning" message={tm(error)}/>:null}
  <Typography.Text>{t('Select the sections you surveyed. Connected OSM ways, shared nodes and affected hiking routes are reviewed together.')}</Typography.Text>
  <Select mode="multiple" showSearch optionFilterProp="label" aria-label={t('Path sections to contribute')} placeholder={t('Choose physical sections')} style={{width:'100%'}} value={ids} onChange={setIds}
   options={paths.map(p=>({value:p.metadata.segmentId,label:`${pathSectionName(p.metadata,owners[p.metadata.segmentId])??t('Unnamed trail')} · ${p.metadata.segmentId.slice(0,8)} · r${p.metadata.revision}`}))}/>
  {selectedPaths.length?<SectionFacts paths={selectedPaths} owners={owners} cap={cap} canEdit={canEdit} busy={busy} dirty={dirty} attempt={attempt}
   onChange={path=>{setPaths(all=>all.map(p=>p.metadata.segmentId===path.metadata.segmentId?path:p));setDirty(all=>[...new Set([...all,path.metadata.segmentId])]);}}
   onSave={path=>attempt(async()=>{const saved=await saveSharedFacts(path);setPaths(all=>all.map(p=>p.metadata.segmentId===saved.metadata.segmentId?saved:p));setDirty(all=>all.filter(id=>id!==saved.metadata.segmentId));})}/>:null}
  {selectedPaths.length?<details><summary>{t('Continue in an OSM editor')}</summary><Typography.Paragraph>{t('For complex relations, load the existing OSM objects in your editor and compare this geometry there. The file contains path geometry and public tags.')}</Typography.Paragraph>
   <Button onClick={()=>download('rockdev-paths.geojson',JSON.stringify({type:'FeatureCollection',features:selectedPaths.map(p=>({type:'Feature',properties:{...pathTags(p.metadata),...(p.topology.osm?{osm_way_id:p.topology.osm.wayId}:{})},geometry:{type:'LineString',coordinates:p.coordinates}}))},null,2),'application/geo+json')}>{t('Download selected paths')}</Button>
  </details>:null}
  {dirty.length?<Typography.Text role="status">{t('Save edited section facts before requesting review or refreshing.')}</Typography.Text>:null}
  <Button type="primary" disabled={!canEdit||!ids.length||busy||dirty.length>0} onClick={()=>attempt(async()=>onCreated(OsmPathBundleSchema.parse(await request('',{mutationId:crypto.randomUUID(),
   sections:ids.map(id=>{const p=paths.find(p=>p.metadata.segmentId===id)!;return {segmentId:id,revision:p.metadata.revision};})}))))}>{t('Request connected path review')}</Button>
 </Space></Card>;
}

/** Review, approval and publishing of one connected path contribution. */
export function OsmPathBundleReview({id,cap,account,canEdit,onChanged}:{id:string;cap:OsmCapabilities;account:OsmAccount|undefined;canEdit:boolean;onChanged?:()=>void}){
 const {t,tm}=useLanguage(),[current,setCurrent]=useState<OsmPathBundle>(),[paths,setPaths]=useState<PathNetworkSection[]>([]),[owners,setOwners]=useState<PathNetworkOwners>({}),[dirty,setDirty]=useState<string[]>([]);
 const [comment,setComment]=useState(''),[release,setRelease]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState<string>(),[busy,setBusy]=useState(false);
 const reload=useCallback(async()=>{const value=OsmPathBundleSchema.parse(await request('/'+id));setCurrent(value);setComment(c=>c||value.review?.comment||'');
  const entries=await Promise.all(value.sections.map(s=>loadSharedPathEntry(s.segmentId)));
  setPaths(entries.map(e=>e.section));setOwners(Object.fromEntries(entries.map(e=>[e.section.metadata.segmentId,e.owners])));},[id]);
 const attempt=(action:()=>Promise<unknown>)=>{setError(undefined);setBusy(true);void action().then(()=>onChanged?.()).catch(e=>setError(e instanceof Error?e.message:String(e))).finally(()=>setBusy(false));};
 useEffect(()=>{setCurrent(undefined);attempt(reload);},[id]);
 const update=(raw:unknown)=>setCurrent(OsmPathBundleSchema.parse(raw));
 if(!current)return error?<Alert type="error" message={tm(error)}/>:<Typography.Text>{t('Loading…')}</Typography.Text>;
 const review=current.review,display=review?osmReviewDisplay(review):undefined,editable=!['PUBLISHING','UNCERTAIN','PUBLISHED'].includes(current.state);
 return <Card size="small" title={t('Connected path contribution')}><Space direction="vertical" style={{width:'100%'}}>
  {error?<Alert type="warning" message={tm(error)}/>:null}
  <Steps size="small" current={current.state==='PUBLISHED'?3:['APPROVED','PUBLISHING','UNCERTAIN'].includes(current.state)?2:review?1:0}
   status={['CHANGES_REQUESTED','NEEDS_EVIDENCE','UNCERTAIN'].includes(current.state)?'error':'process'} items={[
   {title:t('Saved in Rockdev')},{title:t('Exact changes reviewed')},{title:t('Approved')},{title:t('Published to OSM')}]}/>
  <Tag>{t(current.state)}</Tag>{current.issues.map((issue,i)=><Alert key={i} type="info" message={tm(issue)}/>)}
  {editable&&paths.length?<SectionFacts paths={paths} owners={owners} cap={cap} canEdit={canEdit} busy={busy} dirty={dirty} attempt={attempt}
   onChange={path=>{setPaths(all=>all.map(p=>p.metadata.segmentId===path.metadata.segmentId?path:p));setDirty(all=>[...new Set([...all,path.metadata.segmentId])]);}}
   onSave={path=>attempt(async()=>{const saved=await saveSharedFacts(path);setPaths(all=>all.map(p=>p.metadata.segmentId===saved.metadata.segmentId?saved:p));setDirty(all=>all.filter(i=>i!==saved.metadata.segmentId));})}/>:null}
  {dirty.length?<Alert type="info" message={t('Saved facts make a new section revision. Request a new connected review that includes it.')}/>:null}
  {review?<><ApproachMap online center={review.sections[0]!.coordinates[0]!} readOnly drawing={{sections:(display?.paths??[]).map(coordinates=>({mode:'FREE' as const,coordinates})),anchors:[]}} onPick={()=>undefined}/>
   <Typography.Text>{review.sections.length} {t('physical sections')} · {display?.createdNodes??0} {t('new junction and geometry nodes')}</Typography.Text>
   <Table size="small" pagination={{pageSize:8}} rowKey="key" columns={[{title:t('Object'),dataIndex:'object'},{title:t('Fact'),dataIndex:'field'},{title:t('Before'),dataIndex:'before'},{title:t('After'),dataIndex:'after'}]} dataSource={display?.rows??[]}/>
   <Typography.Text>{t('The review preserves unrelated OSM tags and includes all dependent object versions. Any change invalidates approval.')}</Typography.Text>
   <details><summary>{t('Download exact OSM changes for an external editor')}</summary><Button onClick={()=>download('rockdev-'+current.id+'.osc',review.diffXml,'application/xml')}>{t('Download .osc')}</Button></details>
  </>:null}
  {cap.canReview&&editable?<><Input.TextArea aria-label={t('Path changeset comment')} placeholder={t('Describe the survey and changed paths')} maxLength={255} value={comment} onChange={e=>setComment(e.target.value)}/>
   <Checkbox checked={release} onChange={e=>setRelease(e.target.checked)}>{t('I may publicly release these surveyed facts and geometry under the OSM contributor terms.')}</Checkbox>
   <Button disabled={busy||!release||comment.trim().length<10} onClick={()=>attempt(async()=>update(await request('/'+current.id+'/prepare',{expectedRevision:current.revision,comment,publicRelease:true})))}>{t('Prepare exact connected changes')}</Button>
   {review?<Button disabled={busy||!release||comment!==review.comment||current.state!=='READY'} onClick={()=>attempt(async()=>update(await request('/'+current.id+'/approve',{expectedRevision:current.revision,approvalSha256:review.approvalSha256})))}>{t('Approve connected changes')}</Button>:null}
   <Input placeholder={t('Changes requested')} value={message} onChange={e=>setMessage(e.target.value)}/><Button disabled={busy||!message.trim()} onClick={()=>attempt(async()=>update(await request('/'+current.id+'/request-changes',{expectedRevision:current.revision,message})))}>{t('Request changes')}</Button>
  </>:null}
  {review&&cap.canPublish&&current.state==='APPROVED'?<Button type="primary" disabled={busy||!account?.connected||!cap.publishingEnabled} onClick={()=>themedConfirm({title:t('Publish these connected paths to OSM?'),content:`${account?.displayName??''} · ${cap.origin}`,onOk:async()=>{update(await request('/'+current.id+'/publish',{expectedRevision:current.revision,approvalSha256:review.approvalSha256}));onChanged?.();}})}>{t('Publish connected paths')}</Button>:null}
  {review&&cap.canPublish&&['PUBLISHING','UNCERTAIN'].includes(current.state)?<Button disabled={busy} onClick={()=>attempt(async()=>update(await request('/'+current.id+'/reconcile',{expectedRevision:current.revision,approvalSha256:review.approvalSha256})))}>{t('Reconcile upload outcome')}</Button>:null}
  {current.changesetId?<a target="_blank" rel="noreferrer" href={`${current.origin}/changeset/${current.changesetId}`}>{t('View OSM changeset')} {current.changesetId}</a>:null}
  {current.state==='PUBLISHED'?<Typography.Text>{t('Awaiting verification in a successful OSM map refresh. Approaches retain their shared section references.')}</Typography.Text>:null}
 </Space></Card>;
}
