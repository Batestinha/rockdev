import {useState} from 'react'
import {AdwaitaPreferencesGroup as Group, Button, Input} from '@topomare/ui'
import {ArrowLeft, Pause, Play, Plus, RefreshCw} from 'lucide-react'
import type {Context} from '@rock/contract'
import {can, Read, Row, useSave} from './common.js'
import {area, changeQueue, changeSelection, scanActions, type Queue, type Selection, type ScanCommand} from './scans.js'

const path='/v2/rockdev/scanning/selections'
interface Status {completed:number;queued:number;failed:number}
interface Result {selection:Selection;queueGeneration:number}

function label(item:Selection,t:Context['t']) {
  return {
    QUEUED:t('Queued','Em fila'), PAUSED:t('Paused','Em pausa'), DRAFT:t('Draft','Rascunho'),
    COMPLETED:t('Completed','Concluída'), CANCELLED:t('Cancelled','Cancelada')
  }[item.state]
}

function SelectionEditor({ctx,item,done,close}: {
  ctx:Context;item:Selection|null;done:(updated:Selection)=>void;close:()=>void
}) {
  const {t,lang}=ctx
  const [name,set] = useState('')
  const [bounds,update] = useState({west:'',south:'',east:'',north:''})
  const [pending,choose] = useState<ScanCommand>()
  const [pauseAfterCompletion,pause] = useState(false)
  const {busy,send,alert} = useSave(ctx)
  const geometry=area(bounds)
  const dirty=!!(name || pauseAfterCompletion || Object.values(bounds).some(Boolean))
  const actions={
    QUEUE:t('Queue scan','Pôr em fila'), PAUSE:t('Pause scan','Suspender análise'),
    RESUME:t('Resume scan','Retomar análise'), CANCEL:t('Cancel selection','Cancelar seleção')
  }
  function save() {
    const body = item ? pending ? changeSelection(item,pending) : geometry && {
      action:'ADD_GEOMETRY',selectionId:item.id,expectedRevision:item.revision,geometry
    } : name.trim() && {action:'CREATE',name:name.trim(),pauseAfterCompletion}
    if (!body) return
    void send<Result>(path,body,requestId=>({...body,requestId,...(!item?{selectionId:crypto.randomUUID()}:{})}),
      response=>done(response.selection))
  }
  function back() {
    if (!dirty || window.confirm(t('Discard changes?', 'Descartar alterações?'))) close()
  }
  return <div className="rd-stack" data-unsaved={dirty}>
    <div><Button icon={<ArrowLeft/>} variant="text" disabled={busy} onClick={back}>{t('Scan queue','Fila de análise')}</Button></div>
    <Group title={item?.name ?? t('New selection','Nova seleção')}>
      {item ? <>
        <Row title={label(item,t)} subtitle={item.kind==='FRESH'?t('New scan','Nova análise'):t('Maintenance','Manutenção')}
          end={t('Revision ','Revisão ')+item.revision}/>
        <Row title={item.preparing?t('Preparing cells','A preparar células'):t('Resolved cells','Células processadas')}
          end={(item.preparing?item.preparedCount:item.resolvedCount).toLocaleString(lang)+' / '+item.cellCount.toLocaleString(lang)}/>
        {item.pauseAfterCompletion && <Row title={t('Pause after completion','Pausa após a conclusão')}/>}
        {pending ? <div className="rd-pad">
          <strong>{actions[pending]}?</strong>
          {pending==='CANCEL' && <p>{t('Cancelled selections cannot be resumed.', 'Não pode retomar uma seleção cancelada.')}</p>}
          <div className="rd-actions">
            <Button disabled={busy} onClick={()=>choose(undefined)}>{t('Back','Voltar')}</Button>
            <Button busy={busy} variant="primary" destructive={pending==='CANCEL'} onClick={save}>{actions[pending]}</Button>
          </div>
        </div> : <>
          {item.state==='DRAFT' && <div className="rd-pad">
            <strong>{t('Add an area','Adicionar uma área')}</strong>
            <small>{t('Use decimal degrees. Only mainland cells are included.', 'Use graus decimais. Apenas são incluídas células de Portugal continental.')}</small>
            <fieldset disabled={busy}>
              <div className="rd-grid">
                {([['north',t('North','Norte')],['south',t('South','Sul')],['west',t('West','Oeste')],['east',t('East','Este')]] as const).map(([field,text])=>
                  <label key={field}>{text}<Input type="number" step="any" value={bounds[field]}
                    onChange={event=>update({...bounds,[field]:event.target.value})}/></label>)}
              </div>
              <Button disabled={!geometry} onClick={save}>{t('Add to draft','Adicionar ao rascunho')}</Button>
            </fieldset>
          </div>}
          {!!scanActions(item).length && <div className="rd-actions rd-pad">
            {scanActions(item).map(action=><Button key={action} disabled={busy||dirty} destructive={action==='CANCEL'}
              onClick={()=>choose(action)}>{actions[action]}</Button>)}
          </div>}
        </>}
      </> : <form className="rd-pad" onSubmit={e=>{e.preventDefault();save()}}>
        <label>{t('Selection name','Nome da seleção')}<Input required disabled={busy} maxLength={200} value={name}
          onChange={e=>set(e.target.value)}/></label>
        <label><input type="checkbox" className="adw-check" disabled={busy} checked={pauseAfterCompletion}
          onChange={e=>pause(e.target.checked)}/>{t('Pause after completion','Pausa após a conclusão')}</label>
        <small>{t('Add areas to the draft before starting the scan.', 'Adicione áreas ao rascunho antes de iniciar a análise.')}</small>
        <Button type="submit" variant="primary" disabled={!name.trim()} busy={busy}>{t('Create draft','Criar rascunho')}</Button>
      </form>}
    </Group>
    {alert}
  </div>
}

