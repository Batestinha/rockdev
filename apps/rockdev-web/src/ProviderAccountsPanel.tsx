import {ArrowDown,ArrowUp} from 'lucide-react';
import {useCallback,useEffect,useState} from 'react';
import {Alert,Button,Card,Form,Input,List,Modal,Select,Space,Switch,Tag,Typography} from 'antd';
import {ProviderCredentialSchema,Map3DStartResponseSchema,type ProviderKey,type ProviderAccountList,type ProviderAccountMetadata,
  type Map3DStartResponse} from '@topomare/rockdev-contracts';
import {providerAccounts} from './provider-accounts-api.js';
import {MAP_3D_BUDGET_CHANGED,map3DRequest,map3DSession} from './map-3d-api.js';
import {AdmittedMapProbe} from './AdmittedMapProbe.js';
import {Map3DBudgetPanel} from './Map3DBudgetPanel.js';
import {validateDgtCredential,loadDgtCredentialValidation} from './dgt-acquisition-api.js';
import {useLanguage} from './language.js';
import {themedConfirm} from './antd-feedback.js';

function AccountPool({provider,title,active}:{provider:ProviderKey;title:string;active:boolean}){
  const {t,tm}=useLanguage();
  const [pool,setPool]=useState<ProviderAccountList>(),[error,setError]=useState<string>();
  const [busy,setBusy]=useState(false),[editing,setEditing]=useState<ProviderAccountMetadata|'new'>();
  const [probes,setProbes]=useState<{attempt:Map3DStartResponse;enabledWhenStarted:boolean}[]>([]);
  const [openProbe,setOpenProbe]=useState<string>(),[status,setStatus]=useState<string>();
  const [form]=Form.useForm<{label:string;login?:string;password?:string;accessToken?:string;projectId?:string;apiKey?:string}>();
  const refresh=useCallback(async()=>setPool(await providerAccounts(provider)),[provider]);
  useEffect(()=>{void refresh().catch(()=>setError('Provider accounts are unavailable.'));},[refresh]);
  useEffect(()=>{
    if(!pool)return;
    // Retain every admitted account test independently. Only credential
    // revocation, deletion or rotation invalidates its mounted native map.
    setProbes(current=>current.filter(({attempt,enabledWhenStarted})=>{
      const account=pool.accounts.find(item=>item.accountId===attempt.accountId);
      return account?.credentialVersion===attempt.credentialVersion&&(!enabledWhenStarted||account.enabled);
    }).map(probe=>({...probe,enabledWhenStarted:probe.enabledWhenStarted||!!pool.accounts.find(account=>account.accountId===probe.attempt.accountId)?.enabled})));
  },[pool]);
  const perform=async(work:()=>Promise<void>)=>{setBusy(true);setError(undefined);
    try{await work();}catch(caught){setError(caught instanceof Error?caught.message:'Provider account request failed.');
      await refresh().catch(()=>{});}finally{setBusy(false);window.dispatchEvent(new Event(MAP_3D_BUDGET_CHANGED));}};
  const policy=async(preferredAccountId:string|null,order:string[])=>{
    if(pool)setPool(await providerAccounts(provider,'PUT','/policy',{expectedRevision:pool.revision,preferredAccountId,order}));};
  const move=(index:number,direction:number)=>perform(async()=>{
    if(!pool)return;const order=pool.accounts.map(a=>a.accountId);
    [order[index],order[index+direction]]=[order[index+direction]!,order[index]!];await policy(pool.preferredAccountId,order);});
  const edit=(account:ProviderAccountMetadata|'new')=>{form.resetFields();
    form.setFieldValue('label',account==='new'?'':account.label);setEditing(account);};
  const save=()=>perform(async()=>{
    if(!pool||!editing)return;const values=await form.validateFields();
    const rotate=editing==='new'||!!values.password||!!values.accessToken||!!values.apiKey;
    const credential=rotate?ProviderCredentialSchema.parse(provider==='cesium-ion'
      ?{provider,accessToken:values.accessToken}:provider==='google-maps'?{provider,projectId:values.projectId,apiKey:values.apiKey}:
        {provider,login:values.login,password:values.password}):undefined;
    setPool(await providerAccounts(provider,editing==='new'?'POST':'PATCH',editing==='new'?'':'/'+editing.accountId,
      {expectedRevision:editing==='new'?pool.revision:editing.revision,label:values.label,...(credential?{credential}:{})}));
    form.resetFields();setEditing(undefined);
  });
  const test=(account:ProviderAccountMetadata)=>perform(async()=>{
    setStatus(undefined);
    if(provider==='cesium-ion'||provider==='google-maps'){
      const probe=probes.find(({attempt})=>attempt.accountId===account.accountId&&attempt.credentialVersion===account.credentialVersion);
      if(probe){setOpenProbe(probe.attempt.requestId);setStatus('The existing test map for this account is retained. No additional start was used.');return;}
      const attempt=Map3DStartResponseSchema.parse(await map3DRequest('tests',{requestId:crypto.randomUUID(),...map3DSession(),provider,
        selectionRevision:pool!.selectionRevision,accountId:account.accountId,credentialVersion:account.credentialVersion}));
      setProbes(current=>[...current,{attempt,enabledWhenStarted:account.enabled}]);setOpenProbe(attempt.requestId);
    }else{
      const accepted=await validateDgtCredential(account.accountId,account.credentialVersion);
      let result=await loadDgtCredentialValidation(accepted.validationId);
      for(let count=0;result.state==='QUEUED'&&count<20;count++){
        await new Promise(resolve=>setTimeout(resolve,1000));result=await loadDgtCredentialValidation(accepted.validationId);}
      setStatus(result.state==='QUEUED'?'Validation is queued. Refresh shortly.':`DGT validation: ${result.result}`);await refresh();
    }
  });
  return <Card title={title} size="small" extra={<Space><Button disabled={busy} onClick={()=>edit('new')}>{t('Add account')}</Button>
    <Button disabled={busy} onClick={()=>void perform(refresh)}>{t('Refresh')}</Button></Space>}>
    <Space direction="vertical" style={{width:'100%'}}>
      {error?<Alert type="error" message={tm(error)} showIcon/>:null}
      {status?<Alert type="info" message={tm(status)} showIcon/>:null}
      <Typography.Paragraph>{t(provider==='cesium-ion'
        ?'Register a Cesium ion token with access to asset 2275207. Credentials stay encrypted in Platform. Up to 32 accounts per provider; they share one provider budget. Quota errors never rotate accounts.'
        :provider==='google-maps'?'Register a Google Maps JavaScript API key and project ID. Restrict the key to Rockdev’s browser origin and required API. Up to 32 accounts share one Google budget; each native 3D construction requires admission.'
        :'Register DGT CDD logins. Credentials are encrypted in Platform and released only to the acquisition worker.')}</Typography.Paragraph>
      <Typography.Text>{t('Preferred account')}</Typography.Text>
      <Select aria-label={`${title} preferred account`} style={{width:'100%'}} disabled={busy||!pool}
        value={pool?.preferredAccountId??'automatic'} options={[{value:'automatic',label:t('Automatic — first enabled account')},
          ...(pool?.accounts.filter(a=>a.enabled).map(a=>({value:a.accountId,label:a.label}))??[])]}
        onChange={value=>void perform(()=>policy(value==='automatic'?null:value,pool!.accounts.map(a=>a.accountId)))}/>
      <Typography.Text type="secondary">{t('New starts use the preferred account or the first enabled account. Failures never rotate through accounts. New accounts are disabled until you enable them.')}</Typography.Text>
      <List dataSource={pool?.accounts??[]} locale={{emptyText:t('No registered accounts')}} renderItem={(account,index)=><List.Item>
        <Space direction="vertical" style={{width:'100%'}}>
          <Space wrap><Typography.Text strong>{account.label}</Typography.Text>
            {pool?.preferredAccountId===account.accountId?<Tag>{t('Preferred')}</Tag>:null}
            <Switch aria-label={`${title}: enable ${account.label}`} checked={account.enabled} disabled={busy}
              onChange={enabled=>void perform(async()=>setPool(await providerAccounts(provider,'PATCH','/'+account.accountId,
                {expectedRevision:account.revision,enabled})))}/>
            <Typography.Text type="secondary">{account.maskedIdentifier} · v{account.credentialVersion}</Typography.Text>
          </Space>
          {account.lastValidation?<Typography.Text type="secondary">{account.lastValidation.result} · {new Date(account.lastValidation.checkedAt).toLocaleString()}
            {account.lastValidation.source==='BROWSER'?' · browser observation':''}</Typography.Text>:null}
          <Space wrap>
            <Button size="small" disabled={busy} onClick={()=>edit(account)}>{t('Edit / rotate')}</Button>
            <Button size="small" disabled={busy} onClick={()=>void test(account)}>{t('Test')}</Button>
            <Button size="small" aria-label={`Move ${account.label} up`} disabled={busy||index===0} icon={<ArrowUp size={14} aria-hidden="true"/>} onClick={()=>void move(index,-1)}/>
            <Button size="small" aria-label={`Move ${account.label} down`} disabled={busy||index===(pool?.accounts.length??0)-1} icon={<ArrowDown size={14} aria-hidden="true"/>} onClick={()=>void move(index,1)}/>
            <Button size="small" danger disabled={busy} onClick={()=>themedConfirm({title:t('Delete this provider account?'),
              content:t('Existing acquisition evidence is retained. The credential will be removed.'),okText:t('Delete'),cancelText:t('Cancel'),
              onOk:()=>perform(async()=>setPool(await providerAccounts(provider,'DELETE','/'+account.accountId,{expectedRevision:account.revision})))}
            )}>{t('Delete')}</Button>
          </Space>
        </Space>
      </List.Item>}/>
    </Space>
    <Modal title={t(editing==='new'?'Add provider account':'Edit provider account')} open={!!editing} confirmLoading={busy}
      destroyOnClose onCancel={()=>{setEditing(undefined);form.resetFields();}} onOk={()=>void save()}>
      <Form form={form} layout="vertical" autoComplete="off" preserve={false}>
        <Form.Item name="label" label={t('Name')} rules={[{required:true,max:120}]}><Input maxLength={120}/></Form.Item>
        {editing!=='new'?<Typography.Paragraph>{t('Leave the credential blank to keep it. Enter a new credential to rotate it.')}</Typography.Paragraph>:null}
        {provider==='cesium-ion'?<>
          <Form.Item name="accessToken" label="Cesium ion access token" rules={[{required:editing==='new',max:4096}]}><Input.Password autoComplete="new-password" maxLength={4096}/></Form.Item>
        </>:provider==='google-maps'?<>
          <Form.Item name="projectId" label="Google Cloud project ID" rules={[{required:editing==='new'}]}><Input autoComplete="off"/></Form.Item>
          <Form.Item name="apiKey" label="Google Maps browser API key" rules={[{required:editing==='new',min:20,max:200}]}><Input.Password autoComplete="new-password" maxLength={200}/></Form.Item>
        </>:<>
          <Form.Item name="login" label="DGT CDD login" rules={[{required:editing==='new'}]}><Input autoComplete="off"/></Form.Item>
          <Form.Item name="password" label={t('Password')} rules={[{required:editing==='new'}]}><Input.Password autoComplete="new-password"/></Form.Item>
        </>}
      </Form>
    </Modal>
    {probes.map(({attempt:probe})=><Modal key={probe.requestId} title={t('3D account test')+' · '+probe.label} open={active&&openProbe===probe.requestId} footer={null} onCancel={()=>setOpenProbe(undefined)}>
      <Typography.Paragraph>{t('The broker has resolved the asset. This checks rendering in this browser without changing whether the account is enabled.')}</Typography.Paragraph>
      <AdmittedMapProbe attempt={probe} active={active&&openProbe===probe.requestId} onResult={result=>void perform(async()=>{
        await map3DRequest('observations',{requestId:probe.requestId,result});setStatus(`3D browser test: ${result}`);await refresh();
      })}/>
      {status?<Alert message={tm(status)} type="info"/>:null}
    </Modal>)}
  </Card>;
}
export function ProviderAccountsPanel({active=true}:{active?:boolean}){return <Space direction="vertical" style={{width:'100%'}}>
  <Map3DBudgetPanel/><AccountPool active={active} provider="cesium-ion" title="Cesium ion · Google Photorealistic 3D"/>
  <AccountPool active={active} provider="google-maps" title="Google Maps 3D JavaScript"/><AccountPool active={active} provider="dgt-cdd" title="DGT CDD"/>
</Space>;}
