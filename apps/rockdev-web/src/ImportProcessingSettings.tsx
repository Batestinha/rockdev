import {useEffect,useState} from 'react';
import {Alert,Button,Form,Input,List,Select,Space,Spin,Typography} from 'antd';
import {ArrowDown,ArrowUp,Trash2} from 'lucide-react';
import {z} from 'zod';
import {ImportsError,jsonBody,readImports} from './imports-api.js';
import {useLanguage} from './language.js';
import {WorkflowSection} from './WorkflowSurface.js';
import {ImportSettings} from './ImportSettings.js';

const account=z.object({id:z.string().uuid(),name:z.string(),provider:z.string(),accessType:z.enum(['subscription','api']),state:z.string()});
const option=z.object({id:z.string(),model:z.string(),provider:z.string(),accessType:z.string(),host:z.string().nullable(),
  preferences:z.array(z.string()),reasoning:z.array(z.string())});
const task=z.object({task:z.string(),primary:z.array(z.string()),backups:z.array(z.string())});
const settings=z.object({revision:z.number().int().positive(),accounts:z.array(account),options:z.array(option),tasks:z.array(task)});
const session=z.object({state:z.string(),sessionId:z.string().uuid().nullable(),verificationUri:z.string().url().nullable(),
  userCode:z.string().nullable(),needsCode:z.boolean(),errorCode:z.string().nullable()});
const taskLabels:Record<string,string>={topo_extraction:'Read topos',topo_verification:'Verify topos',topo_escalation:'Resolve topo doubts',
  runtime_review:'Review extracted information',candidate_review:'Review candidates',fact_correction:'Correct readings',
  parser_repair:'Repair parsers',targeted_repair:'Repair an extraction'};
const states:Record<string,string>={disabled:'Disabled',reauth_required:'Sign-in required',not_connected:'Not connected',connected:'Connected',
  available:'Connected',verification_pending:'Verification pending',verification_failed:'Verification failed'};
const waiting=(state:string)=>['queued','running','awaiting_user'].includes(state);

function ProviderSignIn({id,onClose}:{id:string;onClose:()=>void}) {
  const {t}=useLanguage(),path='/agent-connections/'+id+'/login';
  const [status,setStatus]=useState<z.infer<typeof session>>(),[code,setCode]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const next=await readImports(path,session,{signal:controller.signal});
        if(controller.signal.aborted)return;
        setStatus(next);setError('');
        if(waiting(next.state))timer=setTimeout(()=>void check(),5000);
      } catch {if(!controller.signal.aborted)setError('Could not check sign-in progress.');}
    }
    void check();
    return ()=>{controller.abort();clearTimeout(timer);};
  },[path,attempt]);
  async function submit(action:'start'|'code'|'cancel') {
    if(busy)return;
    setBusy(true);setError('');
    const target=action==='start'?path:action==='code'?path+'/code':path+'/'+status?.sessionId+'/cancel';
    try {
      await readImports(target,z.object({state:z.string()}),jsonBody('POST',action==='code'?{code}:{}));
      setCode('');setAttempt(n=>n+1);
    } catch {setError('Could not update the provider sign-in.');} finally {setBusy(false);}
  }
  const uri=status?.verificationUri?.startsWith('https://')?status.verificationUri:null;
  return <Space direction="vertical" className="workspace-panel-content">
    {error?<Alert type="error" message={t(error)} action={<Button onClick={()=>setAttempt(n=>n+1)}>{t('Refresh')}</Button>}/>:null}
    {!status&&!error?<Spin/>:null}
    {status&&waiting(status.state)?<>
      <Typography.Text role="status">{t(uri?'Complete sign-in with the provider.':'Waiting for the provider sign-in page.')}</Typography.Text>
      {uri?<a href={uri} target="_blank" rel="noopener noreferrer">{t('Open provider sign-in')}</a>:null}
      {status.userCode?<Typography.Text copyable>{status.userCode}</Typography.Text>:null}
      {status.needsCode?<Form layout="vertical" onFinish={()=>void submit('code')}><Form.Item label={t('Provider authorization code')}>
        <Input.Password aria-label={t('Provider authorization code')} autoComplete="off" maxLength={4096} value={code} onChange={e=>setCode(e.target.value)}/></Form.Item>
        <Button htmlType="submit" disabled={!code} loading={busy}>{t('Complete sign-in')}</Button></Form>:null}
      {status.sessionId?<Button onClick={()=>void submit('cancel')} loading={busy}>{t('Cancel sign-in')}</Button>:null}
    </>:status?<><Typography.Text role="status">{t(status.state==='connected'?'Provider sign-in complete.':status.state==='failed'?'Provider sign-in failed.':status.state==='cancelled'?'Sign-in cancelled.':'Sign in using this provider account.')}</Typography.Text>
      <Button onClick={()=>void submit('start')} loading={busy}>{t(status.state==='connected'?'Sign in again':'Start sign-in')}</Button></>:null}
    <Button type="text" onClick={onClose}>{t('Close')}</Button>
  </Space>;
}

