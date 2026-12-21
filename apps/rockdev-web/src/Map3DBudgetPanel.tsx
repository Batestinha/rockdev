import { Alert, BodyParagraph, BodyText, Button, Card, Checkbox, ComboBox, ConfirmationDialog, Field, Form, Input, InputNumber, Space, TextArea, useFormController } from "@topomare/ui";
import {useState} from 'react';

import {MAP_3D_MONTHLY_DEFAULTS,Map3DBaselineRequestSchema,Map3DDevelopmentBindingSchema,Map3DDevelopmentRequestSchema,type Map3DDevelopmentBinding,type Map3DProvider} from '@topomare/rockdev-contracts';
import {MAP_3D_BUDGET_CHANGED,developmentBinding,map3DRequest,useMap3DConfiguration} from './map-3d-api.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';

export function Map3DBudgetPanel(){
  const {value,error}=useMap3DConfiguration(),offline=useRockdevOffline();
  const [editing,setEditing]=useState<Map3DProvider>(),[development,setDevelopment]=useState(false);
  const [busy,setBusy]=useState(false),[failure,setFailure]=useState<string>(),[issuedBinding,setIssuedBinding]=useState<Map3DDevelopmentBinding>();
  const baselineForm=useFormController(),developmentForm=useFormController();
  const perform=async(work:()=>Promise<void>)=>{setBusy(true);setFailure(undefined);try{await work();window.dispatchEvent(new Event(MAP_3D_BUDGET_CHANGED));}
    catch{setFailure('The request was rejected. Check the provider period, report cutoff and current account scope. No allowance was increased automatically.');}finally{setBusy(false);}};
  const open=(provider:Map3DProvider)=>{
    const budget=value?.providers.find(p=>p.provider===provider)?.budget;
    baselineForm.reset();baselineForm.patchValues({provider,monthlyLimit:budget?.monthlyLimit??MAP_3D_MONTHLY_DEFAULTS[provider],
      scope:budget?.scope,timeZone:budget?.timeZone??(provider==='google-maps'?'America/Los_Angeles':undefined),
      periodStart:budget?.periodStart,periodEnd:budget?.periodEnd,unreportedExternalUsage:0});setEditing(provider);
  };
  return <Card title="3D usage budgets" size="small"><Space direction="vertical" style={{width:'100%'}}>
    <BodyParagraph>One shared budget per provider across every account, user and tab. Unused daily credit carries to the provider’s monthly reset. Existing loaded maps remain usable at zero credit. These controls cannot cap direct provider use outside Rockdev.</BodyParagraph>
    {error||failure?<Alert tone="error" title={failure??error} />:null}
    {value?.providers.map(({provider,budget})=><Card key={provider} size="small" title={provider==='cesium-ion'?'Cesium ion':'Google Immersive Maps'}>
      {!budget.verified?<Alert tone="warning" title="Unverified — new starts blocked until this provider period is reconciled" />:
        <BodyParagraph>Month: {budget.monthlyUsed} / {budget.monthlyLimit} used or conservatively reserved · {budget.monthlyRemaining} remaining<br/>
          Released today: {budget.todayRelease} · Unspent carried credit: {budget.carriedBalance} · Available today: {budget.availableToday}<br/>
          Development starts this period: {budget.developmentUsed}<br/>
          Monthly reset: {budget.periodEnd} ({budget.timeZone})<br/>Report cutoff: {budget.reportCutoff}</BodyParagraph>}
      <Button disabled={busy} onClick={()=>open(provider)}>Verify / reconcile monthly baseline</Button>
    </Card>)}
    <BodyParagraph>Ordinary administrator browsing uses the daily bank. A deliberate, audited development session may spend the remaining monthly balance directly; it never enlarges a provider allowance.</BodyParagraph>
    <Space><Button disabled={busy} onClick={()=>{developmentForm.reset();developmentForm.patchValues({subjectId:offline.actorId,
      credentialKind:'BROWSER_SESSION',maximumStarts:60,expiresAt:new Date(Date.now()+4*3600000).toISOString()});setDevelopment(true);}}>Start explicit development session</Button>
      <Button disabled={busy} onClick={()=>void perform(async()=>{
        const id=issuedBinding?.developmentSessionId??developmentBinding()?.developmentSessionId;
        if(id)await map3DRequest('development-sessions/revoke',{developmentSessionId:id});
        if(developmentBinding()?.developmentSessionId===id)sessionStorage.removeItem('rockdev-map-development-session');setIssuedBinding(undefined);
      })}>End development session</Button></Space>
    {value?.development?.active?<Alert tone="info" title={`Development session verified for this tab · ${value.development.remainingStarts} starts remaining. Existing maps are retained.`} />:null}
    {issuedBinding?<BodyParagraph>Issued binding (usable only by the authorized subject and credential kind):<br/>
      <BodyText code copyable>{JSON.stringify(issuedBinding)}</BodyText></BodyParagraph>:null}
  </Space>
    <ConfirmationDialog title="Verify provider budget" open={!!editing} unmountOnClose onDismiss={()=>setEditing(undefined)} confirm={{ busy: busy, onPress: ()=>void perform(async()=>{const values=await baselineForm.validate();
        await map3DRequest('baselines',Map3DBaselineRequestSchema.parse({...values,provider:editing,requestId:crypto.randomUUID()}));setEditing(undefined);}) }}>
      <Form controller={baselineForm} layout="vertical">
        <Field name="scope" label="Billing/account scope (not a token)" rules={[{required:true}]}><Input maxLength={240} /></Field>
        <Field name="timeZone" label="Verified provider IANA time zone" rules={[{required:true}]}><Input placeholder="America/Los_Angeles" /></Field>
        {(['periodStart','periodEnd','reportCutoff'] as const).map(name=><Field key={name} name={name} label={name+' — ISO timestamp with offset'} rules={[{required:true}]}><Input placeholder="2026-11-01T07:00:00Z" /></Field>)}
        <Field name="monthlyLimit" label="Verified free monthly allowance" rules={[{required:true}]}><InputNumber min={0} max={editing?MAP_3D_MONTHLY_DEFAULTS[editing]:0} /></Field>
        <Field name="reportedUsage" label="Provider-reported usage this month" rules={[{required:true}]}><InputNumber min={0} /></Field>
        <Field name="unreportedExternalUsage" label="Conservative additional/unreported usage reserve" rules={[{required:true}]}><InputNumber min={0} /></Field>
        <Field name="provenance" label="Evidence and reporting delay / other-app assumptions" rules={[{required:true,min:10}]}><TextArea maxLength={2000} /></Field>
        <Field name="includesHistoricalRockdevUsage" bindChecked rules={[{validator:async(_,checked)=>{if(checked!==true)throw Error('Required');}}]}><Checkbox>This reconciles historical Rockdev usage for this provider scope.</Checkbox></Field>
      </Form>
    </ConfirmationDialog>
    <ConfirmationDialog title="Explicit monthly-budgeted development session" open={development} unmountOnClose onDismiss={()=>setDevelopment(false)} confirm={{ busy: busy, onPress: ()=>void perform(async()=>{
        const values=await developmentForm.validate(),sessionId=crypto.randomUUID();
        const input=Map3DDevelopmentRequestSchema.parse({...values,requestId:crypto.randomUUID(),sessionId});
        const result=await map3DRequest('development-sessions',input) as {developmentSessionId:string};
        const binding=Map3DDevelopmentBindingSchema.parse({developmentSessionId:result.developmentSessionId,sessionId});setIssuedBinding(binding);
        if(input.subjectId===offline.actorId&&input.credentialKind==='BROWSER_SESSION'){
          sessionStorage.setItem('rockdev-map-development-session',JSON.stringify(binding));
        }
        setDevelopment(false);
      }) }}>
      <Form controller={developmentForm} layout="vertical">
        <Field name="subjectId" label="Platform subject UUID" rules={[{required:true}]}><Input /></Field>
        <Field name="credentialKind" label="Authorized credential kind" rules={[{required:true}]}><ComboBox options={['BROWSER_SESSION','MACHINE_DELEGATION','BEARER'].map(value=>({value,label:value}))} /></Field>
        <Field name="expiresAt" label="Expiry (ISO timestamp, within 24 hours)" rules={[{required:true}]}><Input /></Field>
        <Field name="maximumStarts" label="Additional start cap for this development session" rules={[{required:true}]}><InputNumber min={1} max={10000} /></Field>
        <Field name="purpose" label="Audited purpose" rules={[{required:true,min:10}]}><TextArea maxLength={1000} /></Field>
      </Form>
    </ConfirmationDialog>
  </Card>;
}
