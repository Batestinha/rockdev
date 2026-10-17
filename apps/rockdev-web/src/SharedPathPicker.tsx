import {useEffect,useState} from 'react';
import {Button,Checkbox,Collapse,InputNumber,Select,Space,Typography} from 'antd';
import {z} from 'zod';
import {PathSegmentRecordSchema,traversePath,type PathSegmentRecord,type ApproachSection} from '@topomare/rockdev-contracts';
import {osmRequest} from './osm-api.js';
import {useLanguage} from './language.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
export function SharedPathPicker({online,onUse}:{online:boolean;onUse:(section:ApproachSection,connect:boolean)=>void}){
 const {t}=useLanguage(),offline=useRockdevOffline(),[paths,setPaths]=useState<Array<Pick<PathSegmentRecord,'metadata'|'coordinates'>>>([]),[id,setId]=useState<string>(),[from,setFrom]=useState(0),[to,setTo]=useState(100),[reverse,setReverse]=useState(false),[error,setError]=useState<string>();
 useEffect(()=>{if(online)void osmRequest('path-segments').then(v=>setPaths(z.array(PathSegmentRecordSchema).parse(v))).catch(e=>setError(String(e)));},[online]);
 useEffect(()=>{if(online||!offline.snapshot)return;const workspace=offline.snapshot.workspace;
  const sections:ApproachSection[]=[];
  if('trails' in workspace)for(const trail of workspace.trails.records)sections.push(...trail.sections??[]);
  if('access' in workspace&&workspace.access&&'approaches' in workspace.access)for(const approach of workspace.access.approaches)for(const segment of approach.segments)sections.push(...segment.sections);
  const saved=sections.flatMap(s=>s.mode==='FREE'&&s.path&&!s.traversal?[{metadata:s.path,coordinates:s.coordinates}]:[]);
  setPaths([...new Map(saved.map(s=>[s.metadata.segmentId,s])).values()]);
 },[online,offline.snapshot]);
 const path=paths.find(p=>p.metadata.segmentId===id);
 const use=(connect:boolean)=>{if(path){const fromFraction=(reverse?to:from)/100,toFraction=(reverse?from:to)/100;onUse({mode:'FREE',path:path.metadata,traversal:{fromFraction,toFraction},coordinates:traversePath(path.coordinates,{fromFraction,toFraction})},connect);}};
 return <Collapse items={[{key:'reuse',label:t('Use an existing RockDev trail section'),children:<Space direction="vertical" style={{width:'100%'}}>
  {error?<Typography.Text>{error}</Typography.Text>:null}
  {!online?<Typography.Text>{t('Showing complete sections retained in your offline workspace.')}</Typography.Text>:null}
  <Select aria-label={t('Shared trail section')} style={{width:'100%'}} value={id} onChange={setId} options={paths.map(p=>({value:p.metadata.segmentId,label:`${p.metadata.attributes.realName??t('Unnamed trail')} · ${p.metadata.segmentId.slice(0,8)} · r${p.metadata.revision}`}))}/>
  <Space><label>{t('From %')}<InputNumber min={0} max={99} value={from} onChange={v=>v!==null&&setFrom(v)}/></label><label>{t('To %')}<InputNumber min={from+1} max={100} value={to} onChange={v=>v!==null&&setTo(v)}/></label></Space>
  <Checkbox checked={reverse} onChange={e=>setReverse(e.target.checked)}>{t('Reverse direction')}</Checkbox>
  <Typography.Text>{t('This pins the selected revision. Other approaches keep their original revisions when a shared section changes.')}</Typography.Text>
  <Button disabled={!path||from>=to} onClick={()=>use(false)}>{t('Continue along selected section')}</Button>
  <Button disabled={!path||from>=to} onClick={()=>use(true)}>{t('Add an explicit off-path connector and continue')}</Button>
 </Space>}]} />;
}
