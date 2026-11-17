import {useEffect,useState} from 'react';
import {Alert,Button,Collapse,Space,Tag,Typography} from 'antd';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {z} from 'zod';
import {ClimbingSourceReviewSchema,SourceReviewFieldSchema} from '@topomare/rockexplorer/climbing/source-review';
import {RecordInformationSchema,INFORMATION_FIELDS} from '@topomare/rockexplorer/climbing/record-information';
import {ObservationBasisSchema} from '@topomare/rockexplorer/climbing/characteristic-details';
import {useLanguage} from './language.js';
const Source=z.object({binding:z.object({source_id:z.string().uuid(),source_subject_id:z.string(),withdrawn_at:z.string().nullable(),scanner_derived:z.boolean()}).passthrough(),
 claims:z.array(z.object({revisionId:z.string(),field:z.string(),value:z.unknown(),uncertain:z.boolean(),citation:z.object({pageNumber:z.number().nullable(),sourceText:z.string().nullable()})})).max(100),
 conflicts:z.array(z.object({id:z.string().uuid(),field:z.string(),currentValue:z.unknown(),incoming_value:z.unknown(),expectedLocalSha256:z.string()})).max(100)});
export function CatalogSourceDetails({recordId,online}:{recordId:string;online:boolean}){
 const {t,tm}=useLanguage(),[source,setSource]=useState<z.infer<typeof Source>|z.infer<typeof ClimbingSourceReviewSchema>|null>(null),[version,setVersion]=useState(0),[error,setError]=useState<string>(),[saving,setSaving]=useState(false);
 useEffect(()=>{if(!online)return;let active=true;const controller=new AbortController();setSource(null);
  void apiRequest(`/v1/rockdev/records/${encodeURIComponent(recordId)}/source`,{signal:controller.signal}).then(async r=>{
   if(!r.ok)throw Error(t('Could not load source details'));const body=z.object({source:z.union([ClimbingSourceReviewSchema,Source]).nullable()}).parse(await r.json());
   if(active){setSource(body.source);setError(undefined);}
  }).catch(e=>{if(active)setError(e instanceof Error?e.message:String(e));});
  return()=>{active=false;controller.abort();};
 },[recordId,online,version,t]);
 const resolve=async(id:string,choice:'LOCAL'|'INCOMING',expectedLocalSha256:string)=>{
  try{const r=await apiRequest(`/v1/rockdev/catalog-import/conflicts/${id}/resolve`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({choice,expectedLocalSha256})});
   if(!r.ok){const body=await r.json();throw Error(typeof body.message==='string'?body.message:t('Could not resolve source change'));}setVersion(v=>v+1);
  }catch(e){setError(e instanceof Error?e.message:String(e));}
 };
 const resolveShared=async(field:z.infer<typeof SourceReviewFieldSchema>,choice:'LOCAL'|'INCOMING')=>{
  if(!source||!('evidence' in source)||saving||!online)return;
  const current=source.fields.find(f=>f.field===field);if(!current)return;setSaving(true);
  try{const r=await apiRequest(`/v1/rockdev/climbing/records/${encodeURIComponent(source.id)}`,{method:'PATCH',headers:{'content-type':'application/json'},
    body:JSON.stringify({mutationId:crypto.randomUUID(),expectedRevision:source.revision,
      patch:choice==='LOCAL'?{[field]:current.currentValue}:{},reset:choice==='INCOMING'?[field]:[]})});
   if(!r.ok)throw Error(r.status===409?t('This record changed. Refresh before saving.'):t('Could not resolve source change'));
   setError(undefined);setVersion(v=>v+1);
  }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setSaving(false);}
 };
 if(!source)return error?<Alert type="warning" message={tm(error)}/>:null;
 const valueText=(value:unknown):string=>{
  if(value===null||value===undefined)return t('Not supplied');
  if(typeof value==='string'||typeof value==='number'||typeof value==='boolean')return String(value);
  if(Array.isArray(value))return value.length?value.map(valueText).join(' · '):t('Not supplied');
  const information=RecordInformationSchema.safeParse(value);
  if(information.success)return INFORMATION_FIELDS.flatMap(field=>(information.data[field]??[]).map(entry=>entry.text)).join(' · ')||t('Not supplied');
  const observations=z.object({value:z.object({observations:z.array(ObservationBasisSchema.passthrough())})}).safeParse(value);
  if(observations.success)return observations.data.value.observations.map(entry=>entry.text).join(' · ');
  const point=z.object({type:z.literal('Point'),coordinates:z.tuple([z.number(),z.number()])}).safeParse(value);
  if(point.success)return `${point.data.coordinates[1].toFixed(6)}, ${point.data.coordinates[0].toFixed(6)}`;
  const spatial=z.object({normalized:z.object({geometry:z.unknown()}).nullable()}).safeParse(value);
  if(spatial.success&&spatial.data.normalized)return valueText(spatial.data.normalized.geometry);
  const position=z.object({point:z.unknown().nullable(),footprint:z.unknown().nullable()}).safeParse(value);
  if(position.success)return position.data.point?valueText(position.data.point):position.data.footprint?t('Mapped boundary'):t('Position unknown');
  const grade=z.object({system:z.string(),value:z.string()}).safeParse(value);
  if(grade.success)return grade.data.system+' '+grade.data.value;
  const relation=z.object({targetSourceSubjectId:z.string()}).safeParse(value);
  if(relation.success)return relation.data.targetSourceSubjectId;
  const polygon=z.object({type:z.enum(['Polygon','MultiPolygon'])}).safeParse(value);
  return polygon.success?t('Mapped boundary'):t('Source evidence');
 };
 const fieldLabel=(key:string)=>t(({name:'Name',description:'Description',grade:'Grade',stage:'Stage',characteristics:'Characteristics',information:'Climbing information',spatial:'Location',location:'Location',footprint:'Boundary',spatial_observation:'Location',subject_relation:'Parent',sourceClaims:'Source evidence',unsupportedSubject:'Place type'} as Record<string,string>)[key]??key);
 if('evidence' in source)return <Collapse items={[{key:'source',label:t('Source and changes'),children:<Space direction="vertical" style={{width:'100%'}}>
  {source.sources.some(s=>s.withdrawn)?<Tag>{t('Source withdrawn · local work retained')}</Tag>:null}
  {source.sources.some(s=>s.scannerDerived)?<Tag>{t('Scanner lineage retained')}</Tag>:null}
  {error?<Alert type="warning" message={tm(error)}/>:null}
  {source.fields.map(field=><Space direction="vertical" key={field.field}>
   <Typography.Text strong>{fieldLabel(field.field)}{field.corrected?` · ${t('Local value')}`:''}</Typography.Text>
   <Typography.Text>{t('Local value')}: {valueText(field.currentValue)}</Typography.Text>
   <Typography.Text>{t('Source value')}: {valueText(field.sourceValue)}</Typography.Text>
   {field.conflictingSources?<Tag>{t('Sources disagree')}</Tag>:null}
   <Space><Button disabled={!online||saving} onClick={()=>void resolveShared(field.field,'LOCAL')}>{t('Keep local')}</Button>
    <Button disabled={!online||saving||!field.corrected} onClick={()=>void resolveShared(field.field,'INCOMING')}>{t('Use source')}</Button></Space>
  </Space>)}
  {source.evidence.facts.map(({fact})=><Space direction="vertical" key={fact.revisionId} size={0}>
   <Typography.Text strong>{fieldLabel(fact.field)}{fact.uncertain?` · ${t('Uncertain')}`:''}</Typography.Text>
   <Typography.Text>{valueText(fact.value)}</Typography.Text>
   {fact.citation.pageNumber!==null?<Typography.Text type="secondary">{t('Page {number}',{number:fact.citation.pageNumber})}</Typography.Text>:null}
   {fact.citation.sourceText?<Typography.Paragraph type="secondary" ellipsis={{rows:3,expandable:true}}>{fact.citation.sourceText}</Typography.Paragraph>:null}
  </Space>)}
 </Space>}]} />;
 return <Collapse items={[{key:'source',label:t('Source and changes'),children:<Space direction="vertical" style={{width:'100%'}}>
  <Typography.Text>{source.binding.source_subject_id}</Typography.Text>
  {source.binding.withdrawn_at?<Tag>{t('Source withdrawn · local work retained')}</Tag>:null}
  {source.binding.scanner_derived?<Tag>{t('Scanner lineage retained')}</Tag>:null}
  {error?<Alert type="warning" message={tm(error)}/>:null}
  {source.conflicts.map(c=><Alert key={c.id} type="warning" message={t('Source changed: {field}',{field:fieldLabel(c.field)})} description={<Space direction="vertical">
   <Typography.Text>{t('Local value')}: {valueText(c.currentValue)}</Typography.Text>
   <Typography.Text>{t('Source value')}: {valueText(c.incoming_value)}</Typography.Text>
   <Space><Button onClick={()=>void resolve(c.id,'LOCAL',c.expectedLocalSha256)}>{t('Keep local')}</Button>
    {['name','description','location','footprint','grade'].includes(c.field)?<Button onClick={()=>void resolve(c.id,'INCOMING',c.expectedLocalSha256)}>{t('Use source')}</Button>:null}</Space>
  </Space>}/>)}
  {source.claims.map(claim=><Space direction="vertical" key={claim.revisionId} size={0}>
   <Typography.Text strong>{fieldLabel(claim.field)}{claim.uncertain?` · ${t('Uncertain')}`:''}</Typography.Text>
   <Typography.Text>{valueText(claim.value)}</Typography.Text>
   {claim.citation.pageNumber!==null?<Typography.Text type="secondary">{t('Page {number}',{number:claim.citation.pageNumber})}</Typography.Text>:null}
   {claim.citation.sourceText?<Typography.Paragraph type="secondary" ellipsis={{rows:3,expandable:true}}>{claim.citation.sourceText}</Typography.Paragraph>:null}
  </Space>)}
 </Space>}]} />;
}
