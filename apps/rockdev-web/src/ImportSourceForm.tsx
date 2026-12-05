import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Collapse,Form,Input,InputNumber,Progress,Select,Space,Typography} from 'antd';
import {z} from 'zod';
import {assignments,bibliography,categoryList,ImportsError,jsonBody,readImports,type Bibliography} from './imports-api.js';
import {addImportFile} from './imports-upload.js';
import {saveSourceLabels,SourceCategoryPicker,SourceLabelFields,validLabels,type SourceLabels} from './ImportSourceDetails.js';
import {useImportData} from './use-import-data.js';
import {useLanguage} from './language.js';

const defaults=z.object({scope:z.enum(['page','section','website']),checkIntervalMinutes:z.number().int().positive()});
type Scope=z.infer<typeof defaults>['scope'];
type Item={key:string;file?:File;url?:string;labels:SourceLabels;scope:Scope;minutes:number;categories:string[];
  sourceId?:string;expectedLabels?:Bibliography|undefined;expectedCategories?:string[]|undefined;conflict?:boolean;done?:boolean;error?:string|undefined};
const emptyLabels:SourceLabels={displayName:'',edition:null,publicationDate:null};

export function ImportSourceForm({actor,onAdded,onChanged}:{actor:string;onAdded:(id:string,name:string)=>void;onChanged:()=>void}) {
  const {t,tm}=useLanguage(),[kind,setKind]=useState<'web'|'file'>('web'),[urls,setUrls]=useState('');
  const [categoryIds,setCategoryIds]=useState<string[]>([]);
  const [labels,setLabels]=useState<SourceLabels>(emptyLabels),[scope,setScope]=useState<Scope>(),[minutes,setMinutes]=useState<number>();
  const [items,setItems]=useState<Item[]>([]),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [progress,setProgress]=useState<{name:string;phase:string;percent:number}>();
  const controller=useRef<AbortController|undefined>(undefined);
  const catalog=useImportData('/source-categories',categoryList),settings=useImportData('/source-defaults',defaults);
  useEffect(()=>()=>controller.current?.abort(),[]);
  const update=(key:string,patch:Partial<Item>)=>setItems(rows=>rows.map(row=>row.key===key?{...row,...patch}:row));
  const captureScope=scope??settings?.data?.scope,interval=minutes??settings?.data?.checkIntervalMinutes;
  const make=(name:string):Item=>({key:crypto.randomUUID(),labels:{...emptyLabels,displayName:name},scope:captureScope??'page',minutes:interval??1440,categories:[]});
  function stageUrls(){
    const lines=urls.split(/\r?\n/).map(line=>line.trim()).filter(Boolean);
    if(!lines.length)return [];
    if(!captureScope||!interval||!Number.isInteger(interval)||interval<5||interval>525600)throw new Error('Choose a valid monitoring interval.');
    const staged=lines.map(url=>{
      let address:URL;
      try{address=new URL(url);}catch{throw new Error('Enter a website URL');}
      if(!['http:','https:'].includes(address.protocol)||address.username||address.password)throw new Error('Enter a website URL');
      const item={...make(url),url,categories:[...categoryIds]};
      if(lines.length===1)item.labels={...labels,displayName:labels.displayName.trim()||url};
      return item;
    });
    setItems(rows=>[...rows,...staged]);setUrls('');setLabels(emptyLabels);setCategoryIds([]);setError('');return staged;
  }
  async function reloadItem(item:Item){
    if(!item.sourceId||controller.current)return;
    const work=new AbortController();controller.current=work;setBusy(true);
    try{
      const path='/sources/'+item.sourceId;
      const [current,assigned]=await Promise.all([readImports(path+'/bibliography',bibliography,{signal:work.signal}),readImports(path+'/categories',assignments,{signal:work.signal})]);
      update(item.key,{labels:current,categories:assigned.categoryIds,expectedLabels:current,expectedCategories:assigned.categoryIds,conflict:false,error:undefined});setError('');
    }catch{if(!work.signal.aborted)update(item.key,{error:'Unable to load source information.'});}
    finally{controller.current=undefined;if(!work.signal.aborted)setBusy(false);}
  }
  const submit=async()=>{
    if(controller.current)return;
    let batch:Item[];
    try{batch=[...items,...stageUrls()];}catch(e){setError((e as Error).message);return;}
    if(!batch.length||batch.some(item=>!validLabels(item.labels))){setError('Check the name and publication date for each source.');return;}
    const work=new AbortController();controller.current=work;setBusy(true);setError('');
    let complete=!batch.some(row=>row.conflict),accepted=false,singleId:string|undefined;
    try{
      for(const item of batch.filter(row=>!row.done&&!row.conflict)){
        let id=item.sourceId;
        const name=item.labels.displayName.trim();
        try{
          work.signal.throwIfAborted();
          setProgress({name,phase:'Adding source',percent:0});
          if(!id){
            if(item.file)id=await addImportFile(item.file,actor,work.signal,(phase,percent)=>setProgress({name,phase,percent}));
            else {
              const response=await readImports('/web-sources',z.object({webSource:z.object({id:z.string().uuid()})}),
                {...jsonBody('POST',{startUrl:item.url,displayName:name,crawlConfig:{scope:item.scope},checkIntervalMinutes:item.minutes}),signal:work.signal});
              id=response.webSource.id;
            }
            update(item.key,{sourceId:id});accepted=true;
          }
          if(item.labels.edition||item.labels.publicationDate||item.file&&name!==item.file.name||item.sourceId&&!item.file){
            const original=item.expectedLabels??await readImports('/sources/'+id+'/bibliography',bibliography,{signal:work.signal});
            update(item.key,{expectedLabels:original});
            await saveSourceLabels(id,original,{displayName:name,edition:item.labels.edition??original.edition,publicationDate:item.labels.publicationDate??original.publicationDate},work.signal);
            update(item.key,{expectedLabels:undefined});
          }
          if(item.categories.length){
            const path='/sources/'+id+'/categories',previous=item.expectedCategories??(await readImports(path,assignments,{signal:work.signal})).categoryIds;
            update(item.key,{expectedCategories:previous});
            await readImports(path,assignments,{...jsonBody('PUT',{categoryIds:item.categories,expectedCategoryIds:previous}),signal:work.signal});
          }
          update(item.key,{done:true,error:undefined});singleId=id;accepted=true;
        }catch(reason){
          complete=false;if(work.signal.aborted)break;
          const conflict=reason instanceof ImportsError&&reason.status===409;
          update(item.key,{conflict,error:conflict?'These settings changed. Reload to see the current values.':reason instanceof Error?reason.message:'Could not add source'});
        }
      }
      if(!work.signal.aborted){
        if(accepted||complete)onChanged();
        if(complete&&batch.length===1&&singleId)onAdded(singleId,batch[0]!.labels.displayName);
      }
    }finally{controller.current=undefined;if(!work.signal.aborted){setBusy(false);setProgress(undefined);}}
  };
  const scopeOptions=(['page','section','website'] as const).map((value,i)=>({value,label:t(['This page','This section','Whole website'][i]!)}));
  return <Form layout="vertical" onFinish={()=>void submit()} disabled={busy}>
    <Form.Item label={t('Source type')}><Select aria-label={t('Source type')} value={kind} onChange={setKind}
      options={[{value:'web',label:t('Website')},{value:'file',label:t('File')}]}/></Form.Item>
    {kind==='web'?<>
      <Form.Item label={t('Website address')}><Input.TextArea rows={2} aria-label={t('Website address')} placeholder={t('One URL per line')} value={urls} onChange={e=>setUrls(e.target.value)}/></Form.Item>
      {urls.trim().split(/\r?\n/).length===1?<SourceLabelFields value={labels} onChange={setLabels}/>:null}
      {catalog?.data?<SourceCategoryPicker catalog={catalog.data.items} value={categoryIds} onChange={setCategoryIds}/>:null}
      <Form.Item label={t('Pages to import')}><Select aria-label={t('Pages to import')} value={captureScope} onChange={setScope} options={scopeOptions}/></Form.Item>
      <Form.Item label={t('Check every (minutes)')}><InputNumber<number> min={5} max={525600} precision={0} value={interval??null} onChange={v=>setMinutes(v??undefined)}/></Form.Item>
      {settings?.error?<Alert type="error" message={t('Unable to load source information.')}/>:null}
      <Button disabled={!urls.trim()||!captureScope} onClick={()=>{try{stageUrls();}catch(e){setError((e as Error).message);}}}>{t('Add websites to batch')}</Button>
    </>:<Form.Item label={t('Source file')}><input type="file" multiple disabled={busy} aria-label={t('Source file')} accept=".pdf,.png,.jpg,.jpeg,.webp,.tif,.tiff,.bmp,.docx,.zip,.7z"
      onChange={e=>{const files=Array.from(e.target.files??[]);setItems(rows=>[...rows,...files.map(file=>({...make(file.name),file}))]);e.target.value='';}}/></Form.Item>}
    {items.length?<Collapse items={items.map(item=>({key:item.key,label:item.labels.displayName||item.url||item.file?.name,
      extra:item.done?t('Source added'):item.error?<Typography.Text type="danger">{t('Needs attention')}</Typography.Text>:undefined,
      children:item.done?<Button onClick={()=>onAdded(item.sourceId!,item.labels.displayName)}>{t('Open source')}</Button>:<>
        {item.error?<Alert type="error" message={t(item.error)} action={item.conflict?<Button onClick={()=>void reloadItem(item)}>{t('Reload')}</Button>:null}/>:null}
        <SourceLabelFields value={item.labels} onChange={value=>update(item.key,{labels:value})}/>
        {catalog?.data?<SourceCategoryPicker catalog={catalog.data.items} value={item.categories} onChange={categories=>update(item.key,{categories})}/>:null}
        <Button disabled={busy} onClick={()=>setItems(rows=>rows.filter(row=>row.key!==item.key))}>{t('Remove from batch')}</Button></>}))}/>:null}
    {error?<Alert type="error" message={tm(error)}/>:null}
    {progress?<div role="status">{progress.name} · {t(progress.phase)}<Progress percent={progress.percent}/></div>:null}
    <Space><Button htmlType="submit" type="primary" loading={busy} disabled={!items.some(row=>!row.done&&!row.conflict)&&!urls.trim()}>{t('Add source')}</Button>
      {items.some(row=>row.done)?<Button onClick={()=>setItems(rows=>rows.filter(row=>!row.done))}>{t('Clear finished')}</Button>:null}</Space>
  </Form>;
}
