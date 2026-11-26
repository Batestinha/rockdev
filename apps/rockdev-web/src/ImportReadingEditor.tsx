import {Button,Input,InputNumber,Select,Space,Typography} from 'antd';
import {useRef,useState} from 'react';
import {z} from 'zod';
import {jsonBody,readImports} from './imports-api.js';
import {useLanguage} from './language.js';

type Reading={factId:string;field:string;value?:unknown;verificationNote:string|null};
export function ImportReadingEditor({fact,canEdit,path,digest,onChanged,display}:{fact:Reading;canEdit:boolean;path:string;digest:string;onChanged:()=>void;display:string}) {
  const {t}=useLanguage(),[editing,setEditing]=useState(false),[value,setValue]=useState(fact.value);
  const [busy,setBusy]=useState(false),[error,setError]=useState(false),attempt=useRef<{body:string;id:string}|undefined>(undefined);
  const scalar=['string','number','boolean'].includes(typeof fact.value);
  const save=async()=>{
    const body=JSON.stringify({factId:fact.factId,value});
    if(attempt.current?.body!==body)attempt.current={body,id:crypto.randomUUID()};
    setBusy(true);setError(false);
    try{
      await readImports(path,z.object({}).passthrough(),jsonBody('POST',{requestId:attempt.current.id,reviewSha256:digest,edits:[{factId:fact.factId,value}]}));
      setEditing(false);onChanged();
    }catch{setError(true);}finally{setBusy(false);}
  };
  return <Space direction="vertical" size={0}><Typography.Text>{t(fact.field)} · {display}</Typography.Text>
    {fact.verificationNote?<Typography.Text type="secondary">{fact.verificationNote}</Typography.Text>:null}
    {canEdit&&scalar&&!editing?<Button type="link" onClick={()=>{setValue(fact.value);setEditing(true);}}>{t('Edit reading')}</Button>:null}
    {editing?<Space direction="vertical">
      {typeof fact.value==='boolean'?<Select aria-label={t(fact.field)} value={String(value)} onChange={v=>setValue(v==='true')}
        options={[{value:'true',label:t('Yes')},{value:'false',label:t('No')}]}/>:typeof fact.value==='number'?<InputNumber aria-label={t(fact.field)}
          value={typeof value==='number'?value:null} onChange={setValue}/>:<Input.TextArea aria-label={t(fact.field)} value={String(value??'')} onChange={e=>setValue(e.target.value)}/>}
      {error?<Typography.Text type="danger">{t('Could not save the reading. Refresh the proposal before retrying.')}</Typography.Text>:null}
      <Space><Button loading={busy} onClick={()=>void save()}>{t('Save correction')}</Button><Button onClick={()=>setEditing(false)}>{t('Cancel')}</Button></Space>
    </Space>:null}
  </Space>;
}
