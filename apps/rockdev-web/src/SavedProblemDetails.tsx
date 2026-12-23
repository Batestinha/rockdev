import { Alert, BodyText, Button, Card, ComboBox, ConfirmationDialog, Field, Form, Input, Space, Switch, Tag, TextArea, useFormController } from "@topomare/ui";
import {ImportedClimbDetails} from './ImportedClimbDetails.js';
import {GradeChip,ProblemDescription,UnverifiedTag,fieldVerification} from '@topomare/rockexplorer';
import {ProblemDescriptionInput} from './ProblemDescriptionInput.js';
import {useLanguage} from './language.js';

import {useState} from "react";
import {canonicalJson,type CharacteristicMutationValue,type RockdevOfflineFieldProblemV12,
  type RockdevOfflineOperationV9} from "@topomare/rockdev-contracts";
import {useRockdevOffline} from "./RockdevOfflineContext.js";
import {offlineProblemDraft} from "./offline-field-journal.js";
import {FontGradeSelect} from "./FontGradeSelect.js";

type Fields={name:string;grade?:string|undefined;description:string;landing?:1|2|3|undefined;highball:boolean;tide:boolean};
const mutation=(problem:RockdevOfflineFieldProblemV12,key:string):CharacteristicMutationValue|null=>{
  const value=problem.characteristics.find(characteristic=>characteristic.key===key);
  return value?{key:value.key,valueSchemaVersion:value.valueSchemaVersion,value:value.value} as CharacteristicMutationValue:null;
};

