import { Accordion, Alert, BodyText, Button, Field, Form, ListRow, LoadingIndicator, PasswordField, RecordList, Space } from "@topomare/ui";
import {useCallback,useEffect,useState} from 'react';

import {providerSettings as settings} from './import-provider-settings.js';
import {ImportRoutingEditor} from './ImportRoutingEditor.js';
import {ImportAutomation,AddImportAccount,ImportAccountControls,ImportNotices} from './ImportOperatorControls.js';
import {z} from 'zod';
import {jsonBody,readImports} from './imports-api.js';
import {useLanguage} from './language.js';
import {WorkflowSection} from './WorkflowSurface.js';
import {ImportSettings} from './ImportSettings.js';
import {ImportProviderIdentity,ImportProviderBudget} from './ImportProviderAccount.js';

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
    {error?<Alert tone="error" title={tm(error)} action={<Button onClick={()=>setAttempt(n=>n+1)}>{t('Refresh')}</Button>} />:null}
    {!status&&!error?<LoadingIndicator />:null}
    {status&&waiting(status.state)?<>
      <BodyText role="status">{t(uri?'Complete sign-in with the provider.':'Waiting for the provider sign-in page.')}</BodyText>
      {uri?<a href={uri} target="_blank" rel="noopener noreferrer">{t('Open provider sign-in')}</a>:null}
      {status.userCode?<BodyText copyable>{status.userCode}</BodyText>:null}
      {status.needsCode?<Form layout="vertical" onValidSubmit={()=>void submit('code')}><Field label={t('Provider authorization code')}>
        <PasswordField aria-label={t('Provider authorization code')} autoComplete="off" maxLength={4096} value={code} onChange={e=>setCode(e.target.value)} /></Field>
        <Button type="submit" disabled={!code} busy={busy}>{t('Complete sign-in')}</Button></Form>:null}
      {status.sessionId?<Button onClick={()=>void submit('cancel')} busy={busy}>{t('Cancel sign-in')}</Button>:null}
    </>:status?<><BodyText role="status">{t(status.state==='connected'?'Provider sign-in complete.':status.state==='failed'?'Provider sign-in failed.':status.state==='cancelled'?'Sign-in cancelled.':'Sign in using this provider account.')}</BodyText>
      <Button onClick={()=>void submit('start')} busy={busy}>{t(status.state==='connected'?'Sign in again':'Start sign-in')}</Button></>:null}
    <Button variant="text" onClick={onClose}>{t('Close')}</Button>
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
  if(!active)return null;
  return <Space direction="vertical" className="workspace-panel-content">
    <ImportAutomation canOperate={canOperate} onChanged={reloadData}/>
    <WorkflowSection title={t('New web sources')} description={t('These defaults apply when someone adds a website.')}>
      <ImportSettings active={active}/>
    </WorkflowSection>
    <WorkflowSection title={t('Import provider accounts')}>
      {data?(adding?<AddImportAccount onReload={reloadData} revision={data.revision} onCancel={()=>setAdding(false)} onAdded={id=>{setAdding(false);setSelected(id);reloadData();}}/>:
        <Button onClick={()=>setAdding(true)}>{t('Add provider account')}</Button>):null}
      {error?<Alert tone="error" title={t('Could not load import providers.')} action={<Button onClick={()=>setReload(n=>n+1)}>{t('Reload')}</Button>} />:!data?<LoadingIndicator />:
        <RecordList records={data.accounts} emptyMessage={t('No import provider accounts')} renderRow={row=><ListRow key={row.id}>
          <Space direction="vertical"><Space wrap><ImportProviderIdentity account={row}/>
            <BodyText type="secondary">{t(states[row.connectionState??row.state]??'Verification pending')}</BodyText>
            <Button aria-expanded={selected===row.id} onClick={()=>setSelected(selected===row.id?undefined:row.id)}>{t(row.accessType==='subscription'?'Manage sign-in':'Manage account')}</Button></Space>
            {selected===row.id&&row.accessType==='subscription'?<ProviderSignIn key={row.id} id={row.id} onClose={()=>{setSelected(undefined);setReload(n=>n+1);}}/>:null}
            {row.cooldown?<BodyText type="secondary">{t('Temporarily unavailable')} · {t('Retry in')} {Math.ceil(row.cooldown.seconds/60)} {t('minutes')}</BodyText>:null}
            {selected===row.id?<><ImportProviderBudget key={row.id+'-'+data.revision} account={row} revision={data.revision} onChanged={reloadData}/>
              <ImportAccountControls key={row.id} account={row} data={data} onChanged={reloadData}/></>:null}</Space>
        </ListRow>} />}
    </WorkflowSection>
    <Accordion sections={[{key:'notices',label:t('Import notifications'),children:<ImportNotices/>}]} />
    {data?<ImportRoutingEditor data={data} onReload={reloadData}/>:null}
  </Space>;
}
