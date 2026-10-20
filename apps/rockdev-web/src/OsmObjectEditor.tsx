import {useCallback,useContext,useEffect,useMemo,useState} from 'react';
import {Alert,Button,Card,Checkbox,Input,InputNumber,Modal,Select,Space,Steps,Switch,Table,Tag,Typography} from 'antd';
import {Trash2} from 'lucide-react';
import {z} from 'zod';
import {OsmElementSchema,OsmEditRequestSchema,OsmObjectEditSchema,PATH_SAC_SCALES,type OsmElement,type OsmObjectEdit,type OsmSubject,type PathSource} from '@topomare/rockdev-contracts';
import {osmRequest} from './osm-api.js';
import {ApproachMap} from './ApproachMap.js';
import {PathAuthoringContext} from './path-authoring-context.js';
import {useLanguage} from './language.js';
import type {OsmAccount,OsmCapabilities} from './OsmContributionPanel.js';
import {themedConfirm} from './antd-feedback.js';

const ObjectSchema=z.object({origin:z.string(),element:OsmElementSchema,title:z.string(),nodes:z.array(z.object({id:z.number(),coordinate:z.tuple([z.number(),z.number()]),tagged:z.boolean()})),
  relations:z.number(),ways:z.number(),pending:z.array(z.string())});
type LiveObject=z.infer<typeof ObjectSchema>;
type WayNode={ref?:number;coordinate:[number,number];moved?:boolean};
/** Accepts node/123, w123, an id with a chosen type, or an openstreetmap.org link. */
export function parseOsmObjectReference(value:string,fallback:'node'|'way'='way'):{type:'node'|'way';id:number}|undefined{
  const text=value.trim(),link=/(node|way)\/(\d+)/iu.exec(text)??/^([nw])\s*(\d+)$/iu.exec(text),plain=/^(\d+)$/u.exec(text);
  const type=link?(link[1]!.toLowerCase().startsWith('n')?'node':'way'):fallback,id=Number(link?link[2]:plain?.[1]);
  return Number.isSafeInteger(id)&&id>0&&(link||plain)?{type,id}:undefined;
}
const KNOWN:Record<string,readonly string[]|'text'|'number'>={name:'text',highway:['path','footway','steps','track','pedestrian','bridleway','service','unclassified','residential'],
  sac_scale:PATH_SAC_SCALES,surface:['ground','dirt','rock','gravel','sand','asphalt','paved','concrete','wood','grass'],trail_visibility:['excellent','good','intermediate','bad','horrible','no'],
  access:['yes','permissive','private','no','destination','customers'],foot:['yes','designated','permissive','private','no'],width:'number',step_count:'number',
  amenity:['parking','drinking_water','toilets','shelter','bench'],barrier:['gate','block','stile','fence','lift_gate'],climbing:['boulder','crag','route','site'],sport:['climbing'],natural:['stone','rock','cliff','peak','spring']};
const SOURCE_CHOICES=[{sourceId:'own-survey',edition:'original',kind:'SURVEY' as const,label:'My own survey on site'},{sourceId:'own-gps',edition:'original',kind:'GPS' as const,label:'My own GPS recording'}];

