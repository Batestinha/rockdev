import {useEffect,useState} from 'react';
import {Alert,Button,Card,Checkbox,Collapse,Input,Modal,Select,Space,Table,Tag,Typography} from 'antd';
import {z} from 'zod';
import {OsmPathBundleSchema,pathTags,type OsmPathBundle,type PathNetworkSection} from '@topomare/rockdev-contracts';
import {listSharedPaths,saveSharedFacts} from './path-network-api.js';
import {PathEvidenceForm} from './PathEvidenceForm.js';
import {osmRequest} from './osm-api.js';
import {osmReviewDisplay} from './osm-review-display.js';
import {ApproachMap} from './ApproachMap.js';
import {useLanguage} from './language.js';
type Cap={canReview:boolean;canPublish:boolean;publishingEnabled:boolean;origin:string};
const request=(path:string,body?:unknown)=>osmRequest('osm/contributions'+path,body,body===undefined?'GET':'POST',2);
export function OsmPathBundlePanel({cap,connected,displayName,canEdit}:{cap:Cap;connected:boolean;displayName?:string;canEdit:boolean}){
 const {t}=useLanguage(),[paths,setPaths]=useState<PathNetworkSection[]>([]),[items,setItems]=useState<OsmPathBundle[]>([]),[ids,setIds]=useState<string[]>([]),[selected,setSelected]=useState<string>(),[comment,setComment]=useState(''),[release,setRelease]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState<string>(),[busy,setBusy]=useState(false);
 const current=items.find(i=>i.id===selected),review=current?.review,display=review?osmReviewDisplay(review):undefined;
 const reload=async()=>{const [sections,bundles]=await Promise.all([listSharedPaths(),request('')]);setPaths(sections.sections);setItems(z.array(OsmPathBundleSchema).parse(bundles));};
 const attempt=(action:()=>Promise<unknown>)=>{setError(undefined);setBusy(true);void action().catch(e=>setError(e instanceof Error?e.message:String(e))).finally(()=>setBusy(false));};
 useEffect(()=>{attempt(reload);},[]);
 const update=(raw:unknown)=>{const value=OsmPathBundleSchema.parse(raw);setItems(v=>[value,...v.filter(i=>i.id!==value.id)]);setSelected(value.id);};
 const editable=current&&!['PUBLISHING','UNCERTAIN','PUBLISHED'].includes(current.state);
 const [sources,setSources]=useState<Array<{sourceId:string;edition:string;revision:number}>>([]),[sourceReference,setSourceReference]=useState('');
 useEffect(()=>{if(cap.canReview)void osmRequest('osm/sources').then(v=>setSources(z.array(z.object({sourceId:z.string(),edition:z.string(),revision:z.number()})).parse(v))).catch(e=>setError(String(e)));},[cap.canReview]);
 const selectedPaths=paths.filter(p=>ids.includes(p.metadata.segmentId));
 const [dirty,setDirty]=useState<string[]>([]);
 const download=(name:string,text:string,type:string)=>{const url=URL.createObjectURL(new Blob([text],{type})),link=document.createElement('a');link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
 return <Card size="small" title={t('Connected path contributions')}><Space direction="vertical" style={{width:'100%'}}>
  {error?<Alert type="warning" message={error}/>:null}
  <Typography.Text>{t('Select the sections you surveyed. Connected OSM ways, shared nodes and affected hiking routes are reviewed together.')}</Typography.Text>
  <Select mode="multiple" showSearch optionFilterProp="label" aria-label={t('Path sections to contribute')} placeholder={t('Choose physical sections')} style={{width:'100%'}} value={ids} onChange={setIds}
   options={paths.map(p=>({value:p.metadata.segmentId,label:`${pathTags(p.metadata).name??t('Unnamed trail')} · ${p.metadata.segmentId.slice(0,8)} · r${p.metadata.revision}`}))}/>
  {selectedPaths.length?<Collapse items={selectedPaths.map(path=>({key:path.metadata.segmentId,label:`${t('Section facts')} · ${path.metadata.segmentId.slice(0,8)}`,children:<Space direction="vertical" style={{width:'100%'}}>
   <fieldset disabled={!canEdit||busy} style={{border:0,padding:0,width:'100%'}}><PathEvidenceForm value={path.metadata} onChange={metadata=>{setPaths(all=>all.map(p=>p.metadata.segmentId===path.metadata.segmentId?{...p,metadata}:p));setDirty(all=>[...new Set([...all,path.metadata.segmentId])]);}}/></fieldset>
   <Button disabled={!canEdit||busy||!dirty.includes(path.metadata.segmentId)} onClick={()=>attempt(async()=>{const saved=await saveSharedFacts(path);setPaths(all=>all.map(p=>p.metadata.segmentId===saved.metadata.segmentId?saved:p));setDirty(all=>all.filter(id=>id!==saved.metadata.segmentId));})}>{t('Save shared section facts')}</Button>
   {cap.canReview?<><Input aria-label={t('Source permission reference')} placeholder={t('Permission or licence reference')} value={sourceReference} onChange={e=>setSourceReference(e.target.value)}/>
    {path.metadata.sources.filter(s=>s.permission!=='BLOCKED'&&!/google/i.test(s.sourceId)).map(source=><Button key={source.sourceId+source.edition} disabled={busy||sourceReference.trim().length<10} onClick={()=>attempt(async()=>{
      const result={sourceId:source.sourceId,edition:source.edition,...z.object({revision:z.number()}).parse(await osmRequest('osm/sources',{sourceId:source.sourceId,edition:source.edition,expectedRevision:sources.find(s=>s.sourceId===source.sourceId&&s.edition===source.edition)?.revision??0,permission:'ALLOWED',permissionReference:sourceReference}))};
      setSources(all=>[result,...all.filter(s=>s.sourceId!==source.sourceId||s.edition!==source.edition)]);
    })}>{t('Record verified source permission')} · {source.sourceId}</Button>)}
   </>:null}
  </Space>}))}/>:null}
  {selectedPaths.length?<details><summary>{t('Continue in an OSM editor')}</summary><Typography.Paragraph>{t('For complex relations, load the existing OSM objects in your editor and compare this geometry there. The file contains path geometry and public tags.')}</Typography.Paragraph>
   <Button onClick={()=>download('rockdev-paths.geojson',JSON.stringify({type:'FeatureCollection',features:selectedPaths.map(p=>({type:'Feature',properties:{...pathTags(p.metadata),...(p.topology.osm?{osm_way_id:p.topology.osm.wayId}:{})},geometry:{type:'LineString',coordinates:p.coordinates}}))},null,2),'application/geo+json')}>{t('Download selected paths')}</Button>
   {selectedPaths.filter(p=>p.topology.osm).map(p=><p key={p.metadata.segmentId}><a href={`${cap.origin}/edit?editor=id&way=${p.topology.osm!.wayId}`} target="_blank" rel="noreferrer">{t('Open OSM editor')} · {p.topology.osm!.wayId}</a></p>)}
  </details>:null}
  {dirty.length?<Typography.Text role="status">{t('Save edited section facts before requesting review or refreshing.')}</Typography.Text>:null}
  <Space wrap><Button disabled={!canEdit||!ids.length||busy||dirty.length>0} onClick={()=>attempt(async()=>{update(await request('',{mutationId:crypto.randomUUID(),sections:ids.map(id=>{const p=paths.find(p=>p.metadata.segmentId===id)!;return {segmentId:id,revision:p.metadata.revision};})}));setComment('');setRelease(false);})}>{t('Request connected path review')}</Button>
   <Button disabled={busy||dirty.length>0} onClick={()=>attempt(reload)}>{t('Refresh path contributions')}</Button></Space>
  <Select aria-label={t('Connected path contribution')} placeholder={t('Choose a path contribution')} style={{width:'100%'}} value={selected} onChange={id=>{setSelected(id);const v=items.find(i=>i.id===id);setComment(v?.review?.comment??'');setRelease(false);}}
   options={items.map(i=>({value:i.id,label:`${i.sections.length} ${t('sections')} · ${i.state} · ${i.id.slice(0,8)}`}))}/>
  {current?<><Tag>{t(current.state)}</Tag>{current.issues.map((issue,i)=><Alert key={i} type="info" message={issue}/>)}
   {review?<><ApproachMap online center={review.sections[0]!.coordinates[0]!} readOnly drawing={{sections:(display?.paths??[]).map(coordinates=>({mode:'FREE' as const,coordinates})),anchors:[]}} onPick={()=>undefined}/>
    <Typography.Text>{review.sections.length} {t('physical sections')} · {display?.createdNodes??0} {t('new junction and geometry nodes')}</Typography.Text>
    <Table size="small" pagination={{pageSize:8}} rowKey="key" columns={[{title:t('Object'),dataIndex:'object'},{title:t('Fact'),dataIndex:'field'},{title:t('Before'),dataIndex:'before'},{title:t('After'),dataIndex:'after'}]} dataSource={display?.rows??[]}/>
    <Typography.Text>{t('The review preserves unrelated OSM tags and includes all dependent object versions. Any change invalidates approval.')}</Typography.Text>
    <details><summary>{t('Download exact OSM changes for an external editor')}</summary><Button onClick={()=>{const url=URL.createObjectURL(new Blob([review.diffXml],{type:'application/xml'})),link=document.createElement('a');link.href=url;link.download='rockdev-'+current.id+'.osc';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}}>{t('Download .osc')}</Button></details>
   </>:null}
   {cap.canReview&&editable?<><Input.TextArea aria-label={t('Path changeset comment')} placeholder={t('Describe the survey and changed paths')} maxLength={255} value={comment} onChange={e=>setComment(e.target.value)}/>
    <Checkbox checked={release} onChange={e=>setRelease(e.target.checked)}>{t('I may publicly release these surveyed facts and geometry under the OSM contributor terms.')}</Checkbox>
    <Button disabled={busy||!release||comment.trim().length<10} onClick={()=>attempt(async()=>update(await request('/'+current.id+'/prepare',{expectedRevision:current.revision,comment,publicRelease:true})))}>{t('Prepare exact connected changes')}</Button>
    {review?<Button disabled={busy||!release||comment!==review.comment||current.state!=='READY'} onClick={()=>attempt(async()=>update(await request('/'+current.id+'/approve',{expectedRevision:current.revision,approvalSha256:review.approvalSha256})))}>{t('Approve connected changes')}</Button>:null}
    <Input placeholder={t('Changes requested')} value={message} onChange={e=>setMessage(e.target.value)}/><Button disabled={busy||!message.trim()} onClick={()=>attempt(async()=>update(await request('/'+current.id+'/request-changes',{expectedRevision:current.revision,message})))}>{t('Request changes')}</Button>
   </>:null}
   {review&&cap.canPublish&&current.state==='APPROVED'?<Button type="primary" disabled={busy||!connected||!cap.publishingEnabled} onClick={()=>Modal.confirm({title:t('Publish these connected paths to OSM?'),content:`${displayName??''} · ${cap.origin}`,onOk:async()=>update(await request('/'+current.id+'/publish',{expectedRevision:current.revision,approvalSha256:review.approvalSha256}))})}>{t('Publish connected paths')}</Button>:null}
   {review&&cap.canPublish&&['PUBLISHING','UNCERTAIN'].includes(current.state)?<Button disabled={busy} onClick={()=>attempt(async()=>update(await request('/'+current.id+'/reconcile',{expectedRevision:current.revision,approvalSha256:review.approvalSha256})))}>{t('Reconcile upload outcome')}</Button>:null}
   {current.changesetId?<a target="_blank" rel="noreferrer" href={`${current.origin}/changeset/${current.changesetId}`}>{t('View OSM changeset')} {current.changesetId}</a>:null}
   {current.state==='PUBLISHED'?<Typography.Text>{t('Awaiting verification in a successful OSM map refresh. Approaches retain their shared section references.')}</Typography.Text>:null}
  </>:null}
 </Space></Card>;
}
