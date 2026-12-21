import { Alert, Button, DialogPanel, Field, Form, Input, Space, useFormController } from "@topomare/ui";
import {ImportedClimbDetails} from './ImportedClimbDetails.js';
import {ProblemDescriptionInput} from './ProblemDescriptionInput.js';
import {loadPlaceMediaV5} from './media-api.js';
import type {ProblemReference} from '@topomare/rockexplorer';
import {CatalogSourceDetails} from './CatalogSourceDetails.js';
import {useEffect,useState} from 'react';

import {apiRequest} from '@topomare/rockdev-web-ui';
import {RockdevUndrawnProblemSchema,type RockdevUndrawnProblem,type RockdevOfflineOperationV9} from '@topomare/rockdev-contracts';
import {CollaborativeProblemEditor} from './CollaborativeProblemEditor.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {useLanguage} from './language.js';
import {FontGradeSelect} from './FontGradeSelect.js';
export function UndrawnProblemDetails({id,onClose}:{id:string;onClose:()=>void}){
 const offline=useRockdevOffline(),{t,tm}=useLanguage(),workspace=offline.snapshot?.workspace;
 const saved=workspace?.schemaVersion===16?workspace.undrawnProblems.find(p=>p.problemId===id):undefined;
 const [problem,setProblem]=useState<RockdevUndrawnProblem|undefined>(saved),[error,setError]=useState<string>(),[notice,setNotice]=useState<string>(),[busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0);
 const [references,setReferences]=useState<ProblemReference[]>([]);
 useEffect(()=>{if(!problem?.boulderId||!offline.online)return;const controller=new AbortController();
  void loadPlaceMediaV5(problem.boulderId,controller.signal).then(media=>{if(!controller.signal.aborted)setReferences(media.boulders.flatMap(b=>b.photos.flatMap(photo=>photo.drawing?.problems.filter(p=>p.archiveState==='ACTIVE').map(p=>({id:p.id,name:p.presentationName,number:p.number}))??[])));}).catch(()=>undefined);return()=>controller.abort();
 },[problem?.boulderId,offline.online]);
 const form=useFormController<{name:string;grade:string|null;description:string}>();
 useEffect(()=>{let active=true;const controller=new AbortController();
  if(offline.online)void apiRequest(`/v1/rockdev/problems/${encodeURIComponent(id)}/metadata`,{signal:controller.signal}).then(async r=>{
   if(!r.ok)throw Error(t('Problem unavailable'));const p=RockdevUndrawnProblemSchema.parse(await r.json());if(active){setProblem(p);setError(undefined);}
  }).catch(e=>{if(active)setError(e instanceof Error?e.message:String(e));});
  else setProblem(saved);
  return()=>{active=false;controller.abort();};
 },[id,offline.online,refresh,saved,t]);
 useEffect(()=>{if(problem)form.patchValues(problem);},[problem,form]);
 const save=async()=>{
  if(!problem||workspace?.schemaVersion!==16)return;
  setBusy(true);setError(undefined);
  try{const value=await form.validate(),before={PROBLEM_NAME:problem.name,GRADE_VALUE:problem.grade,DESCRIPTION:problem.description},
   desired={PROBLEM_NAME:value.name.trim(),GRADE_VALUE:value.grade||null,DESCRIPTION:value.description.trim()},operations:RockdevOfflineOperationV9[]=[];
   for(const fieldKey of ['PROBLEM_NAME','GRADE_VALUE','DESCRIPTION'] as const){if(desired[fieldKey]===before[fieldKey])continue;
    const revision=workspace.fieldRevisions.find(f=>f.recordKind==='PROBLEM'&&f.recordId===id&&f.fieldKey===fieldKey)?.revision;
    if(!revision)throw Error(t('Refresh this problem before editing it offline'));
    operations.push({kind:'FIELD_PATCH',recordKind:'PROBLEM',recordId:id,fieldKey,value:desired[fieldKey],expectedFieldRevision:revision,operationId:crypto.randomUUID(),observedAt:new Date().toISOString()});
   }
   if(operations.length)await offline.queueOperations(operations);setNotice(t('Problem details saved on this device'));
  }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
 };
 return <DialogPanel open title={problem?.name??t('Problem')} actions={null} onDismiss={onClose} unmountOnClose>
  <Space direction="vertical" style={{width:'100%'}}>
   <ImportedClimbDetails id={id} record={problem?.record} online={offline.online} sources={<CatalogSourceDetails recordId={id} online={offline.online}/>} >
   {error?<Alert tone="error" title={tm(error)} />:null}{notice?<Alert tone="success" title={notice} />:null}
   {problem?.archived?<Alert tone="info" title={t('Archived')} />:problem&&offline.online?
    <CollaborativeProblemEditor key={id} metadataOnly references={references} problem={{id,problemName:problem.name,...(problem.grade?{gradeValue:problem.grade}:{}),description:problem.description,characteristics:[]}} onActivity={()=>setRefresh(v=>v+1)}/>:
    problem?<Form controller={form} layout="vertical" onValidSubmit={()=>void save()}>
     <Field name="name" label={t('Problem name')} rules={[{required:true,whitespace:true}]}><Input maxLength={240} /></Field>
     <Field name="grade" label={t('Font grade')}><FontGradeSelect/></Field>
     <Field name="description" label={t('Description')}><ProblemDescriptionInput references={references}/></Field>
     <Button type="submit" busy={busy} disabled={!offline.unlocked}>{t('Save on device')}</Button>
    </Form>:!offline.online?<Alert tone="info" title={t('Download this problem before editing offline')} />:null}
   </ImportedClimbDetails>
  </Space>
 </DialogPanel>;
}
