import {Alert,Button,Input,InputNumber,Select,Space,Typography} from 'antd';
import {useRef,useState} from 'react';
import {ImportsError,printedReadings,saveImportReading} from './imports-api.js';
import {useLanguage} from './language.js';

type Reading={factId:string;field:string;value?:unknown;verificationNote:string|null;doubtful?:boolean|undefined;uncertain?:boolean|undefined};
export type ReadingOutcome='unchanged'|'reassembling'|'stale';
type Props={fact:Reading;canEdit:boolean;disabled:boolean;proposal:string;path:string;digest:string;
  format:(value:unknown)=>string;onBusy:(busy:boolean)=>void;onChanged:(outcome:ReadingOutcome)=>void};

export function ImportReadingEditor({fact,canEdit,disabled,proposal,path,digest,format,onBusy,onChanged}:Props) {
  const {t}=useLanguage();
  const [editing,setEditing]=useState(false),[value,setValue]=useState(fact.value),[note,setNote]=useState('');
  const [choice,setChoice]=useState<number>(),[busy,setBusy]=useState(false),[error,setError]=useState(false);
  const attempt=useRef<{body:string;id:string}|undefined>(undefined);
  const options=printedReadings(fact.value);
  const scalar=['string','number','boolean'].includes(typeof fact.value);
  const label=t(fact.field);
  function start() {
    setValue(fact.value);setNote('');setChoice(undefined);setError(false);setEditing(true);
  }
  async function save() {
    if(!canEdit||disabled||busy||(options.length&&choice===undefined))return;
    const selected=options.length?options[choice!]:value;
    const edit={factId:fact.factId,value:selected,...(note.trim()?{note:note.trim()}:{})};
    const body=JSON.stringify([digest,edit]);
    if(attempt.current?.body!==body)attempt.current={body,id:crypto.randomUUID()};
    setBusy(true);setError(false);onBusy(true);
    try {
      const state=await saveImportReading(path,proposal,attempt.current.id,digest,edit);
      setEditing(false);onChanged(state);
    }catch(reason){
      if(reason instanceof ImportsError&&reason.status===409){setEditing(false);onChanged('stale');}
      else setError(true);
    }finally{setBusy(false);onBusy(false);}
  }
  return <Space direction="vertical" size="small">
    <Typography.Text>{label} · {options.length?options.map(format).join(' / '):format(fact.value)}</Typography.Text>
    {fact.doubtful||fact.uncertain?<Typography.Text type="warning">{t(fact.doubtful?'Needs a decision':'Uncertain reading')}</Typography.Text>:null}
    {fact.verificationNote?<Typography.Text type="secondary">{fact.verificationNote}</Typography.Text>:null}
    {canEdit&&(scalar||options.length>0)&&!editing?<Button type="link" disabled={disabled} onClick={start}>{t('Edit reading')}</Button>:null}
    {canEdit&&editing?<Space direction="vertical">
      {options.length?<Select aria-label={t('Printed reading')} placeholder={t('Choose a printed reading')} value={choice}
        options={options.map((item,index)=>({value:index,label:format(item)}))} onChange={setChoice}/>:
        typeof fact.value==='boolean'?<Select aria-label={label} value={String(value)} onChange={v=>setValue(v==='true')}
          options={[{value:'true',label:t('Yes')},{value:'false',label:t('No')}]}/>:
        typeof fact.value==='number'?<InputNumber aria-label={label} value={typeof value==='number'?value:null}
          onChange={next=>{if(next!==null)setValue(next);}}/>:<Input.TextArea aria-label={label} value={String(value??'')} onChange={event=>setValue(event.target.value)}/>}
      <Input aria-label={t('Source note (optional)')} placeholder={t('Source note (optional)')} value={note} maxLength={2000} onChange={e=>setNote(e.target.value)}/>
      {error?<Alert type="error" message={t('Could not save the reading. Refresh the proposal before retrying.')}/>:null}
      <Space wrap><Button loading={busy} disabled={disabled||Boolean(options.length&&choice===undefined)} onClick={()=>void save()}>{t('Save correction')}</Button>
        <Button disabled={disabled||busy} onClick={()=>setEditing(false)}>{t('Cancel')}</Button></Space>
    </Space>:null}
  </Space>;
}