function ScanQueue({ctx}: {ctx:Context}) {
  const {t,lang}=ctx
  const [pages,page] = useState<string[]>([])
  const [selection,select] = useState<Selection|null>()
  const [pending,confirm] = useState(false)
  const {busy,alert,send}=useSave(ctx)
  const cursor=pages.at(-1)
  if (selection!==undefined) return <SelectionEditor key={selection ? selection.id+':'+selection.revision : 'new'}
    ctx={ctx} item={selection} done={select} close={()=>select(undefined)}/>
  return <Read<Queue> ctx={ctx} path={path+'?limit=20'+(cursor?'&cursor='+encodeURIComponent(cursor):'')}>
    {(queue,reload)=>{
      const action=queue.queuePaused?t('Resume queue','Retomar fila'):t('Pause queue','Suspender fila')
      const next=queue.nextCursor
      function submit() {
        const body=changeQueue(queue)
        void send(path+'/control',body,requestId=>({...body,requestId}),()=>{confirm(false);reload()})
      }
      return <>
        <Group title={t('Scan queue','Fila de análise')}>
          <Row title={queue.queuePaused?t('Paused','Em pausa'):t('Active','Ativa')}
            end={<Button icon={queue.queuePaused?<Play/>:<Pause/>} disabled={pending} onClick={()=>confirm(true)}>{action}</Button>}/>
          {pending && <div className="rd-pad">
            <p>{t('This changes processing for the entire queue.', 'Esta alteração afeta toda a fila de análise.')}</p>
            <div className="rd-actions">
              <Button disabled={busy} onClick={()=>confirm(false)}>{t('Cancel','Cancelar')}</Button>
              <Button busy={busy} variant="primary" onClick={submit}>{action}</Button>
            </div>
          </div>}
          {!pending && queue.items.map(item=><Row key={item.id} title={item.name} subtitle={label(item,t)}
            end={item.cellCount.toLocaleString(lang)+t(' cells',' células')} open={()=>select(item)}/>)}
          {!pending && !queue.items.length && <p className="rd-pad">{t('No selections','Sem seleções')}</p>}
        </Group>
        {alert}
        {!pending && <div className="rd-actions">
          <Button icon={<Plus/>} onClick={()=>select(null)}>{t('New selection','Nova seleção')}</Button>
          {cursor && <Button onClick={()=>page(p=>p.slice(0,-1))}>{t('Previous','Anterior')}</Button>}
          {next && <Button onClick={()=>page(p=>[...p,next])}>{t('Next','Seguinte')}</Button>}
        </div>}
      </>
    }}
  </Read>
}

export function Scanning({ctx}: {ctx:Context}) {
  const {t,lang}=ctx
  const [revision,refresh]=useState(0)
  return <>
    <div><Button icon={<RefreshCw/>} onClick={()=>{
      if (!document.querySelector('.rd [data-unsaved=true]') || window.confirm(t('Discard changes?', 'Descartar alterações?'))) refresh(n=>n+1)
    }}>{t('Refresh status','Atualizar estado')}</Button></div>
    <Read<Status> key={revision} ctx={ctx} path="/v5/rockdev/detector/status">
      {status=><Group title={t('Scan jobs','Tarefas de análise')}>
        <Row title={t('Queued or running','Em fila ou em curso')} end={status.queued.toLocaleString(lang)}/>
        <Row title={t('With errors','Com erros')} end={status.failed.toLocaleString(lang)}/>
        <Row title={t('Completed','Concluídas')} end={status.completed.toLocaleString(lang)}/>
      </Group>}
    </Read>
    {can(ctx,'admin') && <ScanQueue key={'queue'+revision} ctx={ctx}/>}
  </>
}
