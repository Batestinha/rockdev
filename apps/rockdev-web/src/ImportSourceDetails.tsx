import {useState} from 'react';
import {Alert,Button,Checkbox,Form,Input,InputNumber,Select,Space,Spin,Typography} from 'antd';
import {z} from 'zod';
import {assignments,bibliography,category,categoryList,ImportsError,jsonBody,readImports,type Bibliography} from './imports-api.js';
import {useImportData} from './use-import-data.js';
import {useLanguage} from './language.js';

export type SourceLabels=Pick<Bibliography,'displayName'|'edition'|'publicationDate'>;
export type Category=z.infer<typeof category>;

export function SourceLabelFields({value,onChange}:{value:SourceLabels;onChange:(v:SourceLabels)=>void}) {
  const {t}=useLanguage();
  return <>
    <Form.Item label={t('Source name')}><Input aria-label={t('Source name')} maxLength={500} value={value.displayName}
      onChange={e=>onChange({...value,displayName:e.target.value})}/></Form.Item>
    <Form.Item label={t('Edition')}><Input aria-label={t('Edition')} maxLength={200} value={value.edition??''}
      onChange={e=>onChange({...value,edition:e.target.value||null})}/></Form.Item>
    <Form.Item label={t('Publication date')}><Input aria-label={t('Publication date')} placeholder="YYYY / YYYY-MM / YYYY-MM-DD"
      maxLength={10} value={value.publicationDate??''} onChange={e=>onChange({...value,publicationDate:e.target.value||null})}/></Form.Item>
  </>;
}

export function validLabels(value:SourceLabels) {
  if(!value.displayName.trim())return false;
  const date=value.publicationDate;
  if(!date)return true;
  if(!/^\d{4}(-\d{2}(-\d{2})?)?$/.test(date)||date.startsWith('0000'))return false;
  const complete=date+(date.length===4?'-01-01':date.length===7?'-01':'');
  const actual=new Date(complete+'T00:00:00Z');
  return Number.isFinite(+actual)&&actual.toISOString().slice(0,10)===complete;
}

export async function saveSourceLabels(source:string,expected:Bibliography,value:SourceLabels,signal?:AbortSignal) {
  const displayName=value.displayName.trim(),edition=value.edition?.trim()||null;
  if(displayName===expected.displayName&&edition===expected.edition&&value.publicationDate===expected.publicationDate)return;
  await readImports('/sources/'+source+'/label',z.object({id:z.literal(source)}),
    {...jsonBody('PATCH',{displayName,edition,publicationDate:value.publicationDate,expected}),...(signal?{signal}:{})});
}

export function SourceCategoryPicker({catalog,value,onChange}:{catalog:Category[];value:string[];onChange:(v:string[])=>void}) {
  const {t}=useLanguage();
  return <Form.Item label={t('Source categories')}><Select mode="multiple" aria-label={t('Source categories')} value={value}
    options={catalog.filter(c=>!c.archived||value.includes(c.id)).map(c=>({value:c.id,label:c.name}))}
    onChange={onChange} maxCount={50}/></Form.Item>;
}