export function SavedProblemDetails({problem:baseline}:{problem:RockdevOfflineFieldProblemV12}){
  const {t,tm}=useLanguage();
  const offline=useRockdevOffline();
  const problem=offlineProblemDraft(baseline,offline.queue,offline.actorId);
  const [editing,setEditing]=useState(false),[archiveOpen,setArchiveOpen]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState<string>(),[notice,setNotice]=useState<string>();
  const form=useFormController<Fields>(),archiveForm=useFormController<{reason:string}>();
  const name=problem.name??`Problem ${problem.number??Number(problem.stableCode.slice(1))}`;
  // The owner's unverified marks (core 2.6.0), shown while the value is still the owner's reading; an edit on this
  // device replaces it (and clears the mark through the correction when it syncs).
  const record=baseline.record,mark=(field:'name'|'grade'|'description',shown:unknown,owner:unknown)=>
    record&&shown===owner?fieldVerification(record,field):undefined;
  const nameMark=mark('name',problem.name,record?.name),gradeMark=mark('grade',problem.gradeValue,record?.grade?.value??null),
    descriptionMark=mark('description',problem.description,record?.description);
  const saved=offline.snapshot?.workspace;
  const references=saved&&'fieldProblems' in saved?saved.fieldProblems.filter(p=>p.boulderId===problem.boulderId&&p.archiveState==='ACTIVE').map(p=>{
    const draft=offlineProblemDraft(p,offline.queue,offline.actorId);
    return {id:p.problemId,name:draft.name??`Problem ${p.number??Number(p.stableCode.slice(1))}`,number:p.number};
  }):[];
  const open=()=>{
    const landing=problem.characteristics.find(value=>value.key==="LANDING");
    form.patchValues({name:problem.name??"",grade:problem.gradeValue??"",description:problem.description,
      landing:landing?.key==="LANDING"?landing.value.stars:undefined,
      highball:Boolean(mutation(problem,"HIGHBALL")),tide:Boolean(mutation(problem,"TIDE_DEPENDENT"))});
    setError(undefined);setEditing(true);
  };
  const save=async()=>{
    const fields=await form.validate();
    const workspace=offline.snapshot?.workspace;
    if((!workspace||!("fieldProblems" in workspace)))return;
    const before:Record<string,unknown>={PROBLEM_NAME:problem.name,GRADE_VALUE:problem.gradeValue,
      DESCRIPTION:problem.description,CHARACTERISTIC_LANDING:mutation(problem,"LANDING"),
      CHARACTERISTIC_HIGHBALL:mutation(problem,"HIGHBALL"),CHARACTERISTIC_TIDE_DEPENDENT:mutation(problem,"TIDE_DEPENDENT")};
    const desired:Record<string,unknown>={PROBLEM_NAME:fields.name.trim()||null,GRADE_VALUE:fields.grade?.trim()||null,
      DESCRIPTION:fields.description.trim(),CHARACTERISTIC_LANDING:fields.landing?
        {key:"LANDING",valueSchemaVersion:1,value:{stars:fields.landing}}:null,
      CHARACTERISTIC_HIGHBALL:fields.highball?(before.CHARACTERISTIC_HIGHBALL??{key:"HIGHBALL",valueSchemaVersion:1,value:{}}):null,
      CHARACTERISTIC_TIDE_DEPENDENT:fields.tide?(before.CHARACTERISTIC_TIDE_DEPENDENT??{key:"TIDE_DEPENDENT",valueSchemaVersion:1,value:{}}):null};
    setBusy(true);setError(undefined);
    try{
      const operations:RockdevOfflineOperationV9[]=[];
      for(const [fieldKey,value] of Object.entries(desired)){
        if(canonicalJson(value)===canonicalJson(before[fieldKey]))continue;
        const revision=workspace.fieldRevisions.find(field=>field.recordKind==="PROBLEM"&&field.recordId===problem.problemId&&field.fieldKey===fieldKey)?.revision;
        if(!revision)throw new Error("Refresh this problem before editing it offline");
        operations.push({kind:"FIELD_PATCH",operationId:crypto.randomUUID(),observedAt:new Date().toISOString(),
          recordKind:"PROBLEM",recordId:problem.problemId,fieldKey,expectedFieldRevision:revision,value});
      }
      if(operations.length)await offline.queueOperations(operations);
      setEditing(false);setNotice(operations.length?"Problem details saved on this device":"No changes to save");
    }catch(caught){setError(caught instanceof Error?caught.message:"Could not save problem details");}
    finally{setBusy(false);}
  };
  const archive=async()=>{
    const fields=await archiveForm.validate();setBusy(true);setError(undefined);
    try{
      await offline.queueOperations([{kind:"ARCHIVE_STATE",operationId:crypto.randomUUID(),observedAt:new Date().toISOString(),
        targetKind:"PROBLEM",targetId:problem.problemId,expectedLifecycleRevision:problem.lifecycleRevision,
        archiveState:problem.archiveState==="ACTIVE"?"ARCHIVED":"ACTIVE",reason:fields.reason}]);
      setArchiveOpen(false);setNotice("Archive change saved on this device");
    }catch(caught){setError(caught instanceof Error?caught.message:"Could not save archive change");}
    finally{setBusy(false);}
  };
  return <Card size="small" title={nameMark?<Space size={6}>{name}<UnverifiedTag entry={nameMark}/></Space>:name} aria-label={t("Saved problem {value1}", {value1: name})}>
    <Space direction="vertical" style={{width:"100%"}}>
      <ImportedClimbDetails savedDetails id={problem.problemId} record={problem.record} online={offline.online}>
      <Space wrap>{problem.gradeValue?<GradeChip grade={problem.gradeValue}/>:null}<UnverifiedTag entry={gradeMark}/><Tag>{problem.archiveState==="ACTIVE" ? t("Active") : t("Archived")}</Tag></Space>
      <div style={{whiteSpace:"pre-wrap"}}><ProblemDescription value={problem.description} references={references}/> <UnverifiedTag entry={descriptionMark}/></div>
      <Space wrap><Button disabled={!offline.canCapture("rockdev.topo.draw")||problem.archiveState!=="ACTIVE"} onClick={open}>{t("Edit saved problem details")}</Button>
        <Button disabled={!offline.canCapture("rockdev.topo.draw")} onClick={()=>{archiveForm.reset();setArchiveOpen(true);}}>
          {problem.archiveState==="ACTIVE" ? t("Archive saved problem") : t("Restore saved problem")}</Button></Space>
      {notice?<BodyText>{tm(notice)}</BodyText>:null}
      {error?<Alert tone="error" title={tm(error)} />:null}
      </ImportedClimbDetails>
    </Space>
    <ConfirmationDialog title={t("Edit {value1}", {value1: name})} open={editing} onDismiss={()=>{if(!busy)setEditing(false);}} confirm={{ busy: busy, label: t("Save on device"), onPress: ()=>void save() }}>
      <Form controller={form} name={`saved-problem-${problem.problemId}`} layout="vertical">
        <Field name="name" label={t("Problem name")}><Input maxLength={240} /></Field>
        <Field name="grade" label={t("Font grade")}><FontGradeSelect/></Field>
        <Field name="description" label={t("Description")} rules={[{required:true,whitespace:true}]}><ProblemDescriptionInput references={references.filter(p=>p.id!==problem.problemId)}/></Field>
        <Field name="landing" label={t("Landing")}><ComboBox clearable options={[1,2,3].map(value=>({value,label:t("{value1} stars", {value1: value})}))} /></Field>
        <Field name="highball" label={t("Highball")} bindChecked><Switch /></Field>
        <Field name="tide" label={t("Tide dependent")} bindChecked><Switch /></Field>
      </Form>
      {error?<Alert tone="error" title={tm(error)} />:null}
    </ConfirmationDialog>
    <ConfirmationDialog title={problem.archiveState==="ACTIVE" ? t("Archive {value1}", {value1: name}) : t("Restore {value1}", {value1: name})} open={archiveOpen} onDismiss={()=>{if(!busy)setArchiveOpen(false);}} confirm={{ busy: busy, label: t("Save on device"), onPress: ()=>void archive() }}>
      <Form controller={archiveForm} name={`saved-problem-archive-${problem.problemId}`} layout="vertical"><Field name="reason" label={t("Reason")} rules={[{required:true,whitespace:true}]}>
        <TextArea maxLength={2000} /></Field></Form>
      {error?<Alert tone="error" title={tm(error)} />:null}
    </ConfirmationDialog>
  </Card>;
}
