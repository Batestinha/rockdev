import {useState} from 'react';
import {Alert,Collapse,List,Pagination,Space,Typography} from 'antd';
import {z} from 'zod';
import {importQuery,ImportsError} from './imports-api.js';
import {useImportData} from './use-import-data.js';
import {useLanguage} from './language.js';

const count=z.number().int().nonnegative();
const progress=z.object({
  identified:count,received:count,allViewsChecked:count,totalEntries:count,unresolvedSourceReadings:count,
  runs:z.array(z.object({step:z.string(),state:z.string(),outcome:z.object({reason:z.unknown().optional()}).nullable()})),
  entries:z.array(z.object({section:z.string(),place:z.string(),number:z.string(),name:z.string().nullable(),
    ownerReceipt:z.object({payloadSha256:z.string()}).nullable(),assemblyErrors:z.array(z.string()).optional(),
    rock:z.object({name:z.string()}).optional(),verifiedLineOmission:z.object({reason:z.string()}).optional(),
    missing:z.array(z.string()).optional(),appearances:z.array(z.object({
      number:z.string(),slot:count,page:count.optional(),trace:z.string(),
      issues:z.array(z.object({code:z.string(),crop:z.object({sourcePixelBox:z.array(count)}).optional()})).optional(),
      photoHold:z.object({reason:z.string()}).optional(),cleanPhoto:z.object({assetId:z.string()}).optional(),
      publicationCheck:z.object({publishedSha256:z.string()}).nullable()}))}))
});

export function ImportAppearanceProgress({source,version,refresh}:{source:string;version:string|undefined;refresh:number}) {
  const {t}=useLanguage();
  const [offset,setOffset]=useState(0);
  const pageSize=20;
  const response=useImportData('/sources/'+source+'/import-progress'+importQuery({documentId:version,offset,limit:pageSize}),progress,refresh);
  const data=response?.data;
  if(response?.error && !(response.error instanceof ImportsError && response.error.status===404))
    return <Alert type="error" message={t('Unable to load source information.')}/>;
  if(!data || (!data.runs.length && !data.totalEntries))return null;
  const details=<>
    {data.runs.filter(run=>run.state==='blocked'||run.state==='waiting').map(run=><p key={run.step}>
      {run.step} · {typeof run.outcome?.reason==='string'?run.outcome.reason:run.state}</p>)}
    <List dataSource={data.entries} renderItem={entry=><List.Item><Space direction="vertical" size={2}>
      <strong>{[entry.place,entry.number,entry.name].filter(Boolean).join(' · ')}</strong>
      {entry.rock && entry.rock.name!==entry.place && <span>{entry.rock.name}</span>}
      <span>{t(entry.ownerReceipt?'Received by Rockexplorer':'Awaiting receiver receipt')}</span>
      {entry.verifiedLineOmission && <span>{t('Source confirms no separate drawing')} · {entry.verifiedLineOmission.reason}</span>}
      {Boolean(entry.assemblyErrors?.length) && <span>{[...(entry.assemblyErrors??[]),...(entry.missing??[])].join(' · ')}</span>}
      {entry.appearances.map(view=><span key={[view.page,view.slot,view.number].join('/')}>
        {view.page?t('Page {number}',{number:view.page})+' · ':''}{t('Photo {slot} · route {number}',{slot:view.slot,number:view.number})} · {
          view.publicationCheck?t('Published drawing verified'):[view.photoHold?.reason,
            ...(view.issues??[]).map(issue=>issue.code+(issue.crop?' ('+issue.crop.sourcePixelBox.join(', ')+')':''))].filter(Boolean).join(' · ') ||
          t(view.cleanPhoto?'Awaiting publication check':view.trace==='verified'?'Trace verified':'Awaiting verification')}</span>)}
    </Space></List.Item>}/>
    {data.totalEntries>pageSize && <Pagination current={1+Math.floor(offset/pageSize)} total={data.totalEntries} pageSize={pageSize}
      showSizeChanger={false} onChange={page=>setOffset((page-1)*pageSize)}/>}
  </>;
  return <Space direction="vertical">
    <Typography.Text strong>{t('{identified} identified · {received} received by Rockexplorer · {checked} verified in every view',
      {identified:data.identified,received:data.received,checked:data.allViewsChecked})}</Typography.Text>
    {data.unresolvedSourceReadings>0 && <span>{t('{count} unresolved source readings',{count:data.unresolvedSourceReadings})}</span>}
    <Collapse ghost items={[{key:'entries',label:t('Import details by climb'),children:details}]}/>
  </Space>;
}
