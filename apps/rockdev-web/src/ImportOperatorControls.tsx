import {useEffect,useMemo,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Form,Input,Popconfirm,Select,Space,Spin,Typography} from 'antd';
import {z} from 'zod';
import {ImportsError,jsonBody,readImports} from './imports-api.js';
import type {ProviderSettings,ProviderAccount} from './import-provider-settings.js';
import {useImportData} from './use-import-data.js';
import {useLanguage} from './language.js';
import {WorkflowSection} from './WorkflowSurface.js';

const automation=z.object({state:z.enum(['active','suspended']),revision:z.number().int().positive()});
const channels=z.object({email:z.boolean(),whatsapp:z.boolean()});
const accountId=z.object({id:z.string().uuid()});
const testResult=z.object({testId:z.string().uuid(),state:z.string(),errorCode:z.string().nullable()});
const providers=['openai','anthropic','google','xai','deepseek','qwen','mistral','meta','kimi','cohere','zai','minimax','compatible'];
const subscriptions=['openai','anthropic','google','xai'];
const stale='These settings changed. Reload to see the current values.';
function message(e:unknown){
  if(e instanceof ImportsError){
    if(e.code==='replacement_account_unavailable')return 'Reconnect and verify the replacement account before switching.';
    if(e.code==='replacement_account_incompatible')return 'Choose an account with the same provider, access type and endpoint.';
    if(e.code==='replacement_model_check_required')return 'Verify each preferred model configuration on the replacement account first.';
    if(e.code==='connection_credential_not_managed'||e.code==='connection_credential_shared')return 'This credential is shared or managed externally. Disable the account to stop using it.';
    if(e.status===409)return stale;
  }
  return 'Could not save settings.';
}

export function ImportAutomation({canOperate,onChanged}:{canOperate:boolean;onChanged:()=>void}){
  const {t,tm}=useLanguage(),[refresh,setRefresh]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const data=useImportData('/automation-control',automation,refresh);
  const current=data?.data,paused=current?.state==='suspended';
  async function change(){
    if(!canOperate||!current||busy)return;
    setBusy(true);setError('');
    try{await readImports('/automation-control',automation,jsonBody('POST',{requestId:crypto.randomUUID(),expectedRevision:current.revision,action:paused?'continue':'suspend'}));onChanged();}
    catch(e){setError(message(e));}finally{setBusy(false);setRefresh(n=>n+1);}
  }
  return <WorkflowSection title={t('Global import processing')}>
    {current?<Space wrap><Typography.Text strong role="status">{t(paused?'Import processing is paused':'Import processing is active')}</Typography.Text>
      {canOperate?<Popconfirm title={t(paused?'Resume processing for all sources?':'Pause processing for all sources?')} onConfirm={change} okText={t('Confirm')} cancelText={t('Cancel')}>
        <Button loading={busy}>{t(paused?'Resume processing':'Pause processing')}</Button></Popconfirm>:null}</Space>:data?.error?null:<Spin/>}
    {error||data?.error?<Alert type="error" message={tm(error||'Unable to load source information.')} action={<Button onClick={()=>{setError('');setRefresh(n=>n+1);}}>{t('Reload')}</Button>}/>:null}
  </WorkflowSection>;
}

export function ImportNotices({account}:{account?:string}){
  const {t,tm}=useLanguage(),path=account?'/agent-connections/'+account+'/notifications':'/notification-preferences/ai-agent-unavailable';
  const [refresh,setRefresh]=useState(0),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const result=useImportData(path,channels,refresh),[saved,setSaved]=useState<z.infer<typeof channels>>();
  const current=saved??result?.data;
  async function change(key:'email'|'whatsapp',checked:boolean){
    if(!current||busy)return;
    setBusy(true);setError('');
    try{setSaved(await readImports(path,channels,jsonBody('PUT',{...current,[key]:checked,expected:current})));}
    catch(e){setError(message(e));}finally{setBusy(false);}
  }
  return <Space direction="vertical" size={4}><Typography.Text>{t(account?'Notify me when this account needs sign-in':'Notify me when no provider account can process a task')}</Typography.Text>
    <Space><Checkbox disabled={!current||busy} checked={!!current?.email} onChange={e=>void change('email',e.target.checked)}>{t('Email')}</Checkbox>
      <Checkbox disabled={!current||busy} checked={!!current?.whatsapp} onChange={e=>void change('whatsapp',e.target.checked)}>WhatsApp</Checkbox></Space>
    {error||result?.error?<Alert type="error" message={tm(error||'Unable to load source information.')} action={<Button onClick={()=>{setSaved(undefined);setError('');setRefresh(n=>n+1);}}>{t('Reload')}</Button>}/>:null}
  </Space>;
}

