import {useState} from 'react'
import {AdwaitaPreferencesGroup as Group, AdwaitaStatusPage, Button} from '@topomare/ui'
import {ArrowLeft, Check, Compass, Database, Lock, MapPin, Pencil, Plus, Radar, RefreshCw, ScanSearch, GraduationCap} from 'lucide-react'
import type {Context} from '@rock/contract'
import {Browse, can, kindName, Read, Row, useSave} from './common.js'
import {Add, Edit, RecordLoader} from './editor.js'
import {Draw} from './drawing.js'
import {Boundary, Reposition} from './geometry.js'
import {Paths} from './paths.js'
import FieldWork, {PhotoTool} from './fieldwork.js'
import {Osm} from './osm.js'
import {segment} from './records.js'
import {Review, type Candidate} from './opportunity.js'
import {Scanning} from './scanning.js'
import {AreaTool} from './area.js'
import {LeadTool} from './lead.js'
import {LeadReport} from './lead-report.js'
import {Datasets} from './datasets.js'
import {Detection} from './detection.js'
import {Learning} from './learning.js'
import {Ground} from './ground.js'
import {Terrain} from './terrain.js'
import {DraftKeeper} from './draft-keeper.js'
import './development.css'

interface WorkItem {
  id:string; title:string;detail:string;status:string;updatedAt:string
  resume:{place:string|null;photo:string|null;problem:string|null;candidate:string|null;panel:string|null}
}
function Work({ctx}: {ctx:Context}) {
  const {t,navigate,lang}=ctx
  // My work is a tool inside Explore: every entry resumes in the context of its record.
  const contextual=ctx.page==='mywork'
  function open({place,photo,problem,candidate,panel}:WorkItem['resume']) {
    if (panel==='paths'||panel==='osm'||panel==='offline') return navigate(panel)
    if (candidate || panel==='discovery') return contextual&&candidate ? navigate('lead',{lead:candidate,selected:null}) : navigate('discovery',{candidate})
    if (place && photo && can(ctx,'topo.draw')) return navigate('draw',{selected:place,photo,problem})
    navigate(can(ctx,'curate')?'edit':'explore',{selected:problem ?? place})
  }
  return <>
    {!contextual && <FieldWork {...ctx}/>}
    <Read<{items:WorkItem[];limited:boolean}> ctx={ctx} path="/v1/rockdev/work-feed">{({items,limited},reload)=><>
      <div className="rd-actions">
        {can(ctx,'location.create') && <Button icon={<Plus/>} variant="primary" onClick={()=>navigate('add',{selected:null})}>{t('Add','Adicionar')}</Button>}
        {can(ctx,'curate') && <Button icon={<Pencil/>} onClick={()=>navigate('edit',{selected:null})}>{t('Edit','Editar')}</Button>}
        <Button icon={<RefreshCw/>} onClick={reload} aria-label={t('Refresh','Atualizar')}/>
      </div>
      {!items.length && <AdwaitaStatusPage icon={<Check/>} title={t('No recent work','Sem trabalho recente')}/>}
      {['NEEDS_ATTENTION','RUNNING','RECENT'].map(status=>{
        const rows=items.filter(item=>item.status===status)
        return rows.length>0 && <Group key={status} title={kindName(status,t)}>
          {rows.map(item=><Row key={item.id} title={item.title} subtitle={item.detail}
            end={<small>{new Date(item.updatedAt).toLocaleDateString(lang)}</small>} open={()=>open(item.resume)}/>)}
        </Group>
      })}
      {limited && <small>{t('Showing the latest entries','A mostrar os registos mais recentes')}</small>}
    </>}</Read>
  </>
}

