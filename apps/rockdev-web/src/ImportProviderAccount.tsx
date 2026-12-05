import {useState} from 'react';
import {Alert,Button,Form,InputNumber,Space,Tag,Typography} from 'antd';
import {Cpu} from 'lucide-react';
import {z} from 'zod';
import openai from './assets/providers/openai.svg';
import anthropic from './assets/providers/anthropic.svg';
import type {ProviderAccount} from './import-provider-settings.js';
import {ImportsError,jsonBody,readImports} from './imports-api.js';
import {useLanguage} from './language.js';

// Same CC0 Simple Icons assets/version used by the retired account cards.
const logos:Record<string,string>={openai,anthropic};
const names:Record<string,string>={openai:'OpenAI',anthropic:'Anthropic',google:'Google',xai:'xAI'};
const money=(amount:number)=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:2}).format(amount);

export function ImportProviderIdentity({account}:{account:ProviderAccount}){
  const {t}=useLanguage(),logo=logos[account.provider];
  return <Space wrap>
    {logo?<img src={logo} alt={names[account.provider]??account.provider} width={28} height={28} style={{background:'#fff',borderRadius:4,padding:3}}/>:<Cpu size={28} aria-hidden/>}
    <Space direction="vertical" size={0}><Typography.Text strong>{account.name}</Typography.Text>
      <Typography.Text type="secondary">{[account.identity?.email,account.identity?.plan].filter(Boolean).join(' · ')}</Typography.Text></Space>
    <Tag>{names[account.provider]??account.provider}</Tag><Tag color={account.accessType==='api'?'blue':'purple'}>{account.accessType==='api'?'API':t('Subscription')}</Tag>
    <Tag>{t(account.enabled===false?'Disabled':'Enabled')}</Tag>
  </Space>;
}

export function ImportProviderBudget({account,revision,onChanged}:{account:ProviderAccount;revision:number;onChanged:()=>void}){
  const {t,tm}=useLanguage(),budget=account.budget;
  const [limit,setLimit]=useState(budget?.monthlyLimit??75),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function save(){
    setBusy(true);setError('');
    try{await readImports('/settings/providers/budget',z.object({revision:z.number()}),jsonBody('PUT',{expectedRevision:revision,connectionId:account.id,monthlyLimit:limit}));onChanged();}
    catch(e){setError(e instanceof ImportsError&&e.status===409?'These settings changed. Reload to see the current values.':'Could not save the monthly limit.');}
    finally{setBusy(false);}
  }
  if(account.accessType!=='api')return null;
  return <Space direction="vertical" role="group" aria-label={t('Rockingest API spending')}>
    <Typography.Text strong>{t('Rockingest API spending')}</Typography.Text>
    {budget?.accountingReady?<>
      <Typography.Text>{t('Spent')}: {money(budget.spent)} · {t('Reserved')}: {money(budget.reserved)} · {t('Remaining')}: {money(budget.remaining)}</Typography.Text>
      <Typography.Text type="secondary">{t('Monthly reset')}: {new Date(budget.resetAt).toISOString().slice(0,10)} 00:00 UTC</Typography.Text>
      {budget.unknownCalls>0?<Alert type="info" message={t('Calls with unknown billing retain their reservations.')}/>:null}
    </>:<Typography.Text>{t('Reconciling existing usage before paid calls are admitted.')}</Typography.Text>}
    <Form layout="inline" onFinish={()=>void save()}><Form.Item label={t('Monthly limit (USD)')}>
      <InputNumber aria-label={t('Monthly limit (USD)')} min={0} max={1000000} precision={2} value={limit} disabled={busy} onChange={v=>{if(v!==null)setLimit(v);}}/>
    </Form.Item><Button htmlType="submit" loading={busy} disabled={limit===budget?.monthlyLimit}>{t('Save monthly limit')}</Button></Form>
    {error?<Alert type="error" message={tm(error)} action={<Button onClick={onChanged}>{t('Reload')}</Button>}/>:null}
  </Space>;
}