function BackupModels({data,onRevision,onReload}:{data:z.infer<typeof settings>;onRevision:(revision:number,task:string,values:string[])=>void;onReload:()=>void}) {
  const {t}=useLanguage();
  const [selected,setSelected]=useState(data.tasks.find(v=>v.primary.length)?.task??data.tasks[0]?.task);
  const [drafts,setDrafts]=useState<Record<string,string[]>>({}),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[conflict,setConflict]=useState(false);
  const policy=data.tasks.find(v=>v.task===selected);
  if(!policy)return null;
  const current=policy,backups=drafts[current.task]??current.backups;
  const label=(id:string)=>{
    const item=data.options.find(v=>v.id===id);
    return item?[item.model,item.provider,item.accessType==='api'?'API':t('Subscription'),item.host,...item.preferences,...item.reasoning].filter(Boolean).join(' · '):id;
  };
  const available=data.options.filter(v=>!current.primary.includes(v.id)&&!backups.includes(v.id));
  const edit=(values:string[])=>{setDrafts(old=>({...old,[current.task]:values}));setMessage('');};
  async function save() {
    setBusy(true);setMessage('');
    try {
      const result=await readImports('/settings/providers/backups',z.object({revision:z.number().int().positive()}),
        jsonBody('PUT',{expectedRevision:data.revision,task:current.task,backups}));
      onRevision(result.revision,current.task,backups);setMessage('Settings saved');
    } catch(ex) {
      const stale=ex instanceof ImportsError&&ex.status===409;
      setConflict(stale);setMessage(stale?'These settings changed. Reload to see the current values.':'Could not save settings.');
    } finally {setBusy(false);}
  }
  return <WorkflowSection title={t('Backup models')} description={t('Import processing tries backups in the order shown when a primary model is unavailable.')}>
    <Form layout="vertical" onFinish={()=>void save()}>
      <Form.Item label={t('Processing task')}><Select aria-label={t('Processing task')} value={current.task} disabled={busy} onChange={v=>{setSelected(v);setMessage('');}}
        options={data.tasks.map(row=>({value:row.task,label:t(taskLabels[row.task]??row.task)}))}/></Form.Item>
      {current.primary.length?<><Typography.Text strong>{t('Primary models')}</Typography.Text>
        <List size="small" dataSource={current.primary} renderItem={id=><List.Item>{label(id)}</List.Item>}/>
        <List size="small" locale={{emptyText:t('No backup models selected')}} dataSource={backups} renderItem={(id,index)=><List.Item>
          <Space wrap><Typography.Text>{index+1}. {label(id)}</Typography.Text>
            <Button aria-label={t('Move earlier')+' · '+label(id)} icon={<ArrowUp size={14}/>} disabled={busy||index===0}
              onClick={()=>{const next=backups.slice();next.splice(index-1,0,next.splice(index,1)[0]!);edit(next);}}/>
            <Button aria-label={t('Move later')+' · '+label(id)} icon={<ArrowDown size={14}/>} disabled={busy||index===backups.length-1}
              onClick={()=>{const next=backups.slice();next.splice(index+1,0,next.splice(index,1)[0]!);edit(next);}}/>
            <Button aria-label={t('Remove backup')+' · '+label(id)} disabled={busy} icon={<Trash2 size={14}/>} onClick={()=>edit(backups.filter(v=>v!==id))}/>
          </Space></List.Item>}/>
        <Form.Item label={t('Add a backup model')}><Select showSearch optionFilterProp="label" aria-label={t('Add a backup model')} value={null}
          disabled={busy||current.primary.length+backups.length>=12||available.length===0} onChange={(id:string)=>edit([...backups,id])}
          options={available.map(v=>({value:v.id,label:label(v.id)}))}/></Form.Item>
        <Button htmlType="submit" loading={busy} disabled={conflict||JSON.stringify(backups)===JSON.stringify(current.backups)}>{t('Save backup order')}</Button>
      </>:<Typography.Text>{t('A primary model must be commissioned for this task first.')}</Typography.Text>}
      {message?<div role="status">{t(message)}</div>:null}
      {conflict?<Button onClick={onReload}>{t('Reload')}</Button>:null}
    </Form>
  </WorkflowSection>;
}

export function ImportProcessingSettings({active}:{active:boolean}) {
  const {t}=useLanguage(),[data,setData]=useState<z.infer<typeof settings>>(),[error,setError]=useState(false);
  const [selected,setSelected]=useState<string>(),[reload,setReload]=useState(0);
  useEffect(()=>{
    if(!active)return;
    const controller=new AbortController();setError(false);setData(undefined);
    void readImports('/settings/providers',settings,{signal:controller.signal}).then(result=>{if(!controller.signal.aborted)setData(result);})
      .catch(()=>{if(!controller.signal.aborted)setError(true);});
    return ()=>controller.abort();
  },[active,reload]);
  if(!active)return null;
  return <Space direction="vertical" className="workspace-panel-content">
    <WorkflowSection title={t('New web sources')} description={t('These defaults apply when someone adds a website.')}>
      <ImportSettings active={active}/>
    </WorkflowSection>
    <WorkflowSection title={t('Import provider accounts')}>
      {error?<Alert type="error" message={t('Could not load import providers.')} action={<Button onClick={()=>setReload(n=>n+1)}>{t('Reload')}</Button>}/>:!data?<Spin/>:
        <List dataSource={data.accounts} locale={{emptyText:t('No import provider accounts')}} renderItem={row=><List.Item key={row.id}>
          <Space direction="vertical"><Space wrap><Typography.Text strong>{row.name}</Typography.Text>
            <Typography.Text type="secondary">{row.provider} · {t(states[row.state]??'Verification pending')}</Typography.Text>
            {row.accessType==='subscription'&&row.state!=='disabled'&&selected!==row.id?<Button onClick={()=>setSelected(row.id)}>{t('Manage sign-in')}</Button>:null}</Space>
            {selected===row.id?<ProviderSignIn key={row.id} id={row.id} onClose={()=>{setSelected(undefined);setReload(n=>n+1);}}/>:null}</Space>
        </List.Item>}/>}
    </WorkflowSection>
    {data?<BackupModels key={reload} data={data} onReload={()=>setReload(n=>n+1)} onRevision={(revision,task,values)=>setData(current=>current&&({...current,revision,
      tasks:current.tasks.map(p=>p.task===task?{...p,backups:values}:p)}))}/>:null}
  </Space>;
}