/** Find an existing OSM object and propose tag, position, geometry or deletion changes for curator review. */
export function OsmObjectEditor({cap,canEdit,initial,subject,onProposed}:{cap:OsmCapabilities;canEdit:boolean;initial?:{type:'node'|'way';id:number}|undefined;
  subject?:OsmSubject|undefined;onProposed:(edit:OsmObjectEdit)=>void}){
  const {t,tm}=useLanguage(),authoring=useContext(PathAuthoringContext);
  const [reference,setReference]=useState(initial?`${initial.type}/${initial.id}`:''),[live,setLive]=useState<LiveObject>(),[error,setError]=useState<string>(),[busy,setBusy]=useState(false);
  const [tags,setTags]=useState<Array<{key:string;value:string}>>([]),[position,setPosition]=useState<[number,number]>(),[nodes,setNodes]=useState<WayNode[]>([]),[vertex,setVertex]=useState(0),[inserting,setInserting]=useState(false);
  const [remove,setRemove]=useState(false),[sourceIds,setSourceIds]=useState<string[]>(['own-survey']),[notes,setNotes]=useState('');
  const load=useCallback(async(target:{type:'node'|'way';id:number})=>{setBusy(true);setError(undefined);
    try{const value=ObjectSchema.parse(await osmRequest(`osm/objects/${target.type}/${target.id}`,undefined,'GET',3));setLive(value);
      setTags(Object.entries(value.element.tags??{}).map(([key,v])=>({key,value:v})));setPosition(value.element.type==='node'?[value.element.lon,value.element.lat]:undefined);
      setNodes(value.nodes.map(n=>({ref:n.id,coordinate:n.coordinate})));setVertex(0);setInserting(false);setRemove(false);}
    catch(e){setError(e instanceof Error?e.message:String(e));setLive(undefined);}finally{setBusy(false);}},[]);
  useEffect(()=>{if(initial)void load(initial);},[initial?.type,initial?.id]);
  const element=live?.element;
  const tagChanges=useMemo(()=>{if(!element)return {};const before=element.tags??{},after=Object.fromEntries(tags.filter(r=>r.key.trim()).map(r=>[r.key.trim(),r.value]));
    const changes:Record<string,string|null>={};for(const [k,v] of Object.entries(after))if(before[k]!==v)changes[k]=v===''?null:v;for(const k of Object.keys(before))if(!(k in after))changes[k]=null;return changes;},[element,tags]);
  const moved=element?.type==='node'&&position&&(position[0]!==element.lon||position[1]!==element.lat);
  const reshaped=element?.type==='way'&&(nodes.length!==element.nodes.length||nodes.some((n,i)=>n.ref!==element.nodes[i]||n.moved));
  const sources:PathSource[]=[...SOURCE_CHOICES.filter(s=>sourceIds.includes(s.sourceId)).map(({label:_label,...s})=>({...s,permission:'ALLOWED' as const,recordedAt:new Date().toISOString()})),
    ...(authoring.sources??[authoring.source]).filter(s=>sourceIds.includes(s.sourceId))];
  const propose=()=>{if(!element)return;setBusy(true);setError(undefined);
    void (async()=>{const body=OsmEditRequestSchema.parse({mutationId:crypto.randomUUID(),kind:remove?'DELETE':'MODIFY',element:{type:element.type,id:element.id,baselineVersion:element.version},
      tagChanges:remove?{}:tagChanges,...(!remove&&(moved||reshaped)?{geometry:moved?{position}:{nodes:nodes.map(n=>n.ref!==undefined?{ref:n.ref,...(n.moved?{coordinate:n.coordinate}:{})}:{coordinate:n.coordinate})}}:{}),
      sources,notes,...(subject?{subject}:{})});
      onProposed(OsmObjectEditSchema.parse(await osmRequest('osm/contributions',body,'POST',2)));})().catch(e=>setError(e instanceof Error?e.message:String(e))).finally(()=>setBusy(false));};
  const field=(key:string)=>{const kind=KNOWN[key],row=tags.find(r=>r.key===key),set=(value:string|undefined)=>setTags(rows=>value===undefined||value===''?rows.filter(r=>r.key!==key):
    rows.some(r=>r.key===key)?rows.map(r=>r.key===key?{key,value}:r):[...rows,{key,value}]);
    return <label key={key}>{key}{kind==='text'?<Input value={row?.value??''} maxLength={255} onChange={e=>set(e.target.value)}/>:kind==='number'?
      <InputNumber style={{width:'100%'}} min={0} value={row?Number(row.value):null} onChange={v=>set(v===null?undefined:String(v))}/>:
      <Select allowClear style={{width:'100%'}} value={row?.value} placeholder={t('Not set')} options={[...new Set([...(kind as readonly string[]),...(row?[row.value]:[])])].map(v=>({value:v,label:v.replaceAll('_',' ')}))} onChange={v=>set(v)}/>}</label>;};
  const center:[number,number]=position??nodes[0]?.coordinate??[-9,38.5];
  const changed=remove||Object.keys(tagChanges).length>0||moved||reshaped;
  return <Card size="small" title={t('Edit an existing OSM object')}><Space direction="vertical" style={{width:'100%'}}>
    <Typography.Text>{t('Paste an openstreetmap.org link or type node/123 or way/456.')}</Typography.Text>
    <Space.Compact style={{width:'100%'}}><Input aria-label={t('OSM object')} value={reference} placeholder="way/123456" onChange={e=>setReference(e.target.value)}
      onPressEnter={()=>{const target=parseOsmObjectReference(reference);if(target)void load(target);}}/>
      <Button loading={busy} disabled={!parseOsmObjectReference(reference)} onClick={()=>void load(parseOsmObjectReference(reference)!)}>{t('Open')}</Button></Space.Compact>
    {error?<Alert type="error" message={tm(error)}/>:null}
    {live&&element?<>
      <Typography.Text strong>{live.title}</Typography.Text>
      <Space wrap><Tag>{t('Version')} {element.version}</Tag>{live.relations?<Tag color="orange">{t('In {count} relations',{count:live.relations})}</Tag>:null}
        {live.ways?<Tag color="orange">{t('Part of {count} ways',{count:live.ways})}</Tag>:null}
        <a href={`${live.origin}/${element.type}/${element.id}`} target="_blank" rel="noreferrer">{t('View on OpenStreetMap')}</a></Space>
      {live.pending.length?<Alert type="info" message={t('This object already has an open RockDev edit. Review it before proposing another.')}/>:null}
      {cap.canReview?<label className="osm-delete-toggle"><Switch checked={remove} onChange={setRemove}/> {t(element.type==='node'?'Delete this node':'Delete this way')}</label>:null}
      {remove?<Alert type="warning" message={t('Deleting removes the object from OpenStreetMap for everyone. Untagged nodes only this way uses are removed with it.')}/>:<>
        <Typography.Text strong>{t('Common facts')}</Typography.Text>
        <div className="osm-edit-fields">{Object.keys(KNOWN).filter(k=>tags.some(r=>r.key===k)||(element.type==='way'?['name','highway','sac_scale','surface','trail_visibility','access','foot','width','step_count']:['name','access','amenity','barrier','natural','climbing','sport']).includes(k)).map(field)}</div>
        <Typography.Text strong>{t('All tags')}</Typography.Text>
        <Table size="small" pagination={false} rowKey={(_r,i)=>String(i)} dataSource={tags} columns={[
          {title:t('Key'),render:(_v,_r,i)=><Input aria-label={t('Tag key')} value={tags[i]!.key} maxLength={255} onChange={e=>setTags(rows=>rows.map((r,j)=>j===i?{...r,key:e.target.value}:r))}/>},
          {title:t('Value'),render:(_v,_r,i)=><Input aria-label={t('Tag value')} value={tags[i]!.value} maxLength={255} onChange={e=>setTags(rows=>rows.map((r,j)=>j===i?{...r,value:e.target.value}:r))}/>},
          {title:'',width:40,render:(_v,_r,i)=><Button type="text" aria-label={t('Remove tag')} icon={<Trash2 size={14}/>} onClick={()=>setTags(rows=>rows.filter((_r,j)=>j!==i))}/>}]}/>
        <Button onClick={()=>setTags(rows=>[...rows,{key:'',value:''}])}>{t('Add tag')}</Button>
        {element.type==='node'?<><Typography.Text strong>{t('Position')}</Typography.Text><Typography.Text type="secondary">{t('Tap the map to move this point.')}</Typography.Text>
          <ApproachMap online center={center} endpoints={position?[{id:'osm-node',name:'OSM node',coordinate:position}]:[]} onPick={coordinate=>setPosition(coordinate)}/></>:<>
          <Typography.Text strong>{t('Geometry')}</Typography.Text><Typography.Text type="secondary">{t('Drag points to move them. Choose a point to remove it or to insert a new point after it.')}</Typography.Text>
          <ApproachMap online center={center} free drawing={{sections:[{mode:'FREE',coordinates:nodes.map(n=>n.coordinate)}],anchors:[]}}
            onPick={coordinate=>{if(!inserting)return;setNodes(all=>[...all.slice(0,vertex+1),{coordinate},...all.slice(vertex+1)]);setVertex(vertex+1);setInserting(false);}}
            onDrag={(_section,index,coordinate)=>setNodes(all=>all.map((n,i)=>i===index?{...n,coordinate,moved:true}:n))}/>
          <Space wrap><Select aria-label={t('Selected point')} value={vertex} onChange={setVertex} options={nodes.map((n,i)=>({value:i,label:`${t('Point {number}',{number:i+1})}${n.ref?'':' · '+t('new')}`}))}/>
            <Button type={inserting?'primary':'default'} onClick={()=>setInserting(!inserting)}>{t(inserting?'Cancel insert':'Insert after point')}</Button>
            <Button disabled={nodes.length<=2} onClick={()=>{setNodes(all=>all.filter((_n,i)=>i!==vertex));setVertex(v=>Math.max(0,v-1));}}>{t('Remove point')}</Button>
            <Button disabled={!reshaped} onClick={()=>setNodes(live.nodes.map(n=>({ref:n.id,coordinate:n.coordinate})))}>{t('Reset geometry')}</Button></Space>
          {inserting?<Typography.Text role="status">{t('Click the map to insert the next point.')}</Typography.Text>:null}</>}
      </>}
      <label>{t('Where do these facts come from?')}<Select mode="multiple" style={{width:'100%'}} value={sourceIds} onChange={setSourceIds}
        options={[...SOURCE_CHOICES.map(s=>({value:s.sourceId,label:t(s.label)})),...(authoring.sources??[authoring.source]).map(s=>({value:s.sourceId,label:`${s.sourceId} · ${s.edition}`}))]}/></label>
      <label>{t('Notes for the reviewer')}<Input.TextArea value={notes} maxLength={2000} onChange={e=>setNotes(e.target.value)}/></label>
      <Button type="primary" disabled={!canEdit||busy||!changed||!sources.length} loading={busy} onClick={propose}>{t(remove?'Propose deleting this object':'Propose these changes')}</Button>
    </>:null}
  </Space></Card>;
}