interface Source {key:string;label:string;attribution:string|null;enabled:boolean;revision:number;activeSnapshot:{records:number}|null}
function Sources({ctx,admin=false}: {ctx:Context;admin?:boolean}) {
  const {t,lang}=ctx
  const {send,busy,alert}=useSave(ctx)
  const [pending,confirm] = useState<Source>()
  return <>
    {admin && ctx.access.ingest?.view && <Read<{pending:number;conflicts:number}> ctx={ctx} path="/v1/rockdev/catalog-import/status">
      {data=><Group title={t('Catalog import','Importação do catálogo')}>
        <Row title={t('Pending','Pendentes')} end={data.pending}/>
        <Row title={t('Conflicts','Conflitos')} end={data.conflicts}/>
      </Group>}
    </Read>}
    {alert}
    <Read<{sources:Source[]}> ctx={ctx} path="/v1/rockdev/discovery/sources">{({sources},reload)=>
      <Group title={t('Discovery sources','Fontes de descoberta')}>
        {pending ? <div className="rd-pad">
          <strong>{pending.label}</strong>
          <p>{pending.enabled ? t('Hide this source for everyone and update the discovery index?', 'Ocultar esta fonte para todos e atualizar o índice de descoberta?') :
            t('Show this source to everyone and update the discovery index?', 'Mostrar esta fonte a todos e atualizar o índice de descoberta?')}</p>
          <div className="rd-actions">
            <Button disabled={busy} onClick={()=>confirm(undefined)}>{t('Cancel','Cancelar')}</Button>
            <Button busy={busy} variant="primary" destructive={pending.enabled} onClick={()=>{
              const body={expectedRevision:pending.revision,enabled:!pending.enabled}
              void send('/v1/rockdev/discovery/sources/'+segment(pending.key)+'/enabled',body,
                requestId=>({...body,requestId}),()=>{confirm(undefined);reload()})
            }}>{pending.enabled?t('Disable','Desativar'):t('Enable','Ativar')}</Button>
          </div>
        </div> : sources.map(source=><Row key={source.key} title={source.label} icon={<Radar/>}
          subtitle={[source.attribution,source.activeSnapshot?.records.toLocaleString(lang)].filter(Boolean).join(' · ')}
          end={admin && source.key!=='LIDAR_SCANNER' && segment(source.key) ? <Button disabled={busy} onClick={()=>confirm(source)}>{source.enabled?t('Disable','Desativar'):t('Enable','Ativar')}</Button> : source.enabled?t('On','Ativa'):t('Off','Inativa')}/>)}
        {!sources.length && <p className="rd-pad">{t('No sources','Sem fontes')}</p>}
      </Group>}
    </Read>
  </>
}

function Discovery({ctx}: {ctx:Context}) {
  const {t,params,navigate,lang}=ctx
  const id=params.get('candidate')
  const [view,setView] = useState('opportunities')
  return id ? <>
    <div><Button icon={<ArrowLeft/>} onClick={()=>navigate('discovery',{candidate:null})}>{t('Leads','Pistas')}</Button></div>
    <Read<Candidate> ctx={ctx} path={segment(id) && '/v6/rockdev/detector/candidates/'+segment(id)+'?detailContract=13'}>{data=><>
      <Group title={kindName(data.candidateKind,t)}>
        <Row title={kindName(data.status,t)} subtitle={data.sourceSummaries?.map(s=>s.label).join(' · ')} icon={<Compass/>}/>
        <Row title={t('Detection score','Pontuação de deteção')} end={data.score.toLocaleString(lang,{style:'percent'})}/>
        <Row title={[...data.location.coordinates].reverse().join(', ')} icon={<MapPin/>}/>
        {data.reviewFlags.map((flag,i)=><Row key={i} title={kindName(flag,t)}/>)}
        {data.reviewedPlaceId && <Row title={t('Open place','Abrir local')} open={()=>navigate(can(ctx,'curate')?'edit':'explore',{selected:data.reviewedPlaceId})}/>}
      </Group><Review ctx={ctx} data={data}/></>}</Read>
  </> : <>
    <div className="rd-actions" role="group" aria-label={t('Discovery','Descoberta')}>
      {([['opportunities',t('Leads','Pistas')],['scanning',t('Scanning','Análise')],['sources',t('Sources','Fontes')]] as const).map(([key,title])=>
        <Button key={key} aria-pressed={key===view} variant={view===key?'tonal':'text'} onClick={()=>{
          if(view===key || !document.querySelector('.rd [data-unsaved=true]') || window.confirm(t('Discard changes?', 'Descartar alterações?'))) setView(key)
        }}>{title}</Button>)}
    </div>
    {view==='opportunities' && <Browse ctx={ctx} title={t('Leads','Pistas')} candidates pick={node=>navigate('discovery',{candidate:node.candidateId})}/>}
    {view==='sources' && <Sources ctx={ctx}/>}
    {view==='scanning' && <Scanning ctx={ctx}/>}
  </>
}

