import {useCallback,useEffect,useState} from 'react';
import {Alert,Button,Card,Form,Input,List,Modal,Select,Space,Switch,Tag,Typography} from 'antd';
import {ProviderCredentialSchema,type ProviderKey,type ProviderAccountList,type ProviderAccountMetadata,
  type Cesium3DAttempt} from '@topomare/rockdev-contracts';
import {providerAccounts} from './provider-accounts-api.js';
import {testCesium3D,observeCesium3D} from './cesium-3d-runtime-api.js';
import {CesiumAccountTest} from './CesiumAccountTest.js';
import {validateDgtCredential,loadDgtCredentialValidation} from './dgt-acquisition-api.js';
import {useLanguage} from './language.js';

function AccountPool({provider,title}:{provider:ProviderKey;title:string}){
  const {t,tm}=useLanguage();
  const [pool,setPool]=useState<ProviderAccountList>(),[error,setError]=useState<string>();
  const [busy,setBusy]=useState(false),[editing,setEditing]=useState<ProviderAccountMetadata|'new'>();
  const [probe,setProbe]=useState<Cesium3DAttempt>(),[status,setStatus]=useState<string>();
  const [form]=Form.useForm<{label:string;login?:string;password?:string;accessToken?:string}>();
  const refresh=useCallback(async()=>setPool(await providerAccounts(provider)),[provider]);
  useEffect(()=>{void refresh().catch(()=>setError('Provider accounts are unavailable.'));},[refresh]);
  const perform=async(work:()=>Promise<void>)=>{setBusy(true);setError(undefined);
    try{await work();}catch(caught){setError(caught instanceof Error?caught.message:'Provider account request failed.');
      await refresh().catch(()=>{});}finally{setBusy(false);}};
  const policy=async(preferredAccountId:string|null,order:string[])=>{
    if(pool)setPool(await providerAccounts(provider,'PUT','/policy',{expectedRevision:pool.revision,preferredAccountId,order}));};
  const move=(index:number,direction:number)=>perform(async()=>{
    if(!pool)return;const order=pool.accounts.map(a=>a.accountId);
    [order[index],order[index+direction]]=[order[index+direction]!,order[index]!];await policy(pool.preferredAccountId,order);});
  const edit=(account:ProviderAccountMetadata|'new')=>{form.resetFields();
    form.setFieldValue('label',account==='new'?'':account.label);setEditing(account);};
  const save=()=>perform(async()=>{
    if(!pool||!editing)return;const values=await form.validateFields();
    const rotate=editing==='new'||!!values.password||!!values.accessToken;
    const credential=rotate?ProviderCredentialSchema.parse(provider==='cesium-ion'
      ?{provider,accessToken:values.accessToken}:{provider,login:values.login,password:values.password}):undefined;
    setPool(await providerAccounts(provider,editing==='new'?'POST':'PATCH',editing==='new'?'':'/'+editing.accountId,
      {expectedRevision:editing==='new'?pool.revision:editing.revision,label:values.label,...(credential?{credential}:{})}));
    form.resetFields();setEditing(undefined);
  });
  const test=(account:ProviderAccountMetadata)=>perform(async()=>{
    setStatus(undefined);
    if(provider==='cesium-ion'){
      const attempt=await testCesium3D({requestId:crypto.randomUUID(),sessionId:crypto.randomUUID(),
        selectionRevision:pool!.selectionRevision,accountId:account.accountId,credentialVersion:account.credentialVersion});
      if(attempt.failure){setStatus(`Cesium ion broker test: ${attempt.failure}`);await refresh();}
      else setProbe(attempt);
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
        ?'Register a Cesium ion access token with read access to Google Photorealistic 3D Tiles (asset 2275207). The token stays encrypted in Platform. Up to 32 accounts per provider. Each test and fallback attempt uses the shared RockDev 3D allowance; quota errors never rotate accounts.'
        :'Register DGT CDD logins. Credentials are encrypted in Platform and released only to the acquisition worker.')}</Typography.Paragraph>
      <Typography.Text>{t('Preferred account')}</Typography.Text>
      <Select aria-label={`${title} preferred account`} style={{width:'100%'}} disabled={busy||!pool}
        value={pool?.preferredAccountId??'automatic'} options={[{value:'automatic',label:t('Automatic — first working account')},
          ...(pool?.accounts.filter(a=>a.enabled).map(a=>({value:a.accountId,label:a.label}))??[])]}
        onChange={value=>void perform(()=>policy(value==='automatic'?null:value,pool!.accounts.map(a=>a.accountId)))}/>
      <Typography.Text type="secondary">{t('Preferred first, then the remaining enabled accounts in the order below. New accounts are disabled until you enable them.')}</Typography.Text>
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
            <Button size="small" aria-label={`Move ${account.label} up`} disabled={busy||index===0} onClick={()=>void move(index,-1)}>↑</Button>
            <Button size="small" aria-label={`Move ${account.label} down`} disabled={busy||index===(pool?.accounts.length??0)-1} onClick={()=>void move(index,1)}>↓</Button>
            <Button size="small" danger disabled={busy} onClick={()=>Modal.confirm({title:t('Delete this provider account?'),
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
        </>:<>
          <Form.Item name="login" label="DGT CDD login" rules={[{required:editing==='new'}]}><Input autoComplete="off"/></Form.Item>
          <Form.Item name="password" label={t('Password')} rules={[{required:editing==='new'}]}><Input.Password autoComplete="new-password"/></Form.Item>
        </>}
      </Form>
    </Modal>
    <Modal title={t('Cesium ion account test')} open={!!probe} footer={null} destroyOnClose onCancel={()=>setProbe(undefined)}>
      <Typography.Paragraph>{t('The broker has resolved the asset. This checks rendering in this browser without changing whether the account is enabled.')}</Typography.Paragraph>
      {probe?<CesiumAccountTest attempt={probe} onResult={result=>void perform(async()=>{
        await observeCesium3D({attemptId:probe.attemptId,result});setStatus(`Cesium browser test: ${result}`);await refresh();
      })}/>:null}
      {status?<Alert message={tm(status)} type="info"/>:null}
    </Modal>
  </Card>;
}
export function ProviderAccountsPanel(){return <Space direction="vertical" style={{width:'100%'}}>
  <AccountPool provider="cesium-ion" title="Cesium ion · Google Photorealistic 3D"/><AccountPool provider="dgt-cdd" title="DGT CDD"/>
</Space>;}
