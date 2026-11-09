import {GradeChip} from '@topomare/rockexplorer';
import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Dropdown,Space} from 'antd';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {RockdevUndrawnProblemSchema,type RockdevUndrawnProblem} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
/** Add a native drawing to existing metadata without changing problem identity. */
export function ExistingProblemPicker({boulderId,photoId,disabled,onAttached}:{boulderId:string;photoId:string;disabled:boolean;onAttached:(id:string)=>Promise<void>}){
 const {t,tm}=useLanguage(),[problems,setProblems]=useState<RockdevUndrawnProblem[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState<string>();
 const pending=useRef<{id:string;mutationId:string;expectedRevision:number}|undefined>(undefined);
 useEffect(()=>{let active=true;const controller=new AbortController();
  void apiRequest(`/v1/rockdev/problems/without-drawing?placeId=${encodeURIComponent(boulderId)}`,{signal:controller.signal}).then(async r=>{
    if(!r.ok)throw Error(t('Could not load problem details'));const body=await r.json() as {problems:unknown};const values=RockdevUndrawnProblemSchema.array().max(50000).parse(body.problems);if(active)setProblems(values);
  }).catch(e=>{if(active)setError(e instanceof Error?e.message:String(e));});
  return()=>{active=false;controller.abort();};
 },[boulderId,t]);
 const attach=async(id:string)=>{const problem=problems.find(p=>p.problemId===id);if(!problem||busy)return;
  setBusy(true);setError(undefined);
  if(pending.current?.id!==id)pending.current={id,mutationId:crypto.randomUUID(),expectedRevision:problem.revision};
  try{const r=await apiRequest(`/v1/rockdev/problems/${id}/attach-photo`,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({photoId,mutationId:pending.current.mutationId,expectedRevision:pending.current.expectedRevision})});
   if(!r.ok){const body=await r.json();throw Error(typeof body.message==='string'?body.message:t('Could not attach problem'));}
   setProblems(values=>values.filter(p=>p.problemId!==id));pending.current=undefined;await onAttached(id);
  }catch(e){setError(e instanceof Error?e.message:String(e));}finally{setBusy(false);}
 };
 return <Space direction="vertical">{problems.length?<Dropdown menu={{items:problems.map(p=>({key:p.problemId,label:<>{p.name}{p.grade?<GradeChip grade={p.grade}/>:null}</>})),onClick:({key})=>void attach(key)}} trigger={['click']} disabled={disabled||busy}>
  <Button loading={busy}>{t('Draw existing problem')}</Button>
 </Dropdown>:null}{error?<Alert type="warning" message={tm(error)}/>:null}</Space>;
}