function Page({ctx}: {ctx:Context}) {
  const {page,params,t,navigate}=ctx
  const selected=params.get('selected')
  if (page==='work' || page==='mywork') return <Work ctx={ctx}/>
  // A lead chosen on the map, in the list or from work in progress opens its dossier. Without one, the tool reports a new lead.
  if (page==='lead'&&params.get('lead')) return <LeadTool ctx={ctx} id={params.get('lead')!}/>
  if (page==='lead') return can(ctx,'location.create') ? <LeadReport ctx={ctx}/> :
    <AdwaitaStatusPage icon={<Lock/>} title={t('Reporting a lead needs permission to add places','Comunicar uma pista requer permissão para adicionar locais')}/>
  if (page==='photos') return selected ? <PhotoTool ctx={ctx} id={selected}/> :
    <Browse ctx={ctx} title={t('Choose a boulder','Escolher bloco')} kinds={['BOULDER']} pick={node=>navigate('photos',{selected:node.placeId})}/>
  if (page==='ground') return <Ground ctx={ctx}/>
  if (page==='terrain') return <Terrain ctx={ctx}/>
  if (page==='paths') return <Paths ctx={ctx}/>
  if (page==='osm') return <Osm ctx={ctx}/>
  if (page==='discovery') return <Discovery ctx={ctx}/>
  if (page==='admin'&&params.get('admin')==='detection') return <Detection ctx={ctx}/>
  if (page==='admin'&&params.get('admin')==='learning') return <Learning ctx={ctx}/>
  if (page==='admin') return params.get('admin')==='datasets' ? <Datasets ctx={ctx}/> : <>
    <Group title={t('Geography','Geografia')}>
      <Row icon={<Database/>} title={t('Geographical datasets','Conjuntos de dados geográficos')}
        subtitle={t('Regions, point clouds, elevation, imagery, geology and mapped features','Regiões, nuvens de pontos, elevação, imagens, geologia e elementos cartografados')}
        open={()=>navigate('admin',{admin:'datasets'})}/>
      <Row icon={<ScanSearch/>} title={t('Analysis','Análise')}
        subtitle={t('What detectors are working on, the queue, pausing and reprocessing','Em que trabalham os detetores, a fila, suspensão e reprocessamento')}
        open={()=>navigate('admin',{admin:'detection'})}/>
      <Row icon={<GraduationCap/>} title={t('Learning','Aprendizagem')}
        subtitle={t('Models in use, evaluations, false positives, missed places and rollback','Modelos em uso, avaliações, falsos positivos, locais falhados e reversão')}
        open={()=>navigate('admin',{admin:'learning'})}/>
    </Group>
    <Sources ctx={ctx} admin/>
  </>
  if (page==='add'&&!selected) return <Add ctx={ctx} selected={null}/>
  if (!selected) return <Browse ctx={ctx} title={t('Choose a record','Escolher registo')} kinds={page==='draw'?['BOULDER']:[]}
    pick={node=>navigate(page,{selected:node.problemId ?? node.placeId})}/>
  const draw=params.get('draw')
  if (page==='position') return <Reposition ctx={ctx} id={selected}/>
  if ((page==='edit'||page==='area')&&draw==='boundary') return <Boundary ctx={ctx} id={selected}/>
  if (page==='area') return <AreaTool ctx={ctx} id={selected}/>
  return <RecordLoader ctx={ctx} id={selected}>{record=>page==='add'?<Add ctx={ctx} selected={record}/>:
    page==='draw'?<Draw ctx={ctx} record={record}/>:<Edit ctx={ctx} original={record}/>}</RecordLoader>
}

export default function Development(ctx:Context) {
  if (!ctx.access.development || (ctx.page==='add'&&!can(ctx,'location.create')) || (ctx.page==='edit'&&!can(ctx,'curate')) ||
      (ctx.page==='admin'&&!can(ctx,'admin')) || (ctx.page==='draw'&&!can(ctx,'topo.draw')) ||
      (ctx.page==='area'&&ctx.params.get('draw')==='boundary'&&!can(ctx,'curate')) || (ctx.page==='position'&&!can(ctx,'boulder.add')&&!can(ctx,'curate')))
    return <AdwaitaStatusPage icon={<Lock/>} title={ctx.t('Access restricted','Acesso restrito')}/>
  // A tool keeps its state while the map is shown or hidden and while its photo canvas opens and closes.
  const identity=new URLSearchParams(ctx.params)
  // Dataset administration moves between regions and registrations without starting over: its screen decides what is new.
  for(const key of ['view','canvas','registration','region'])identity.delete(key)
  const tool=ctx.page+'?'+identity.toString()
  return <DraftKeeper key={tool} ctx={ctx} identity={tool}><Page key={tool} ctx={ctx}/></DraftKeeper>
}