export function AddImportAccount({revision,onAdded,onCancel,onReload}:{revision:number;onAdded:(id:string)=>void;onCancel:()=>void;onReload:()=>void}){
  const {t,tm}=useLanguage(),[provider,setProvider]=useState('openai'),[access,setAccess]=useState<'subscription'|'api'>('subscription');
  const [name,setName]=useState(''),[email,setEmail]=useState(''),[secret,setSecret]=useState(''),[endpoint,setEndpoint]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const requestId=useMemo(()=>crypto.randomUUID(),[name,email,secret,endpoint,access,provider]);
  const api=access==='api',compatible=provider==='compatible';
  async function save(){
    if(busy)return;
    setBusy(true);setError('');
    try{
      const saved=await readImports('/agent-connections',accountId,jsonBody('POST',{requestId,expectedRevision:revision,name:name.trim(),provider,accessType:access,
        ...(api&&secret?{apiKey:secret,accountEmail:email.trim()}:{}),...(api&&endpoint?{endpoint:endpoint.trim()}: {})}));
      setSecret('');onAdded(saved.id);
    }catch(e){setError(message(e));}finally{setBusy(false);}
  }
  return <Form layout="vertical" disabled={busy} onFinish={()=>void save()}>
    <Form.Item label={t('Account name')}><Input aria-label={t('Account name')} value={name} maxLength={120} onChange={e=>setName(e.target.value)}/></Form.Item>
    <Form.Item label={t('Provider')}><Select aria-label={t('Provider')} value={provider} options={providers.map(value=>({value,label:value}))}
      onChange={v=>{setProvider(v);setSecret('');setEndpoint('');if(!subscriptions.includes(v))setAccess('api');}}/></Form.Item>
    <Form.Item label={t('Access type')}><Select aria-label={t('Access type')} value={access} options={[{value:'api',label:'API'},...(subscriptions.includes(provider)?[{value:'subscription',label:t('Subscription')}]:[])]}
      onChange={v=>{setAccess(v);setSecret('');setEndpoint('');}}/></Form.Item>
    {api?<><Form.Item label={t('Account email')}><Input aria-label={t('Account email')} type="email" autoComplete="off" maxLength={254} value={email} onChange={e=>setEmail(e.target.value)}/></Form.Item>
      <Form.Item label={t('API credential')}><Input.Password aria-label={t('API credential')} autoComplete="new-password" maxLength={16384} value={secret} onChange={e=>setSecret(e.target.value)}/></Form.Item>
      <Form.Item label={t('API endpoint')}><Input aria-label={t('API endpoint')} type="url" maxLength={1000} value={endpoint} onChange={e=>setEndpoint(e.target.value)}/></Form.Item></>:null}
    {error?<Alert type="error" message={tm(error)} action={error===stale?<Button onClick={onReload}>{t('Reload')}</Button>:null}/>:null}
    <Space><Button type="primary" htmlType="submit" loading={busy} disabled={!name.trim()||(api&&(!compatible&&!secret||!!secret&&!email.trim()||compatible&&!endpoint.trim()))}>{t('Add provider account')}</Button>
      <Button onClick={()=>{setSecret('');onCancel();}}>{t('Cancel')}</Button></Space>
  </Form>;
}

