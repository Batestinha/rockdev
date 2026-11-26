import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Form,Input,Progress,Select,Space} from 'antd';
import {z} from 'zod';
import {jsonBody,readImports} from './imports-api.js';
import {addImportFile} from './imports-upload.js';
import {useLanguage} from './language.js';

export function ImportSourceForm({actor,onAdded}:{actor:string;onAdded:(id:string,name:string)=>void}) {
  const {t}=useLanguage(),[kind,setKind]=useState<'web'|'file'>('web'),[scope,setScope]=useState<string>(),[interval,setIntervalMinutes]=useState<number>();
  const [name,setName]=useState(''),[url,setUrl]=useState(''),[file,setFile]=useState<File>(),[error,setError]=useState('');
  const [progress,setProgress]=useState<{phase:string;percent:number}>(),work=useRef<AbortController|undefined>(undefined);
  useEffect(()=>()=>work.current?.abort(),[]);
  useEffect(()=>{
    const controller=new AbortController();
    void readImports('/source-defaults',z.object({scope:z.enum(['page','section','website']),checkIntervalMinutes:z.number().int().positive()}),{signal:controller.signal})
      .then(value=>{if(!controller.signal.aborted){setScope(value.scope);setIntervalMinutes(value.checkIntervalMinutes);}})
      .catch(()=>{if(!controller.signal.aborted)setError('Unable to load source information.');});
    return ()=>controller.abort();
  },[]);
  const submit=async()=>{
    if(work.current)return;
    const controller=new AbortController();work.current=controller;setError('');
    try{
      if(kind==='file'&&file) {
        const id=await addImportFile(file,actor,controller.signal,(phase,percent)=>setProgress({phase,percent}));
        onAdded(id,file.name);
      } else if(kind==='web'&&scope&&interval) {
        const parsed=new URL(url);
        if(!['http:','https:'].includes(parsed.protocol))throw new Error('Enter a website URL');
        setProgress({phase:'Adding source',percent:0});
        const result=await readImports('/web-sources',z.object({webSource:z.object({id:z.string().uuid(),displayName:z.string()})}),
          {...jsonBody('POST',{startUrl:url.trim(),displayName:name.trim()||url.trim(),crawlConfig:{scope},checkIntervalMinutes:interval}),signal:controller.signal});
        onAdded(result.webSource.id,result.webSource.displayName);
      }
    }catch(reason){if(!controller.signal.aborted)setError(reason instanceof Error?reason.message:'Could not add source');}
    finally{work.current=undefined;if(!controller.signal.aborted)setProgress(undefined);}
  };
  return <Form layout="vertical" onFinish={()=>void submit()} disabled={!!progress}>
    <Form.Item label={t('Source type')}><Select aria-label={t('Source type')} value={kind} onChange={setKind}
      options={[{value:'web',label:t('Website')},{value:'file',label:t('File')}]}/></Form.Item>
    {kind==='web'?<>
      <Form.Item label={t('Website address')}><Input type="url" required value={url} onChange={event=>setUrl(event.target.value)} aria-label={t('Website address')}/></Form.Item>
      <Form.Item label={t('Source name')}><Input value={name} onChange={event=>setName(event.target.value)} aria-label={t('Source name')}/></Form.Item>
      <Form.Item label={t('Pages to import')}><Select aria-label={t('Pages to import')} value={scope} onChange={setScope}
        options={['page','section','website'].map((value,i)=>({value,label:t(['This page','This section','Whole website'][i]!)}))}/></Form.Item>
    </>:<Form.Item label={t('Source file')}><input type="file" aria-label={t('Source file')} accept=".pdf,.png,.jpg,.jpeg,.webp,.tif,.tiff,.bmp,.docx,.zip,.7z"
      onChange={event=>setFile(event.target.files?.[0])}/></Form.Item>}
    <Space direction="vertical">
      {error?<Alert type="error" showIcon message={t(error)}/>:null}
      {progress?<div role="status">{t(progress.phase)}{kind==='file'?<Progress percent={progress.percent}/>:null}</div>:null}
      <Button htmlType="submit" type="primary" loading={!!progress} disabled={kind==='file'?!file:!url.trim()||!scope||!interval}>{t('Add source')}</Button>
    </Space>
  </Form>;
}
