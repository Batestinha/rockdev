import { BodyText, Button, Checkbox, ConfirmAction, ListRow, RecordList, Space } from "@topomare/ui";
import {useEffect,useRef,useState} from 'react';

import {ProblemDetails} from '@topomare/rockexplorer';
import {z} from 'zod';
import {ImportsError,jsonBody,proposals,readImports} from './imports-api.js';
import {proposalGrade} from './ImportRecordPreview.js';
import {useLanguage} from './language.js';

type Page=z.infer<typeof proposals>;
type Choice={proposalId:string;reviewSha256:string};
export function selectedProposals(items:Page['items'],selection:Record<string,string>):Choice[] {
  return items.flatMap(row=>row.state==='awaiting_review'&&row.reviewSha256&&selection[row.id]===row.reviewSha256?
    [{proposalId:row.id,reviewSha256:row.reviewSha256}]:[]).slice(0,50);
}

export async function approveSelection(rows:Choice[],send:(part:Choice[])=>Promise<void>,progress=new Map<string,'split'|'confirmed'>()) {
  const key=JSON.stringify(rows);
  if(progress.get(key)==='confirmed')return;
  if(!progress.has(key)){
    try{await send(rows);progress.set(key,'confirmed');return;}catch(e){
      if(!(e instanceof ImportsError)||e.code!=='proposal_batch_too_large'||rows.length<2)throw e;
      progress.set(key,'split');
    }
  }
  const half=Math.ceil(rows.length/2);
  await approveSelection(rows.slice(0,half),send,progress);await approveSelection(rows.slice(half),send,progress);
  progress.set(key,'confirmed');
}

export function ImportProposalBatch({source,data,canReview,empty,onOpen,onSaved}:{source:string;data:Page;canReview:boolean;empty:string;onOpen:(id:string)=>void;onSaved:()=>void}) {
  const {t}=useLanguage(),[selection,setSelection]=useState<Record<string,string>>({}),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const progress=useRef(new Map<string,'split'|'confirmed'>()),requests=useRef(new Map<string,string>()),controller=useRef<AbortController|undefined>(undefined);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const choices=selectedProposals(data.items,selection),all=data.items.filter(v=>v.reviewSha256&&v.state==='awaiting_review').slice(0,50);
  async function approve(){
    if(!canReview||controller.current||!data.runId||!choices.length)return;
    const work=new AbortController();controller.current=work;setBusy(true);setNotice('');
    try{
      await approveSelection(choices,async part=>{
        work.signal.throwIfAborted();
        const key=JSON.stringify([source,data.runId,part]),id=requests.current.get(key)??crypto.randomUUID();requests.current.set(key,id);
        const receipt=await readImports('/sources/'+source+'/climb-proposals/decisions',z.object({requestId:z.string().uuid()}),
          {...jsonBody('POST',{requestId:id,runId:data.runId,decision:'approved',proposals:part}),signal:work.signal});
        if(receipt.requestId!==id)throw new Error('Unexpected decision receipt');
      },progress.current);
      setSelection({});requests.current.clear();progress.current.clear();setNotice('Selected proposals approved');onSaved();
    }catch(e){
      if(work.signal.aborted)return;
      if(e instanceof ImportsError&&e.status===409){setSelection({});progress.current.clear();requests.current.clear();setNotice('The proposal has changed. Review the current version.');onSaved();}
      else setNotice('The decision could not be confirmed. You can retry.');
    }finally{controller.current=undefined;if(!work.signal.aborted)setBusy(false);}
  }
  return <Space direction="vertical" className="workspace-panel-content">
    {canReview&&data.runId&&all.length?<Space wrap>
      <Checkbox disabled={busy} checked={choices.length===all.length} indeterminate={choices.length>0&&choices.length<all.length} onChange={e=>setSelection(e.target.checked?Object.fromEntries(all.map(row=>[row.id,row.reviewSha256!])):{})}>{t('Select all listed')}</Checkbox>
      <ConfirmAction title={t('Approve {count} listed proposals?',{count:choices.length})} cancelLabel={t('Cancel')} confirm={{ label: t('Approve'), onPress: approve }}>
        <Button busy={busy} disabled={!choices.length}>{t('Approve selected')}</Button></ConfirmAction></Space>:null}
    <RecordList emptyMessage={t(empty)} records={data.items} renderRow={row=><ListRow key={row.id}><Space>
      {canReview&&row.state==='awaiting_review'&&row.reviewSha256?<Checkbox disabled={busy} aria-label={t('Select proposal')+' · '+(row.climb.name??row.id)} checked={selection[row.id]===row.reviewSha256} onChange={e=>setSelection(prev=>({...prev,[row.id]:e.target.checked?row.reviewSha256!:''}))} />:null}
      <ProblemDetails name={row.climb.name??t('Unnamed climb')} grade={proposalGrade(row.climb.grade,t)} onOpen={()=>onOpen(row.id)}/>
    </Space></ListRow>} />
    {notice?<BodyText role="status">{t(notice)}</BodyText>:null}
  </Space>;
}
