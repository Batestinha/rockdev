import {ImportArchive} from './ImportArchive.js';
import {ImportAppearanceProgress} from './ImportAppearanceProgress.js';
import {ImportCaptureBrowser} from './ImportCaptureBrowser.js';
import {ImportProposalBatch} from './ImportProposalBatch.js';
import {ImportLedgerStatus,SourceImportStatus} from './ImportLedgerStatus.js';
import {ImportCategoryManager,SourceDetailsEditor} from './ImportSourceDetails.js';
import {useImportData as useData} from './use-import-data.js';
import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Collapse,Empty,Form,Input,List,Pagination,Segmented,Select,Space,Spin,Typography} from 'antd';
import {ProblemDetails,WorkspacePanel} from '@topomare/rockexplorer';
import {z} from 'zod';
import {useLanguage} from './language.js';
import {ImportEvidence,ProposedPhotos} from './ImportEvidence.js';
import {ImportSettings} from './ImportSettings.js';
import {ImportRecordPreview,proposalGrade} from './ImportRecordPreview.js';
import {ImportReadingEditor,type ReadingOutcome} from './ImportReadingEditor.js';
import {ImportSourceForm} from './ImportSourceForm.js';
import {accessSchema,bibliography,mode as operationMode,history,importQuery,ImportsError,jsonBody,ledger,proposalDetail,proposals,readImports,sources,type ImportsAccess} from './imports-api.js';
import {importPanelKey,type ImportsLocation,type ImportTab} from './imports-location.js';

const sourceMode=z.object({operationMode});

export function useImportAccess(actor:string|undefined,online:boolean,visible:boolean) {
  const [access,setAccess]=useState<ImportsAccess>(),[error,setError]=useState<Error>();
  useEffect(()=>{
    if(!actor||!online){setAccess(undefined);setError(undefined);return;}
    if(!visible)return;
    const controller=new AbortController();
    void readImports('/access',accessSchema,{signal:controller.signal}).then(result=>{
      if(!controller.signal.aborted){setAccess(result.actorId===actor?result:undefined);setError(undefined);}
    }).catch((reason:Error)=>{if(!controller.signal.aborted){setAccess(undefined);setError(reason);}});
    return ()=>controller.abort();
  },[actor,online,visible]);
  return {access:online&&access?.actorId===actor?access:undefined,error};
}
function LoadState({error}:{error?:Error|undefined}) {
  const {t}=useLanguage();
  if(!error)return <Spin aria-label={t('Loading')}/>;
  const denied=error instanceof ImportsError&&[401,403].includes(error.status);
  return <Alert type={denied?'info':'error'} showIcon message={t(denied?'Your account cannot access these sources.':'Unable to load source information.')}/>;
}
function valueText(value:unknown):string {
  if(value==null)return '';
  if(typeof value==='string'||typeof value==='number'||typeof value==='boolean')return String(value);
  if(Array.isArray(value))return value.map(valueText).filter(Boolean).join(', ');
  if(typeof value==='object') {
    const item=value as Record<string,unknown>;
    if(typeof item.system==='string'&&(typeof item.value==='string'||typeof item.value==='number'))return [item.value,item.system].join(' · ');
    for(const key of ['label','text','name','value','original','grade'])if(typeof item[key]==='string')return String(item[key]);
    return Object.entries(item).map(([key,val])=>key+' · '+valueText(val)).join(', ');
  }
  return '';
}
type Props={open:boolean;online:boolean;access:ImportsAccess|undefined;error:Error|undefined;location:ImportsLocation;
  onNavigate:(value:ImportsLocation)=>void;onChange:(value:ImportsLocation)=>void;onClose:()=>void;onRecord:(id:string)=>void};
