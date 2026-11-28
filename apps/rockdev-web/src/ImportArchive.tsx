import {useState} from 'react';
import {Alert,Button,Collapse,Input,List,Pagination,Segmented,Select,Space,Spin,Typography} from 'antd';
import {TopoViewer} from '@topomare/rockexplorer';
import {z} from 'zod';
import {MarkedExcerpt} from './ImportEvidence.js';
import {importQuery,importsPath,ImportsError} from './imports-api.js';
import type {ImportsLocation} from './imports-location.js';
import {useImportData} from './use-import-data.js';
import {useLanguage} from './language.js';

const id=z.string().uuid(),pageSize=30;
const sourceRow=z.object({sourceId:id,documentId:id.nullable(),displayName:z.string(),sourceKind:z.enum(['file','web']),
  parentSourceId:id.nullish(),sourceUrl:z.string().nullish()});
const sources=z.object({items:z.array(sourceRow),total:z.number().int().nonnegative()});
const citation=z.object({pageId:id,pageNumber:z.number(),sourceText:z.string()});
const fact=z.object({key:z.string(),field:z.string(),value:z.unknown(),decision:z.string(),verificationNote:z.string().nullish(),citation,
  supportingCitations:z.array(citation).optional(),approval:z.object({id}).nullish()});
const snapshot=z.object({sourceId:id,documentId:id.nullable(),displayName:z.string(),
  versions:z.array(z.object({documentId:id,capturedAt:z.string(),current:z.boolean(),approvedFacts:z.number()})),
  pages:z.array(z.object({id,pageNumber:z.number(),title:z.string().nullish(),language:z.string().nullish(),text:z.string(),
    sourceUrl:z.string().nullish(),imageUrl:z.string().nullish()})),
  subjects:z.array(z.object({key:z.string(),name:z.string(),section:z.string(),facts:z.array(fact)})),
  deliveries:z.array(z.object({id,state:z.string(),errorCode:z.string().nullish(),receipt:z.unknown()})),
});
const topoExport=z.object({exportReady:z.boolean()});
const history=z.object({events:z.array(z.object({id,kind:z.string(),at:z.string().nullable(),details:z.unknown()}))});
const locationPath=(path:string)=>'/archive'+path;
const href=(path:string)=>'/api'+importsPath+locationPath(path);

function safeWebsite(raw:string|null|undefined){
  if(!raw)return undefined;
  try{const url=new URL(raw);return (url.protocol==='https:'||url.protocol==='http:')&&!url.username&&!url.password?url.href:undefined;}catch{return undefined;}
}

function PageControl({total,offset,change}:{total:number;offset:number;change:(offset:number)=>void}){
  return total>pageSize?<Pagination size="small" current={1+Math.floor(offset/pageSize)} pageSize={pageSize} total={total}
    showSizeChanger={false} onChange={page=>change((page-1)*pageSize)}/>:null;
}

function ArchiveLoad({error,onRetry}:{error?:Error|undefined;onRetry:()=>void}){
  const {t}=useLanguage();
  if(!error)return <Spin/>;
  const key=error instanceof ImportsError&&error.status===404?'Archived source not found':'Unable to load the import archive';
  return <Alert type="error" message={t(key)} action={<Button onClick={onRetry}>{t('Reload')}</Button>}/>;
}

