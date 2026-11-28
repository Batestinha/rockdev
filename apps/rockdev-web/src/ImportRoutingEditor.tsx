import {useState} from 'react';
import {Button,Checkbox,Form,InputNumber,List,Select,Space,Typography} from 'antd';
import {ArrowDown,ArrowUp,Trash2} from 'lucide-react';
import {z} from 'zod';
import {ImportsError,jsonBody,readImports} from './imports-api.js';
import type {ProviderSettings} from './import-provider-settings.js';
import {useLanguage} from './language.js';
import {WorkflowSection} from './WorkflowSurface.js';

const labels:Record<string,string>={topo_extraction:'Read topos',topo_verification:'Verify topos',topo_escalation:'Resolve topo doubts',
  runtime_review:'Review extracted information',candidate_review:'Review candidates',fact_correction:'Correct readings',parser_repair:'Repair parsers',targeted_repair:'Repair an extraction'};
const parameters=[['explorationEvery','Work items between model trials',5,100],['maxDailyExplorations','Daily model trial limit',0,100],
  ['minIndependentCases','Minimum independent cases',8,1000],['minSources','Minimum independent sources',3,100],['halfLifeDays','Evidence half-life (days)',7,180]] as const;

function TaskRouting({data,policy,onReload}:{data:ProviderSettings;policy:ProviderSettings['tasks'][number];onReload:()=>void}){
  const {t}=useLanguage(),[primary,setPrimary]=useState(policy.primary),[backups,setBackups]=useState(policy.backups);
  const [adaptive,setAdaptive]=useState(policy.adaptive),[preferred,setPreferred]=useState(data.preferredAccountId??null);
  const [busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[conflict,setConflict]=useState(false);
  const backupChange=JSON.stringify(backups)!==JSON.stringify(policy.backups),routingChange=JSON.stringify(primary)!==JSON.stringify(policy.primary)||
    JSON.stringify(adaptive)!==JSON.stringify(policy.adaptive)||preferred!==(data.preferredAccountId??null);
  const label=(id:string)=>{
    const v=data.options.find(row=>row.id===id);return v?[v.model,v.provider,v.accessType==='api'?'API':t('Subscription'),v.host,...v.preferences,...v.reasoning].filter(Boolean).join(' · '):id;
  };
  const options=data.options.filter(v=>!primary.includes(v.id)&&!backups.includes(v.id)).map(v=>({value:v.id,label:label(v.id)}));
  function order(values:string[],set:(next:string[])=>void,first:boolean){
    function move(index:number,target:number){
      const next=values.slice();next.splice(target,0,next.splice(index,1)[0]!);set(next);
    }
    return <><Typography.Text strong>{t(first?'Primary models':'Backup models')}</Typography.Text>
      <List size="small" locale={{emptyText:t(first?'No primary models selected':'No backup models selected')}} dataSource={values} renderItem={(id,i)=><List.Item>
        <Space wrap><Typography.Text>{i+1}. {label(id)}</Typography.Text>
          <Button aria-label={t('Move earlier')+' · '+label(id)} disabled={busy||i===0} icon={<ArrowUp size={14}/>} onClick={()=>move(i,i-1)}/>
          <Button aria-label={t('Move later')+' · '+label(id)} disabled={busy||i===values.length-1} icon={<ArrowDown size={14}/>} onClick={()=>move(i,i+1)}/>
          <Button aria-label={t(first?'Remove primary':'Remove backup')+' · '+label(id)} icon={<Trash2 size={14}/>} onClick={()=>set(values.filter(v=>v!==id))}/></Space></List.Item>}/>
      <Form.Item label={t(first?'Add a primary model':'Add a backup model')}><Select value={null} showSearch optionFilterProp="label" aria-label={t(first?'Add a primary model':'Add a backup model')}
        disabled={busy||primary.length+backups.length>=12||!options.length} options={options} onChange={(id:string)=>set([...values,id])}/></Form.Item></>;
  }
  async function save(){
    if(!primary.length||busy||conflict)return;
    setBusy(true);setNotice('');
    try{
      await readImports('/settings/providers/'+(routingChange?'routing':'backups'),z.object({revision:z.number().int().positive()}),
        jsonBody('PUT',{expectedRevision:data.revision,task:policy.task,backups,...(routingChange?{primary,adaptive,preferredAccountId:preferred}:{})}));
      onReload();
    }catch(e){
      const stale=e instanceof ImportsError&&e.status===409;setConflict(stale);setNotice(stale?'These settings changed. Reload to see the current values.':'Could not save settings.');
    }finally{setBusy(false);}
  }
  return <Form layout="vertical" disabled={busy||conflict} onFinish={()=>void save()}>
    {order(primary,setPrimary,true)}{order(backups,setBackups,false)}
    <Form.Item label={t('Preferred account for all tasks')}><Select allowClear aria-label={t('Preferred account for all tasks')} value={preferred??undefined} onChange={v=>setPreferred(v??null)}
      options={data.accounts.filter(v=>v.enabled!==false||v.id===preferred).map(v=>({value:v.id,label:v.name}))}/></Form.Item>
    {adaptive?<Space direction="vertical">
      <Checkbox checked={adaptive.enabled} onChange={e=>setAdaptive({...adaptive,enabled:e.target.checked})}>{t('Use adaptive routing for this task')}</Checkbox>
      {adaptive.enabled?<><Checkbox checked={adaptive.discoverModels} onChange={e=>setAdaptive({...adaptive,discoverModels:e.target.checked})}>{t('Discover verified models')}</Checkbox>
        {parameters.map(([key,name,min,max])=><Form.Item key={key} label={t(name)}><InputNumber aria-label={t(name)} min={min} max={max} precision={0}
          value={adaptive[key]} onChange={v=>{if(v!==null)setAdaptive({...adaptive,[key]:v});}}/></Form.Item>)}</>:null}
    </Space>:null}
    <div><Button htmlType="submit" loading={busy} disabled={conflict||!primary.length||(!routingChange&&!backupChange)||routingChange&&!adaptive}>{t(routingChange?'Save routing':'Save backup order')}</Button></div>
    {notice?<div role="status">{t(notice)}</div>:null}
    {conflict?<Button disabled={false} onClick={onReload}>{t('Reload')}</Button>:null}
  </Form>;
}

export function ImportRoutingEditor({data,onReload}:{data:ProviderSettings;onReload:()=>void}){
  const {t}=useLanguage(),[selected,setSelected]=useState(data.tasks.find(v=>v.primary.length)?.task??data.tasks[0]?.task);
  const current=data.tasks.find(v=>v.task===selected);
  return <WorkflowSection title={t('Model routing')} description={t('Import processing tries backups in the order shown when a primary model is unavailable.')}>
    <Form.Item label={t('Processing task')}><Select aria-label={t('Processing task')} value={selected} onChange={setSelected}
      options={data.tasks.map(v=>({value:v.task,label:t(labels[v.task]??v.task)}))}/></Form.Item>
    {current?<TaskRouting key={current.task+'-'+data.revision} data={data} policy={current} onReload={onReload}/>:null}
  </WorkflowSection>;
}