export function ImportsPanel({open,online,access,error,location:loc,onChange,onNavigate,onClose,onRecord}:Props) {
  const {t,dateLocale}=useLanguage();
  const [refresh,setRefresh]=useState(0),[adding,setAdding]=useState(false);
  const [feedback,setFeedback]=useState(''),[saving,setSaving]=useState(false),[notice,setNotice]=useState('');
  const [reassembling,setReassembling]=useState<string>();
  const activeProposal=useRef(loc.proposal);activeProposal.current=loc.proposal;
  const requestKey=useRef<{content:string;id:string}|undefined>(undefined),names=useRef(new Map<string,string>());
  const enabled=Boolean(open&&access&&online&&!loc.archive),source=loc.source,tab=loc.tab??'climbs';
  const list=useData(enabled&&!source?'/sources'+importQuery({families:1,q:loc.search,category:loc.category,section:loc.section,offset:loc.offset}):undefined,sources,refresh);
  // The producer builds newly changed source rows in the background. An incomplete page becomes ready without a reviewer action.
  useEffect(()=>{
    const page=list?.data;
    if(!enabled||source||!page||!page.sections?.pending)return;
    const timer=window.setTimeout(()=>{if(document.visibilityState==='visible')setRefresh(n=>n+1);},30000);
    const visible=()=>{if(document.visibilityState==='visible')setRefresh(n=>n+1);};
    document.addEventListener('visibilitychange',visible);
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',visible);};
  },[enabled,source,list?.data]);
  useEffect(()=>{for(const row of list?.data?.items??[])names.current.set(row.id,row.name);},[list?.data]);
  const inventory=useData(enabled&&source&&tab==='climbs'&&!loc.proposal?'/sources/'+source+'/climb-ledger'+importQuery({documentId:loc.version,sector:loc.sector,offset:loc.page}):undefined,ledger,refresh);
  const queue=useData(enabled&&source&&tab==='proposals'&&!loc.proposal?'/sources/'+source+'/climb-proposals'+importQuery({offset:loc.page,limit:50,state:loc.state,sector:loc.proposalSector}):undefined,proposals,refresh);
  const log=useData(enabled&&source&&tab==='history'&&!loc.proposal?'/sources/'+source+'/processing-history'+importQuery({documentId:loc.version,offset:loc.page}):undefined,history,refresh);
  const detail=useData(enabled&&loc.proposal?'/climb-proposals/'+loc.proposal:undefined,proposalDetail,refresh);
  const p=detail?.data?.proposal;
  useEffect(()=>{setFeedback('');setNotice('');setReassembling(undefined);requestKey.current=undefined;},[loc.source,loc.proposal,loc.sector,loc.page]);
  const metadata=useData(enabled&&source?'/sources/'+source+'/bibliography':undefined,bibliography,refresh);
  const reviewMode=useData(enabled&&source&&(tab==='proposals'||!!loc.proposal)?'/sources/'+source+'/monitoring':undefined,sourceMode,refresh);
  const name=metadata?.data?.displayName??(source?names.current.get(source):undefined);
  const mode=source?reviewMode?.data?.operationMode:list?.data?.operationMode;
  const openSource=(id:string,title:string,version?:string|null)=>{
    names.current.set(id,title);setAdding(false);setRefresh(v=>v+1);
    onNavigate({source:id,version:version??undefined,search:loc.search,offset:loc.offset,category:loc.category,section:loc.section});
  };
  const decide=async(decision:'approved'|'sent_back')=>{
    if(!p||p.sourceId!==source||p.id===reassembling||p.state!=='awaiting_review'||saving)return;
    const content=JSON.stringify([p.id,p.reviewSha256,decision,feedback]);
    if(requestKey.current?.content!==content)requestKey.current={content,id:crypto.randomUUID()};
    setSaving(true);setNotice('');
    try{
      await readImports('/sources/'+source+'/climb-proposals/decisions',z.object({requestId:z.string().uuid()}),jsonBody('POST',{
        requestId:requestKey.current.id,runId:p.runId,decision,proposals:[{proposalId:p.id,reviewSha256:p.reviewSha256}],
        ...(decision==='sent_back'?{feedback:{prompt:feedback.trim()}}:{})}));
      setNotice(t(decision==='approved'?'Proposal approved':'Proposal sent back'));setRefresh(v=>v+1);
    }catch(reason){
      if(reason instanceof ImportsError&&reason.status===409){setNotice(t('The proposal has changed. Review the current version.'));setRefresh(v=>v+1);}
      else setNotice(t('The decision could not be confirmed. You can retry.'));
    }finally{setSaving(false);}
  };
  const pageControl=(total:number,limit:number,offset:number,change:(offset:number)=>void)=>total>limit?
    <Pagination size="small" current={Math.floor(offset/limit)+1} total={total} pageSize={limit} showSizeChanger={false} onChange={page=>change((page-1)*limit)}/>:null;
  const showList=()=> <Space direction="vertical" className="workspace-panel-content">
    {access?.permissions.operate?<Collapse activeKey={adding?['add']:[]} onChange={key=>setAdding(key.length>0)} items={[{key:'add',label:t('Add source'),
      children:<ImportSourceForm actor={access.actorId} onChanged={()=>setRefresh(n=>n+1)} onAdded={openSource}/>} ]}/>:null}
    <Input.Search aria-label={t('Search sources')} placeholder={t('Search sources')} allowClear defaultValue={loc.search} key={loc.search}
      onSearch={search=>onChange({...loc,search:search.trim()||undefined,offset:0})}/>
    <Space wrap>
      <Select allowClear placeholder={t('All statuses')} aria-label={t('Source status')} value={loc.section} onChange={section=>onChange({...loc,section,offset:0})}
        options={(['processing','ready_for_review','reviewed'] as const).filter(v=>mode!=='automatic'||v!=='ready_for_review'||v===loc.section)
          .map(value=>({value,label:t(value==='processing'?'Processing':value==='ready_for_review'?'Ready for review':mode==='automatic'?'Source preparation complete':'Reviewed')+' · '+(list?.data?.sections?.[value]??'…')}))}/>
      <Select allowClear showSearch optionFilterProp="label" placeholder={t('All categories')} aria-label={t('Source category')} value={loc.category}
        onChange={category=>onChange({...loc,category,offset:0})} options={[{value:'uncategorised',label:t('Uncategorised')},...(list?.data?.categories??[]).map(c=>({value:c.id,label:c.name}))]}/>
    </Space>
    {list?.data?.paused?<Alert type="info" showIcon message={t('Import processing is paused')}/>:null}
    {list?.data?<><List locale={{emptyText:list.data.sections?.pending&&list.data.items.length===0?t('Preparing source summaries…'):t('No matching sources')}} dataSource={list.data.items} renderItem={row=><List.Item key={row.id}>
      <Space direction="vertical" size={0} style={{marginInlineStart:row.parentId?20:0}}>
        {row.parentId?<Typography.Text type="secondary">{t('Linked source')}{(list.data?.items.find(p=>p.id===row.parentId)?.name??names.current.get(row.parentId))?' · '+(list.data?.items.find(p=>p.id===row.parentId)?.name??names.current.get(row.parentId)):''}</Typography.Text>:null}
        <Button type="link" onClick={()=>openSource(row.id,row.name,row.version)}>{row.name}</Button>
        <Typography.Text type="secondary">{t(row.kind==='web'?'Website':'File')}
          {row.categoryIds?.map(id=>list.data?.categories?.find(c=>c.id===id)?.name).filter(Boolean).map(name=>' · '+name)}
          {row.processing?' · '+t('Processing'):''}</Typography.Text>
        {row.climbs?<SourceImportStatus climbs={row.climbs} showReview={mode!=='automatic'}/>:null}
      </Space></List.Item>}/>
      {pageControl(list.data.total,list.data.limit,loc.offset??0,offset=>onChange({...loc,offset}))}
      <Button type="text" onClick={()=>setRefresh(v=>v+1)}>{t('Refresh')}</Button></>:<LoadState error={list?.error}/>}
    {access?.permissions.configure?<Collapse items={[{key:'categories',label:t('Manage source categories'),children:<ImportCategoryManager onSaved={()=>setRefresh(n=>n+1)}/>} ]}/>:null}
    <Button type="link" onClick={()=>onNavigate({archive:true})}>{t('Open read-only import archive')}</Button>
  </Space>;
  const showSource=()=>{
    const data=inventory?.data,sector=data?.sectors.find(s=>s.id===data.sectorId);
    return <Space direction="vertical" className="workspace-panel-content">
      <Segmented value={tab} options={(['climbs','proposals','evidence','history'] as const).map((value,i)=>({value,label:t(['Climbs','Proposals','Evidence','History'][i]!)}))}
        onChange={value=>onChange({...loc,tab:value as ImportTab,page:0})}/>
      {tab==='climbs'&&source?<ImportAppearanceProgress key={source+'/'+(loc.version??'current')} source={source} version={loc.version} refresh={refresh}/>:null}
      {tab==='climbs'?data?<>{data.sectors.length?<Select aria-label={t('Sector')} value={data.sectorId??undefined} options={data.sectors.map(s=>({value:s.id,label:s.name??t('Unnamed sector')}))}
        onChange={sector=>onChange({...loc,sector,page:0})}/>:null}
        {data.entries.length?data.entries.map(row=><ProblemDetails key={row.id} name={row.name??t('Unnamed climb')} label={row.label??undefined}
          onOpen={row.canonicalId&&(row.applications.rockdev?.available||row.ownerRevision!=null||row.receipt)?()=>onRecord(row.canonicalId!):undefined}
          notice={<><ImportLedgerStatus row={row}/>
            {row.evidence.length?<Collapse ghost items={[{key:'source',label:t('Source evidence'),children:row.evidence.map((item,i)=>
              <div key={i}>{item.pageId?<ImportEvidence page={item.pageId} number={item.pageNumber} quote={item.quote}/>:item.quote}</div>)}]}/>:null}</>}/>):<Empty description={t('No verified climb inventory yet')}/>}
        {pageControl(sector?.entries??0,data.limit,loc.page??0,page=>onChange({...loc,page}))}</>:inventory?.error instanceof ImportsError&&inventory.error.status===404?
        <Empty description={t('No verified climb inventory yet')}/>:<LoadState error={inventory?.error}/>:null}
      {tab==='proposals'?<Select aria-label={t('Proposal status')} value={loc.state??'awaiting_review'} onChange={state=>onChange({...loc,state,page:0})}
        options={(['awaiting_review','approved','sent_back'] as const).map((value,i)=>({value,label:t(['Awaiting review','Approved','Sent back'][i]!)}))}/>:null}
      {tab==='proposals'?queue?.data&&source?<><Select allowClear aria-label={t('Sector')} placeholder={t('All sectors')} value={loc.proposalSector}
          onChange={proposalSector=>onChange({...loc,proposalSector,page:0})} options={(queue.data.sectors??[]).map(s=>({value:s.id??'__unassigned__',label:s.name??t('Unnamed sector')}))}/>
        <ImportProposalBatch key={[source,loc.state,loc.page,loc.proposalSector,queue.data.runId,mode].join('/')} source={source} data={queue.data}
          canReview={!!access?.permissions.review&&!!mode&&mode!=='automatic'&&queue.data.mode!==null&&queue.data.mode!=='unverified'&&(!loc.state||loc.state==='awaiting_review')}
          empty={loc.state&&loc.state!=='awaiting_review'?'No proposals with this status':'No proposals awaiting review'} onOpen={proposal=>onNavigate({...loc,proposal})} onSaved={()=>setRefresh(v=>v+1)}/>
        {pageControl(queue.data.total,50,loc.page??0,page=>onChange({...loc,page}))}
        <Button type="text" onClick={()=>setRefresh(v=>v+1)}>{t('Refresh proposals')}</Button></>:<LoadState error={queue?.error}/>:null}
      {tab==='evidence'&&source?<ImportCaptureBrowser key={source} source={source} version={loc.version} onVersion={version=>onChange({...loc,version,sector:undefined,page:0})}/>:null}
      {tab==='history'?log?.data?<><List locale={{emptyText:t('No processing history yet')}} dataSource={log.data.items} renderItem={item=><List.Item key={item.id}>
        <Space direction="vertical" size={0}><Typography.Text>{t(item.stage)} · {t(item.outcome)}</Typography.Text>
          {item.summary?<Typography.Text>{item.summary}</Typography.Text>:null}{item.finishedAt||item.startedAt?<Typography.Text type="secondary">
            {new Date((item.finishedAt??item.startedAt)!).toLocaleString(dateLocale)}</Typography.Text>:null}</Space></List.Item>}/>
        {pageControl(log.data.total,25,loc.page??0,page=>onChange({...loc,page}))}</>:<LoadState error={log?.error}/>:null}
      {source?<Collapse items={[{key:'settings',label:t('Source settings'),children:<Space direction="vertical" className="workspace-panel-content">
        <SourceDetailsEditor key={source} source={source} editable={!!access?.permissions.operate} onSaved={()=>setRefresh(v=>v+1)}/>
        <ImportSettings key={source+'-monitor'} source={source} sourceName={name??undefined} onRetired={()=>{setRefresh(v=>v+1);onChange({search:loc.search,offset:loc.offset,category:loc.category,section:loc.section});}} editable={!!access?.permissions.operate} canReview={!!access?.permissions.review}/></Space>} ]}/>:null}
      <Button type="text" onClick={()=>setRefresh(v=>v+1)}>{t('Refresh')}</Button>
    </Space>;
  };
  const showProposal=()=>{
    if(!p||p.sourceId!==source)return <LoadState error={detail?.error}/>;
    const fields=detail?.data?.records?.find(r=>r.id===p.climbId)?.fields;
    const replaced=p.state==='superseded'||reassembling===p.id;
    const canReview=!!access?.permissions.review&&!!mode&&mode!=='automatic'&&p.state==='awaiting_review'&&!replaced;
    const readingChanged=(outcome:ReadingOutcome)=>{
      if(activeProposal.current!==p.id)return;
      if(outcome==='reassembling'){setReassembling(p.id);setNotice('');}
      else setNotice(t(outcome==='unchanged'?'The reading is unchanged.':'The proposal has changed. Review the current version.'));
      setRefresh(v=>v+1);
    };
    return <Space direction="vertical" className="workspace-panel-content">
      <ProblemDetails name={p.climb.name??t('Unnamed climb')} grade={proposalGrade(p.climb.grade,t)??valueText(p.climb.grade)} description={typeof fields?.description==='string'?fields.description:undefined}
        badges={<Typography.Text>{t('Import proposal')}{p.sector.name?' · '+p.sector.name:''}</Typography.Text>}/>
      {replaced?<Alert type="info" showIcon message={t(reassembling===p.id?'Correction saved. The climb is being assembled again.':'This version of the proposal has been replaced.')}
        action={<Button onClick={()=>onChange({...loc,proposal:undefined,tab:'proposals',state:'awaiting_review',page:0})}>{t('View awaiting proposals')}</Button>}/>:null}
      {p.state==='sent_back'&&p.sentBackWith?<Alert type="info" message={t('Sent back for correction')} description={p.sentBackWith}/>:null}
      {p.returnedWith?.length?<Alert type="info" message={t('Correction completed')} description={p.returnedWith.join(' ')}/>:null}
      {detail?.data?.records?<ProposedPhotos proposal={p.id} records={detail.data.records} name={p.climb.name??t('Unnamed climb')}/>:null}
      {p.changes.length?<List header={t('Proposed changes')} dataSource={p.changes} renderItem={change=>{
        const target=detail?.data?.records?.find(record=>record.id===change.recordId);
        const label=change.field.replace(/([a-z])([A-Z])/g,'$1 $2').replace(/^./,letter=>letter.toUpperCase());
        const show=(value:unknown)=>((change.field==='grade'?proposalGrade(value,t):undefined)??valueText(value))||t('Not recorded');
        return <List.Item><Space direction="vertical" size={0}><Typography.Text strong>{[typeof target?.fields.name==='string'?target.fields.name:undefined,t(label)].filter(Boolean).join(' · ')}</Typography.Text>
          <Typography.Text>{show(change.before)} → {show(change.after)}</Typography.Text></Space></List.Item>;
      }}/>:null}
      {detail?.data?.records?.length?<Collapse items={[{key:'records',label:t('Proposed records'),children:
        <ImportRecordPreview key={p.id} records={detail.data.records} proposal={p}/>}]}/>:null}
      {p.moreChanges?<Typography.Text>{t('The change list is shortened. Download the proposed records for all values.')}</Typography.Text>:null}
      {p.openFacts.length?<List header={t('Readings to review')} dataSource={p.openFacts} renderItem={fact=><List.Item>
        <ImportReadingEditor key={fact.factId+p.reviewSha256} proposal={p.id} fact={fact} digest={p.reviewSha256} format={valueText}
          path={'/sources/'+source+'/climb-proposals/'+p.id+'/edits'} onChanged={readingChanged}
          canEdit={canReview} disabled={saving} onBusy={setSaving}/></List.Item>}/>:null}
      {detail?.data?.evidence.length?<Collapse items={[{key:'evidence',label:t('Source evidence'),children:detail.data.evidence.map(e=>
        <div key={e.revisionId}>{<ImportEvidence page={e.pageId} number={e.pageNumber} image={!!e.imageUrl} quote={valueText(e.value)}/>}</div>)}]}/>:null}
      {notice?<div role="status">{notice}</div>:null}
      {canReview?<Form layout="vertical">
        <Form.Item label={t('Correction requested')}><Input.TextArea value={feedback} aria-label={t('Correction requested')} maxLength={4000} onChange={event=>setFeedback(event.target.value)}/></Form.Item>
        <Space wrap><Button disabled={!feedback.trim()||saving} onClick={()=>void decide('sent_back')}>{t('Send back')}</Button>
          <Button type="primary" disabled={saving} onClick={()=>void decide('approved')}>{t('Approve proposal')}</Button></Space></Form>:null}
    </Space>;
  };
  return <WorkspacePanel open={open} title={loc.archive?t('Import archive'):source?loc.proposal?t('Import proposal'):name??t('Source'):t('Sources & imports')}
    onClose={onClose} scrollKey={importPanelKey(loc)+':'+tab+':'+(loc.sector??'')+':'+(loc.page??loc.offset??0)}>
    {!online?<Alert type="info" message={t('Connect to view sources and imports.')}/>:!access?<LoadState error={error}/>:loc.archive?<ImportArchive loc={loc} onChange={onChange} onNavigate={onNavigate}/>:loc.proposal?showProposal():source?showSource():showList()}
  </WorkspacePanel>;
}
