import {useState} from 'react';
import {Alert,Button,Empty,Input,List,Pagination,Select,Space,Spin,Typography} from 'antd';
import {z} from 'zod';
import {ImportEvidence,MarkedExcerpt} from './ImportEvidence.js';
import {importQuery,importsPath} from './imports-api.js';
import {useImportData} from './use-import-data.js';
import {useLanguage} from './language.js';

const edition=z.object({id:z.string().uuid(),number:z.number(),capturedAt:z.string().nullable(),current:z.boolean(),hasOriginal:z.boolean()});
const editions=z.object({items:z.array(edition),hasMore:z.boolean(),selected:edition.optional()});
const captures=z.object({items:z.array(z.object({id:z.string().uuid(),pageNumber:z.number(),title:z.string().nullable(),text:z.string().nullish(),
  imageUrl:z.string().nullable()})),total:z.number(),languages:z.array(z.string().nullable())});

function CapturePages({source,version}:{source:string;version:string|undefined}) {
  const {t}=useLanguage(),[search,setSearch]=useState(''),[language,setLanguage]=useState<string>(),[offset,setOffset]=useState(0),[refresh,setRefresh]=useState(0);
  const page=useImportData('/sources/'+source+'/captured'+importQuery({documentId:version,editions:1,q:search,language,offset}),captures,refresh);
  return <Space direction="vertical" className="workspace-panel-content">
    <Input.Search aria-label={t('Search captured pages')} placeholder={t('Search captured pages')} allowClear maxLength={200} onSearch={q=>{setSearch(q.trim());setOffset(0);}}/>
    {page?.data?.languages.some(Boolean)||language?<Select allowClear placeholder={t('All languages')} aria-label={t('Capture language')} value={language}
      options={(page?.data?.languages??[]).flatMap(v=>v?[{value:v,label:v}]:[])} onChange={v=>{setLanguage(v);setOffset(0);}}/>:null}
    {page?.error?<Alert type="error" message={t('Unable to load source information.')} action={<Button onClick={()=>setRefresh(n=>n+1)}>{t('Reload')}</Button>}/>:!page?.data?<Spin/>:
    <><List dataSource={page.data.items} locale={{emptyText:<Empty description={t('No matching captured pages')}/>}} renderItem={row=>
      <List.Item key={row.id}><Space direction="vertical" size={2}>
        {row.title?<Typography.Text strong><MarkedExcerpt text={row.title} query={search}/></Typography.Text>:null}
        {row.text?<Typography.Paragraph><MarkedExcerpt text={row.text} query={search}/></Typography.Paragraph>:null}
        <ImportEvidence page={row.id} number={row.pageNumber} image={!!row.imageUrl} highlight={search}/>
      </Space></List.Item>}/>
      {page.data.total>30?<Pagination size="small" current={1+Math.floor(offset/30)} total={page.data.total} pageSize={30} showSizeChanger={false} onChange={p=>setOffset((p-1)*30)}/>:null}</>}
  </Space>;
}

export function ImportCaptureBrowser({source,version,onVersion}:{source:string;version:string|undefined;onVersion:(id:string)=>void}) {
  const {t,dateLocale}=useLanguage(),[offset,setOffset]=useState(0),[refresh,setRefresh]=useState(0);
  const page=useImportData('/sources/'+source+'/editions'+importQuery({offset,selected:version}),editions,refresh);
  const selected=page?.data?.items.find(v=>version?v.id===version:v.current)??page?.data?.selected;
  const visible=page?.data?.items??[],options=selected&&!visible.some(v=>v.id===selected.id)?[selected,...visible]:visible;
  return <Space direction="vertical" className="workspace-panel-content">
    {page?.error?<Alert type="error" message={t('Unable to load source information.')} action={<Button onClick={()=>setRefresh(n=>n+1)}>{t('Reload')}</Button>}/>:page?.data?<Space wrap>
      <Select<string> aria-label={t('Capture version')} placeholder={t('Capture version')} value={version??selected?.id??null} options={options.map(v=>({value:v.id,
        label:[t('Version {number}',{number:v.number}),v.capturedAt?new Date(v.capturedAt).toLocaleDateString(dateLocale):null,v.current?t('Current'):null].filter(Boolean).join(' · ')}))}
        onChange={onVersion}/>
      {offset>0?<Button onClick={()=>setOffset(n=>n-30)}>{t('Newer versions')}</Button>:null}
      {page.data.hasMore?<Button onClick={()=>setOffset(n=>n+30)}>{t('Older versions')}</Button>:null}
    </Space>:<Spin/>}
    {selected?.hasOriginal?<a download href={'/api'+importsPath+'/sources/'+source+'/editions/'+selected.id+'/original'}>{t('Download original')}</a>:null}
    <CapturePages key={version??'current'} source={source} version={version}/>
  </Space>;
}