function VerifyAccount({account,data,onVerified}:{account:ProviderAccount;data:ProviderSettings;onVerified:()=>void}){
  const {t,tm}=useLanguage(),[model,setModel]=useState(''),[option,setOption]=useState<string>(),[test,setTest]=useState<z.infer<typeof testResult>>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const retry=useRef<{model:string;option:string|undefined;id:string}|undefined>(undefined);
  const options=data.options.filter(v=>v.provider===account.provider&&v.accessType===account.accessType);
  const [attempt,setAttempt]=useState(0),pending=test&&['queued','running'].includes(test.state);
  useEffect(()=>{
    if(!test||!pending)return;
    const controller=new AbortController(),id=test.testId;let timer:ReturnType<typeof setTimeout>,delay=3000;
    async function poll(){
      try{
        const next=await readImports('/agent-connections/'+account.id+'/tests/'+id,testResult,{signal:controller.signal});
        if(controller.signal.aborted)return;
        setTest(next);setError('');
        if(['queued','running'].includes(next.state)){delay=Math.min(60000,delay*2);timer=setTimeout(()=>void poll(),delay);}
        else if(next.state==='succeeded')onVerified();
      }catch{if(!controller.signal.aborted)setError('Could not check verification progress.');}
    }
    timer=setTimeout(()=>void poll(),delay);return ()=>{controller.abort();clearTimeout(timer);};
  },[account.id,test?.testId,pending,attempt,onVerified]);
  async function verify(){
    if(!model.trim()||busy||pending)return;
    setBusy(true);setError('');
    if(retry.current?.model!==model||retry.current?.option!==option)retry.current={model,option,id:crypto.randomUUID()};
    try{setTest(await readImports('/agent-connections/'+account.id+'/test',testResult,jsonBody('POST',{requestId:retry.current.id,model:model.trim(),
      reasoningSettings:options.find(v=>v.id===option)?.reasoningSettings??{},needsVision:true})));retry.current=undefined;}catch{setError('Could not start model verification.');}finally{setBusy(false);}
  }
  return <Space direction="vertical" size={4}>
    <Form layout="vertical" disabled={busy||!!pending} onFinish={()=>void verify()}>
      {options.length?<Form.Item label={t('Saved model configuration')}><Select allowClear aria-label={t('Saved model configuration')} value={option}
        options={options.map(v=>({value:v.id,label:[v.model,...v.reasoning,...v.preferences].join(' · ')}))}
        onChange={v=>{setOption(v);setModel(options.find(o=>o.id===v)?.model??'');}}/></Form.Item>:null}
      <Form.Item label={t('Model to verify')}><Input aria-label={t('Model to verify')} value={model} maxLength={160} onChange={e=>{setModel(e.target.value);setOption(undefined);}}/></Form.Item>
      <Button htmlType="submit" disabled={!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(model.trim())} loading={busy}>{t('Verify model access')}</Button>
    </Form>
    {test?<Typography.Text role="status">{t('Model verification')} · {t(test.state)}{test.errorCode?' · '+test.errorCode.replace(/_/g,' '):''}</Typography.Text>:null}
    {error?<Alert type="error" message={tm(error)} action={pending?<Button onClick={()=>setAttempt(n=>n+1)}>{t('Refresh')}</Button>:null}/>:null}
  </Space>;
}

export function ImportAccountControls({account,data,onChanged}:{account:ProviderAccount;data:ProviderSettings;onChanged:()=>void}){
  const {t,tm}=useLanguage(),[replacement,setReplacement]=useState<string>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const path='/agent-connections/'+account.id,enabled=account.enabled??account.state!=='disabled';
  const others=data.accounts.filter(v=>v.id!==account.id&&v.provider===account.provider&&v.accessType===account.accessType&&(v.enabled??v.state!=='disabled'));
  async function apply(method:string,suffix:string,body:Record<string,unknown>){
    setBusy(true);setError('');
    try{await readImports(path+suffix,accountId,jsonBody(method,{expectedRevision:data.revision,...body}));onChanged();}
    catch(e){setError(message(e));}finally{setBusy(false);}
  }
  return <Space direction="vertical">
    <Space wrap><Button disabled={busy} onClick={()=>void apply('PATCH','',{enabled:!enabled})}>{t(enabled?'Disable account':'Enable account')}</Button>
      <Popconfirm title={t('Remove this provider account?')} onConfirm={()=>apply('DELETE','',{confirmConnectionId:account.id})} okText={t('Remove')} cancelText={t('Cancel')}>
        <Button danger disabled={busy}>{t('Remove account')}</Button></Popconfirm></Space>
    <VerifyAccount account={account} data={data} onVerified={onChanged}/>
    <Form.Item label={t('Replace provider account')}><Space direction="vertical">
      <Typography.Text type="secondary">{t('Add an account with the new credentials and verify its models. Switching moves its routing preferences and disables the old account.')}</Typography.Text>
      <Select aria-label={t('Replacement account')} placeholder={t('Replacement account')} value={replacement} disabled={busy} options={others.map(v=>({value:v.id,label:v.name}))} onChange={setReplacement}/>
      <Popconfirm title={t('Switch routing to this replacement?')} okText={t('Confirm')} cancelText={t('Cancel')} onConfirm={()=>apply('POST','/replace',{replacementId:replacement})}>
        <Button disabled={!replacement||busy}>{t('Use replacement account')}</Button></Popconfirm>
    </Space></Form.Item>
    <ImportNotices account={account.id}/>
    {error?<Alert type="error" message={tm(error)} action={error===stale?<Button onClick={onChanged}>{t('Reload')}</Button>:null}/>:null}
  </Space>;
}