/** Review, approval and publishing of one edit of an existing OSM object. */
export function OsmEditReview({id,cap,account,onChanged}:{id:string;cap:OsmCapabilities;account:OsmAccount|undefined;onChanged?:()=>void}){
  const {t,tm}=useLanguage(),[current,setCurrent]=useState<OsmObjectEdit>(),[comment,setComment]=useState(''),[release,setRelease]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState<string>(),[busy,setBusy]=useState(false);
  const request=(path:string,body?:unknown)=>osmRequest('osm/contributions/'+id+path,body,body===undefined?'GET':'POST',2);
  const reload=useCallback(async()=>{const value=OsmObjectEditSchema.parse(await request(''));setCurrent(value);setComment(c=>c||value.review?.comment||'');},[id]);
  const attempt=(action:()=>Promise<unknown>)=>{setError(undefined);setBusy(true);void action().then(()=>onChanged?.()).catch(e=>setError(e instanceof Error?e.message:String(e))).finally(()=>setBusy(false));};
  useEffect(()=>{setCurrent(undefined);attempt(reload);},[id]);
  const update=(raw:unknown)=>setCurrent(OsmObjectEditSchema.parse(raw));
  if(!current)return error?<Alert type="error" message={tm(error)}/>:<Typography.Text>{t('Loading…')}</Typography.Text>;
  const review=current.review,editable=!['PUBLISHING','UNCERTAIN','PUBLISHED'].includes(current.state),r=current.request;
  const target=review?.baseline.find(e=>e.type===r.element.type&&e.id===r.element.id) as OsmElement|undefined;
  return <Card size="small" title={current.title}><Space direction="vertical" style={{width:'100%'}}>
    {error?<Alert type="warning" message={tm(error)}/>:null}
    <Steps size="small" current={current.state==='PUBLISHED'?3:['APPROVED','PUBLISHING','UNCERTAIN'].includes(current.state)?2:review?1:0}
      status={['CHANGES_REQUESTED','UNCERTAIN'].includes(current.state)?'error':'process'} items={[{title:t('Saved in Rockdev')},{title:t('Exact changes reviewed')},{title:t('Approved')},{title:t('Published to OSM')}]}/>
    <Tag>{t(current.state)}</Tag>{current.issues.map((issue,i)=><Alert key={i} type="info" message={tm(issue)}/>)}
    {r.kind==='DELETE'?<Alert type="warning" message={t('Deletes {type} {id} from OpenStreetMap.',{type:r.element.type,id:r.element.id})}/>:null}
    {Object.keys(r.tagChanges).length?<Table size="small" pagination={false} rowKey="key" columns={[{title:t('Tag'),dataIndex:'key'},{title:t('Before'),dataIndex:'before'},{title:t('After'),dataIndex:'after'}]}
      dataSource={Object.entries(r.tagChanges).map(([key,after])=>({key,before:target?.tags?.[key]??'—',after:after??t('removed')}))}/>:null}
    {r.geometry?<Typography.Text>{r.geometry.position?t('Moves the point.'):t('Changes the way geometry: {count} points.',{count:r.geometry.nodes?.length??0})}</Typography.Text>:null}
    {r.notes?<Typography.Paragraph type="secondary">{r.notes}</Typography.Paragraph>:null}
    <Typography.Text>{t('Sources')}: {r.sources.map(s=>`${s.sourceId} (${s.edition})`).join('; ')}</Typography.Text>
    {review?<details><summary>{t('Download exact OSM changes for an external editor')}</summary><Typography.Text type="secondary">{t('Reviewed against version {version}.',{version:target?.version??r.element.baselineVersion})}</Typography.Text>
      <pre className="osm-diff-preview">{review.diffXml.slice(0,4000)}</pre></details>:null}
    {cap.canReview&&editable?<><Input.TextArea aria-label={t('Changeset comment')} placeholder={t('Describe what was surveyed and changed')} maxLength={255} value={comment} onChange={e=>setComment(e.target.value)}/>
      <Checkbox checked={release} onChange={e=>setRelease(e.target.checked)}>{t('I may publicly release these surveyed facts and geometry under the OSM contributor terms.')}</Checkbox>
      <Button disabled={busy||!release||comment.trim().length<10} onClick={()=>attempt(async()=>update(await request('/prepare',{expectedRevision:current.revision,comment,publicRelease:true})))}>{t(review?'Refresh exact changes':'Prepare exact changes')}</Button>
      {review?<Button disabled={busy||!release||comment!==review.comment||current.state!=='READY'} onClick={()=>attempt(async()=>update(await request('/approve',{expectedRevision:current.revision,approvalSha256:review.approvalSha256})))}>{t('Approve reviewed changes')}</Button>:null}
      <Input placeholder={t('Changes requested')} value={message} onChange={e=>setMessage(e.target.value)}/><Button disabled={busy||!message.trim()} onClick={()=>attempt(async()=>update(await request('/request-changes',{expectedRevision:current.revision,message})))}>{t('Request changes')}</Button></>:null}
    {review&&cap.canPublish&&current.state==='APPROVED'?<Button type="primary" disabled={busy||!account?.connected||!cap.publishingEnabled} onClick={()=>themedConfirm({title:t('Publish these reviewed changes to OpenStreetMap?'),content:`${account?.displayName??''} · ${cap.origin}`,
      onOk:async()=>{update(await request('/publish',{expectedRevision:current.revision,approvalSha256:review.approvalSha256}));onChanged?.();}})}>{t('Publish to OSM')}</Button>:null}
    {review&&cap.canPublish&&['PUBLISHING','UNCERTAIN'].includes(current.state)?<Button disabled={busy} onClick={()=>attempt(async()=>update(await request('/reconcile',{expectedRevision:current.revision,approvalSha256:review.approvalSha256})))}>{t('Reconcile upload outcome')}</Button>:null}
    {current.changesetId?<a target="_blank" rel="noreferrer" href={`${current.origin}/changeset/${current.changesetId}`}>{t('View OSM changeset')} {current.changesetId}</a>:null}
  </Space></Card>;
}