export function SourceDetailsEditor({source,editable,onSaved}:{source:string;editable:boolean;onSaved:()=>void}) {
  const {t}=useLanguage(),[reload,setReload]=useState(0);
  const meta=useImportData('/sources/'+source+'/bibliography',bibliography,reload);
  const categories=useImportData('/source-categories',categoryList,reload);
  const assigned=useImportData('/sources/'+source+'/categories',assignments,reload);
  const [draft,setDraft]=useState<SourceLabels>(),[ids,setIds]=useState<string[]>(),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
  const reset=()=>{setDraft(undefined);setIds(undefined);setNotice('');setReload(n=>n+1);};
  if(meta?.error||categories?.error||assigned?.error)return <Alert type="error" message={t('Unable to load source information.')} action={<Button onClick={reset}>{t('Reload')}</Button>}/>;
  if(!meta?.data||!assigned?.data||!categories?.data)return <Spin/>;
  const original=meta.data,value=draft??original,previous=assigned.data.categoryIds;
  const save=async()=>{
    setBusy(true);setNotice('');
    try{
      if(draft){await saveSourceLabels(source,original,draft);setDraft(undefined);setReload(n=>n+1);}
      if(ids){await readImports('/sources/'+source+'/categories',assignments,jsonBody('PUT',{categoryIds:ids,expectedCategoryIds:previous}));setIds(undefined);}
      setReload(n=>n+1);setNotice('Settings saved');onSaved();
    }catch(error){setNotice(error instanceof ImportsError&&error.status===409?'These settings changed. Reload to see the current values.':'Could not save settings.');}
    finally{setBusy(false);}
  };
  return <Form layout="vertical" disabled={busy||!editable} onFinish={()=>void save()}>
    <Typography.Text strong>{t('Current edition details')}</Typography.Text>
    <SourceLabelFields value={value} onChange={setDraft}/>
    <SourceCategoryPicker catalog={categories.data.items} value={ids??previous} onChange={setIds}/>
    {editable?<Space><Button htmlType="submit" loading={busy} disabled={(!draft&&!ids)||!validLabels(value)}>{t('Save source details')}</Button>
      <Button onClick={reset}>{t('Reload')}</Button></Space>:null}
    {notice?<Typography.Paragraph role="status">{t(notice)}</Typography.Paragraph>:null}
  </Form>;
}

export function ImportCategoryManager({onSaved}:{onSaved:()=>void}) {
  const {t,tm}=useLanguage(),[reload,setReload]=useState(0),[edit,setEdit]=useState<Category>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const data=useImportData('/source-categories',categoryList,reload);
  const reset=()=>{setError('');setEdit(undefined);setReload(n=>n+1);};
  async function save(){
    if(!edit)return;
    setBusy(true);setError('');
    try{
      await readImports('/source-categories/'+edit.id,category,jsonBody('PUT',{name:edit.name.trim(),description:edit.description,position:edit.position,
        archived:edit.archived,expectedRevision:edit.revision||null}));
      reset();onSaved();
    }catch(e){setError(e instanceof ImportsError&&e.status===409?'These settings changed. Reload to see the current values.':'Could not save settings.');}
    finally{setBusy(false);}
  }
  return <Space direction="vertical">
    {data?.error||error?<Alert type="error" message={tm(error||'Unable to load source information.')} action={<Button onClick={reset}>{t('Reload')}</Button>}/>:null}
    {!data?.data?null:<Space wrap><Select aria-label={t('Edit category')} placeholder={t('Edit category')} value={edit?.revision?edit.id:undefined} disabled={busy}
      options={data.data.items.map(c=>({value:c.id,label:c.name+(c.archived?' · '+t('Archived'):'')}))}
      onChange={id=>{setEdit(data.data?.items.find(c=>c.id===id));setError('');}}/>
      <Button disabled={busy} onClick={()=>setEdit({id:crypto.randomUUID(),revision:0,name:'',description:'',position:Math.min(10000,Math.max(0,...(data?.data?.items??[]).map(c=>c.position))+1),archived:false})}>{t('Add category')}</Button></Space>}
    {edit?<Form layout="vertical" disabled={busy} onFinish={()=>void save()}>
      <Form.Item label={t('Category name')}><Input aria-label={t('Category name')} value={edit.name} maxLength={80} onChange={e=>setEdit({...edit,name:e.target.value})}/></Form.Item>
      <Form.Item label={t('Description')}><Input.TextArea aria-label={t('Description')} value={edit.description} maxLength={500} onChange={e=>setEdit({...edit,description:e.target.value})}/></Form.Item>
      <Form.Item label={t('Display order')}><InputNumber aria-label={t('Display order')} value={edit.position} precision={0} min={0} max={10000} onChange={v=>setEdit({...edit,position:v??0})}/></Form.Item>
      <Checkbox checked={edit.archived} onChange={e=>setEdit({...edit,archived:e.target.checked})}>{t('Archived')}</Checkbox>
      <Space><Button htmlType="submit" loading={busy} disabled={!edit.name.trim()}>{t('Save category')}</Button><Button onClick={reset}>{t('Cancel')}</Button></Space>
    </Form>:null}
  </Space>;
}