function ArchiveEvidence({data,loc,onChange}:{data:z.infer<typeof snapshot>;loc:ImportsLocation;onChange:(v:ImportsLocation)=>void}){
  const {t}=useLanguage(),[search,setSearch]=useState(''),[lang,setLang]=useState<string>(),[offset,setOffset]=useState(0);
  const languages=Array.from(new Set(data.pages.flatMap(v=>v.language?[v.language]:[]))).sort();
  const needle=search.toLocaleLowerCase();
  const pages=data.pages.filter(page=>(!lang||page.language===lang)&&(!needle||(page.title??'').toLocaleLowerCase().includes(needle)||page.text.toLocaleLowerCase().includes(needle)));
  const selected=data.pages.find(p=>p.id===loc.archivePage);
  return <Space direction="vertical" className="workspace-panel-content">
    <Input.Search aria-label={t('Search captured pages')} placeholder={t('Search captured pages')} allowClear maxLength={200} onSearch={q=>{setSearch(q.trim());setOffset(0);}}/>
    {languages.length?<Select allowClear aria-label={t('Capture language')} placeholder={t('All languages')} value={lang} options={languages.map(value=>({value,label:value}))}
      onChange={v=>{setLang(v);setOffset(0);}}/>:null}
    {selected?<Collapse activeKey={['page']} items={[{key:'page',label:t('Page {number}',{number:selected.pageNumber}),children:<Space direction="vertical">
      {selected.imageUrl?<TopoViewer url={href('/source-pages/'+selected.id+'/image')} alt={t('Source page {number}',{number:selected.pageNumber})}/>:null}
      {selected.text?<Typography.Paragraph style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{selected.text}</Typography.Paragraph>:null}
      {safeWebsite(selected.sourceUrl)?<a href={safeWebsite(selected.sourceUrl)} rel="noreferrer" target="_blank">{t('Visit original website')}</a>:null}
      <Button onClick={()=>onChange({...loc,archivePage:undefined})}>{t('Close page')}</Button>
    </Space>}]}/>:null}
    {loc.archivePage&&!selected?<Alert type="info" message={t('Archived page not found')}/>:null}
    <List dataSource={pages.slice(offset,offset+pageSize)} locale={{emptyText:t('No matching captured pages')}} renderItem={page=>
      <List.Item><Space direction="vertical" size={4}>
        <Button type="link" onClick={()=>onChange({...loc,archivePage:page.id})}>{page.title||t('Page {number}',{number:page.pageNumber})}</Button>
        {page.text?<Typography.Paragraph><MarkedExcerpt text={page.text} query={search}/></Typography.Paragraph>:null}
      </Space></List.Item>}/>
    <PageControl total={pages.length} offset={offset} change={setOffset}/>
  </Space>;
}

function ArchiveReadings({data,onPage}:{data:z.infer<typeof snapshot>;onPage:(page:string)=>void}){
  const {t}=useLanguage(),[offset,setOffset]=useState(0);
  return <Space direction="vertical" className="workspace-panel-content">
    <List dataSource={data.subjects.slice(offset,offset+pageSize)} locale={{emptyText:t('No archived readings')}} renderItem={subject=>
      <List.Item><Collapse items={[{key:subject.key,label:[subject.name,subject.section].filter(Boolean).join(' · '),children:
        <List dataSource={subject.facts} renderItem={reading=><List.Item key={reading.key}><Space direction="vertical" size={2}>
          <Typography.Text strong>{t(reading.field)} · {t(reading.decision)}</Typography.Text>
          {reading.value==null?null:<Typography.Text>{typeof reading.value==='object'?JSON.stringify(reading.value):String(reading.value)}</Typography.Text>}
          {reading.verificationNote?<Typography.Text>{reading.verificationNote}</Typography.Text>:null}
          {[reading.citation,...(reading.supportingCitations??[])].map((item,i)=><div key={i}>
            <Button type="link" onClick={()=>onPage(item.pageId)}>{t('Page {number}',{number:item.pageNumber})}</Button>
            {item.sourceText?<Typography.Paragraph>{item.sourceText}</Typography.Paragraph>:null}
          </div>)}
          {reading.approval?<Typography.Text type="secondary">{t('Archived approval')} · {reading.approval.id}</Typography.Text>:null}
        </Space></List.Item>}/>
      }]}/></List.Item>}/>
    <PageControl total={data.subjects.length} offset={offset} change={setOffset}/>
  </Space>;
}

function ArchiveHistory({data,refresh,onRetry}:{data:z.infer<typeof snapshot>;refresh:number;onRetry:()=>void}){
  const {t,dateLocale}=useLanguage();
  const timeline=useImportData(data.documentId?locationPath('/documents/'+data.documentId+'/timeline'):undefined,history,refresh);
  return <Space direction="vertical" className="workspace-panel-content">
    {data.deliveries.length?<List header={t('Archived deliveries')} dataSource={data.deliveries} renderItem={delivery=>
      <List.Item><Space direction="vertical" size={4}><Typography.Text>{t(delivery.state)} · {delivery.id}</Typography.Text>
      {delivery.errorCode?<Typography.Text>{delivery.errorCode}</Typography.Text>:null}
      {delivery.receipt==null?null:<details><summary>{t('Owner receipt')}</summary><Typography.Text>{JSON.stringify(delivery.receipt)}</Typography.Text></details>}</Space></List.Item>}/>:null}
    {data.documentId?(timeline?.data?<List header={t('History')} dataSource={timeline.data.events} locale={{emptyText:t('No processing history yet')}}
      renderItem={item=><List.Item key={item.id}><Space direction="vertical" size={2}><Typography.Text>{t(item.kind)}{item.at?' · '+new Date(item.at).toLocaleString(dateLocale):''}</Typography.Text>
      {item.details==null?null:<details><summary>{t('Details')}</summary><Typography.Text>{JSON.stringify(item.details)}</Typography.Text></details>}</Space></List.Item>}/>:
      <ArchiveLoad error={timeline?.error} onRetry={onRetry}/>):null}
  </Space>;
}

