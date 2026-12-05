import {useCallback,useEffect,useState} from 'react';
import {Alert,Button,Collapse,Form,Input,List,Space,Spin,Typography} from 'antd';
import {providerSettings as settings} from './import-provider-settings.js';
import {ImportRoutingEditor} from './ImportRoutingEditor.js';
import {ImportAutomation,AddImportAccount,ImportAccountControls,ImportNotices} from './ImportOperatorControls.js';
import {z} from 'zod';
import {jsonBody,readImports} from './imports-api.js';
import {useLanguage} from './language.js';
import {WorkflowSection} from './WorkflowSurface.js';
import {ImportSettings} from './ImportSettings.js';
import {ImportProviderIdentity,ImportProviderBudget} from './ImportProviderAccount.js';
import {NativeClientUpdateBanner} from './NativeClientUpdateBanner.js';

const session=z.object({state:z.string(),sessionId:z.string().uuid().nullable(),verificationUri:z.string().url().nullable(),
  userCode:z.string().nullable(),needsCode:z.boolean(),errorCode:z.string().nullable()});
const states:Record<string,string>={disabled:'Disabled',reauth_required:'Sign-in required',not_connected:'Not connected',connected:'Connected',
  available:'Connected',verification_pending:'Verification pending',verification_failed:'Verification failed'};
const waiting=(state:string)=>['queued','running','awaiting_user'].includes(state);

function ProviderSignIn({id,onClose}:{id:string;onClose:()=>void}) {
  const {t,tm}=useLanguage(),path='/agent-connections/'+id+'/login';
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
    {error?<Alert type="error" message={tm(error)} action={<Button onClick={()=>setAttempt(n=>n+1)}>{t('Refresh')}</Button>}/>:null}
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

export function ImportProcessingSettings({active,canOperate=false}:{active:boolean;canOperate?:boolean}) {
  const {t}=useLanguage(),[data,setData]=useState<z.infer<typeof settings>>(),[error,setError]=useState(false);
  const [selected,setSelected]=useState<string>(),[reload,setReload]=useState(0);
  const [adding,setAdding]=useState(false),reloadData=useCallback(()=>setReload(n=>n+1),[]);
  useEffect(()=>{
    if(!active)return;
    const controller=new AbortController();setError(false);
    void readImports('/settings/providers',settings,{signal:controller.signal}).then(result=>{if(!controller.signal.aborted)setData(result);})
      .catch(()=>{if(!controller.signal.aborted){setError(true);setData(undefined);}});
    return ()=>controller.abort();
  },[active,reload]);
  // Read the already-authorized settings projection only while its panel
  // is active, then at most once per 15 minutes in a visible tab.
  useEffect(()=>{
    if(!active)return;
    const timer=window.setInterval(()=>{if(document.visibilityState==='visible')reloadData();},15*60*1000);
    return ()=>window.clearInterval(timer);
  },[active,reloadData]);
  if(!active)return null;
  return <Space direction="vertical" className="workspace-panel-content">
    <NativeClientUpdateBanner status={data?.nativeClientStatus}/>
    <ImportAutomation canOperate={canOperate} onChanged={reloadData}/>
    <WorkflowSection title={t('New web sources')} description={t('These defaults apply when someone adds a website.')}>
      <ImportSettings active={active}/>
    </WorkflowSection>
    <WorkflowSection title={t('Import provider accounts')}>
      {data?(adding?<AddImportAccount onReload={reloadData} revision={data.revision} onCancel={()=>setAdding(false)} onAdded={id=>{setAdding(false);setSelected(id);reloadData();}}/>:
        <Button onClick={()=>setAdding(true)}>{t('Add provider account')}</Button>):null}
      {error?<Alert type="error" message={t('Could not load import providers.')} action={<Button onClick={()=>setReload(n=>n+1)}>{t('Reload')}</Button>}/>:!data?<Spin/>:
        <List dataSource={data.accounts} locale={{emptyText:t('No import provider accounts')}} renderItem={row=><List.Item key={row.id}>
          <Space direction="vertical"><Space wrap><ImportProviderIdentity account={row}/>
            <Typography.Text type="secondary">{t(states[row.connectionState??row.state]??'Verification pending')}</Typography.Text>
            <Button aria-expanded={selected===row.id} onClick={()=>setSelected(selected===row.id?undefined:row.id)}>{t(row.accessType==='subscription'?'Manage sign-in':'Manage account')}</Button></Space>
            {selected===row.id&&row.accessType==='subscription'?<ProviderSignIn key={row.id} id={row.id} onClose={()=>{setSelected(undefined);setReload(n=>n+1);}}/>:null}
            {row.cooldown?<Typography.Text type="secondary">{t('Temporarily unavailable')} · {t(Math.ceil(row.cooldown.seconds/60)===1?'Retry in {count} minute':'Retry in {count} minutes',{count:Math.ceil(row.cooldown.seconds/60)})}</Typography.Text>:null}
            {selected===row.id?<><ImportProviderBudget key={row.id+'-'+data.revision} account={row} revision={data.revision} onChanged={reloadData}/>
              <ImportAccountControls key={row.id} account={row} data={data} onChanged={reloadData}/></>:null}</Space>
        </List.Item>}/>}
    </WorkflowSection>
    <Collapse items={[{key:'notices',label:t('Import notifications'),children:<ImportNotices/>}]}/>
    {data?<ImportRoutingEditor data={data} onReload={reloadData}/>:null}
  </Space>;
}
