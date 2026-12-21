import { Alert, BodyText, Button, Field, Form, InputNumber, Space, Tag } from "@topomare/ui";
import {useState} from 'react';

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
    <Space direction="vertical" size={0}><BodyText strong>{account.name}</BodyText>
      <BodyText type="secondary">{[account.identity?.email,account.identity?.plan].filter(Boolean).join(' · ')}</BodyText></Space>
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
    <BodyText strong>{t('Rockingest API spending')}</BodyText>
    {budget?.accountingReady?<>
      <BodyText>{t('Spent')}: {money(budget.spent)} · {t('Reserved')}: {money(budget.reserved)} · {t('Remaining')}: {money(budget.remaining)}</BodyText>
      <BodyText type="secondary">{t('Monthly reset')}: {new Date(budget.resetAt).toISOString().slice(0,10)} 00:00 UTC</BodyText>
      {budget.unknownCalls>0?<Alert tone="info" title={t('Calls with unknown billing retain their reservations.')} />:null}
    </>:<BodyText>{t('Reconciling existing usage before paid calls are admitted.')}</BodyText>}
    <Form layout="inline" onValidSubmit={()=>void save()}><Field label={t('Monthly limit (USD)')}>
      <InputNumber aria-label={t('Monthly limit (USD)')} min={0} max={1000000} precision={2} value={limit} disabled={busy} onChange={v=>{if(v!==null)setLimit(v);}} />
    </Field><Button type="submit" busy={busy} disabled={limit===budget?.monthlyLimit}>{t('Save monthly limit')}</Button></Form>
    {error?<Alert tone="error" title={tm(error)} action={<Button onClick={onChanged}>{t('Reload')}</Button>} />:null}
  </Space>;
}