export function ImportArchive({loc,onChange,onNavigate}:{loc:ImportsLocation;onChange:(v:ImportsLocation)=>void;onNavigate:(v:ImportsLocation)=>void}){
  const {t,dateLocale}=useLanguage(),[refresh,setRefresh]=useState(0),[kind,setKind]=useState<'file'|'web'>();
  const source=loc.source,tab=loc.tab==='proposals'||loc.tab==='history'?loc.tab:'evidence';
  const archive=useImportData(!source?locationPath('/sources')+importQuery({q:loc.search,offset:loc.offset}):undefined,sources,refresh);
  const selected=useImportData(source?locationPath('/sources/'+source)+importQuery({documentId:loc.version}):undefined,snapshot,refresh);
  const reload=()=>setRefresh(n=>n+1),data=selected?.data;
  const exportInfo=useImportData(data&&data.documentId&&kind!=='web'?locationPath('/documents/'+data.documentId+'/topo-records'):undefined,
    topoExport,refresh);
  return <Space direction="vertical" className="workspace-panel-content">
    <Typography.Text type="secondary">{t('Read-only import archive')}</Typography.Text>
    {source?<Button type="link" onClick={()=>onChange({archive:true,search:loc.search,offset:loc.offset})}>{t('Back to archived sources')}</Button>:
      <Button type="link" onClick={()=>onNavigate({})}>{t('Active sources')}</Button>}
    {source?(data?<><Typography.Title level={5}>{data.displayName}</Typography.Title>
      {data.versions.length?<Select<string> aria-label={t('Capture version')} value={data.documentId??null} options={data.versions.map(v=>({value:v.documentId,
        label:new Date(v.capturedAt).toLocaleDateString(dateLocale)+(v.current?' · '+t('Current'):'')+' · '+t('{count} approved readings',{count:v.approvedFacts})}))}
        onChange={version=>onChange({...loc,version,archivePage:undefined})}/>:null}
      {kind!=='web'&&data.documentId?<Space wrap><a href={href('/documents/'+data.documentId+'/source')} download>{t('Download stored document')}</a>
        {exportInfo?.data?.exportReady?<a href={href('/documents/'+data.documentId+'/topo-export')} download>{t('Download approved topos')}</a>:null}</Space>:null}
      <Segmented<"evidence"|"proposals"|"history"> value={tab} options={[{value:'evidence',label:t('Evidence')},{value:'proposals',label:t('Archived readings')},{value:'history',label:t('History')}]}
        onChange={v=>onChange({...loc,tab:v,archivePage:undefined})}/>
      {tab==='proposals'?<ArchiveReadings key={data.documentId} data={data} onPage={archivePage=>onChange({...loc,tab:'evidence',archivePage})}/>:
        tab==='history'?<ArchiveHistory data={data} refresh={refresh} onRetry={reload}/>:
        <ArchiveEvidence key={data.documentId} data={data} loc={loc} onChange={onChange}/>}
      </>:<ArchiveLoad error={selected?.error} onRetry={reload}/>):<>
      <Input.Search aria-label={t('Search archived sources')} placeholder={t('Search archived sources')} allowClear defaultValue={loc.search} maxLength={200}
        onSearch={q=>onChange({...loc,search:q.trim()||undefined,offset:0})}/>
      {archive?.data?<><List dataSource={archive.data.items} locale={{emptyText:t('No matching archived sources')}} renderItem={row=>
        <List.Item key={row.sourceId}><Space direction="vertical" size={0} style={{paddingInlineStart:row.parentSourceId?16:0}}>
          <Button type="link" onClick={()=>{setKind(row.sourceKind);onNavigate({...loc,source:row.sourceId,version:row.documentId??undefined,tab:'evidence'});}}>{row.displayName}</Button>
          <Typography.Text type="secondary">{t(row.sourceKind==='web'?'Website':'File')}</Typography.Text>
        </Space></List.Item>}/>
        <PageControl total={archive.data.total} offset={loc.offset??0} change={offset=>onChange({...loc,offset})}/>
      </>:<ArchiveLoad error={archive?.error} onRetry={reload}/>}
    </>}
  </Space>;
}
